package httpapi

import (
	"context"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

const maxInterfacesPerDevice = 512

type cablePeerDTO struct {
	InterfaceID   string `json:"interface_id"`
	InterfaceName string `json:"interface_name"`
	DeviceID      string `json:"device_id"`
	DeviceName    string `json:"device_name"`
}

type interfaceCableDTO struct {
	ID     string        `json:"id"`
	Label  *string       `json:"label"`
	Status string        `json:"status"`
	Peer   *cablePeerDTO `json:"peer"`
}

type interfaceDTO struct {
	ID          string             `json:"id"`
	DeviceID    string             `json:"device_id"`
	Name        string             `json:"name"`
	Kind        string             `json:"kind"`
	Enabled     bool               `json:"enabled"`
	MacAddress  *string            `json:"mac_address"`
	SpeedMbps   *int32             `json:"speed_mbps"`
	Description *string            `json:"description"`
	RowVersion  int32              `json:"row_version"`
	Cable       *interfaceCableDTO `json:"cable"`
	Addresses   []ifaceAddressDTO  `json:"addresses"`
	Vlans       []membershipDTO    `json:"vlans"`
}

type ifaceAddressDTO struct {
	ID      string `json:"id"`
	Address string `json:"address"`
	Prefix  string `json:"prefix"`
	Status  string `json:"status"`
	VrfName string `json:"vrf_name"`
}

// decorated builds the DTO of one interface with its addresses and VLANs.
func decorated(ctx context.Context, q *store.Queries, m store.GetInterfaceViewRow) (interfaceDTO, error) {
	d := []interfaceDTO{toInterfaceDTO(m)}
	if err := decorate(ctx, q, m.DeviceID, d); err != nil {
		return interfaceDTO{}, err
	}
	return d[0], nil
}

// decorate attaches bound addresses and VLAN membership to interfaces of one device.
func decorate(ctx context.Context, q *store.Queries, deviceID uuid.UUID, dtos []interfaceDTO) error {
	addrs, err := q.ListInterfaceAddresses(ctx, deviceID)
	if err != nil {
		return err
	}
	vlans, err := q.ListInterfaceVlans(ctx, deviceID)
	if err != nil {
		return err
	}
	byIface := map[string]int{}
	for i := range dtos {
		dtos[i].Addresses, dtos[i].Vlans = []ifaceAddressDTO{}, []membershipDTO{}
		byIface[dtos[i].ID] = i
	}
	for _, a := range addrs {
		if a.InterfaceID == nil {
			continue
		}
		if i, ok := byIface[a.InterfaceID.String()]; ok {
			dtos[i].Addresses = append(dtos[i].Addresses, ifaceAddressDTO{ID: a.ID.String(), Address: a.Address, Prefix: a.Prefix.String(), Status: a.Status, VrfName: a.VrfName})
		}
	}
	for _, v := range vlans {
		if i, ok := byIface[v.InterfaceID.String()]; ok {
			dtos[i].Vlans = append(dtos[i].Vlans, membershipDTO{VlanID: v.VlanID.String(), VID: v.Vid, Name: v.Name, Mode: v.Mode})
		}
	}
	return nil
}

func toInterfaceDTO(m store.GetInterfaceViewRow) interfaceDTO {
	d := interfaceDTO{ID: m.ID.String(), DeviceID: m.DeviceID.String(), Name: m.Name, Kind: m.Kind, Enabled: m.Enabled,
		MacAddress: m.MacAddress, SpeedMbps: m.SpeedMbps, Description: m.Description, RowVersion: m.RowVersion}
	if m.CableID != nil {
		c := &interfaceCableDTO{ID: m.CableID.String(), Label: m.CableLabel, Status: deref(m.CableStatus)}
		if m.PeerInterfaceID != nil && m.PeerDeviceID != nil {
			c.Peer = &cablePeerDTO{InterfaceID: m.PeerInterfaceID.String(), InterfaceName: deref(m.PeerInterfaceName),
				DeviceID: m.PeerDeviceID.String(), DeviceName: deref(m.PeerDeviceName)}
		}
		d.Cable = c
	}
	return d
}

// naturalLess orders "eth2" before "eth10".
func naturalLess(a, b string) bool {
	a, b = strings.ToLower(a), strings.ToLower(b)
	for a != "" && b != "" {
		ad, bd := unicode.IsDigit(rune(a[0])), unicode.IsDigit(rune(b[0]))
		if ad && bd {
			ai, bi := digitRun(a), digitRun(b)
			at, bt := strings.TrimLeft(a[:ai], "0"), strings.TrimLeft(b[:bi], "0")
			if len(at) != len(bt) {
				return len(at) < len(bt)
			}
			if at != bt {
				return at < bt
			}
			a, b = a[ai:], b[bi:]
			continue
		}
		if a[0] != b[0] {
			return a[0] < b[0]
		}
		a, b = a[1:], b[1:]
	}
	return len(a) < len(b)
}

func digitRun(s string) int {
	i := 0
	for i < len(s) && unicode.IsDigit(rune(s[i])) {
		i++
	}
	return i
}

func (a *api) listDeviceInterfaces(w http.ResponseWriter, r *http.Request) {
	d, ok := a.loadDevice(w, r)
	if !ok {
		return
	}
	rows, err := a.d.Auth.Queries().ListDeviceInterfaces(r.Context(), d.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := make([]interfaceDTO, 0, len(rows))
	for _, m := range rows {
		out = append(out, toInterfaceDTO(store.GetInterfaceViewRow(m)))
	}
	sort.SliceStable(out, func(i, j int) bool { return naturalLess(out[i].Name, out[j].Name) })
	if err := decorate(r.Context(), a.d.Auth.Queries(), d.ID, out); err != nil {
		a.internal(w, r, err)
		return
	}
	// Bounded by maxInterfacesPerDevice, so one page always holds everything.
	writeJSON(w, http.StatusOK, page[interfaceDTO]{Items: out})
}

type interfaceFields struct {
	Name        string
	Kind        string
	Enabled     bool
	MacAddress  *string
	SpeedMbps   *int32
	Description *string
}

func normalizeInterface(f *interfaceFields) *fieldError {
	f.Name = strings.TrimSpace(f.Name)
	f.Description = trimmedOrNil(f.Description)
	switch {
	case utf8.RuneCountInString(f.Name) < 1 || utf8.RuneCountInString(f.Name) > 64:
		return &fieldError{"name", "Name must be 1 to 64 characters."}
	case !ifaceKinds[f.Kind]:
		return &fieldError{"kind", "Unknown interface kind."}
	case f.SpeedMbps != nil && *f.SpeedMbps < 1:
		return &fieldError{"speed_mbps", "Speed must be a positive number of Mbps."}
	case f.Description != nil && utf8.RuneCountInString(*f.Description) > 200:
		return &fieldError{"description", "Description must be at most 200 characters."}
	}
	if f.MacAddress != nil {
		raw := strings.TrimSpace(*f.MacAddress)
		if raw == "" {
			f.MacAddress = nil
		} else {
			hw, err := net.ParseMAC(raw)
			if err != nil || len(hw) != 6 {
				return &fieldError{"mac_address", "MAC address must have 6 bytes, for example 3c:ec:ef:00:11:22."}
			}
			canon := strings.ToLower(hw.String())
			f.MacAddress = &canon
		}
	}
	return nil
}

type createInterfaceRequest struct {
	Name        string  `json:"name"`
	Kind        string  `json:"kind"`
	Enabled     *bool   `json:"enabled"`
	MacAddress  *string `json:"mac_address"`
	SpeedMbps   *int32  `json:"speed_mbps"`
	Description *string `json:"description"`
}

func (a *api) createInterface(w http.ResponseWriter, r *http.Request) {
	d, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, d.SiteID) {
		return
	}
	var req createInterfaceRequest
	if !decode(w, r, &req) {
		return
	}
	if d.ArchivedAt != nil {
		WriteError(w, r, http.StatusConflict, "device_archived", "An archived device cannot be changed.", nil)
		return
	}
	f := interfaceFields{Name: req.Name, Kind: req.Kind, Enabled: req.Enabled == nil || *req.Enabled, MacAddress: req.MacAddress,
		SpeedMbps: req.SpeedMbps, Description: req.Description}
	if fe := normalizeInterface(&f); fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var out store.GetInterfaceViewRow
	var dto interfaceDTO
	err := a.inTx(r, func(q *store.Queries) error {
		n, err := q.CountDeviceInterfaces(r.Context(), d.ID)
		if err != nil {
			return err
		}
		if n >= maxInterfacesPerDevice {
			return &fieldError{"name", "A device can have at most 512 interfaces."}
		}
		i, err := q.CreateInterface(r.Context(), store.CreateInterfaceParams{DeviceID: d.ID, SiteID: d.SiteID, Name: f.Name, Kind: f.Kind,
			Enabled: f.Enabled, MacAddress: f.MacAddress, SpeedMbps: f.SpeedMbps, Description: f.Description})
		if err != nil {
			return err
		}
		if out, err = q.GetInterfaceView(r.Context(), i.ID); err != nil {
			return err
		}
		if dto, err = decorated(r.Context(), q, out); err != nil {
			return err
		}
		return a.recordAudit(r, q, "interfaces.create", "interface", i.ID, &d.SiteID, map[string]any{"device": d.Name, "name": i.Name})
	})
	if conflictOn(w, r, err, "interfaces_name_unique", "interface_name_taken", "This device already has an interface with this name.", nil) {
		return
	}
	a.finish(w, r, err, http.StatusCreated, func() any { return dto })
}

func (a *api) applyInterfaceTemplates(w http.ResponseWriter, r *http.Request) {
	d, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, d.SiteID) {
		return
	}
	if d.ArchivedAt != nil {
		WriteError(w, r, http.StatusConflict, "device_archived", "An archived device cannot be changed.", nil)
		return
	}
	var created int
	err := a.inTx(r, func(q *store.Queries) error {
		n, err := q.CountDeviceInterfaces(r.Context(), d.ID)
		if err != nil {
			return err
		}
		tpl, err := q.ListInterfaceTemplates(r.Context(), d.TypeID)
		if err != nil {
			return err
		}
		if int(n)+len(tpl) > maxInterfacesPerDevice {
			return &fieldError{"name", "A device can have at most 512 interfaces."}
		}
		ids, err := q.InstantiateInterfaceTemplates(r.Context(), store.InstantiateInterfaceTemplatesParams{DeviceID: d.ID, SiteID: d.SiteID, TypeID: d.TypeID})
		if err != nil {
			return err
		}
		created = len(ids)
		return a.recordAudit(r, q, "interfaces.apply_template", "device", d.ID, &d.SiteID, map[string]any{"created": created})
	})
	a.finish(w, r, err, http.StatusOK, func() any { return map[string]int{"created": created} })
}

// loadInterface returns the interface when the caller may read its site.
func (a *api) loadInterface(w http.ResponseWriter, r *http.Request) (store.Interface, bool) {
	id, ok := parseID(w, r, "interfaceID")
	if !ok {
		return store.Interface{}, false
	}
	i, err := a.d.Auth.Queries().GetInterface(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, i.SiteID)) {
		notFound(w, r)
		return i, false
	}
	if err != nil {
		a.internal(w, r, err)
		return i, false
	}
	return i, true
}

type updateInterfaceRequest struct {
	RowVersion  int32            `json:"row_version"`
	Name        *string          `json:"name"`
	Kind        *string          `json:"kind"`
	Enabled     *bool            `json:"enabled"`
	MacAddress  optional[string] `json:"mac_address"`
	SpeedMbps   optional[int32]  `json:"speed_mbps"`
	Description optional[string] `json:"description"`
}

func (a *api) updateInterface(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadInterface(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req updateInterfaceRequest
	if !decode(w, r, &req) {
		return
	}
	f := interfaceFields{Name: cur.Name, Kind: cur.Kind, Enabled: cur.Enabled, MacAddress: req.MacAddress.or(cur.MacAddress),
		SpeedMbps: req.SpeedMbps.or(cur.SpeedMbps), Description: req.Description.or(cur.Description)}
	if req.Name != nil {
		f.Name = *req.Name
	}
	if req.Kind != nil {
		f.Kind = *req.Kind
	}
	if req.Enabled != nil {
		f.Enabled = *req.Enabled
	}
	if fe := normalizeInterface(&f); fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	var out store.GetInterfaceViewRow
	var dto interfaceDTO
	err := a.inTx(r, func(q *store.Queries) error {
		dev, err := q.GetDevice(r.Context(), cur.DeviceID)
		if err != nil {
			return err
		}
		if dev.ArchivedAt != nil {
			return errArchivedDevice
		}
		if _, err := q.UpdateInterface(r.Context(), store.UpdateInterfaceParams{ID: cur.ID, Name: f.Name, Kind: f.Kind, Enabled: f.Enabled,
			MacAddress: f.MacAddress, SpeedMbps: f.SpeedMbps, Description: f.Description, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		if out, err = q.GetInterfaceView(r.Context(), cur.ID); err != nil {
			return err
		}
		if dto, err = decorated(r.Context(), q, out); err != nil {
			return err
		}
		return a.recordAudit(r, q, "interfaces.update", "interface", cur.ID, &cur.SiteID, map[string]any{"name": f.Name, "enabled": f.Enabled})
	})
	if err == errArchivedDevice {
		WriteError(w, r, http.StatusConflict, "device_archived", "An archived device cannot be changed.", nil)
		return
	}
	if conflictOn(w, r, err, "interfaces_name_unique", "interface_name_taken", "This device already has an interface with this name.", nil) {
		return
	}
	a.finish(w, r, err, http.StatusOK, func() any { return dto })
}

type archivedDeviceError struct{}

func (archivedDeviceError) Error() string { return "device archived" }

var errArchivedDevice error = archivedDeviceError{}

func (a *api) deleteInterface(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadInterface(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		locked, err := q.LockInterface(r.Context(), cur.ID)
		if err != nil {
			return err
		}
		view, err := q.GetInterfaceView(r.Context(), locked.ID)
		if err != nil {
			return err
		}
		if view.CableID != nil {
			return errInterfaceConnected
		}
		addrs, err := q.CountInterfaceAddresses(r.Context(), &locked.ID)
		if err != nil {
			return err
		}
		if addrs > 0 {
			return conflictErr("interface_has_addresses", "Release the IP addresses of this interface before deleting it.", map[string]any{"address_count": addrs})
		}
		if err := q.DeleteInterface(r.Context(), locked.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "interfaces.delete", "interface", locked.ID, &cur.SiteID, map[string]any{"name": locked.Name})
	})
	if err == errInterfaceConnected {
		WriteError(w, r, http.StatusConflict, "interface_connected", "Disconnect the cable before deleting this interface.", nil)
		return
	}
	if c, name := pgViolation(err); c == "23503" && name == "ip_addresses_interface_fk" {
		WriteError(w, r, http.StatusConflict, "interface_has_addresses", "Release the IP addresses of this interface before deleting it.", nil)
		return
	} else if c == "23503" {
		WriteError(w, r, http.StatusConflict, "interface_connected", "Disconnect the cable before deleting this interface.", nil)
		return
	}
	a.finishIPAM(w, r, err, http.StatusNoContent, func() any { return nil })
}

type interfaceConnectedError struct{}

func (interfaceConnectedError) Error() string { return "interface connected" }

var errInterfaceConnected error = interfaceConnectedError{}

// ---- Cables ----------------------------------------------------------------

type cableEndDTO struct {
	InterfaceID   string `json:"interface_id"`
	InterfaceName string `json:"interface_name"`
	DeviceID      string `json:"device_id"`
	DeviceName    string `json:"device_name"`
}

type cableDTO struct {
	ID         string      `json:"id"`
	SiteID     string      `json:"site_id"`
	Label      *string     `json:"label"`
	Status     string      `json:"status"`
	RowVersion int32       `json:"row_version"`
	A          cableEndDTO `json:"a"`
	B          cableEndDTO `json:"b"`
	CreatedAt  time.Time   `json:"created_at"`
}

func toCableDTO(m store.CableViewRow) cableDTO {
	return cableDTO{ID: m.ID.String(), SiteID: m.SiteID.String(), Label: m.Label, Status: m.Status, RowVersion: m.RowVersion, CreatedAt: m.CreatedAt,
		A: cableEndDTO{InterfaceID: m.AInterfaceID.String(), InterfaceName: m.AInterfaceName, DeviceID: m.ADeviceID.String(), DeviceName: m.ADeviceName},
		B: cableEndDTO{InterfaceID: m.BInterfaceID.String(), InterfaceName: m.BInterfaceName, DeviceID: m.BDeviceID.String(), DeviceName: m.BDeviceName}}
}

func (a *api) listCables(w http.ResponseWriter, r *http.Request) {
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
	deviceID, ok := a.siteFilter(w, r, "device_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	status := r.URL.Query().Get("status")
	if status != "" && status != "planned" && status != "connected" {
		invalid(w, r, "status", "Status must be planned or connected.")
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListCables(r.Context(), store.ListCablesParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID,
		DeviceID: deviceID, Status: ptrIf(status), AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[cableDTO]{Items: []cableDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toCableDTO(store.CableViewRow(m)))
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *api) loadCable(w http.ResponseWriter, r *http.Request) (store.CableViewRow, bool) {
	id, ok := parseID(w, r, "cableID")
	if !ok {
		return store.CableViewRow{}, false
	}
	c, err := a.d.Auth.Queries().CableView(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, c.SiteID)) {
		notFound(w, r)
		return c, false
	}
	if err != nil {
		a.internal(w, r, err)
		return c, false
	}
	return c, true
}

func (a *api) getCable(w http.ResponseWriter, r *http.Request) {
	if c, ok := a.loadCable(w, r); ok {
		writeJSON(w, http.StatusOK, toCableDTO(c))
	}
}

type createCableRequest struct {
	AInterfaceID string  `json:"a_interface_id"`
	BInterfaceID string  `json:"b_interface_id"`
	Label        *string `json:"label"`
	Status       string  `json:"status"`
}

func validCableLabel(label *string) (*string, *fieldError) {
	label = trimmedOrNil(label)
	if label != nil && utf8.RuneCountInString(*label) > 100 {
		return nil, &fieldError{"label", "Label must be at most 100 characters."}
	}
	return label, nil
}

func (a *api) createCable(w http.ResponseWriter, r *http.Request) {
	var req createCableRequest
	if !decode(w, r, &req) {
		return
	}
	aID, errA := uuid.Parse(req.AInterfaceID)
	bID, errB := uuid.Parse(req.BInterfaceID)
	switch {
	case errA != nil:
		invalid(w, r, "a_interface_id", "Choose the first interface.")
		return
	case errB != nil:
		invalid(w, r, "b_interface_id", "Choose the second interface.")
		return
	case aID == bID:
		invalid(w, r, "b_interface_id", "A cable needs two different interfaces.")
		return
	}
	if req.Status == "" {
		req.Status = "connected"
	}
	if req.Status != "planned" && req.Status != "connected" {
		invalid(w, r, "status", "Status must be planned or connected.")
		return
	}
	label, fe := validCableLabel(req.Label)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	q := a.d.Auth.Queries()
	ia, err := q.GetInterface(r.Context(), aID)
	if err == nil {
		var ib store.Interface
		ib, err = q.GetInterface(r.Context(), bID)
		if err == nil {
			a.connect(w, r, ia, ib, label, req.Status)
			return
		}
	}
	if err == pgx.ErrNoRows {
		notFound(w, r)
		return
	}
	a.internal(w, r, err)
}

func (a *api) connect(w http.ResponseWriter, r *http.Request, ia, ib store.Interface, label *string, status string) {
	if !a.canRead2(r, ia.SiteID) || !a.canRead2(r, ib.SiteID) {
		notFound(w, r)
		return
	}
	if ia.SiteID != ib.SiteID {
		WriteError(w, r, http.StatusUnprocessableEntity, "cable_cross_site", "Both interfaces must belong to devices of the same site.", nil)
		return
	}
	if !a.canWrite(w, r, ia.SiteID) {
		return
	}
	var out store.CableViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		// Lock both interfaces in id order, then check them while nobody else can connect them.
		first, second := ia.ID, ib.ID
		if second.String() < first.String() {
			first, second = second, first
		}
		for _, id := range []uuid.UUID{first, second} {
			if _, err := q.LockInterface(r.Context(), id); err != nil {
				return err
			}
		}
		for _, i := range []store.Interface{ia, ib} {
			dev, err := q.GetDeviceShared(r.Context(), i.DeviceID)
			if err != nil {
				return err
			}
			if dev.ArchivedAt != nil {
				return errArchivedDevice
			}
			v, err := q.GetInterfaceView(r.Context(), i.ID)
			if err != nil {
				return err
			}
			if v.CableID != nil {
				return &connectedError{interfaceID: i.ID}
			}
		}
		c, err := q.CreateCable(r.Context(), store.CreateCableParams{SiteID: ia.SiteID, Label: label, Status: status})
		if err != nil {
			return err
		}
		if err := q.CreateCableEndpoint(r.Context(), store.CreateCableEndpointParams{CableID: c.ID, Side: "a", InterfaceID: ia.ID, SiteID: ia.SiteID}); err != nil {
			return err
		}
		if err := q.CreateCableEndpoint(r.Context(), store.CreateCableEndpointParams{CableID: c.ID, Side: "b", InterfaceID: ib.ID, SiteID: ia.SiteID}); err != nil {
			return err
		}
		if out, err = q.CableView(r.Context(), c.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "cables.create", "cable", c.ID, &ia.SiteID,
			map[string]any{"label": label, "a": out.ADeviceName + ":" + out.AInterfaceName, "b": out.BDeviceName + ":" + out.BInterfaceName})
	})
	a.cableResult(w, r, err, http.StatusCreated, &out)
}

type connectedError struct{ interfaceID uuid.UUID }

func (e *connectedError) Error() string { return "interface connected" }

// cableResult maps cable transaction errors to stable answers.
func (a *api) cableResult(w http.ResponseWriter, r *http.Request, err error, status int, out *store.CableViewRow) {
	var ce *connectedError
	switch {
	case err == nil:
		writeJSON(w, status, toCableDTO(*out))
	case asConnected(err, &ce):
		WriteError(w, r, http.StatusConflict, "interface_connected", "An interface already has a cable.", map[string]any{"interface_id": ce.interfaceID.String()})
	case err == errArchivedDevice:
		WriteError(w, r, http.StatusConflict, "device_archived", "An archived device cannot be cabled.", nil)
	case conflictOn(w, r, err, "cable_endpoints_interface_unique", "interface_connected", "An interface already has a cable.", nil):
	case conflictOn(w, r, err, "cables_label_unique", "cable_label_taken", "Another cable in this site already has this label.", nil):
	default:
		a.finish(w, r, err, status, func() any { return nil })
	}
}

func asConnected(err error, target **connectedError) bool {
	ce, ok := err.(*connectedError)
	if ok {
		*target = ce
	}
	return ok
}

type updateCableRequest struct {
	RowVersion int32            `json:"row_version"`
	Label      optional[string] `json:"label"`
	Status     *string          `json:"status"`
}

func (a *api) updateCable(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadCable(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req updateCableRequest
	if !decode(w, r, &req) {
		return
	}
	label, fe := validCableLabel(req.Label.or(cur.Label))
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	status := cur.Status
	if req.Status != nil {
		status = *req.Status
	}
	if status != "planned" && status != "connected" {
		invalid(w, r, "status", "Status must be planned or connected.")
		return
	}
	var out store.CableViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.UpdateCable(r.Context(), store.UpdateCableParams{ID: cur.ID, Label: label, Status: status, RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		var err error
		if out, err = q.CableView(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "cables.update", "cable", cur.ID, &cur.SiteID, map[string]any{"label": label, "status": status})
	})
	a.cableResult(w, r, err, http.StatusOK, &out)
}

func (a *api) deleteCable(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadCable(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.LockCable(r.Context(), cur.ID); err != nil {
			return err
		}
		if err := q.DeleteCable(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "cables.delete", "cable", cur.ID, &cur.SiteID,
			map[string]any{"label": cur.Label, "a": cur.ADeviceName + ":" + cur.AInterfaceName, "b": cur.BDeviceName + ":" + cur.BInterfaceName})
	})
	a.finish(w, r, err, http.StatusNoContent, func() any { return nil })
}
