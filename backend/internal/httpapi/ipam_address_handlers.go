package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/ipam"
	"invenio/backend/internal/store"
)

type addressDTO struct {
	ID            string    `json:"id"`
	VrfID         string    `json:"vrf_id"`
	VrfName       string    `json:"vrf_name"`
	PrefixID      string    `json:"prefix_id"`
	Prefix        string    `json:"prefix"`
	Address       string    `json:"address"`
	Family        int32     `json:"family"`
	Status        string    `json:"status"`
	Description   *string   `json:"description"`
	SiteID        *string   `json:"site_id"`
	SiteCode      *string   `json:"site_code"`
	InterfaceID   *string   `json:"interface_id"`
	InterfaceName *string   `json:"interface_name"`
	DeviceID      *string   `json:"device_id"`
	DeviceName    *string   `json:"device_name"`
	RowVersion    int32     `json:"row_version"`
	CreatedAt     time.Time `json:"created_at"`
}

func toAddressDTO(m store.AddressViewRow) addressDTO {
	return addressDTO{ID: m.ID.String(), VrfID: m.VrfID.String(), VrfName: m.VrfName, PrefixID: m.PrefixID.String(), Prefix: m.Prefix.String(),
		Address: m.Address, Family: m.Family, Status: m.Status, Description: m.Description, SiteID: idStr(m.SiteID), SiteCode: m.SiteCode,
		InterfaceID: idStr(m.InterfaceID), InterfaceName: m.InterfaceName, DeviceID: idStr(m.DeviceID), DeviceName: m.DeviceName,
		RowVersion: m.RowVersion, CreatedAt: m.CreatedAt}
}

func (a *api) listAddresses(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	sc := p.ScopeFor(auth.PermInventoryRead)
	if sc.Empty() {
		a.deny(w, r, auth.PermInventoryRead, nil)
		return
	}
	ids := map[string]*uuid.UUID{}
	for _, name := range []string{"vrf_id", "prefix_id", "site_id", "interface_id", "device_id"} {
		id, ok := a.siteFilter(w, r, name)
		if !ok {
			return
		}
		ids[name] = id
	}
	status := r.URL.Query().Get("status")
	if status != "" && !validStatus(status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	var unassigned *bool
	if r.URL.Query().Get("unassigned") == "true" {
		t := true
		unassigned = &t
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	if key != "" {
		if _, err := ipam.ParseAddress(key); err != nil {
			invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
			return
		}
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListAddresses(r.Context(), store.ListAddressesParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites),
		VrfID: ids["vrf_id"], PrefixID: ids["prefix_id"], SiteID: ids["site_id"], InterfaceID: ids["interface_id"], DeviceID: ids["device_id"],
		Status: ptrIf(status), Unassigned: unassigned, Q: ptrIf(strings.TrimSpace(r.URL.Query().Get("q"))), AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[addressDTO]{Items: []addressDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toAddressDTO(store.AddressViewRow{ID: m.ID, VrfID: m.VrfID, VrfName: m.VrfName, PrefixID: m.PrefixID, Prefix: m.Prefix,
			Address: m.Address, Family: m.Family, Status: m.Status, Description: m.Description, SiteID: m.SiteID, SiteCode: m.SiteCode,
			RowVersion: m.RowVersion, CreatedAt: m.CreatedAt, InterfaceID: m.InterfaceID, InterfaceName: m.InterfaceName, DeviceID: m.DeviceID, DeviceName: m.DeviceName}))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) loadAddress(w http.ResponseWriter, r *http.Request) (store.AddressViewRow, bool) {
	id, ok := parseID(w, r, "addressID")
	if !ok {
		return store.AddressViewRow{}, false
	}
	m, err := a.d.Auth.Queries().AddressView(r.Context(), id)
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

func (a *api) getAddress(w http.ResponseWriter, r *http.Request) {
	if m, ok := a.loadAddress(w, r); ok {
		writeJSON(w, http.StatusOK, toAddressDTO(m))
	}
}

// bindTarget loads and checks the interface an address is bound to. It runs
// inside the transaction with the interface row locked, so it cannot be deleted
// or moved while the address is written.
func (a *api) bindTarget(r *http.Request, q *store.Queries, id uuid.UUID) (store.Interface, error) {
	// An interface the caller cannot read answers exactly like a missing one, and is never locked.
	probe, err := q.GetInterface(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.readable(r, &probe.SiteID)) {
		return probe, &fieldError{"interface_id", "The interface does not exist."}
	}
	if err != nil {
		return probe, err
	}
	i, err := q.LockInterface(r.Context(), id)
	if err == pgx.ErrNoRows {
		return i, &fieldError{"interface_id", "The interface does not exist."}
	}
	if err != nil {
		return i, err
	}
	// FOR SHARE conflicts with the archive's FOR UPDATE, so a device cannot be archived under us.
	dev, err := q.GetDeviceShared(r.Context(), i.DeviceID)
	if err != nil {
		return i, err
	}
	if dev.ArchivedAt != nil {
		return i, conflictErr("device_archived", "An archived device cannot get addresses.", nil)
	}
	return i, nil
}

// deviceTarget loads a device an address is bound to directly (ADR-0014). A
// device the caller cannot read answers like a missing one and is not locked.
func (a *api) deviceTarget(r *http.Request, q *store.Queries, id uuid.UUID) (store.Device, error) {
	probe, err := q.GetDevice(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.readable(r, &probe.SiteID)) {
		return probe, &fieldError{"device_id", "The device does not exist."}
	}
	if err != nil {
		return probe, err
	}
	// FOR SHARE conflicts with the archive's FOR UPDATE, so a device cannot be archived under us.
	dev, err := q.GetDeviceShared(r.Context(), id)
	if err != nil {
		return dev, err
	}
	if dev.ArchivedAt != nil {
		return dev, conflictErr("device_archived", "An archived device cannot get addresses.", nil)
	}
	return dev, nil
}

// addressSite decides the site an address carries: the device's (or
// interface's) site when bound, else the prefix's (ADR-0006 item 5). A prefix
// with a site refuses a device of another site, and an interface must belong
// to the device.
func addressSite(prefixSite *uuid.UUID, iface *store.Interface, dev *store.Device) (*uuid.UUID, error) {
	var bound *uuid.UUID
	switch {
	case dev != nil:
		if iface != nil && iface.DeviceID != dev.ID {
			return nil, conflictErr("address_device_mismatch", "The interface belongs to another device.", nil)
		}
		bound = &dev.SiteID
	case iface != nil:
		bound = &iface.SiteID
	default:
		return prefixSite, nil
	}
	if prefixSite != nil && *prefixSite != *bound {
		return nil, conflictErr("address_site_mismatch", "The prefix and the device belong to different sites.", nil)
	}
	s := *bound
	return &s, nil
}

type createAddressRequest struct {
	VrfID       *string `json:"vrf_id"`
	Address     string  `json:"address"`
	Status      string  `json:"status"`
	InterfaceID *string `json:"interface_id"`
	DeviceID    *string `json:"device_id"`
	Description *string `json:"description"`
}

var addressErrText = map[error]string{
	ipam.ErrNotAddress: "Enter one IP address without a prefix length, for example 192.0.2.10.",
	ipam.ErrMappedIPv4: "IPv4-mapped IPv6 addresses are not accepted. Use the IPv4 form.",
	ipam.ErrZone:       "Zoned addresses are not accepted.",
}

func optionalUUID(w http.ResponseWriter, r *http.Request, field string, raw *string) (*uuid.UUID, bool) {
	if raw == nil || *raw == "" {
		return nil, true
	}
	id, err := uuid.Parse(*raw)
	if err != nil {
		invalid(w, r, field, "Must be a UUID.")
		return nil, false
	}
	return &id, true
}

func (a *api) createAddress(w http.ResponseWriter, r *http.Request) {
	if !a.needAnyWrite(w, r) {
		return
	}
	var req createAddressRequest
	if !decode(w, r, &req) {
		return
	}
	addr, err := ipam.ParseAddress(req.Address)
	if err != nil {
		invalid(w, r, "address", addressErrText[err])
		return
	}
	if req.Status == "" {
		req.Status = "active"
	}
	if !validStatus(req.Status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	desc, fe := validDescription(req.Description)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	ifaceID, ok := optionalUUID(w, r, "interface_id", req.InterfaceID)
	if !ok {
		return
	}
	deviceID, ok := optionalUUID(w, r, "device_id", req.DeviceID)
	if !ok {
		return
	}
	vrfID, ok := optionalUUID(w, r, "vrf_id", req.VrfID)
	if !ok {
		return
	}
	if vrfID == nil {
		def, err := a.d.Auth.Queries().GetDefaultVrf(r.Context())
		if err != nil {
			a.internal(w, r, err)
			return
		}
		vrfID = &def.ID
	}
	var out store.AddressViewRow
	var deniedSite *uuid.UUID
	denied := false
	err = a.inTx(r, func(q *store.Queries) error {
		// Shared VRF lock: prefix creation (exclusive) cannot re-parent while we pick the prefix.
		if _, err := q.LockVrfShared(r.Context(), *vrfID); err != nil {
			if err == pgx.ErrNoRows {
				return &fieldError{"vrf_id", "The VRF does not exist."}
			}
			return err
		}
		pfx, err := q.FindPrefixForAddress(r.Context(), store.FindPrefixForAddressParams{VrfID: *vrfID, Address: addr})
		if err == nil && !a.readable(r, pfx.SiteID) {
			// A covering prefix the caller cannot see answers like no prefix at all.
			err = pgx.ErrNoRows
		}
		if err == pgx.ErrNoRows {
			return invalidErr("address_no_prefix", "No prefix in this VRF contains the address. Create the prefix first.", map[string]any{"field": "address"})
		}
		if err != nil {
			return err
		}
		if !ipam.Assignable(pfx.Network, addr) {
			return invalidErr("address_unusable", "This is the network, broadcast or anycast address of its prefix and cannot be assigned.", map[string]any{"field": "address"})
		}
		var iface *store.Interface
		if ifaceID != nil {
			i, err := a.bindTarget(r, q, *ifaceID)
			if err != nil {
				return err
			}
			iface = &i
		}
		var dev *store.Device
		if deviceID != nil {
			d, err := a.deviceTarget(r, q, *deviceID)
			if err != nil {
				return err
			}
			dev = &d
		}
		site, err := addressSite(pfx.SiteID, iface, dev)
		if err != nil {
			return err
		}
		if !a.writable(r, site) {
			denied, deniedSite = true, site
			return pgx.ErrTxClosed // rolled back; answered below
		}
		row, err := q.CreateAddress(r.Context(), store.CreateAddressParams{VrfID: *vrfID, PrefixID: pfx.ID, Address: addr, Status: req.Status,
			InterfaceID: ifaceID, SiteID: site, Description: desc, DeviceID: deviceID})
		if err != nil {
			return err
		}
		if out, err = q.AddressView(r.Context(), row.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "addresses.create", "ip_address", row.ID, site, map[string]any{"address": out.Address, "prefix": out.Prefix.String(), "interface_id": idStr(ifaceID), "device_id": idStr(out.DeviceID)})
	})
	if denied {
		a.needWrite(w, r, deniedSite)
		return
	}
	a.finishIPAM(w, r, err, http.StatusCreated, func() any { return toAddressDTO(out) })
}

type updateAddressRequest struct {
	RowVersion  int32            `json:"row_version"`
	Status      *string          `json:"status"`
	Description optional[string] `json:"description"`
	InterfaceID optional[string] `json:"interface_id"`
	DeviceID    optional[string] `json:"device_id"`
}

func (a *api) updateAddress(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadAddress(w, r)
	if !ok || !a.needWrite(w, r, cur.SiteID) {
		return
	}
	var req updateAddressRequest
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
	desc, fe := validDescription(req.Description.or(cur.Description))
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	newIface := cur.InterfaceID
	if req.InterfaceID.Set {
		newIface = nil
		if req.InterfaceID.Value != nil && *req.InterfaceID.Value != "" {
			id, err := uuid.Parse(*req.InterfaceID.Value)
			if err != nil {
				invalid(w, r, "interface_id", "Must be a UUID.")
				return
			}
			newIface = &id
		}
	}
	// ADR-0014: device_id rebinds the address. Without it, the device follows
	// the interface, and releasing the interface releases the device (the
	// behaviour before devices could be named directly).
	newDevice := cur.DeviceID
	if req.DeviceID.Set {
		newDevice = nil
		if req.DeviceID.Value != nil && *req.DeviceID.Value != "" {
			id, err := uuid.Parse(*req.DeviceID.Value)
			if err != nil {
				invalid(w, r, "device_id", "Must be a UUID.")
				return
			}
			newDevice = &id
		}
		if !req.InterfaceID.Set && (newDevice == nil || cur.DeviceID == nil || *newDevice != *cur.DeviceID) {
			newIface = nil // the old interface belongs to the old device
		}
	} else if req.InterfaceID.Set {
		// The device follows the interface: its device when set, none when released.
		newDevice = nil
	}
	var out store.AddressViewRow
	var deniedSite *uuid.UUID
	denied := false
	err := a.inTx(r, func(q *store.Queries) error {
		locked, err := q.LockAddress(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		pfx, err := q.GetPrefix(r.Context(), locked.PrefixID)
		if err != nil {
			return err
		}
		var iface *store.Interface
		if newIface != nil {
			// Only lock and re-check the interface when the binding changes.
			if locked.InterfaceID == nil || *locked.InterfaceID != *newIface {
				i, err := a.bindTarget(r, q, *newIface)
				if err != nil {
					return err
				}
				iface = &i
			} else {
				i, err := q.GetInterface(r.Context(), *newIface)
				if err != nil {
					return err
				}
				iface = &i
			}
		}
		var dev *store.Device
		if newDevice != nil {
			if cur.DeviceID == nil || *cur.DeviceID != *newDevice {
				d, err := a.deviceTarget(r, q, *newDevice)
				if err != nil {
					return err
				}
				dev = &d
			} else {
				d, err := q.GetDevice(r.Context(), *newDevice)
				if err != nil {
					return err
				}
				dev = &d
			}
		} else if iface != nil {
			d, err := q.GetDevice(r.Context(), iface.DeviceID)
			if err != nil {
				return err
			}
			dev = &d
		}
		site, err := addressSite(pfx.SiteID, iface, dev)
		if err != nil {
			return err
		}
		if site == nil && cur.SiteID != nil && !a.writable(r, nil) {
			return conflictErr("address_would_become_global", "Releasing this binding would make the address global, which needs a global grant.", nil)
		}
		if !a.writable(r, site) {
			denied, deniedSite = true, site
			return pgx.ErrTxClosed
		}
		var boundDevice *uuid.UUID
		if dev != nil {
			boundDevice = &dev.ID
		}
		if _, err := q.UpdateAddress(r.Context(), store.UpdateAddressParams{ID: cur.ID, Status: status, Description: desc, InterfaceID: newIface,
			SiteID: site, RowVersion: req.RowVersion, DeviceID: boundDevice}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		if out, err = q.AddressView(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "addresses.update", "ip_address", cur.ID, site, map[string]any{"address": out.Address, "status": status, "interface_id": idStr(newIface), "device_id": idStr(boundDevice)})
	})
	if denied {
		a.needWrite(w, r, deniedSite)
		return
	}
	a.finishIPAM(w, r, err, http.StatusOK, func() any { return toAddressDTO(out) })
}

func (a *api) deleteAddress(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadAddress(w, r)
	if !ok || !a.needWrite(w, r, cur.SiteID) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.LockAddress(r.Context(), cur.ID); err != nil {
			return err
		}
		if err := q.DeleteAddress(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "addresses.delete", "ip_address", cur.ID, cur.SiteID, map[string]any{"address": cur.Address, "prefix": cur.Prefix.String()})
	})
	a.finishIPAM(w, r, err, http.StatusNoContent, func() any { return nil })
}

// ---- Allocation ------------------------------------------------------------

type allocateRequest struct {
	Status      string  `json:"status"`
	Description *string `json:"description"`
	InterfaceID *string `json:"interface_id"`
}

const maxAllocationAttempts = 5

func (a *api) allocateAddress(w http.ResponseWriter, r *http.Request) {
	pv, ok := a.loadPrefix(w, r)
	if !ok || !a.needWrite(w, r, pv.SiteID) {
		return
	}
	var req allocateRequest
	if !decode(w, r, &req) {
		return
	}
	if req.Status == "" {
		req.Status = "active"
	}
	if !validStatus(req.Status) {
		invalid(w, r, "status", "Status must be active, reserved or deprecated.")
		return
	}
	desc, fe := validDescription(req.Description)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	ifaceID, ok := optionalUUID(w, r, "interface_id", req.InterfaceID)
	if !ok {
		return
	}
	var out store.AddressViewRow
	var deniedSite *uuid.UUID
	denied := false
	err := a.inTxRaw(r, func(tx pgx.Tx) error {
		q := store.New(tx)
		ctx := r.Context()
		// Lock order everywhere: VRF row, then the prefix row.
		if _, err := q.LockVrfShared(ctx, pv.VrfID); err != nil {
			return err
		}
		pfx, err := q.LockPrefix(ctx, pv.ID)
		if err != nil {
			return err
		}
		if pfx.Status != "active" {
			return conflictErr("prefix_not_active", "Only an active prefix can allocate addresses.", map[string]any{"status": pfx.Status})
		}
		children, err := q.CountPrefixChildren(ctx, &pfx.ID)
		if err != nil {
			return err
		}
		if children > 0 {
			return conflictErr("prefix_not_leaf", "Allocate from one of the child prefixes; a parent prefix is represented by its children.", map[string]any{"child_count": children})
		}
		var iface *store.Interface
		if ifaceID != nil {
			i, err := a.bindTarget(r, q, *ifaceID)
			if err != nil {
				return err
			}
			iface = &i
		}
		site, err := addressSite(pfx.SiteID, iface, nil)
		if err != nil {
			return err
		}
		if !a.writable(r, site) {
			denied, deniedSite = true, site
			return pgx.ErrTxClosed
		}
		first, last := ipam.UsableRange(pfx.Network)
		for attempt := 0; attempt < maxAllocationAttempts; attempt++ {
			cand, err := q.NextFreeAddress(ctx, store.NextFreeAddressParams{FirstAddr: first, VrfID: pfx.VrfID, LastAddr: last})
			if err == pgx.ErrNoRows {
				return conflictErr("prefix_full", "The prefix has no free address.", nil)
			}
			if err != nil {
				return err
			}
			var created store.IpAddress
			err = withSavepoint(ctx, tx, func(sq *store.Queries) error {
				var e error
				created, e = sq.CreateAddress(ctx, store.CreateAddressParams{VrfID: pfx.VrfID, PrefixID: pfx.ID, Address: cand, Status: req.Status,
					InterfaceID: ifaceID, SiteID: site, Description: desc})
				return e
			})
			if state, name := pgViolation(err); state == "23505" && name == "ip_addresses_vrf_address_unique" {
				continue // a manual create took the candidate; look again
			}
			if err != nil {
				return err
			}
			if out, err = q.AddressView(ctx, created.ID); err != nil {
				return err
			}
			return a.recordAudit(r, q, "addresses.allocate", "ip_address", created.ID, site, map[string]any{"address": out.Address, "prefix": out.Prefix.String(), "interface_id": idStr(ifaceID)})
		}
		return conflictErr("allocation_contended", "Other changes took the free addresses while allocating. Try again.", nil)
	})
	if denied {
		a.needWrite(w, r, deniedSite)
		return
	}
	a.finishIPAM(w, r, err, http.StatusCreated, func() any { return toAddressDTO(out) })
}
