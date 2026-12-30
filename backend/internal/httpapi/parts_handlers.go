package httpapi

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
)

const maxPartsAtOnce = 64

var partKinds = []string{"disk", "memory", "psu", "cpu", "nic", "raid", "gpu", "transceiver", "other"}
var partStatuses = []string{"installed", "spare", "repair", "retired"}

type partDTO struct {
	ID            string    `json:"id"`
	Kind          string    `json:"kind"`
	SerialNumber  *string   `json:"serial_number"`
	PartNumber    *string   `json:"part_number"`
	Manufacturer  *string   `json:"manufacturer"`
	Model         *string   `json:"model"`
	CapacityGB    *int32    `json:"capacity_gb"`
	Media         *string   `json:"media"`
	SpeedMTs      *int32    `json:"speed_mts"`
	PowerW        *int32    `json:"power_w"`
	Status        string    `json:"status"`
	SiteID        string    `json:"site_id"`
	SiteCode      string    `json:"site_code"`
	DeviceID      *string   `json:"device_id"`
	DeviceName    *string   `json:"device_name"`
	Slot          *string   `json:"slot"`
	Vendor        *string   `json:"vendor"`
	PurchasedOn   *string   `json:"purchased_on"`
	WarrantyUntil *string   `json:"warranty_until"`
	Notes         *string   `json:"notes"`
	RowVersion    int32     `json:"row_version"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

func uuidText(id *uuid.UUID) *string {
	if id == nil {
		return nil
	}
	s := id.String()
	return &s
}

func dateText(d pgtype.Date) *string {
	if !d.Valid {
		return nil
	}
	s := d.Time.Format(time.DateOnly)
	return &s
}

func toPartDTO(p store.Part, siteCode string, device *string) partDTO {
	return partDTO{ID: p.ID.String(), Kind: p.Kind, SerialNumber: p.SerialNumber, PartNumber: p.PartNumber, Manufacturer: p.Manufacturer,
		Model: p.Model, CapacityGB: p.CapacityGb, Media: p.Media, SpeedMTs: p.SpeedMts, PowerW: p.PowerW, Status: p.Status,
		SiteID: p.SiteID.String(), SiteCode: siteCode, DeviceID: uuidText(p.DeviceID), DeviceName: device, Slot: p.Slot, Vendor: p.Vendor,
		PurchasedOn: dateText(p.PurchasedOn), WarrantyUntil: dateText(p.WarrantyUntil), Notes: p.Notes, RowVersion: p.RowVersion,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt}
}

// partFields is what describes a part, apart from its serial number and place.
type partFields struct {
	PartNumber    *string `json:"part_number"`
	Manufacturer  *string `json:"manufacturer"`
	Model         *string `json:"model"`
	CapacityGB    *int32  `json:"capacity_gb"`
	Media         *string `json:"media"`
	SpeedMTs      *int32  `json:"speed_mts"`
	PowerW        *int32  `json:"power_w"`
	Vendor        *string `json:"vendor"`
	PurchasedOn   *string `json:"purchased_on"`
	WarrantyUntil *string `json:"warranty_until"`
	Notes         *string `json:"notes"`
}

func partText(field, label string, p *string, limit int) (*string, error) {
	p = trimmedOrNil(p)
	if p != nil && utf8.RuneCountInString(*p) > limit {
		return nil, &fieldError{field, label + " must be at most " + strconv.Itoa(limit) + " characters."}
	}
	return p, nil
}

func partDate(field string, p *string) (pgtype.Date, error) {
	p = trimmedOrNil(p)
	if p == nil {
		return pgtype.Date{}, nil
	}
	t, err := time.Parse(time.DateOnly, *p)
	if err != nil || t.Year() < 1980 || t.Year() > 2200 {
		return pgtype.Date{}, &fieldError{field, "Enter a date as YYYY-MM-DD."}
	}
	return pgtype.Date{Time: t, Valid: true}, nil
}

// apply checks the fields for the kind of part and writes them to p.
func (f partFields) apply(p *store.CreatePartParams) error {
	for _, x := range []struct {
		field, label string
		from         *string
		to           **string
		limit        int
	}{
		{"part_number", "Part number", f.PartNumber, &p.PartNumber, 128},
		{"manufacturer", "Manufacturer", f.Manufacturer, &p.Manufacturer, 100},
		{"model", "Model", f.Model, &p.Model, 200},
		{"vendor", "Vendor", f.Vendor, &p.Vendor, 200},
		{"notes", "Notes", f.Notes, &p.Notes, 2000},
	} {
		v, err := partText(x.field, x.label, x.from, x.limit)
		if err != nil {
			return err
		}
		*x.to = v
	}
	for _, x := range []struct {
		field string
		v     *int32
		limit int32
		kinds []string
	}{
		{"capacity_gb", f.CapacityGB, 1_000_000, []string{"disk", "memory", "gpu"}},
		{"speed_mts", f.SpeedMTs, 100_000, []string{"memory"}},
		{"power_w", f.PowerW, 100_000, []string{"psu"}},
	} {
		if x.v == nil {
			continue
		}
		if !slices.Contains(x.kinds, p.Kind) {
			return &fieldError{x.field, "This value does not belong to this kind of part."}
		}
		if *x.v < 1 || *x.v > x.limit {
			return &fieldError{x.field, "Enter a whole number from 1 to " + strconv.Itoa(int(x.limit)) + "."}
		}
	}
	p.CapacityGb, p.SpeedMts, p.PowerW = f.CapacityGB, f.SpeedMTs, f.PowerW
	p.Media = trimmedOrNil(f.Media)
	if p.Media != nil && (p.Kind != "disk" || !slices.Contains([]string{"ssd", "hdd", "nvme"}, *p.Media)) {
		return &fieldError{"media", "Disk type must be ssd, hdd or nvme, and only a disk has one."}
	}
	var err error
	if p.PurchasedOn, err = partDate("purchased_on", f.PurchasedOn); err != nil {
		return err
	}
	p.WarrantyUntil, err = partDate("warranty_until", f.WarrantyUntil)
	return err
}

// partPlace is where a part is or goes.
type partPlace struct {
	Status   string  `json:"status"`
	SiteID   *string `json:"site_id"`
	DeviceID *string `json:"device_id"`
	Slot     *string `json:"slot"`
}

type resolvedPlace struct {
	status string
	site   uuid.UUID
	device *uuid.UUID
	slot   *string
}

// resolve checks a place inside the transaction that uses it. The site of an
// installed part is the site of its device. The caller must hold write access there.
func (a *api) resolvePlace(r *http.Request, q *store.Queries, pl partPlace) (resolvedPlace, error) {
	out := resolvedPlace{status: pl.Status}
	if !slices.Contains(partStatuses, pl.Status) {
		return out, &fieldError{"status", "Unknown status."}
	}
	slot, err := partText("slot", "Slot", pl.Slot, 100)
	if err != nil {
		return out, err
	}
	if pl.Status == "installed" {
		if pl.DeviceID == nil {
			return out, &fieldError{"device_id", "An installed part needs a device."}
		}
		id, err := uuid.Parse(*pl.DeviceID)
		if err != nil {
			return out, &fieldError{"device_id", "The device does not exist."}
		}
		dev, err := a.partDevice(r, q, id)
		if err != nil {
			return out, err
		}
		out.site, out.device, out.slot = dev.SiteID, &dev.ID, slot
		return out, nil
	}
	if pl.DeviceID != nil || slot != nil {
		return out, &fieldError{"device_id", "Only an installed part has a device and a slot."}
	}
	if pl.SiteID == nil {
		return out, &fieldError{"site_id", "Select the site where the part is kept."}
	}
	id, err := uuid.Parse(*pl.SiteID)
	if err != nil || !a.readable(r, &id) {
		return out, &fieldError{"site_id", "The site does not exist."}
	}
	site, err := q.GetSite(r.Context(), id)
	if err == pgx.ErrNoRows {
		return out, &fieldError{"site_id", "The site does not exist."}
	}
	if err != nil {
		return out, err
	}
	out.site = site.ID
	return out, a.partSiteWritable(r, site.ID)
}

// partDevice reads the device of a part FOR SHARE, so it cannot be archived meanwhile.
func (a *api) partDevice(r *http.Request, q *store.Queries, id uuid.UUID) (store.Device, error) {
	dev, err := q.GetDeviceShared(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.readable(r, &dev.SiteID)) {
		return dev, &fieldError{"device_id", "The device does not exist."}
	}
	if err != nil {
		return dev, err
	}
	if dev.ArchivedAt != nil {
		return dev, conflict("device_archived", "An archived device cannot get parts.", nil)
	}
	return dev, a.partSiteWritable(r, dev.SiteID)
}

// siteDenied is a refusal found inside a transaction; failPart audits it.
type siteDenied struct{ site uuid.UUID }

func (siteDenied) Error() string { return "no write access to the site" }

func (a *api) partSiteWritable(r *http.Request, site uuid.UUID) error {
	if a.writable(r, &site) {
		return nil
	}
	return siteDenied{site}
}

func (a *api) finishPart(w http.ResponseWriter, r *http.Request, err error, status int, body func() any) {
	if d, ok := err.(siteDenied); ok {
		a.deny(w, r, auth.PermInventoryWrite, &d.site)
		return
	}
	if conflictOn(w, r, err, "parts_slot_unique", "part_slot_taken", "Another part of this kind is already in this slot.", nil) ||
		conflictOn(w, r, err, "parts_serial_unique", "part_serial_taken", "A part with this serial number is already recorded.", nil) {
		return
	}
	a.finish(w, r, err, status, body)
}

// serialFree refuses a serial number that is already recorded and says where
// that part is, as far as the caller may see it.
func (a *api) serialFree(r *http.Request, q *store.Queries, self uuid.UUID, kind string, manufacturer, serial *string) error {
	if serial == nil {
		return nil
	}
	m := ""
	if manufacturer != nil {
		m = *manufacturer
	}
	have, err := q.FindPartBySerial(r.Context(), store.FindPartBySerialParams{Kind: kind, Manufacturer: m, SerialNumber: *serial})
	if err == pgx.ErrNoRows || (err == nil && have.Part.ID == self) {
		return nil
	}
	if err != nil {
		return err
	}
	details := map[string]any{"serial_number": *serial}
	if a.readable(r, &have.Part.SiteID) {
		details["part_id"], details["status"], details["site_code"] = have.Part.ID.String(), have.Part.Status, have.SiteCode
		details["device_name"], details["slot"] = have.DeviceName, have.Part.Slot
	}
	return conflict("part_serial_taken", "A part with this serial number is already recorded.", details)
}

// recordPart creates a part with its first history row.
func (a *api) recordPart(r *http.Request, q *store.Queries, p store.CreatePartParams, reason *string) (store.Part, error) {
	if err := a.serialFree(r, q, uuid.Nil, p.Kind, p.Manufacturer, p.SerialNumber); err != nil {
		return store.Part{}, err
	}
	part, err := q.CreatePart(r.Context(), p)
	if err != nil {
		return part, err
	}
	actor := actorOf(r)
	return part, q.InsertPartHistory(r.Context(), store.InsertPartHistoryParams{PartID: part.ID, ActorID: &actor,
		ToStatus: part.Status, ToSiteID: part.SiteID, ToDeviceID: part.DeviceID, ToSlot: part.Slot, Reason: reason})
}

// movePart changes the place of a locked part and records it.
func (a *api) movePart(r *http.Request, q *store.Queries, cur store.Part, to resolvedPlace, reason string) (store.Part, error) {
	part, err := q.MovePart(r.Context(), store.MovePartParams{ID: cur.ID, Status: to.status, SiteID: to.site, DeviceID: to.device, Slot: to.slot})
	if err != nil {
		return part, err
	}
	actor := actorOf(r)
	return part, q.InsertPartHistory(r.Context(), store.InsertPartHistoryParams{PartID: part.ID, ActorID: &actor,
		FromStatus: &cur.Status, FromSiteID: &cur.SiteID, FromDeviceID: cur.DeviceID, FromSlot: cur.Slot,
		ToStatus: part.Status, ToSiteID: part.SiteID, ToDeviceID: part.DeviceID, ToSlot: part.Slot, Reason: &reason})
}

// lockPart locks a part and checks the version the client saw. The site is
// checked again: a part follows its device without a new version.
func (a *api) lockPart(r *http.Request, q *store.Queries, id uuid.UUID, version int32) (store.Part, error) {
	rows, err := q.LockParts(r.Context(), []uuid.UUID{id})
	if err != nil {
		return store.Part{}, err
	}
	if len(rows) == 0 {
		return store.Part{}, pgx.ErrNoRows
	}
	if rows[0].RowVersion != version {
		return store.Part{}, errStaleRow
	}
	return rows[0], a.partSiteWritable(r, rows[0].SiteID)
}

func (a *api) loadPart(w http.ResponseWriter, r *http.Request) (store.GetPartRow, bool) {
	id, ok := parseID(w, r, "partID")
	if !ok {
		return store.GetPartRow{}, false
	}
	p, err := a.d.Auth.Queries().GetPart(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.readable(r, &p.Part.SiteID)) {
		notFound(w, r)
		return p, false
	}
	if err != nil {
		a.internal(w, r, err)
		return p, false
	}
	return p, true
}

func (a *api) partByID(r *http.Request, q *store.Queries, id uuid.UUID) (partDTO, error) {
	p, err := q.GetPart(r.Context(), id)
	return toPartDTO(p.Part, p.SiteCode, p.DeviceName), err
}

func (a *api) getPart(w http.ResponseWriter, r *http.Request) {
	if p, ok := a.loadPart(w, r); ok {
		writeJSON(w, http.StatusOK, toPartDTO(p.Part, p.SiteCode, p.DeviceName))
	}
}

func (a *api) listParts(w http.ResponseWriter, r *http.Request) {
	_, pr := authFrom(r.Context())
	sc := pr.ScopeFor(auth.PermInventoryRead)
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
	qs := r.URL.Query()
	for name, allowed := range map[string][]string{"kind": partKinds, "status": partStatuses, "warranty": {"expired", "soon", "none"}} {
		if v := qs.Get(name); v != "" && !slices.Contains(allowed, v) {
			invalid(w, r, name, "Unknown "+name+".")
			return
		}
	}
	if utf8.RuneCountInString(strings.TrimSpace(qs.Get("q"))) > 100 {
		invalid(w, r, "q", "Search text is too long.")
		return
	}
	limit := pageLimit(r)
	number, ok := pageNumber(w, r)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	f := store.CountPartsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID, DeviceID: deviceID, Kind: ptrIf(qs.Get("kind")),
		Status: ptrIf(qs.Get("status")), NoSerial: qs.Get("no_serial") == "true", Warranty: ptrIf(qs.Get("warranty")), Search: searchTerm(r)}
	rows, err := q.ListParts(r.Context(), store.ListPartsParams{AllSites: f.AllSites, SiteIds: f.SiteIds, SiteID: f.SiteID, DeviceID: f.DeviceID,
		Kind: f.Kind, Status: f.Status, NoSerial: f.NoSerial, Warranty: f.Warranty, Search: f.Search, PageLimit: limit, Skip: (number - 1) * limit})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	total, err := q.CountParts(r.Context(), f)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		Items []partDTO `json:"items"`
		Total int32     `json:"total"`
	}{[]partDTO{}, total}
	for _, p := range rows {
		out.Items = append(out.Items, toPartDTO(p.Part, p.SiteCode, p.DeviceName))
	}
	writeJSON(w, http.StatusOK, out)
}

type createPartsRequest struct {
	Kind string `json:"kind"`
	partFields
	partPlace
	Reason string `json:"reason"`
	Items  []struct {
		SerialNumber *string `json:"serial_number"`
		Slot         *string `json:"slot"`
	} `json:"items"`
}

// createParts records one or more parts of the same model: all or none.
func (a *api) createParts(w http.ResponseWriter, r *http.Request) {
	if !a.needAnyWrite(w, r) {
		return
	}
	var req createPartsRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := optionalReason(w, r, req.Reason)
	if !ok {
		return
	}
	if !slices.Contains(partKinds, req.Kind) {
		invalid(w, r, "kind", "Unknown kind of part.")
		return
	}
	if len(req.Items) < 1 || len(req.Items) > maxPartsAtOnce {
		invalid(w, r, "items", "Record 1 to "+strconv.Itoa(maxPartsAtOnce)+" parts at a time.")
		return
	}
	base := store.CreatePartParams{Kind: req.Kind}
	if err := req.partFields.apply(&base); err != nil {
		a.finish(w, r, err, 0, nil)
		return
	}
	seen := map[string]bool{}
	for i := range req.Items {
		serial, err := partText("serial_number", "Serial number", req.Items[i].SerialNumber, 128)
		if err != nil {
			a.finish(w, r, err, 0, nil)
			return
		}
		if serial != nil {
			if k := strings.ToLower(*serial); seen[k] {
				invalid(w, r, "serial_number", "Serial number "+*serial+" is entered twice.")
				return
			} else {
				seen[k] = true
			}
		}
		req.Items[i].SerialNumber = serial
	}
	out := struct {
		Items []partDTO `json:"items"`
	}{}
	err := a.inTx(r, func(q *store.Queries) error {
		for _, it := range req.Items {
			req.Slot = it.Slot
			at, err := a.resolvePlace(r, q, req.partPlace)
			if err != nil {
				return err
			}
			p := base
			p.SerialNumber, p.Status, p.SiteID, p.DeviceID, p.Slot = it.SerialNumber, at.status, at.site, at.device, at.slot
			part, err := a.recordPart(r, q, p, ptrIf(reason))
			if err != nil {
				return err
			}
			if err := a.recordAudit(r, q, "parts.create", "part", part.ID, &part.SiteID, partAudit(part)); err != nil {
				return err
			}
			dto, err := a.partByID(r, q, part.ID)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, dto)
		}
		return nil
	})
	a.finishPart(w, r, err, http.StatusCreated, func() any { return out })
}

func partAudit(p store.Part) map[string]any {
	return map[string]any{"kind": p.Kind, "serial_number": p.SerialNumber, "status": p.Status, "device_id": uuidText(p.DeviceID), "slot": p.Slot}
}

type updatePartRequest struct {
	RowVersion    int32            `json:"row_version"`
	SerialNumber  optional[string] `json:"serial_number"`
	PartNumber    optional[string] `json:"part_number"`
	Manufacturer  optional[string] `json:"manufacturer"`
	Model         optional[string] `json:"model"`
	CapacityGB    optional[int32]  `json:"capacity_gb"`
	Media         optional[string] `json:"media"`
	SpeedMTs      optional[int32]  `json:"speed_mts"`
	PowerW        optional[int32]  `json:"power_w"`
	Vendor        optional[string] `json:"vendor"`
	PurchasedOn   optional[string] `json:"purchased_on"`
	WarrantyUntil optional[string] `json:"warranty_until"`
	Notes         optional[string] `json:"notes"`
}

func (a *api) updatePart(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadPart(w, r)
	if !ok || !a.canWrite(w, r, cur.Part.SiteID) {
		return
	}
	var req updatePartRequest
	if !decode(w, r, &req) {
		return
	}
	var out partDTO
	err := a.inTx(r, func(q *store.Queries) error {
		p, err := a.lockPart(r, q, cur.Part.ID, req.RowVersion)
		if err != nil {
			return err
		}
		n := store.CreatePartParams{Kind: p.Kind}
		if n.SerialNumber, err = partText("serial_number", "Serial number", req.SerialNumber.or(p.SerialNumber), 128); err != nil {
			return err
		}
		err = partFields{PartNumber: req.PartNumber.or(p.PartNumber), Manufacturer: req.Manufacturer.or(p.Manufacturer), Model: req.Model.or(p.Model),
			CapacityGB: req.CapacityGB.or(p.CapacityGb), Media: req.Media.or(p.Media), SpeedMTs: req.SpeedMTs.or(p.SpeedMts), PowerW: req.PowerW.or(p.PowerW),
			Vendor: req.Vendor.or(p.Vendor), PurchasedOn: req.PurchasedOn.or(dateText(p.PurchasedOn)), WarrantyUntil: req.WarrantyUntil.or(dateText(p.WarrantyUntil)),
			Notes: req.Notes.or(p.Notes)}.apply(&n)
		if err != nil {
			return err
		}
		if err := a.serialFree(r, q, p.ID, p.Kind, n.Manufacturer, n.SerialNumber); err != nil {
			return err
		}
		after, err := q.UpdatePart(r.Context(), store.UpdatePartParams{ID: p.ID, SerialNumber: n.SerialNumber, PartNumber: n.PartNumber, Manufacturer: n.Manufacturer,
			Model: n.Model, CapacityGb: n.CapacityGb, Media: n.Media, SpeedMts: n.SpeedMts, PowerW: n.PowerW, Vendor: n.Vendor,
			PurchasedOn: n.PurchasedOn, WarrantyUntil: n.WarrantyUntil, Notes: n.Notes})
		if err != nil {
			return err
		}
		if err := a.recordAudit(r, q, "parts.update", "part", p.ID, &p.SiteID,
			map[string]any{"kind": p.Kind, "serial_from": p.SerialNumber, "serial_to": after.SerialNumber}); err != nil {
			return err
		}
		out, err = a.partByID(r, q, p.ID)
		return err
	})
	a.finishPart(w, r, err, http.StatusOK, func() any { return out })
}

type movePartRequest struct {
	RowVersion int32 `json:"row_version"`
	partPlace
	Reason string `json:"reason"`
}

func samePlace(p store.Part, to resolvedPlace) bool {
	eq := func(a, b *string) bool { return (a == nil && b == nil) || (a != nil && b != nil && *a == *b) }
	return p.Status == to.status && p.SiteID == to.site && eq(uuidText(p.DeviceID), uuidText(to.device)) && eq(p.Slot, to.slot)
}

// movePartTo installs, removes, relocates or retires a part.
func (a *api) movePartTo(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadPart(w, r)
	if !ok || !a.canWrite(w, r, cur.Part.SiteID) {
		return
	}
	var req movePartRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	var out partDTO
	err := a.inTx(r, func(q *store.Queries) error {
		// The device before the part, like a site change of the device does.
		to, err := a.resolvePlace(r, q, req.partPlace)
		if err != nil {
			return err
		}
		p, err := a.lockPart(r, q, cur.Part.ID, req.RowVersion)
		if err != nil {
			return err
		}
		if samePlace(p, to) {
			return &fieldError{"status", "The part is already there."}
		}
		after, err := a.movePart(r, q, p, to, reason)
		if err != nil {
			return err
		}
		d := partAudit(after)
		d["from_status"], d["from_device_id"], d["reason"] = p.Status, uuidText(p.DeviceID), reason
		if err := a.recordAudit(r, q, "parts.move", "part", p.ID, &after.SiteID, d); err != nil {
			return err
		}
		out, err = a.partByID(r, q, p.ID)
		return err
	})
	a.finishPart(w, r, err, http.StatusOK, func() any { return out })
}

type replacePartRequest struct {
	RowVersion     int32   `json:"row_version"`
	OldStatus      string  `json:"old_status"`
	Reason         string  `json:"reason"`
	PartID         *string `json:"part_id"`
	PartRowVersion int32   `json:"part_row_version"`
	NewPart        *struct {
		SerialNumber *string `json:"serial_number"`
		partFields
	} `json:"new_part"`
}

// replacePart takes a part out and puts a spare or a new part in its slot, in one step.
func (a *api) replacePart(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadPart(w, r)
	if !ok || !a.canWrite(w, r, cur.Part.SiteID) {
		return
	}
	var req replacePartRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	if req.OldStatus == "installed" || !slices.Contains(partStatuses, req.OldStatus) {
		invalid(w, r, "old_status", "Select what happens to the removed part.")
		return
	}
	if (req.PartID == nil) == (req.NewPart == nil) {
		invalid(w, r, "part_id", "Select a spare part or enter a new one.")
		return
	}
	var spare uuid.UUID
	if req.PartID != nil {
		id, err := uuid.Parse(*req.PartID)
		if err != nil {
			invalid(w, r, "part_id", "The part does not exist.")
			return
		}
		spare = id
	}
	out := struct {
		Removed   partDTO `json:"removed"`
		Installed partDTO `json:"installed"`
	}{}
	err := a.inTx(r, func(q *store.Queries) error {
		if cur.Part.DeviceID == nil {
			return conflict("part_not_installed", "Only an installed part can be replaced.", nil)
		}
		dev, err := a.partDevice(r, q, *cur.Part.DeviceID)
		if err != nil {
			return err
		}
		if _, err := q.LockParts(r.Context(), []uuid.UUID{cur.Part.ID, spare}); err != nil {
			return err
		}
		old, err := a.lockPart(r, q, cur.Part.ID, req.RowVersion)
		if err != nil {
			return err
		}
		if old.DeviceID == nil || *old.DeviceID != dev.ID {
			return errStaleRow
		}
		if _, err := a.movePart(r, q, old, resolvedPlace{status: req.OldStatus, site: old.SiteID}, reason); err != nil {
			return err
		}
		in := resolvedPlace{status: "installed", site: dev.SiteID, device: &dev.ID, slot: old.Slot}
		var installed store.Part
		if req.PartID != nil {
			sp, err := q.GetPart(r.Context(), spare)
			if err == pgx.ErrNoRows || (err == nil && (!a.readable(r, &sp.Part.SiteID) || sp.Part.Kind != old.Kind || sp.Part.ID == old.ID)) {
				return &fieldError{"part_id", "Select a spare part of the same kind."}
			}
			if err != nil {
				return err
			}
			locked, err := a.lockPart(r, q, spare, req.PartRowVersion)
			if err != nil {
				return err
			}
			if locked.Status != "spare" {
				return &fieldError{"part_id", "Select a spare part of the same kind."}
			}
			if installed, err = a.movePart(r, q, locked, in, reason); err != nil {
				return err
			}
		} else {
			p := store.CreatePartParams{Kind: old.Kind, Status: in.status, SiteID: in.site, DeviceID: in.device, Slot: in.slot}
			if p.SerialNumber, err = partText("serial_number", "Serial number", req.NewPart.SerialNumber, 128); err != nil {
				return err
			}
			if err := req.NewPart.apply(&p); err != nil {
				return err
			}
			if installed, err = a.recordPart(r, q, p, &reason); err != nil {
				return err
			}
		}
		if err := a.recordAudit(r, q, "parts.replace", "part", old.ID, &old.SiteID, map[string]any{"kind": old.Kind, "device_id": dev.ID.String(), "slot": old.Slot,
			"removed_serial": old.SerialNumber, "removed_status": req.OldStatus, "installed_part": installed.ID.String(), "installed_serial": installed.SerialNumber, "reason": reason}); err != nil {
			return err
		}
		if out.Removed, err = a.partByID(r, q, old.ID); err != nil {
			return err
		}
		out.Installed, err = a.partByID(r, q, installed.ID)
		return err
	})
	a.finishPart(w, r, err, http.StatusOK, func() any { return out })
}

type partHistoryDTO struct {
	ID             int64     `json:"id"`
	OccurredAt     time.Time `json:"occurred_at"`
	FromStatus     *string   `json:"from_status"`
	FromSiteCode   *string   `json:"from_site_code"`
	FromDeviceName *string   `json:"from_device_name"`
	FromSlot       *string   `json:"from_slot"`
	ToStatus       string    `json:"to_status"`
	ToSiteCode     *string   `json:"to_site_code"`
	ToDeviceName   *string   `json:"to_device_name"`
	ToSlot         *string   `json:"to_slot"`
	Reason         *string   `json:"reason"`
	ActorUsername  *string   `json:"actor_username"`
}

func (a *api) partHistory(w http.ResponseWriter, r *http.Request) {
	p, ok := a.loadPart(w, r)
	if !ok {
		return
	}
	before, ok := numericCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListPartHistory(r.Context(), store.ListPartHistoryParams{PartID: p.Part.ID, BeforeID: before, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[partHistoryDTO]{Items: []partHistoryDTO{}}
	for i, h := range rows {
		if int32(i) == limit {
			c := itoa64(rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		d := partHistoryDTO{ID: h.ID, OccurredAt: h.OccurredAt, FromStatus: h.FromStatus, ToStatus: h.ToStatus, Reason: h.Reason, ActorUsername: h.ActorUsername}
		// A place at a site the caller may not see stays empty.
		if h.FromSiteID != nil && a.readable(r, h.FromSiteID) {
			d.FromSiteCode, d.FromDeviceName, d.FromSlot = h.FromSiteCode, h.FromDeviceName, h.FromSlot
		}
		if a.readable(r, &h.ToSiteID) {
			d.ToSiteCode, d.ToDeviceName, d.ToSlot = &h.ToSiteCode, h.ToDeviceName, h.ToSlot
		}
		out.Items = append(out.Items, d)
	}
	writeJSON(w, http.StatusOK, out)
}
