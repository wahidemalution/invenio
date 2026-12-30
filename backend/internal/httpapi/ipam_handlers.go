package httpapi

import (
	"context"
	"errors"
	"math/big"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/ipam"
	"invenio/backend/internal/store"
)

// ---- Scope helpers for objects whose site may be NULL (ADR-0006) ----------

func (a *api) readable(r *http.Request, site *uuid.UUID) bool {
	_, p := authFrom(r.Context())
	if site == nil {
		return p.ScopeFor(auth.PermInventoryRead).All
	}
	return p.Can(auth.PermInventoryRead, *site)
}

func (a *api) writable(r *http.Request, site *uuid.UUID) bool {
	_, p := authFrom(r.Context())
	if site == nil {
		return p.ScopeFor(auth.PermInventoryWrite).All
	}
	return p.Can(auth.PermInventoryWrite, *site)
}

// needWrite answers 404 when the caller cannot even read the object's scope
// and an audited 403 when they can read but not write.
func (a *api) needWrite(w http.ResponseWriter, r *http.Request, site *uuid.UUID) bool {
	if a.writable(r, site) {
		return true
	}
	if !a.readable(r, site) {
		notFound(w, r)
		return false
	}
	a.deny(w, r, auth.PermInventoryWrite, site)
	return false
}

// needGlobalWrite is for reference data every reader may list (VRFs, global VLANs).
func (a *api) needGlobalWrite(w http.ResponseWriter, r *http.Request) bool {
	_, p := authFrom(r.Context())
	if p.ScopeFor(auth.PermInventoryWrite).All {
		return true
	}
	if !p.CanAnywhere(auth.PermInventoryRead) {
		notFound(w, r)
		return false
	}
	a.deny(w, r, auth.PermInventoryWrite, nil)
	return false
}

// readScope is the caller's inventory.read scope, for queries that count or filter by site.
func (a *api) readScope(r *http.Request) (bool, []uuid.UUID) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	return sc.All, nonNil(sc.Sites)
}

// needAnyWrite stops callers with no write grant at all before any data-dependent answer.
func (a *api) needAnyWrite(w http.ResponseWriter, r *http.Request) bool {
	_, p := authFrom(r.Context())
	if p.CanAnywhere(auth.PermInventoryWrite) {
		return true
	}
	if !p.CanAnywhere(auth.PermInventoryRead) {
		notFound(w, r)
		return false
	}
	a.deny(w, r, auth.PermInventoryWrite, nil)
	return false
}

// txError is a deliberate answer produced inside a transaction.
type txError struct {
	status  int
	code    string
	message string
	details map[string]any
}

func (e *txError) Error() string { return e.code }

func conflictErr(code, msg string, details map[string]any) *txError {
	return &txError{http.StatusConflict, code, msg, details}
}

func invalidErr(code, msg string, details map[string]any) *txError {
	return &txError{http.StatusUnprocessableEntity, code, msg, details}
}

type dbConflict struct{ state, constraint, code, msg string }

var ipamConflicts = []dbConflict{
	{"23505", "prefixes_vrf_network_unique", "prefix_exists", "This prefix already exists in the VRF."},
	{"23505", "ip_addresses_vrf_address_unique", "address_taken", "This address already exists in the VRF."},
	{"23505", "vrfs_name_unique", "vrf_name_taken", "Another VRF already has this name."},
	{"23505", "vlans_site_vid_unique", "vlan_vid_taken", "This VLAN ID already exists for the site."},
	{"23505", "vlans_global_vid_unique", "vlan_vid_taken", "This VLAN ID already exists among global VLANs."},
	{"23514", "address_unusable", "prefix_conflicts_addresses", "The change would make an existing address the network, broadcast or anycast address of its prefix."},
	{"23514", "address_site_mismatch", "address_site_mismatch", "The address and its prefix belong to different sites."},
	{"23514", "prefix_site_mismatch", "prefix_site_conflict", "A prefix under a site prefix must belong to the same site."},
	{"23514", "vlan_site_mismatch", "vlan_site_mismatch", "The VLAN belongs to another site than the interface."},
	{"23514", "vrf_default_protected", "vrf_default_protected", "The default VRF cannot be deleted or changed this way."},
	{"23503", "ip_addresses_interface_fk", "interface_changed", "The interface was changed or removed. Reload and try again."},
	{"23514", "ip_addresses_device_matches_interface", "address_device_mismatch", "The interface belongs to another device."},
	{"23514", "ip_addresses_device_site", "address_site_mismatch", "The device belongs to another site than the address."},
	{"23503", "ip_addresses_device_id_fkey", "device_changed", "The device was changed or removed. Reload and try again."},
}

// finishIPAM writes the success body or maps a transaction error, including
// database constraint violations that carry a stable IPAM code.
func (a *api) finishIPAM(w http.ResponseWriter, r *http.Request, err error, status int, body func() any) {
	if err == nil {
		writeJSON(w, status, body())
		return
	}
	var te *txError
	if errors.As(err, &te) {
		WriteError(w, r, te.status, te.code, te.message, te.details)
		return
	}
	state, name := pgViolation(err)
	for _, c := range ipamConflicts {
		if c.state == state && c.constraint == name {
			WriteError(w, r, http.StatusConflict, c.code, c.msg, nil)
			return
		}
	}
	a.finish(w, r, err, status, body)
}

// inTxRaw exposes the transaction for savepoints.
func (a *api) inTxRaw(r *http.Request, fn func(tx pgx.Tx) error) error {
	return pgx.BeginFunc(r.Context(), a.d.Pool, fn)
}

func validDescription(p *string) (*string, *fieldError) {
	p = trimmedOrNil(p)
	if p != nil && utf8.RuneCountInString(*p) > 200 {
		return nil, &fieldError{"description", "Description must be at most 200 characters."}
	}
	return p, nil
}

func validStatus(s string) bool { return s == "active" || s == "reserved" || s == "deprecated" }

// ---- VRFs ------------------------------------------------------------------

type vrfDTO struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description *string   `json:"description"`
	IsDefault   bool      `json:"is_default"`
	RowVersion  int32     `json:"row_version"`
	PrefixCount int32     `json:"prefix_count"`
	CreatedAt   time.Time `json:"created_at"`
}

func toVrfDTO(v store.Vrf, prefixes int32) vrfDTO {
	return vrfDTO{ID: v.ID.String(), Name: v.Name, Description: v.Description, IsDefault: v.IsDefault, RowVersion: v.RowVersion, PrefixCount: prefixes, CreatedAt: v.CreatedAt}
}

func (a *api) listVrfs(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if !p.CanAnywhere(auth.PermInventoryRead) {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	all, sites := a.readScope(r)
	rows, err := a.d.Auth.Queries().ListVrfs(r.Context(), store.ListVrfsParams{AllSites: all, SiteIds: sites})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[vrfDTO]{Items: make([]vrfDTO, 0, len(rows))}
	for _, m := range rows {
		out.Items = append(out.Items, vrfDTO{ID: m.ID.String(), Name: m.Name, Description: m.Description, IsDefault: m.IsDefault,
			RowVersion: m.RowVersion, PrefixCount: m.PrefixCount, CreatedAt: m.CreatedAt})
	}
	writeJSON(w, http.StatusOK, out)
}

type vrfRequest struct {
	Name        string  `json:"name"`
	Description *string `json:"description"`
}

func validVrfName(name string) (string, *fieldError) {
	name = strings.TrimSpace(name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 64 {
		return "", &fieldError{"name", "Name must be 1 to 64 characters."}
	}
	return name, nil
}

func (a *api) createVrf(w http.ResponseWriter, r *http.Request) {
	if !a.needGlobalWrite(w, r) {
		return
	}
	var req vrfRequest
	if !decode(w, r, &req) {
		return
	}
	name, fe := validVrfName(req.Name)
	if fe == nil {
		var desc *string
		if desc, fe = validDescription(req.Description); fe == nil {
			var out store.Vrf
			err := a.inTx(r, func(q *store.Queries) error {
				v, err := q.CreateVrf(r.Context(), store.CreateVrfParams{Name: name, Description: desc})
				if err != nil {
					return err
				}
				out = v
				return a.recordAudit(r, q, "vrfs.create", "vrf", v.ID, nil, map[string]any{"name": v.Name})
			})
			a.finishIPAM(w, r, err, http.StatusCreated, func() any { return toVrfDTO(out, 0) })
			return
		}
	}
	invalid(w, r, fe.field, fe.msg)
}

type updateVrfRequest struct {
	RowVersion  int32            `json:"row_version"`
	Name        *string          `json:"name"`
	Description optional[string] `json:"description"`
}

func (a *api) updateVrf(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "vrfID")
	if !ok || !a.needGlobalWrite(w, r) {
		return
	}
	var req updateVrfRequest
	if !decode(w, r, &req) {
		return
	}
	var out store.Vrf
	var count int32
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.LockVrf(r.Context(), id)
		if err != nil {
			return err
		}
		name := cur.Name
		if req.Name != nil {
			var fe *fieldError
			if name, fe = validVrfName(*req.Name); fe != nil {
				return fe
			}
		}
		desc, fe := validDescription(req.Description.or(cur.Description))
		if fe != nil {
			return fe
		}
		if out, err = q.UpdateVrf(r.Context(), store.UpdateVrfParams{ID: id, Name: name, Description: desc, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		n, err := q.CountVrfPrefixes(r.Context(), id)
		if err != nil {
			return err
		}
		count = n
		return a.recordAudit(r, q, "vrfs.update", "vrf", id, nil, map[string]any{"name": out.Name})
	})
	a.finishIPAM(w, r, err, http.StatusOK, func() any { return toVrfDTO(out, count) })
}

func (a *api) deleteVrf(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "vrfID")
	if !ok || !a.needGlobalWrite(w, r) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.LockVrf(r.Context(), id)
		if err != nil {
			return err
		}
		if cur.IsDefault {
			return conflictErr("vrf_default_protected", "The default VRF cannot be deleted.", nil)
		}
		n, err := q.CountVrfPrefixes(r.Context(), id)
		if err != nil {
			return err
		}
		if n > 0 {
			return conflictErr("vrf_not_empty", "Delete the prefixes of this VRF first.", map[string]any{"prefix_count": n})
		}
		if err := q.DeleteVrf(r.Context(), id); err != nil {
			return err
		}
		return a.recordAudit(r, q, "vrfs.delete", "vrf", id, nil, map[string]any{"name": cur.Name})
	})
	a.finishIPAM(w, r, err, http.StatusNoContent, func() any { return nil })
}

// ---- Prefixes --------------------------------------------------------------

type prefixDTO struct {
	ID           string    `json:"id"`
	VrfID        string    `json:"vrf_id"`
	VrfName      string    `json:"vrf_name"`
	Network      string    `json:"network"`
	Family       int       `json:"family"`
	SiteID       *string   `json:"site_id"`
	SiteCode     *string   `json:"site_code"`
	ParentID     *string   `json:"parent_id"`
	Status       string    `json:"status"`
	Role         *string   `json:"role"`
	Description  *string   `json:"description"`
	ChildCount   int32     `json:"child_count"`
	AddressCount int32     `json:"address_count"`
	RowVersion   int32     `json:"row_version"`
	CreatedAt    time.Time `json:"created_at"`
}

func idStr(id *uuid.UUID) *string {
	if id == nil {
		return nil
	}
	s := id.String()
	return &s
}

// prefixDTO hides the parent id when the caller cannot read the parent (a global or other-site prefix).
func (a *api) prefixDTO(r *http.Request, m store.PrefixViewRow) prefixDTO {
	d := toPrefixDTO(m)
	if m.ParentID != nil && !a.readable(r, m.ParentSiteID) {
		d.ParentID = nil
	}
	return d
}

func toPrefixDTO(m store.PrefixViewRow) prefixDTO {
	fam := 4
	if m.Network.Addr().Is6() {
		fam = 6
	}
	return prefixDTO{ID: m.ID.String(), VrfID: m.VrfID.String(), VrfName: m.VrfName, Network: m.Network.String(), Family: fam,
		SiteID: idStr(m.SiteID), SiteCode: m.SiteCode, ParentID: idStr(m.ParentID), Status: m.Status, Role: m.Role, Description: m.Description,
		ChildCount: m.ChildCount, AddressCount: m.AddressCount, RowVersion: m.RowVersion, CreatedAt: m.CreatedAt}
}

func parseFamily(w http.ResponseWriter, r *http.Request) (*int32, bool) {
	switch r.URL.Query().Get("family") {
	case "":
		return nil, true
	case "4":
		f := int32(4)
		return &f, true
	case "6":
		f := int32(6)
		return &f, true
	}
	invalid(w, r, "family", "Family must be 4 or 6.")
	return nil, false
}

func (a *api) listPrefixes(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	vrfID, ok := a.siteFilter(w, r, "vrf_id")
	if !ok {
		return
	}
	siteID, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	parentID, ok := a.siteFilter(w, r, "parent_id")
	if !ok {
		return
	}
	family, ok := parseFamily(w, r)
	if !ok {
		return
	}
	status := r.URL.Query().Get("status")
	if status != "" && !validStatus(status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	var contains *netip.Addr
	if raw := r.URL.Query().Get("contains"); raw != "" {
		addr, err := ipam.ParseAddress(raw)
		if err != nil {
			invalid(w, r, "contains", "Must be one IP address.")
			return
		}
		contains = &addr
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	if key != "" {
		if _, err := ipam.ParsePrefix(key); err != nil {
			invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
			return
		}
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListPrefixes(r.Context(), store.ListPrefixesParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), VrfID: vrfID, SiteID: siteID,
		ParentID: parentID, Family: family, Status: ptrIf(status), Contains: contains, Q: ptrIf(r.URL.Query().Get("q")),
		AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[prefixDTO]{Items: []prefixDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, a.prefixDTO(r, store.PrefixViewRow{ID: m.ID, VrfID: m.VrfID, VrfName: m.VrfName, Network: m.Network, SiteID: m.SiteID,
			SiteCode: m.SiteCode, ParentID: m.ParentID, Status: m.Status, Role: m.Role, Description: m.Description, RowVersion: m.RowVersion,
			CreatedAt: m.CreatedAt, ChildCount: m.ChildCount, AddressCount: m.AddressCount, ParentSiteID: m.ParentSiteID}))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) loadPrefix(w http.ResponseWriter, r *http.Request) (store.PrefixViewRow, bool) {
	id, ok := parseID(w, r, "prefixID")
	if !ok {
		return store.PrefixViewRow{}, false
	}
	m, err := a.d.Auth.Queries().PrefixView(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.readable(r, m.SiteID)) {
		notFound(w, r)
		return m, false
	}
	if err != nil {
		a.internal(w, r, err)
		return m, false
	}
	return m, true
}

func (a *api) getPrefix(w http.ResponseWriter, r *http.Request) {
	if m, ok := a.loadPrefix(w, r); ok {
		writeJSON(w, http.StatusOK, a.prefixDTO(r, m))
	}
}

type createPrefixRequest struct {
	VrfID       *string `json:"vrf_id"`
	Network     string  `json:"network"`
	SiteID      *string `json:"site_id"`
	Status      string  `json:"status"`
	Role        *string `json:"role"`
	Description *string `json:"description"`
}

var prefixErrText = map[error]string{
	ipam.ErrNotPrefix:   "Enter a network in CIDR form, for example 192.0.2.0/24.",
	ipam.ErrHostBits:    "Host bits are set. Use the network address, for example 192.0.2.0/24.",
	ipam.ErrMappedIPv4:  "IPv4-mapped IPv6 prefixes are not accepted. Use the IPv4 form.",
	ipam.ErrZone:        "Zoned addresses are not accepted.",
	ipam.ErrPrefixRange: "A /0 prefix is not accepted.",
}

func (a *api) createPrefix(w http.ResponseWriter, r *http.Request) {
	var req createPrefixRequest
	if !decode(w, r, &req) {
		return
	}
	net, err := ipam.ParsePrefix(req.Network)
	if err != nil {
		msg := prefixErrText[ipam.ErrNotPrefix]
		for k, v := range prefixErrText {
			if errors.Is(err, k) {
				msg = v
			}
		}
		invalid(w, r, "network", msg)
		return
	}
	if req.Status == "" {
		req.Status = "active"
	}
	if !validStatus(req.Status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	role := trimmedOrNil(req.Role)
	if role != nil && utf8.RuneCountInString(*role) > 64 {
		invalid(w, r, "role", "Role must be at most 64 characters.")
		return
	}
	desc, fe := validDescription(req.Description)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var siteID *uuid.UUID
	if req.SiteID != nil && *req.SiteID != "" {
		id, err := uuid.Parse(*req.SiteID)
		if err != nil {
			invalid(w, r, "site_id", "Must be a UUID.")
			return
		}
		siteID = &id
	}
	if !a.needWrite(w, r, siteID) {
		return
	}
	q := a.d.Auth.Queries()
	var vrfID uuid.UUID
	if req.VrfID != nil && *req.VrfID != "" {
		if vrfID, err = uuid.Parse(*req.VrfID); err != nil {
			invalid(w, r, "vrf_id", "Must be a UUID.")
			return
		}
	} else {
		def, err := q.GetDefaultVrf(r.Context())
		if err != nil {
			a.internal(w, r, err)
			return
		}
		vrfID = def.ID
	}
	var out store.PrefixViewRow
	err = a.inTx(r, func(q *store.Queries) error {
		if _, err := q.LockVrf(r.Context(), vrfID); err != nil {
			if err == pgx.ErrNoRows {
				return &fieldError{"vrf_id", "The VRF does not exist."}
			}
			return err
		}
		if siteID != nil {
			s, err := q.GetSite(r.Context(), *siteID)
			if err == pgx.ErrNoRows {
				return &fieldError{"site_id", "The site does not exist."}
			}
			if err != nil {
				return err
			}
			if s.Status == "decommissioned" {
				return conflictErr("site_decommissioned", "A decommissioned site cannot get new prefixes.", nil)
			}
		}
		parent, err := q.FindParentPrefix(r.Context(), store.FindParentPrefixParams{VrfID: vrfID, Network: net})
		var parentID *uuid.UUID
		if err == nil {
			parentID = &parent.ID
		} else if err != pgx.ErrNoRows {
			return err
		}
		created, err := q.CreatePrefix(r.Context(), store.CreatePrefixParams{VrfID: vrfID, Network: net, SiteID: siteID, ParentID: parentID,
			Status: req.Status, Role: role, Description: desc})
		if err != nil {
			return err
		}
		// Creating a prefix re-points existing children and addresses. The caller may only do that to objects
		// they can write; otherwise a site writer could take over global ones (ADR-0006 item 1).
		_, pr := authFrom(r.Context())
		wsc := pr.ScopeFor(auth.PermInventoryWrite)
		foreign, err := q.CountForeignReparentChildren(r.Context(), store.CountForeignReparentChildrenParams{VrfID: vrfID, Network: net, OldParent: parentID,
			AllSites: wsc.All, SiteIds: nonNil(wsc.Sites)})
		if err != nil {
			return err
		}
		if parentID != nil {
			n, err := q.CountForeignReparentAddresses(r.Context(), store.CountForeignReparentAddressesParams{VrfID: vrfID, OldPrefix: *parentID, Network: net,
				AllSites: wsc.All, SiteIds: nonNil(wsc.Sites)})
			if err != nil {
				return err
			}
			foreign += n
		}
		if foreign > 0 {
			return &txError{http.StatusForbidden, "forbidden", "This prefix would enclose objects outside your write scope.", nil}
		}
		// Keep "parent = most specific container": move what now lies inside the new prefix under it.
		if _, err := q.ReparentChildPrefixes(r.Context(), store.ReparentChildPrefixesParams{NewParent: created.ID, VrfID: vrfID, Network: net, OldParent: parentID}); err != nil {
			return err
		}
		if parentID != nil {
			if _, err := q.ReparentAddresses(r.Context(), store.ReparentAddressesParams{NewPrefix: created.ID, VrfID: vrfID, OldPrefix: *parentID, Network: net}); err != nil {
				return err
			}
		}
		if out, err = q.PrefixView(r.Context(), created.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "prefixes.create", "prefix", created.ID, siteID, map[string]any{"network": net.String(), "vrf_id": vrfID.String()})
	})
	a.finishIPAM(w, r, err, http.StatusCreated, func() any { return a.prefixDTO(r, out) })
}

type updatePrefixRequest struct {
	RowVersion  int32            `json:"row_version"`
	Status      *string          `json:"status"`
	Role        optional[string] `json:"role"`
	Description optional[string] `json:"description"`
}

func (a *api) updatePrefix(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadPrefix(w, r)
	if !ok || !a.needWrite(w, r, cur.SiteID) {
		return
	}
	var req updatePrefixRequest
	if !decode(w, r, &req) {
		return
	}
	status := cur.Status
	if req.Status != nil {
		status = *req.Status
	}
	if !validStatus(status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	role := trimmedOrNil(req.Role.or(cur.Role))
	if role != nil && utf8.RuneCountInString(*role) > 64 {
		invalid(w, r, "role", "Role must be at most 64 characters.")
		return
	}
	desc, fe := validDescription(req.Description.or(cur.Description))
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var out store.PrefixViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.LockPrefix(r.Context(), cur.ID); err != nil {
			return err
		}
		if _, err := q.UpdatePrefix(r.Context(), store.UpdatePrefixParams{ID: cur.ID, Status: status, Role: role, Description: desc, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		var err error
		if out, err = q.PrefixView(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "prefixes.update", "prefix", cur.ID, cur.SiteID, map[string]any{"network": cur.Network.String(), "status": status})
	})
	a.finishIPAM(w, r, err, http.StatusOK, func() any { return a.prefixDTO(r, out) })
}

func (a *api) deletePrefix(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadPrefix(w, r)
	if !ok || !a.needWrite(w, r, cur.SiteID) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		// Same lock order as creation: VRF first, then the prefix.
		if _, err := q.LockVrf(r.Context(), cur.VrfID); err != nil {
			return err
		}
		if _, err := q.LockPrefix(r.Context(), cur.ID); err != nil {
			return err
		}
		children, err := q.CountPrefixChildren(r.Context(), &cur.ID)
		if err != nil {
			return err
		}
		if children > 0 {
			return conflictErr("prefix_has_children", "Delete the child prefixes first.", map[string]any{"child_count": children})
		}
		addrs, err := q.CountPrefixAddresses(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		if addrs > 0 {
			return conflictErr("prefix_has_addresses", "Delete the addresses of this prefix first.", map[string]any{"address_count": addrs})
		}
		if err := q.DeletePrefix(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "prefixes.delete", "prefix", cur.ID, cur.SiteID, map[string]any{"network": cur.Network.String()})
	})
	a.finishIPAM(w, r, err, http.StatusNoContent, func() any { return nil })
}

// ---- Utilization -----------------------------------------------------------

type utilizationDTO struct {
	PrefixID     string   `json:"prefix_id"`
	Network      string   `json:"network"`
	Family       int      `json:"family"`
	Size         string   `json:"size"`
	Excluded     string   `json:"excluded"`
	Usable       string   `json:"usable"`
	Used         string   `json:"used"`
	Deprecated   string   `json:"deprecated"`
	Reserved     string   `json:"reserved"`
	Available    string   `json:"available"`
	ChildCovered string   `json:"child_covered"`
	ChildCount   int32    `json:"child_count"`
	Leaf         bool     `json:"leaf"`
	UsedPercent  *float64 `json:"used_percent"`
}

// computeUtilization counts every address once; sizes use big integers so a
// /32 of IPv6 never overflows or enumerates (T12).
func computeUtilization(ctx context.Context, q *store.Queries, p store.PrefixViewRow) (utilizationDTO, error) {
	counts, err := q.PrefixAddressCounts(ctx, p.ID)
	if err != nil {
		return utilizationDTO{}, err
	}
	sizes, err := q.PrefixChildSizes(ctx, &p.ID)
	if err != nil {
		return utilizationDTO{}, err
	}
	bits := p.Network.Addr().BitLen()
	covered := new(big.Int)
	for _, s := range sizes {
		one := new(big.Int).Lsh(big.NewInt(1), uint(bits-int(s.Mask)))
		covered.Add(covered, one.Mul(one, big.NewInt(s.N)))
	}
	used, reserved := big.NewInt(counts.Used), big.NewInt(counts.Reserved)
	usable := ipam.Usable(p.Network)
	available := new(big.Int).Sub(usable, new(big.Int).Add(used, reserved))
	if available.Sign() < 0 {
		available.SetInt64(0)
	}
	fam := 4
	if bits == 128 {
		fam = 6
	}
	out := utilizationDTO{PrefixID: p.ID.String(), Network: p.Network.String(), Family: fam, Size: ipam.Size(p.Network).String(),
		Excluded: strconv.FormatInt(ipam.Excluded(p.Network), 10), Usable: usable.String(), Used: used.String(), Deprecated: strconv.FormatInt(counts.Deprecated, 10), Reserved: reserved.String(),
		Available: available.String(), ChildCovered: covered.String(), ChildCount: p.ChildCount, Leaf: p.ChildCount == 0}
	if pct, ok := ipam.Percent(new(big.Int).Add(used, reserved), usable); ok {
		out.UsedPercent = &pct
	}
	return out, nil
}

func (a *api) prefixUtilization(w http.ResponseWriter, r *http.Request) {
	p, ok := a.loadPrefix(w, r)
	if !ok {
		return
	}
	out, err := computeUtilization(r.Context(), a.d.Auth.Queries(), p)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
