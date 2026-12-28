package httpapi

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

const (
	maxImportBytes = 1 << 20
	maxImportRows  = 500
	importTTL      = time.Hour
)

var (
	importColumns = map[string]bool{"site_code": true, "name": true, "manufacturer": true, "model": true, "asset_tag": true,
		"serial_number": true, "serial_verified": true, "lifecycle": true, "owner_label": true, "mounting_note": true, "notes": true,
		"room_code": true, "rack_code": true, "start_u": true, "face": true}
	importRequired = []string{"site_code", "name", "manufacturer", "model"}
)

// importInput is one parsed CSV row. A blank cell is nil/"" and means "leave
// unchanged" on update, never "clear".
type importInput struct {
	SiteCode       string  `json:"site_code"`
	Name           string  `json:"name"`
	Manufacturer   string  `json:"manufacturer"`
	Model          string  `json:"model"`
	AssetTag       *string `json:"asset_tag"`
	SerialNumber   *string `json:"serial_number"`
	SerialVerified *bool   `json:"serial_verified"`
	Lifecycle      string  `json:"lifecycle"`
	OwnerLabel     *string `json:"owner_label"`
	MountingNote   *string `json:"mounting_note"`
	Notes          *string `json:"notes"`
	RoomCode       string  `json:"room_code"`
	RackCode       string  `json:"rack_code"`
	StartU         *int32  `json:"start_u"`
	Face           string  `json:"face"`
}

type importRow struct {
	Row           int                    `json:"row"`
	Input         importInput            `json:"input"`
	Action        string                 `json:"action"`
	Issues        []inventory.FieldIssue `json:"issues"`
	ChangedFields []string               `json:"changed_fields"`
	Applied       bool                   `json:"applied"`
	Outcome       *string                `json:"outcome"`
}

type importRowDTO struct {
	Row           int                    `json:"row"`
	Action        string                 `json:"action"`
	Name          string                 `json:"name"`
	SiteCode      string                 `json:"site_code"`
	AssetTag      *string                `json:"asset_tag"`
	Issues        []inventory.FieldIssue `json:"issues"`
	ChangedFields []string               `json:"changed_fields"`
	Applied       bool                   `json:"applied"`
	Outcome       *string                `json:"outcome"`
}

type importSummary struct {
	Total     int `json:"total"`
	Create    int `json:"create"`
	Update    int `json:"update"`
	Unchanged int `json:"unchanged"`
	Invalid   int `json:"invalid"`
}

type importDTO struct {
	ID          string         `json:"id"`
	Status      string         `json:"status"`
	CreatedAt   time.Time      `json:"created_at"`
	ExpiresAt   time.Time      `json:"expires_at"`
	CommittedAt *time.Time     `json:"committed_at"`
	Summary     importSummary  `json:"summary"`
	Rows        []importRowDTO `json:"rows"`
}

func summarize(rows []importRow) importSummary {
	s := importSummary{Total: len(rows)}
	for _, r := range rows {
		switch r.Action {
		case "create":
			s.Create++
		case "update":
			s.Update++
		case "unchanged":
			s.Unchanged++
		default:
			s.Invalid++
		}
	}
	return s
}

func toImportDTO(m store.InventoryImport) (importDTO, error) {
	var rows []importRow
	src := m.Rows
	if m.Result != nil {
		src = m.Result
	}
	if err := json.Unmarshal(src, &rows); err != nil {
		return importDTO{}, err
	}
	out := importDTO{ID: m.ID.String(), Status: m.Status, CreatedAt: m.CreatedAt, ExpiresAt: m.ExpiresAt, CommittedAt: m.CommittedAt,
		Summary: summarize(rows), Rows: make([]importRowDTO, 0, len(rows))}
	if m.Status == "previewed" && time.Now().After(m.ExpiresAt) {
		out.Status = "expired"
	}
	for _, r := range rows {
		issues := r.Issues
		if issues == nil {
			issues = []inventory.FieldIssue{}
		}
		changed := r.ChangedFields
		if changed == nil {
			changed = []string{}
		}
		out.Rows = append(out.Rows, importRowDTO{Row: r.Row, Action: r.Action, Name: r.Input.Name, SiteCode: r.Input.SiteCode,
			AssetTag: r.Input.AssetTag, Issues: issues, ChangedFields: changed, Applied: r.Applied, Outcome: r.Outcome})
	}
	return out, nil
}

// parseCSV reads the upload into rows. Structural problems (bad header, too
// many rows) reject the whole file; cell problems become row issues.
func parseCSV(raw []byte) ([]importRow, *fieldError) {
	raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
	rd := csv.NewReader(bytes.NewReader(raw))
	rd.FieldsPerRecord = -1
	rd.TrimLeadingSpace = true
	header, err := rd.Read()
	if err != nil {
		return nil, &fieldError{"file", "The file is empty or is not valid CSV."}
	}
	index := map[string]int{}
	for i, h := range header {
		h = strings.ToLower(strings.TrimSpace(h))
		if !importColumns[h] {
			return nil, &fieldError{"file", "Unknown column: " + safeColumn(h)}
		}
		if _, dup := index[h]; dup {
			return nil, &fieldError{"file", "Duplicate column: " + h}
		}
		index[h] = i
	}
	for _, c := range importRequired {
		if _, ok := index[c]; !ok {
			return nil, &fieldError{"file", "Missing required column: " + c}
		}
	}
	var rows []importRow
	for n := 1; ; n++ {
		rec, err := rd.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, &fieldError{"file", "The file is not valid CSV near data row " + strconv.Itoa(n) + "."}
		}
		if n > maxImportRows {
			return nil, &fieldError{"file", "At most " + strconv.Itoa(maxImportRows) + " rows per import."}
		}
		if allBlank(rec) {
			n--
			continue
		}
		rows = append(rows, parseRow(n, rec, index))
	}
	if len(rows) == 0 {
		return nil, &fieldError{"file", "The file has a header but no data rows."}
	}
	return rows, nil
}

func safeColumn(s string) string {
	if len(s) > 40 {
		s = s[:40]
	}
	return strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, s)
}

func allBlank(rec []string) bool {
	for _, c := range rec {
		if strings.TrimSpace(c) != "" {
			return false
		}
	}
	return true
}

func parseRow(n int, rec []string, index map[string]int) importRow {
	cell := func(col string) string {
		i, ok := index[col]
		if !ok || i >= len(rec) {
			return ""
		}
		return strings.TrimSpace(rec[i])
	}
	opt := func(col string) *string {
		if v := cell(col); v != "" {
			return &v
		}
		return nil
	}
	row := importRow{Row: n, Issues: []inventory.FieldIssue{}}
	in := importInput{SiteCode: strings.ToUpper(cell("site_code")), Name: cell("name"), Manufacturer: cell("manufacturer"), Model: cell("model"),
		AssetTag: opt("asset_tag"), SerialNumber: opt("serial_number"), Lifecycle: strings.ToLower(cell("lifecycle")),
		OwnerLabel: opt("owner_label"), MountingNote: opt("mounting_note"), Notes: opt("notes"),
		RoomCode: strings.ToUpper(cell("room_code")), RackCode: strings.ToUpper(cell("rack_code")), Face: strings.ToLower(cell("face"))}
	bad := func(field, code, msg string) {
		row.Issues = append(row.Issues, inventory.FieldIssue{Field: field, Code: code, Message: msg})
	}
	for _, c := range []struct{ col, val string }{{"site_code", in.SiteCode}, {"name", in.Name}, {"manufacturer", in.Manufacturer}, {"model", in.Model}} {
		if c.val == "" {
			bad(c.col, "validation_failed", "This column is required.")
		}
	}
	// true/false is the documented form; ya/tidak stay accepted for files
	// made before the English UI (ADR-0015).
	switch v := strings.ToLower(cell("serial_verified")); v {
	case "":
	case "true", "1", "ya":
		t := true
		in.SerialVerified = &t
	case "false", "0", "tidak":
		f := false
		in.SerialVerified = &f
	default:
		bad("serial_verified", "validation_failed", "Use true or false.")
	}
	if v := cell("start_u"); v != "" {
		u, err := strconv.ParseInt(v, 10, 32)
		if err != nil || u < 1 {
			bad("start_u", "validation_failed", "Start U must be a whole number of 1 or more.")
		} else {
			u32 := int32(u)
			in.StartU = &u32
		}
	}
	row.Input = in
	return row
}

// importPlan is what one valid row would do.
type importPlan struct {
	action   string
	site     store.Site
	typ      store.DeviceType
	existing *store.Device
	fields   inventory.DeviceFields
	changed  []string
	rack     *store.Rack
	startU   int32
	face     string
}

func issue(field, code, msg string) inventory.FieldIssue {
	return inventory.FieldIssue{Field: field, Code: code, Message: msg}
}

// resolveRow decides what a row would do against current data. It reads only
// and may run inside the commit transaction so later rows see earlier ones.
func resolveRow(ctx context.Context, q *store.Queries, p *auth.Principal, in importInput) (importPlan, []inventory.FieldIssue) {
	var plan importPlan
	var issues []inventory.FieldIssue

	site, err := q.GetSiteByCode(ctx, in.SiteCode)
	if err != nil || !p.Can(auth.PermInventoryWrite, site.ID) {
		// Same answer for "missing" and "not yours" so site codes do not leak.
		return plan, []inventory.FieldIssue{issue("site_code", "unknown_site", "This site does not exist or you may not change it.")}
	}
	plan.site = site

	mfr, err := q.GetManufacturerByName(ctx, in.Manufacturer)
	if err == nil {
		plan.typ, err = q.GetDeviceTypeByModel(ctx, store.GetDeviceTypeByModelParams{ManufacturerID: mfr.ID, Lower: in.Model})
	}
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return plan, []inventory.FieldIssue{issue("model", "unknown_device_type", "No device type with this manufacturer and model. Create it first on the Device Types page.")}
		}
		return plan, []inventory.FieldIssue{issue("model", "internal_error", "The device type could not be checked.")}
	}

	var serialForMatch *string
	if in.SerialNumber != nil {
		serialForMatch = in.SerialNumber
	}
	cands, err := q.FindDeviceForImport(ctx, store.FindDeviceForImportParams{AssetTag: in.AssetTag, SerialNumber: serialForMatch,
		ManufacturerID: plan.typ.ManufacturerID, SiteID: site.ID, Name: in.Name})
	if err != nil {
		return plan, []inventory.FieldIssue{issue("name", "internal_error", "Existing devices could not be checked.")}
	}
	distinct := map[uuid.UUID]store.Device{}
	for _, c := range cands {
		distinct[c.ID] = c
	}
	if len(distinct) > 1 {
		return plan, []inventory.FieldIssue{issue("name", "ambiguous_match", "The asset tag, serial number and name point to different existing devices.")}
	}
	for _, c := range distinct {
		c := c
		plan.existing = &c
	}

	// Start from the existing device; blank cells leave fields unchanged.
	f := inventory.DeviceFields{Name: in.Name, AssetTag: in.AssetTag, SerialNumber: in.SerialNumber, Lifecycle: in.Lifecycle,
		OwnerLabel: in.OwnerLabel, MountingNote: in.MountingNote, Notes: in.Notes}
	if in.SerialVerified != nil {
		f.SerialVerified = *in.SerialVerified
	}
	if e := plan.existing; e != nil {
		switch {
		case e.ArchivedAt != nil:
			return plan, []inventory.FieldIssue{issue("name", "device_archived", "This device is archived and cannot be changed by import.")}
		case e.SiteID != site.ID:
			return plan, []inventory.FieldIssue{issue("site_code", "identity_conflict", "A device with this identity exists in another site. Import does not move devices between sites.")}
		case e.TypeID != plan.typ.ID:
			return plan, []inventory.FieldIssue{issue("model", "identity_conflict", "The existing device has a different type. Import does not change the type.")}
		}
		if f.AssetTag == nil {
			f.AssetTag = e.AssetTag
		}
		if f.SerialNumber == nil {
			f.SerialNumber = e.SerialNumber
		}
		if in.SerialVerified == nil {
			f.SerialVerified = e.SerialVerified
		}
		if f.OwnerLabel == nil {
			f.OwnerLabel = e.OwnerLabel
		}
		if f.MountingNote == nil {
			f.MountingNote = e.MountingNote
		}
		if f.Notes == nil {
			f.Notes = e.Notes
		}
	}
	// Status follows installation and hostname (ADR-0017): import only creates
	// planned devices and never changes the status of an existing one.
	if f.Lifecycle != "" && f.Lifecycle != inventory.StatusPlanned {
		issues = append(issues, issue("lifecycle", "validation_failed", "Status is set by installation and hostname. Leave lifecycle empty or planned."))
	}
	f.Lifecycle = inventory.StatusPlanned
	if e := plan.existing; e != nil {
		f.Lifecycle = e.Lifecycle
	}
	issues = append(issues, f.Normalize()...)
	plan.fields = f
	if len(issues) > 0 {
		return plan, issues
	}

	if e := plan.existing; e != nil {
		plan.changed = diffDevice(*e, f)
	}

	// Optional placement of a device that is not racked yet.
	if in.RackCode != "" || in.StartU != nil || in.RoomCode != "" {
		if in.RackCode == "" || in.StartU == nil || in.RoomCode == "" {
			return plan, []inventory.FieldIssue{issue("rack_code", "placement_incomplete", "Give room_code, rack_code and start_u together.")}
		}
		rack, err := q.GetRackByCodes(ctx, store.GetRackByCodesParams{SiteID: site.ID, Code: in.RoomCode, Code_2: in.RackCode})
		if errors.Is(err, pgx.ErrNoRows) {
			return plan, []inventory.FieldIssue{issue("rack_code", "unknown_rack", "No rack with this room and rack code in the site.")}
		}
		if err != nil {
			return plan, []inventory.FieldIssue{issue("rack_code", "internal_error", "The rack could not be checked.")}
		}
		if plan.typ.HeightU < 1 {
			return plan, []inventory.FieldIssue{issue("start_u", "device_not_rackable", "This device type is 0U or non-rack and does not occupy rack units.")}
		}
		siteRow, err := q.GetSite(ctx, site.ID)
		if err != nil {
			return plan, []inventory.FieldIssue{issue("face", "internal_error", "The site policy could not be read.")}
		}
		face, ferr := inventory.ResolveDeviceFace(plan.typ.Depth, siteRow.AllowHalfDepth, in.Face)
		if ferr != nil {
			return plan, []inventory.FieldIssue{issue("face", ferr.Code, ferr.Message)}
		}
		same := false
		if plan.existing != nil {
			if cur, err := q.GetPlacementByDevice(ctx, plan.existing.ID); err == nil {
				same = cur.RackID == rack.ID && cur.StartU == *in.StartU && cur.Face == face
				if !same {
					return plan, []inventory.FieldIssue{issue("rack_code", "already_placed", "The device is already in a rack. Move it from the device page; import never moves a placed device.")}
				}
			}
		}
		if !same {
			if berr := inventory.CheckBounds(rack.HeightU, *in.StartU, plan.typ.HeightU); berr != nil {
				return plan, []inventory.FieldIssue{issue("start_u", berr.Code, berr.Message)}
			}
			span := inventory.NewSpan(*in.StartU, plan.typ.HeightU)
			found, err := q.ListConflicts(ctx, store.ListConflictsParams{RackID: rack.ID, Faces: inventory.Lanes(face), StartU: span.Start, EndU: span.End + 1})
			if err != nil {
				return plan, []inventory.FieldIssue{issue("start_u", "internal_error", "Rack occupancy could not be checked.")}
			}
			if len(found) > 0 {
				return plan, []inventory.FieldIssue{issue("start_u", "rack_occupied", "The requested rack units are occupied.")}
			}
			plan.rack, plan.startU, plan.face = &rack, *in.StartU, face
			plan.changed = append(plan.changed, "placement")
		}
	}

	switch {
	case plan.existing == nil:
		plan.action = "create"
	case len(plan.changed) > 0:
		plan.action = "update"
	default:
		plan.action = "unchanged"
	}
	return plan, nil
}

func diffDevice(e store.Device, f inventory.DeviceFields) []string {
	var out []string
	eq := func(a, b *string) bool { return (a == nil && b == nil) || (a != nil && b != nil && *a == *b) }
	if e.Name != f.Name {
		out = append(out, "name")
	}
	if !eq(e.AssetTag, f.AssetTag) {
		out = append(out, "asset_tag")
	}
	if !eq(e.SerialNumber, f.SerialNumber) {
		out = append(out, "serial_number")
	}
	if e.SerialVerified != f.SerialVerified {
		out = append(out, "serial_verified")
	}
	if !eq(e.OwnerLabel, f.OwnerLabel) {
		out = append(out, "owner_label")
	}
	if !eq(e.MountingNote, f.MountingNote) {
		out = append(out, "mounting_note")
	}
	if !eq(e.Notes, f.Notes) {
		out = append(out, "notes")
	}
	return out
}

func (a *api) stageInventoryImport(w http.ResponseWriter, r *http.Request) {
	_, p := authFrom(r.Context())
	if !p.CanAnywhere(auth.PermInventoryWrite) {
		a.deny(w, r, auth.PermInventoryWrite, nil)
		return
	}
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/csv") {
		WriteError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send the file as text/csv.", nil)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImportBytes))
	if err != nil {
		WriteError(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "The file is larger than 1 MiB.", nil)
		return
	}
	rows, fe := parseCSV(raw)
	if fe != nil {
		invalid(w, r, fe.field, fe.msg)
		return
	}
	q := a.d.Auth.Queries()
	seen := map[string]int{}
	dup := func(row *importRow, key, field string) {
		if key == "" {
			return
		}
		if first, ok := seen[key]; ok {
			row.Issues = append(row.Issues, issue(field, "duplicate_in_file", "Also used by row "+strconv.Itoa(first)+" of this file."))
			return
		}
		seen[key] = row.Row
	}
	// Placements planned by earlier rows of this file, so two rows cannot
	// claim the same units before anything is committed.
	type claim struct {
		rack  uuid.UUID
		face  string
		span  inventory.Span
		first int
	}
	var claims []claim
	for i := range rows {
		row := &rows[i]
		if len(row.Issues) == 0 {
			if row.Input.AssetTag != nil {
				dup(row, "tag:"+strings.ToLower(*row.Input.AssetTag), "asset_tag")
			}
			dup(row, "name:"+row.Input.SiteCode+":"+strings.ToLower(row.Input.Name), "name")
		}
		if len(row.Issues) == 0 {
			plan, issues := resolveRow(r.Context(), q, p, row.Input)
			row.Issues = append(row.Issues, issues...)
			row.ChangedFields = plan.changed
			if len(issues) == 0 && plan.rack != nil {
				span := inventory.NewSpan(plan.startU, plan.typ.HeightU)
				for _, c := range claims {
					if c.rack == plan.rack.ID && lanesOverlap(c.face, plan.face) && c.span.Start <= span.End && span.Start <= c.span.End {
						row.Issues = append(row.Issues, issue("start_u", "rack_occupied", "Overlaps the rack units of row "+strconv.Itoa(c.first)+" of this file."))
						break
					}
				}
				if len(row.Issues) == 0 {
					claims = append(claims, claim{rack: plan.rack.ID, face: plan.face, span: span, first: row.Row})
				}
			}
			if len(row.Issues) == 0 {
				row.Action = plan.action
			}
		}
		if len(row.Issues) > 0 {
			row.Action = "invalid"
		}
	}
	rowsJSON, _ := json.Marshal(rows)
	sumJSON, _ := json.Marshal(summarize(rows))
	rec, err := q.CreateInventoryImport(r.Context(), store.CreateInventoryImportParams{CreatedBy: p.UserID, Rows: rowsJSON, Summary: sumJSON,
		ExpiresAt: time.Now().Add(importTTL)})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	dto, err := toImportDTO(rec)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, dto)
}

// ownImport loads an import the caller staged; anyone else gets 404.
func (a *api) ownImport(w http.ResponseWriter, r *http.Request, q *store.Queries, lock bool) (store.InventoryImport, bool) {
	id, ok := parseID(w, r, "importID")
	if !ok {
		return store.InventoryImport{}, false
	}
	_, p := authFrom(r.Context())
	var rec store.InventoryImport
	var err error
	if lock {
		rec, err = q.LockInventoryImport(r.Context(), id)
	} else {
		rec, err = q.GetInventoryImport(r.Context(), id)
	}
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && rec.CreatedBy != p.UserID) {
		notFound(w, r)
		return rec, false
	}
	if err != nil {
		a.internal(w, r, err)
		return rec, false
	}
	return rec, true
}

func (a *api) getInventoryImport(w http.ResponseWriter, r *http.Request) {
	rec, ok := a.ownImport(w, r, a.d.Auth.Queries(), false)
	if !ok {
		return
	}
	dto, err := toImportDTO(rec)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

type commitImportRequest struct {
	IdempotencyKey string `json:"idempotency_key"`
	Rows           []int  `json:"rows"`
}

func (a *api) commitInventoryImport(w http.ResponseWriter, r *http.Request) {
	var req commitImportRequest
	if !decode(w, r, &req) {
		return
	}
	if n := len(req.IdempotencyKey); n < 8 || n > 128 {
		invalid(w, r, "idempotency_key", "Idempotency key must be 8 to 128 characters.")
		return
	}
	_, p := authFrom(r.Context())
	selected := map[int]bool{}
	for _, n := range req.Rows {
		selected[n] = true
	}
	var out store.InventoryImport
	err := pgx.BeginFunc(r.Context(), a.d.Pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		rec, ok := a.ownImport(w, r, q, true)
		if !ok {
			return errResponded
		}
		if rec.Status == "committed" {
			if rec.IdempotencyKey != nil && *rec.IdempotencyKey == req.IdempotencyKey {
				out = rec
				return nil
			}
			WriteError(w, r, http.StatusConflict, "import_already_committed", "This import was already committed.", nil)
			return errResponded
		}
		if time.Now().After(rec.ExpiresAt) {
			WriteError(w, r, http.StatusConflict, "import_expired", "The preview expired. Upload the file again.", nil)
			return errResponded
		}
		var rows []importRow
		if err := json.Unmarshal(rec.Rows, &rows); err != nil {
			return err
		}
		appliedCount := 0
		for i := range rows {
			row := &rows[i]
			outcome := "skipped"
			row.Outcome = &outcome
			if row.Action == "invalid" || (len(selected) > 0 && !selected[row.Row]) {
				continue
			}
			res, err := a.applyImportRow(r, tx, p, row)
			if err != nil {
				return err
			}
			row.Outcome, row.Applied = &res.outcome, res.applied
			if res.issue != nil {
				row.Issues = append(row.Issues, *res.issue)
			}
			if res.applied {
				appliedCount++
			}
		}
		resultJSON, _ := json.Marshal(rows)
		var err error
		out, err = q.MarkInventoryImportCommitted(r.Context(), store.MarkInventoryImportCommittedParams{ID: rec.ID, Result: resultJSON,
			IdempotencyKey: &req.IdempotencyKey})
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "imports.commit", "import", rec.ID, nil, map[string]any{"rows": len(rows), "applied": appliedCount})
	})
	if err == errResponded {
		return
	}
	if err != nil {
		a.fail(w, r, err)
		return
	}
	dto, err := toImportDTO(out)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

// errResponded marks that the handler already wrote the HTTP answer.
var errResponded = errors.New("response written")

type rowResult struct {
	outcome string
	applied bool
	issue   *inventory.FieldIssue
}

// applyImportRow re-resolves the row against current data and applies it in
// a savepoint, so one failing row never undoes the others.
func (a *api) applyImportRow(r *http.Request, tx pgx.Tx, p *auth.Principal, row *importRow) (rowResult, error) {
	ctx := r.Context()
	q := store.New(tx)
	plan, issues := resolveRow(ctx, q, p, row.Input)
	if len(issues) > 0 {
		return rowResult{outcome: "failed", issue: &issues[0]}, nil
	}
	if plan.action == "unchanged" {
		return rowResult{outcome: "unchanged"}, nil
	}
	var outcome string
	err := withSavepoint(ctx, tx, func(sq *store.Queries) error {
		var dev store.Device
		f := plan.fields
		switch plan.action {
		case "create":
			var err error
			dev, err = sq.CreateDevice(ctx, store.CreateDeviceParams{Name: f.Name, AssetTag: f.AssetTag, SerialNumber: f.SerialNumber,
				SerialVerified: f.SerialVerified, TypeID: plan.typ.ID, ManufacturerID: plan.typ.ManufacturerID, SiteID: plan.site.ID,
				Lifecycle: f.Lifecycle, OwnerLabel: f.OwnerLabel, MountingNote: f.MountingNote, Notes: f.Notes})
			if err != nil {
				return err
			}
			outcome = "created"
			if _, err := sq.InstantiateInterfaceTemplates(ctx, store.InstantiateInterfaceTemplatesParams{DeviceID: dev.ID, SiteID: plan.site.ID, TypeID: plan.typ.ID}); err != nil {
				return err
			}
			if err := a.recordAudit(r, sq, "devices.create", "device", dev.ID, &plan.site.ID, map[string]any{"name": dev.Name, "source": "import"}); err != nil {
				return err
			}
		case "update":
			cur, err := sq.LockDevice(ctx, plan.existing.ID)
			if err != nil {
				return err
			}
			dev = cur
			if hasFieldChange(plan.changed) {
				dev, err = sq.UpdateDevice(ctx, store.UpdateDeviceParams{ID: cur.ID, Name: f.Name, AssetTag: f.AssetTag, SerialNumber: f.SerialNumber,
					SerialVerified: f.SerialVerified, OwnerLabel: f.OwnerLabel, MountingNote: f.MountingNote, Notes: f.Notes,
					RowVersion: cur.RowVersion})
				if err != nil {
					return err
				}
				if err := a.recordAudit(r, sq, "devices.update", "device", dev.ID, &plan.site.ID, map[string]any{"name": dev.Name, "source": "import", "changed": plan.changed}); err != nil {
					return err
				}
			}
			outcome = "updated"
		}
		if plan.rack != nil {
			res, err := inventory.PlaceTx(ctx, sq, inventory.PlaceInput{DeviceID: dev.ID, RackID: plan.rack.ID, StartU: plan.startU, Face: plan.face,
				ExpectedVersion: dev.RowVersion, Reason: "inventory import", ActorID: p.UserID})
			if err != nil {
				return err
			}
			if err := a.recordAudit(r, sq, "devices.place", "device", dev.ID, &plan.site.ID,
				map[string]any{"rack_id": plan.rack.ID.String(), "start_u": res.Placement.StartU, "source": "import"}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		var de *inventory.Error
		if errors.As(err, &de) {
			return rowResult{outcome: "failed", issue: &inventory.FieldIssue{Field: "start_u", Code: de.Code, Message: de.Message}}, nil
		}
		if c, name := pgViolation(err); c == "23505" {
			code := map[string]string{"devices_asset_tag_unique": "asset_tag_taken", "devices_serial_verified_unique": "serial_taken", "devices_name_site_unique": "device_name_taken"}[name]
			if code != "" {
				return rowResult{outcome: "failed", issue: &inventory.FieldIssue{Field: "name", Code: code, Message: "A device with this identity already exists."}}, nil
			}
		}
		return rowResult{}, err
	}
	return rowResult{outcome: outcome, applied: true}, nil
}

func hasFieldChange(changed []string) bool {
	for _, c := range changed {
		if c != "placement" {
			return true
		}
	}
	return false
}

// withSavepoint runs fn in a nested transaction. A failure rolls back only
// that nested work.
func withSavepoint(ctx context.Context, tx pgx.Tx, fn func(*store.Queries) error) error {
	sp, err := tx.Begin(ctx)
	if err != nil {
		return err
	}
	if err := fn(store.New(sp)); err != nil {
		_ = sp.Rollback(ctx)
		return err
	}
	return sp.Commit(ctx)
}

// lanesOverlap reports whether two faces share a physical lane.
func lanesOverlap(a, b string) bool {
	return a == inventory.FaceFull || b == inventory.FaceFull || a == b
}
