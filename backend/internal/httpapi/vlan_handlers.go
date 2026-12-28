package httpapi

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

type vlanDTO struct {
	ID             string    `json:"id"`
	SiteID         *string   `json:"site_id"`
	SiteCode       *string   `json:"site_code"`
	VID            int32     `json:"vid"`
	Name           string    `json:"name"`
	Description    *string   `json:"description"`
	InterfaceCount int32     `json:"interface_count"`
	RowVersion     int32     `json:"row_version"`
	CreatedAt      time.Time `json:"created_at"`
}

func toVlanDTO(m store.VlanViewRow) vlanDTO {
	return vlanDTO{ID: m.ID.String(), SiteID: idStr(m.SiteID), SiteCode: m.SiteCode, VID: m.Vid, Name: m.Name, Description: m.Description,
		InterfaceCount: m.InterfaceCount, RowVersion: m.RowVersion, CreatedAt: m.CreatedAt}
}

// A global VLAN (no site) is shared reference data: every reader may see it.
func (a *api) vlanReadable(r *http.Request, site *uuid.UUID) bool {
	if site == nil {
		_, p := authFrom(r.Context())
		return p.CanAnywhere(auth.PermInventoryRead)
	}
	return a.readable(r, site)
}

func (a *api) needVlanWrite(w http.ResponseWriter, r *http.Request, site *uuid.UUID) bool {
	if site == nil {
		return a.needGlobalWrite(w, r)
	}
	return a.needWrite(w, r, site)
}

func (a *api) listVlans(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	siteID, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListVlans(r.Context(), store.ListVlansParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID,
		Q: ptrIf(strings.TrimSpace(r.URL.Query().Get("q"))), AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[vlanDTO]{Items: []vlanDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toVlanDTO(store.VlanViewRow{ID: m.ID, SiteID: m.SiteID, SiteCode: m.SiteCode, Vid: m.Vid, Name: m.Name,
			Description: m.Description, RowVersion: m.RowVersion, CreatedAt: m.CreatedAt, InterfaceCount: m.InterfaceCount}))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) loadVlan(w http.ResponseWriter, r *http.Request) (store.VlanViewRow, bool) {
	id, ok := parseID(w, r, "vlanID")
	if !ok {
		return store.VlanViewRow{}, false
	}
	all, sites := a.readScope(r)
	m, err := a.d.Auth.Queries().VlanView(r.Context(), store.VlanViewParams{ID: id, AllSites: all, SiteIds: sites})
	if err == pgx.ErrNoRows || (err == nil && !a.vlanReadable(r, m.SiteID)) {
		notFound(w, r)
		return m, false
	}
	if err != nil {
		a.internal(w, r, err)
		return m, false
	}
	return m, true
}

func (a *api) getVlan(w http.ResponseWriter, r *http.Request) {
	if m, ok := a.loadVlan(w, r); ok {
		writeJSON(w, http.StatusOK, toVlanDTO(m))
	}
}

type createVlanRequest struct {
	SiteID      *string `json:"site_id"`
	VID         int32   `json:"vid"`
	Name        string  `json:"name"`
	Description *string `json:"description"`
}

func validVlanName(name string) (string, *fieldError) {
	name = strings.TrimSpace(name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 64 {
		return "", &fieldError{"name", "Name must be 1 to 64 characters."}
	}
	return name, nil
}

func (a *api) createVlan(w http.ResponseWriter, r *http.Request) {
	var req createVlanRequest
	if !decode(w, r, &req) {
		return
	}
	siteID, ok := optionalUUID(w, r, "site_id", req.SiteID)
	if !ok {
		return
	}
	if req.VID < 1 || req.VID > 4094 {
		invalid(w, r, "vid", "VLAN ID must be between 1 and 4094.")
		return
	}
	name, fe := validVlanName(req.Name)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	desc, fe := validDescription(req.Description)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	if !a.needVlanWrite(w, r, siteID) {
		return
	}
	var out store.VlanViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		if siteID != nil {
			if _, err := q.GetSite(r.Context(), *siteID); err != nil {
				if err == pgx.ErrNoRows {
					return &fieldError{"site_id", "The site does not exist."}
				}
				return err
			}
		}
		v, err := q.CreateVlan(r.Context(), store.CreateVlanParams{SiteID: siteID, Vid: req.VID, Name: name, Description: desc})
		if err != nil {
			return err
		}
		all, sites := a.readScope(r)
		if out, err = q.VlanView(r.Context(), store.VlanViewParams{ID: v.ID, AllSites: all, SiteIds: sites}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "vlans.create", "vlan", v.ID, siteID, map[string]any{"vid": v.Vid, "name": v.Name})
	})
	a.finishIPAM(w, r, err, http.StatusCreated, func() any { return toVlanDTO(out) })
}

type updateVlanRequest struct {
	RowVersion  int32            `json:"row_version"`
	Name        *string          `json:"name"`
	Description optional[string] `json:"description"`
}

func (a *api) updateVlan(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadVlan(w, r)
	if !ok || !a.needVlanWrite(w, r, cur.SiteID) {
		return
	}
	var req updateVlanRequest
	if !decode(w, r, &req) {
		return
	}
	name := cur.Name
	if req.Name != nil {
		var fe *fieldError
		if name, fe = validVlanName(*req.Name); fe != nil {
			invalid(w, r, fe.field, fe.msg)
			return
		}
	}
	desc, fe := validDescription(req.Description.or(cur.Description))
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var out store.VlanViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.UpdateVlan(r.Context(), store.UpdateVlanParams{ID: cur.ID, Name: name, Description: desc, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		var err error
		all, sites := a.readScope(r)
		if out, err = q.VlanView(r.Context(), store.VlanViewParams{ID: cur.ID, AllSites: all, SiteIds: sites}); err != nil {
			return err
		}
		return a.recordAudit(r, q, "vlans.update", "vlan", cur.ID, cur.SiteID, map[string]any{"vid": cur.Vid, "name": name})
	})
	a.finishIPAM(w, r, err, http.StatusOK, func() any { return toVlanDTO(out) })
}

func (a *api) deleteVlan(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadVlan(w, r)
	if !ok || !a.needVlanWrite(w, r, cur.SiteID) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.LockVlan(r.Context(), cur.ID); err != nil {
			return err
		}
		n, err := q.CountVlanInterfaces(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		if n > 0 {
			return conflictErr("vlan_in_use", "Detach the VLAN from its interfaces first.", map[string]any{"interface_count": n})
		}
		if err := q.DeleteVlan(r.Context(), cur.ID); err != nil {
			if c, name := pgViolation(err); c == "23503" && name == "interface_vlans_vlan_id_fkey" {
				return conflictErr("vlan_in_use", "Detach the VLAN from its interfaces first.", nil)
			}
			return err
		}
		return a.recordAudit(r, q, "vlans.delete", "vlan", cur.ID, cur.SiteID, map[string]any{"vid": cur.Vid, "name": cur.Name})
	})
	a.finishIPAM(w, r, err, http.StatusNoContent, func() any { return nil })
}

// ---- Interface VLAN membership ---------------------------------------------

type membershipDTO struct {
	VlanID string `json:"vlan_id"`
	VID    int32  `json:"vid"`
	Name   string `json:"name"`
	Mode   string `json:"mode"`
}

type setMembershipRequest struct {
	Vlans []struct {
		VlanID string `json:"vlan_id"`
		Mode   string `json:"mode"`
	} `json:"vlans"`
}

const maxVlansPerInterface = 200

// setInterfaceVlans replaces the whole membership set of one interface.
func (a *api) setInterfaceVlans(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadInterface(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req setMembershipRequest
	if !decode(w, r, &req) {
		return
	}
	if len(req.Vlans) > maxVlansPerInterface {
		invalid(w, r, "vlans", "An interface can have at most 200 VLANs.")
		return
	}
	seen := map[uuid.UUID]bool{}
	untagged := 0
	type entry struct {
		id   uuid.UUID
		mode string
	}
	entries := make([]entry, 0, len(req.Vlans))
	for _, v := range req.Vlans {
		id, err := uuid.Parse(v.VlanID)
		if err != nil {
			invalid(w, r, "vlans", "Every VLAN must be a UUID.")
			return
		}
		if v.Mode != "tagged" && v.Mode != "untagged" {
			invalid(w, r, "vlans", "Mode must be tagged or untagged.")
			return
		}
		if seen[id] {
			invalid(w, r, "vlans", "A VLAN can be listed only once.")
			return
		}
		seen[id] = true
		if v.Mode == "untagged" {
			untagged++
		}
		entries = append(entries, entry{id, v.Mode})
	}
	if untagged > 1 {
		invalid(w, r, "vlans", "An interface can have at most one untagged VLAN.")
		return
	}
	var out []membershipDTO
	err := a.inTx(r, func(q *store.Queries) error {
		locked, err := q.LockInterface(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		dev, err := q.GetDeviceShared(r.Context(), locked.DeviceID)
		if err != nil {
			return err
		}
		if dev.ArchivedAt != nil {
			return conflictErr("device_archived", "An archived device cannot be changed.", nil)
		}
		for _, e := range entries {
			v, err := q.GetVlan(r.Context(), e.id)
			if err == pgx.ErrNoRows || (err == nil && !a.vlanReadable(r, v.SiteID)) {
				return invalidErr("vlan_not_found", "A VLAN in the list does not exist.", map[string]any{"field": "vlans", "vlan_id": e.id.String()})
			}
			if err != nil {
				return err
			}
		}
		if err := q.DeleteInterfaceVlans(r.Context(), locked.ID); err != nil {
			return err
		}
		for _, e := range entries {
			if err := q.AddInterfaceVlan(r.Context(), store.AddInterfaceVlanParams{InterfaceID: locked.ID, VlanID: e.id, Mode: e.mode}); err != nil {
				return err
			}
		}
		rows, err := q.ListVlansOfInterface(r.Context(), locked.ID)
		if err != nil {
			return err
		}
		out = make([]membershipDTO, 0, len(rows))
		for _, m := range rows {
			out = append(out, membershipDTO{VlanID: m.VlanID.String(), VID: m.Vid, Name: m.Name, Mode: m.Mode})
		}
		return a.recordAudit(r, q, "interfaces.set_vlans", "interface", locked.ID, &locked.SiteID, map[string]any{"name": locked.Name, "vlans": len(entries)})
	})
	if c, name := pgViolation(err); c == "23503" && name == "interface_vlans_vlan_id_fkey" {
		// The VLAN was deleted between the check and the insert.
		err = invalidErr("vlan_not_found", "A VLAN in the list no longer exists.", map[string]any{"field": "vlans"})
	}
	a.finishIPAM(w, r, err, http.StatusOK, func() any { return map[string]any{"vlans": out} })
}
