package httpapi

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

type devicePlacementDTO struct {
	RackID   string `json:"rack_id"`
	RackCode string `json:"rack_code"`
	RackName string `json:"rack_name"`
	RoomCode string `json:"room_code"`
	StartU   int32  `json:"start_u"`
	HeightU  int32  `json:"height_u"`
	Face     string `json:"face"`
}

type deviceDTO struct {
	ID               string              `json:"id"`
	Name             string              `json:"name"`
	Hostname         *string             `json:"hostname"`
	AssetTag         *string             `json:"asset_tag"`
	SerialNumber     *string             `json:"serial_number"`
	SerialVerified   bool                `json:"serial_verified"`
	SiteID           string              `json:"site_id"`
	SiteCode         string              `json:"site_code"`
	TypeID           string              `json:"type_id"`
	ManufacturerName string              `json:"manufacturer_name"`
	TypeModel        string              `json:"type_model"`
	Category         string              `json:"category"`
	TypeHeightU      int32               `json:"type_height_u"`
	TypeDepth        string              `json:"type_depth"`
	Lifecycle        string              `json:"lifecycle"`
	OwnerLabel       *string             `json:"owner_label"`
	MountingNote     *string             `json:"mounting_note"`
	Notes            *string             `json:"notes"`
	ArchivedAt       *time.Time          `json:"archived_at"`
	RowVersion       int32               `json:"row_version"`
	Placement        *devicePlacementDTO `json:"placement"`
	CreatedAt        time.Time           `json:"created_at"`
	UpdatedAt        time.Time           `json:"updated_at"`
}

// deviceRow has the columns shared by DeviceView and ListDevices, so one
// converter serves both (struct conversion ignores tags and needs equal fields).
type deviceRow = store.DeviceViewRow

func toDeviceDTO(m deviceRow) deviceDTO {
	d := deviceDTO{ID: m.ID.String(), Name: m.Name, Hostname: m.Hostname, AssetTag: m.AssetTag, SerialNumber: m.SerialNumber, SerialVerified: m.SerialVerified,
		SiteID: m.SiteID.String(), SiteCode: m.SiteCode, TypeID: m.TypeID.String(), ManufacturerName: m.ManufacturerName,
		TypeModel: m.TypeModel, Category: m.Category, TypeHeightU: m.TypeHeightU, TypeDepth: m.TypeDepth, Lifecycle: m.Lifecycle,
		OwnerLabel: m.OwnerLabel, MountingNote: m.MountingNote, Notes: m.Notes, ArchivedAt: m.ArchivedAt, RowVersion: m.RowVersion,
		CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt}
	if m.PlacementID != nil && m.RackID != nil && m.StartU != nil && m.PlacedHeightU != nil && m.Face != nil {
		d.Placement = &devicePlacementDTO{RackID: m.RackID.String(), RackCode: deref(m.RackCode), RackName: deref(m.RackName),
			RoomCode: deref(m.RoomCode), StartU: *m.StartU, HeightU: *m.PlacedHeightU, Face: *m.Face}
	}
	return d
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// loadDevice returns the device view when the caller may read its site.
func (a *api) loadDevice(w http.ResponseWriter, r *http.Request) (deviceRow, bool) {
	id, ok := parseID(w, r, "deviceID")
	if !ok {
		return deviceRow{}, false
	}
	d, err := a.d.Auth.Queries().DeviceView(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, d.SiteID)) {
		notFound(w, r)
		return d, false
	}
	if err != nil {
		a.internal(w, r, err)
		return d, false
	}
	return d, true
}

func (a *api) getDevice(w http.ResponseWriter, r *http.Request) {
	if d, ok := a.loadDevice(w, r); ok {
		writeJSON(w, http.StatusOK, toDeviceDTO(d))
	}
}

func (a *api) listDevices(w http.ResponseWriter, r *http.Request) {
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
	rackID, ok := a.siteFilter(w, r, "rack_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	qs := r.URL.Query()
	category, lifecycle, search := qs.Get("category"), qs.Get("lifecycle"), strings.TrimSpace(qs.Get("q"))
	if category != "" && !categories[category] {
		invalid(w, r, "category", "Unknown category.")
		return
	}
	if lifecycle != "" && !inventory.Statuses[lifecycle] {
		invalid(w, r, "lifecycle", "Unknown status.")
		return
	}
	if utf8.RuneCountInString(search) > 100 {
		invalid(w, r, "q", "Search text is too long.")
		return
	}
	limit := pageLimit(r)
	number, ok := pageNumber(w, r)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	f := store.CountDevicesParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: siteID, Category: ptrIf(category), Lifecycle: ptrIf(lifecycle),
		RackID: rackID, UnplacedOnly: qs.Get("unplaced") == "true", IncludeArchived: qs.Get("include_archived") == "true", Search: ptrIf(escapeLike(search))}
	rows, err := q.ListDevices(r.Context(), store.ListDevicesParams{AllSites: f.AllSites, SiteIds: f.SiteIds, SiteID: f.SiteID, Category: f.Category,
		Lifecycle: f.Lifecycle, RackID: f.RackID, UnplacedOnly: f.UnplacedOnly, IncludeArchived: f.IncludeArchived, Search: f.Search,
		AfterKey: key, AfterID: after, PageLimit: limit + 1, Skip: (number - 1) * limit})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	total, err := q.CountDevices(r.Context(), f)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := struct {
		page[deviceDTO]
		Total int32 `json:"total"`
	}{page[deviceDTO]{Items: []deviceDTO{}}, total}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].SortKey, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toDeviceDTO(deviceRow{ID: m.ID, Name: m.Name, Hostname: m.Hostname, AssetTag: m.AssetTag, SerialNumber: m.SerialNumber,
			SerialVerified: m.SerialVerified, TypeID: m.TypeID, ManufacturerID: m.ManufacturerID, SiteID: m.SiteID, Lifecycle: m.Lifecycle,
			OwnerLabel: m.OwnerLabel, MountingNote: m.MountingNote, Notes: m.Notes, ArchivedAt: m.ArchivedAt, RowVersion: m.RowVersion,
			CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt, ManufacturerName: m.ManufacturerName, TypeModel: m.TypeModel, Category: m.Category,
			TypeHeightU: m.TypeHeightU, TypeDepth: m.TypeDepth, SiteCode: m.SiteCode, PlacementID: m.PlacementID, RackID: m.RackID,
			StartU: m.StartU, PlacedHeightU: m.PlacedHeightU, Face: m.Face, RackCode: m.RackCode, RackName: m.RackName, RoomCode: m.RoomCode}))
	}
	writeJSON(w, http.StatusOK, out)
}

// escapeLike makes user text literal inside an ILIKE pattern.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

type createDeviceRequest struct {
	SiteID         string  `json:"site_id"`
	TypeID         string  `json:"type_id"`
	Name           string  `json:"name"`
	AssetTag       *string `json:"asset_tag"`
	SerialNumber   *string `json:"serial_number"`
	SerialVerified bool    `json:"serial_verified"`
	OwnerLabel     *string `json:"owner_label"`
	MountingNote   *string `json:"mounting_note"`
	Notes          *string `json:"notes"`
	// CredentialID registers the device's BMC with a stored credential.
	CredentialID *string `json:"bmc_credential_id"`
}

// deviceUniqueConflict maps the device unique indexes to stable 409 codes.
func deviceUniqueConflict(w http.ResponseWriter, r *http.Request, err error, details map[string]any) bool {
	return conflictOn(w, r, err, "devices_asset_tag_unique", "asset_tag_taken", "Another device already uses this asset tag.", details) ||
		conflictOn(w, r, err, "devices_serial_verified_unique", "serial_taken", "A device of this manufacturer already has this verified serial number.", details) ||
		conflictOn(w, r, err, "devices_name_site_unique", "device_name_taken", "A device with this name already exists in the site.", details)
}

// insertDevice creates a device with the interfaces of its type.
func (a *api) insertDevice(r *http.Request, q *store.Queries, f inventory.DeviceFields, siteID uuid.UUID, typ store.DeviceType) (store.DeviceViewRow, error) {
	d, err := q.CreateDevice(r.Context(), store.CreateDeviceParams{Name: f.Name, AssetTag: f.AssetTag, SerialNumber: f.SerialNumber,
		SerialVerified: f.SerialVerified, TypeID: typ.ID, ManufacturerID: typ.ManufacturerID, SiteID: siteID, Lifecycle: f.Lifecycle,
		OwnerLabel: f.OwnerLabel, MountingNote: f.MountingNote, Notes: f.Notes})
	if err != nil {
		return store.DeviceViewRow{}, err
	}
	ifaces, err := q.InstantiateInterfaceTemplates(r.Context(), store.InstantiateInterfaceTemplatesParams{DeviceID: d.ID, SiteID: siteID, TypeID: typ.ID})
	if err != nil {
		return store.DeviceViewRow{}, err
	}
	if err := a.recordAudit(r, q, "devices.create", "device", d.ID, &siteID,
		map[string]any{"name": d.Name, "asset_tag": d.AssetTag, "type_id": typ.ID.String(), "interfaces": len(ifaces)}); err != nil {
		return store.DeviceViewRow{}, err
	}
	return q.DeviceView(r.Context(), d.ID)
}

func (a *api) createDevice(w http.ResponseWriter, r *http.Request) {
	var req createDeviceRequest
	if !decode(w, r, &req) {
		return
	}
	siteID, err := uuid.Parse(req.SiteID)
	if err != nil {
		invalid(w, r, "site_id", "Choose a site.")
		return
	}
	typeID, err := uuid.Parse(req.TypeID)
	if err != nil {
		invalid(w, r, "type_id", "Choose a device type.")
		return
	}
	if !a.canWrite(w, r, siteID) {
		return
	}
	var credID uuid.UUID
	if req.CredentialID != nil {
		if credID, err = uuid.Parse(*req.CredentialID); err != nil {
			invalid(w, r, "bmc_credential_id", "Must be a UUID.")
			return
		}
		if !a.needCredManage(w, r, siteID) {
			return
		}
	}
	f := inventory.DeviceFields{Name: req.Name, AssetTag: req.AssetTag, SerialNumber: req.SerialNumber, SerialVerified: req.SerialVerified,
		Lifecycle: inventory.StatusPlanned, OwnerLabel: req.OwnerLabel, MountingNote: req.MountingNote, Notes: req.Notes}
	if issues := f.Normalize(); len(issues) > 0 {
		issueResponse(w, r, issues)
		return
	}
	var out store.DeviceViewRow
	err = a.inVaultTx(r, func(q *store.Queries, u *vaultUndo) error {
		if _, err := q.GetSite(r.Context(), siteID); err != nil {
			return err
		}
		typ, err := q.GetDeviceType(r.Context(), typeID)
		if err != nil {
			return err
		}
		if out, err = a.insertDevice(r, q, f, siteID, typ); err != nil {
			return err
		}
		if req.CredentialID == nil {
			return nil
		}
		dev, err := q.GetDeviceShared(r.Context(), out.ID)
		if err != nil {
			return err
		}
		_, err = a.useCredential(r, q, u, dev, credID)
		return err
	})
	if deviceUniqueConflict(w, r, err, nil) {
		return
	}
	a.finishBMC(w, r, err, http.StatusCreated, func() any { return toDeviceDTO(out) })
}

type updateDeviceRequest struct {
	RowVersion     int32            `json:"row_version"`
	Name           *string          `json:"name"`
	AssetTag       optional[string] `json:"asset_tag"`
	SerialNumber   optional[string] `json:"serial_number"`
	SerialVerified *bool            `json:"serial_verified"`
	OwnerLabel     optional[string] `json:"owner_label"`
	MountingNote   optional[string] `json:"mounting_note"`
	Notes          optional[string] `json:"notes"`
}

func (a *api) updateDevice(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req updateDeviceRequest
	if !decode(w, r, &req) {
		return
	}
	if cur.ArchivedAt != nil {
		WriteError(w, r, http.StatusConflict, "device_archived", "An archived device cannot be edited.", nil)
		return
	}
	f := inventory.DeviceFields{Name: cur.Name, AssetTag: req.AssetTag.or(cur.AssetTag), SerialNumber: req.SerialNumber.or(cur.SerialNumber),
		SerialVerified: cur.SerialVerified, Lifecycle: cur.Lifecycle, OwnerLabel: req.OwnerLabel.or(cur.OwnerLabel),
		MountingNote: req.MountingNote.or(cur.MountingNote), Notes: req.Notes.or(cur.Notes)}
	if req.Name != nil {
		f.Name = *req.Name
	}
	if req.SerialVerified != nil {
		f.SerialVerified = *req.SerialVerified
	}
	if issues := f.Normalize(); len(issues) > 0 {
		issueResponse(w, r, issues)
		return
	}
	var out store.DeviceViewRow
	err := a.inTx(r, func(q *store.Queries) error {
		if _, err := q.UpdateDevice(r.Context(), store.UpdateDeviceParams{ID: cur.ID, Name: f.Name, AssetTag: f.AssetTag, SerialNumber: f.SerialNumber,
			SerialVerified: f.SerialVerified, OwnerLabel: f.OwnerLabel, MountingNote: f.MountingNote, Notes: f.Notes,
			RowVersion: req.RowVersion}); err != nil {
			if err == pgx.ErrNoRows {
				return errStaleRow
			}
			return err
		}
		var err error
		if out, err = q.DeviceView(r.Context(), cur.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "devices.update", "device", cur.ID, &cur.SiteID, map[string]any{"name": f.Name})
	})
	if deviceUniqueConflict(w, r, err, nil) {
		return
	}
	a.finish(w, r, err, http.StatusOK, func() any { return toDeviceDTO(out) })
}

type archiveDeviceRequest struct {
	RowVersion              int32  `json:"row_version"`
	Reason                  string `json:"reason"`
	ConfirmReleasePlacement bool   `json:"confirm_release_placement"`
}

func validReason(w http.ResponseWriter, r *http.Request, reason string) (string, bool) {
	reason = strings.TrimSpace(reason)
	if n := utf8.RuneCountInString(reason); n < 1 || n > 500 {
		invalid(w, r, "reason", "Reason must be 1 to 500 characters.")
		return "", false
	}
	return reason, true
}

func (a *api) archiveDevice(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req archiveDeviceRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	_, err := a.inv.ArchiveDevice(r.Context(), inventory.ArchiveInput{DeviceID: cur.ID, ExpectedVersion: req.RowVersion,
		ConfirmRelease: req.ConfirmReleasePlacement, Reason: reason, ActorID: p.UserID},
		func(q *store.Queries, res inventory.ArchiveResult) error {
			return a.recordAudit(r, q, "devices.archive", "device", cur.ID, &cur.SiteID,
				map[string]any{"name": cur.Name, "released_placement": res.Released != nil, "reason": reason})
		})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	a.respondDevice(w, r, cur.ID, http.StatusOK)
}

func (a *api) respondDevice(w http.ResponseWriter, r *http.Request, id uuid.UUID, status int) {
	d, err := a.d.Auth.Queries().DeviceView(r.Context(), id)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, status, toDeviceDTO(d))
}

type placeDeviceRequest struct {
	RackID     string `json:"rack_id"`
	StartU     int32  `json:"start_u"`
	Face       string `json:"face"`
	RowVersion int32  `json:"row_version"`
	Reason     string `json:"reason"`
	DryRun     bool   `json:"dry_run"`
}

func (a *api) placeDevice(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req placeDeviceRequest
	if !decode(w, r, &req) {
		return
	}
	rackID, err := uuid.Parse(req.RackID)
	if err != nil {
		invalid(w, r, "rack_id", "Choose a rack.")
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	// The destination rack must be visible too; otherwise it looks missing.
	rk, err := a.d.Auth.Queries().GetRack(r.Context(), rackID)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, rk.SiteID)) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	_, p := authFrom(r.Context())
	res, err := a.inv.Place(r.Context(), inventory.PlaceInput{DeviceID: cur.ID, RackID: rackID, StartU: req.StartU, Face: req.Face,
		ExpectedVersion: req.RowVersion, Reason: reason, ActorID: p.UserID, DryRun: req.DryRun},
		func(q *store.Queries, pr inventory.PlaceResult) error {
			action := "devices.place"
			details := map[string]any{"rack_id": rackID.String(), "start_u": pr.Placement.StartU, "height_u": pr.Placement.HeightU, "face": pr.Placement.Face, "reason": reason}
			if pr.Kind == "move" {
				action = "devices.move"
				details["from_rack_id"] = pr.From.RackID.String()
				details["from_start_u"] = pr.From.StartU
			}
			return a.recordAudit(r, q, action, "device", cur.ID, &pr.SiteID, details)
		})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	if res.DryRun {
		writeJSON(w, http.StatusOK, map[string]any{"dry_run": true, "kind": nil, "device": nil})
		return
	}
	d, err := a.d.Auth.Queries().DeviceView(r.Context(), cur.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"dry_run": false, "kind": res.Kind, "device": toDeviceDTO(d)})
}

type releasePlacementRequest struct {
	RowVersion int32  `json:"row_version"`
	Reason     string `json:"reason"`
}

func (a *api) releasePlacement(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadDevice(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req releasePlacementRequest
	if !decode(w, r, &req) {
		return
	}
	reason, ok := validReason(w, r, req.Reason)
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	_, err := a.inv.Release(r.Context(), inventory.ReleaseInput{DeviceID: cur.ID, ExpectedVersion: req.RowVersion, Reason: reason, ActorID: p.UserID},
		func(q *store.Queries, res inventory.ReleaseResult) error {
			return a.recordAudit(r, q, "devices.release_placement", "device", cur.ID, &res.SiteID,
				map[string]any{"rack_id": res.Removed.RackID.String(), "start_u": res.Removed.StartU, "reason": reason})
		})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	a.respondDevice(w, r, cur.ID, http.StatusOK)
}

func (a *api) devicePlacementHistory(w http.ResponseWriter, r *http.Request) {
	d, ok := a.loadDevice(w, r)
	if !ok {
		return
	}
	before, ok := numericCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListPlacementHistoryByDevice(r.Context(), store.ListPlacementHistoryByDeviceParams{
		DeviceID: d.ID, BeforeID: before, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[historyDTO]{Items: []historyDTO{}}
	for i, h := range rows {
		if int32(i) == limit {
			c := itoa64(rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		name := d.Name
		out.Items = append(out.Items, historyDTO{ID: h.ID, DeviceID: d.ID.String(), DeviceName: &name, Kind: h.Kind,
			FromRackID: h.FromRackID, FromRackCode: h.FromRackCode, FromStartU: h.FromStartU, FromHeightU: h.FromHeightU, FromFace: h.FromFace,
			ToRackID: h.ToRackID, ToRackCode: h.ToRackCode, ToStartU: h.ToStartU, ToHeightU: h.ToHeightU, ToFace: h.ToFace,
			Reason: h.Reason, ActorName: h.ActorUsername, OccurredAt: h.OccurredAt})
	}
	writeJSON(w, http.StatusOK, out)
}
