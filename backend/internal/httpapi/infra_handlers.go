package httpapi

import (
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/audit"
	"invenio/backend/internal/auth"
	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

var unitCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9._-]{0,31}$`)

// recordAudit writes an audit row for a successful change inside tx.
func (a *api) recordAudit(r *http.Request, q *store.Queries, action, entityType string, entityID uuid.UUID, site *uuid.UUID, details map[string]any) error {
	_, p := authFrom(r.Context())
	m := a.meta(r)
	return audit.Record(r.Context(), q, audit.Event{ActorID: &p.UserID, ActorUsername: p.Username, Action: action,
		EntityType: entityType, EntityID: entityID.String(), SiteID: site, Result: audit.Success,
		RequestID: m.RequestID, IP: m.IP, Details: details})
}

func (a *api) inTx(r *http.Request, fn func(q *store.Queries) error) error {
	return pgx.BeginFunc(r.Context(), a.d.Pool, func(tx pgx.Tx) error { return fn(store.New(tx)) })
}

// ---- Sites (update) --------------------------------------------------------

type updateSiteRequest struct {
	RowVersion     int32            `json:"row_version"`
	Name           *string          `json:"name"`
	Timezone       *string          `json:"timezone"`
	Address        optional[string] `json:"address"`
	Status         *string          `json:"status"`
	AllowHalfDepth *bool            `json:"allow_half_depth"`
}

func (a *api) updateSite(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "siteID")
	if !ok || !a.canWrite(w, r, id) {
		return
	}
	var req updateSiteRequest
	if !decode(w, r, &req) {
		return
	}
	var out store.Site
	err := a.inTx(r, func(q *store.Queries) error {
		cur, err := q.LockSite(r.Context(), id)
		if err != nil {
			return err
		}
		name, tz, status, half := cur.Name, cur.Timezone, cur.Status, cur.AllowHalfDepth
		if req.Name != nil {
			name = strings.TrimSpace(*req.Name)
		}
		if req.Timezone != nil {
			tz = *req.Timezone
		}
		if req.Status != nil {
			status = *req.Status
		}
		if req.AllowHalfDepth != nil {
			half = *req.AllowHalfDepth
		}
		address := req.Address.or(cur.Address)
		switch {
		case name == "" || utf8.RuneCountInString(name) > 200:
			return &fieldError{"name", "Name must be 1 to 200 characters."}
		case !validTimezone(tz):
			return &fieldError{"timezone", "Timezone must be an IANA name such as Asia/Jakarta."}
		case status != "planned" && status != "active" && status != "decommissioned":
			return &fieldError{"status", "Status must be planned, active or decommissioned."}
		}
		out, err = q.UpdateSite(r.Context(), store.UpdateSiteParams{ID: id, Name: name, Timezone: tz, Address: address,
			Status: status, AllowHalfDepth: half, RowVersion: req.RowVersion})
		if err == pgx.ErrNoRows {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "sites.update", "site", id, &id, map[string]any{"code": out.Code, "allow_half_depth": half, "status": status})
	})
	a.finish(w, r, err, http.StatusOK, func() any { return toSiteDTO(out) })
}

// fieldError is a validation failure found inside a transaction.
type fieldError struct{ field, msg string }

func (e *fieldError) Error() string { return e.field + ": " + e.msg }

type staleRowError struct{}

func (staleRowError) Error() string { return "stale row version" }

var errStaleRow error = staleRowError{}

// finish writes the success body or maps a transaction error. It is the one
// place where in-transaction sentinel errors become HTTP answers.
func (a *api) finish(w http.ResponseWriter, r *http.Request, err error, status int, body func() any) {
	if err == nil {
		writeJSON(w, status, body())
		return
	}
	var fe *fieldError
	switch {
	case err == errStaleRow:
		staleVersion(w, r)
	case asFieldError(err, &fe):
		invalid(w, r, fe.field, fe.msg)
	case err == pgx.ErrNoRows:
		notFound(w, r)
	default:
		a.fail(w, r, err)
	}
}

func asFieldError(err error, target **fieldError) bool {
	fe, ok := err.(*fieldError)
	if ok {
		*target = fe
	}
	return ok
}

// ---- Rooms -----------------------------------------------------------------

type roomDTO struct {
	ID         string    `json:"id"`
	SiteID     string    `json:"site_id"`
	Code       string    `json:"code"`
	Name       string    `json:"name"`
	RowVersion int32     `json:"row_version"`
	CreatedAt  time.Time `json:"created_at"`
}

func toRoomDTO(m store.Room) roomDTO {
	return roomDTO{ID: m.ID.String(), SiteID: m.SiteID.String(), Code: m.Code, Name: m.Name, RowVersion: m.RowVersion, CreatedAt: m.CreatedAt}
}

func (a *api) siteFilter(w http.ResponseWriter, r *http.Request, name string) (*uuid.UUID, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return nil, true
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		invalid(w, r, name, "Must be a UUID.")
		return nil, false
	}
	return &id, true
}

func (a *api) listRooms(w http.ResponseWriter, r *http.Request) {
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
	rows, err := a.d.Auth.Queries().ListRooms(r.Context(), store.ListRoomsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites),
		SiteID: siteID, AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[roomDTO]{Items: []roomDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].Code, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toRoomDTO(m))
	}
	writeJSON(w, http.StatusOK, out)
}

type createRoomRequest struct {
	SiteID string `json:"site_id"`
	Code   string `json:"code"`
	Name   string `json:"name"`
}

func validName(s string) bool { n := utf8.RuneCountInString(s); return n >= 1 && n <= 200 }

func (a *api) createRoom(w http.ResponseWriter, r *http.Request) {
	var req createRoomRequest
	if !decode(w, r, &req) {
		return
	}
	siteID, err := uuid.Parse(req.SiteID)
	if err != nil {
		invalid(w, r, "site_id", "Choose a site.")
		return
	}
	if !a.canWrite(w, r, siteID) {
		return
	}
	req.Code, req.Name = strings.ToUpper(strings.TrimSpace(req.Code)), strings.TrimSpace(req.Name)
	switch {
	case !unitCodePattern.MatchString(req.Code):
		invalid(w, r, "code", "Code must be 1 to 32 characters: A-Z, 0-9, dot, underscore and hyphen.")
		return
	case !validName(req.Name):
		invalid(w, r, "name", "Name must be 1 to 200 characters.")
		return
	}
	var room store.Room
	err = a.inTx(r, func(q *store.Queries) error {
		if _, err := q.GetSite(r.Context(), siteID); err != nil {
			return err
		}
		var err error
		room, err = q.CreateRoom(r.Context(), store.CreateRoomParams{SiteID: siteID, Code: req.Code, Name: req.Name})
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "rooms.create", "room", room.ID, &siteID, map[string]any{"code": room.Code})
	})
	if conflictOn(w, r, err, "rooms_site_code_unique", "room_code_taken", "A room with this code already exists in the site.", map[string]any{"code": req.Code}) {
		return
	}
	a.finish(w, r, err, http.StatusCreated, func() any { return toRoomDTO(room) })
}

type updateRoomRequest struct {
	RowVersion int32  `json:"row_version"`
	Name       string `json:"name"`
}

func (a *api) updateRoom(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "roomID")
	if !ok {
		return
	}
	cur, err := a.d.Auth.Queries().GetRoom(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, cur.SiteID)) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req updateRoomRequest
	if !decode(w, r, &req) {
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if !validName(req.Name) {
		invalid(w, r, "name", "Name must be 1 to 200 characters.")
		return
	}
	var out store.Room
	err = a.inTx(r, func(q *store.Queries) error {
		var err error
		out, err = q.UpdateRoom(r.Context(), store.UpdateRoomParams{ID: id, Name: req.Name, RowVersion: req.RowVersion})
		if err == pgx.ErrNoRows {
			return errStaleRow
		}
		if err != nil {
			return err
		}
		return a.recordAudit(r, q, "rooms.update", "room", id, &cur.SiteID, map[string]any{"code": out.Code})
	})
	a.finish(w, r, err, http.StatusOK, func() any { return toRoomDTO(out) })
}

// canRead2 is canRead without writing a response.
func (a *api) canRead2(r *http.Request, site uuid.UUID) bool {
	_, p := authFrom(r.Context())
	return p.Can(auth.PermInventoryRead, site)
}

// ---- Racks -----------------------------------------------------------------

type rackDTO struct {
	ID            string    `json:"id"`
	SiteID        string    `json:"site_id"`
	RoomID        string    `json:"room_id"`
	RoomCode      string    `json:"room_code"`
	RoomName      string    `json:"room_name"`
	Code          string    `json:"code"`
	Name          string    `json:"name"`
	HeightU       int32     `json:"height_u"`
	RatedPowerW   *int32    `json:"rated_power_w"`
	RatedCurrentA *float64  `json:"rated_current_a"`
	WidthMm       *int32    `json:"width_mm"`
	DepthMm       *int32    `json:"depth_mm"`
	Numbering     string    `json:"numbering"`
	Status        string    `json:"status"`
	RowVersion    int32     `json:"row_version"`
	UsedU         int32     `json:"used_u"`
	ReservedU     int32     `json:"reserved_u"`
	DeviceCount   int32     `json:"device_count"`
	CreatedAt     time.Time `json:"created_at"`
}

func toRackDTO(m store.GetRackSummaryRow) rackDTO {
	return rackDTO{ID: m.ID.String(), SiteID: m.SiteID.String(), RoomID: m.RoomID.String(), RoomCode: m.RoomCode, RoomName: m.RoomName,
		Code: m.Code, Name: m.Name, HeightU: m.HeightU, RatedPowerW: m.RatedPowerW, RatedCurrentA: m.RatedCurrentA, WidthMm: m.WidthMm, DepthMm: m.DepthMm,
		Numbering: m.Numbering, Status: m.Status, RowVersion: m.RowVersion, UsedU: m.UsedU, ReservedU: m.ReservedU,
		DeviceCount: m.DeviceCount, CreatedAt: m.CreatedAt}
}

func (a *api) listRacks(w http.ResponseWriter, r *http.Request) {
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
	roomID, ok := a.siteFilter(w, r, "room_id")
	if !ok {
		return
	}
	key, after, ok := readCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListRacks(r.Context(), store.ListRacksParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites),
		SiteID: siteID, RoomID: roomID, IncludeArchived: r.URL.Query().Get("include_archived") == "true",
		AfterKey: key, AfterID: after, PageLimit: limit + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := page[rackDTO]{Items: []rackDTO{}}
	for i, m := range rows {
		if int32(i) == limit {
			c := encodeCursor(rows[i-1].Code, rows[i-1].ID)
			out.NextCursor = &c
			break
		}
		out.Items = append(out.Items, toRackDTO(store.GetRackSummaryRow(m)))
	}
	writeJSON(w, http.StatusOK, out)
}

type createRackRequest struct {
	RoomID        string   `json:"room_id"`
	Code          string   `json:"code"`
	Name          string   `json:"name"`
	HeightU       int32    `json:"height_u"`
	RatedPowerW   *int32   `json:"rated_power_w"`
	RatedCurrentA *float64 `json:"rated_current_a"`
	WidthMm       *int32   `json:"width_mm"`
	DepthMm       *int32   `json:"depth_mm"`
	Numbering     string   `json:"numbering"`
}

func validateRackFields(w http.ResponseWriter, r *http.Request, name string, height int32, power, width, depth *int32, numbering string) bool {
	switch {
	case !validName(name):
		invalid(w, r, "name", "Name must be 1 to 200 characters.")
	case height < 1 || height > 100:
		invalid(w, r, "height_u", "Height must be between 1 and 100 U.")
	case power != nil && *power < 1:
		invalid(w, r, "rated_power_w", "Rated power must be a positive number of watts.")
	case width != nil && (*width < 100 || *width > 2000):
		invalid(w, r, "width_mm", "Width must be between 100 and 2000 mm.")
	case depth != nil && (*depth < 100 || *depth > 3000):
		invalid(w, r, "depth_mm", "Depth must be between 100 and 3000 mm.")
	case numbering != "bottom_up" && numbering != "top_down":
		invalid(w, r, "numbering", "Numbering must be bottom_up or top_down.")
	default:
		return true
	}
	return false
}

// validRackCurrent checks the hand-entered ampere limit of a rack.
func validRackCurrent(w http.ResponseWriter, r *http.Request, amps *float64) bool {
	if amps != nil && (*amps <= 0 || *amps > 1000) {
		invalid(w, r, "rated_current_a", "Current limit must be above 0 and at most 1000 A.")
		return false
	}
	return true
}

func (a *api) createRack(w http.ResponseWriter, r *http.Request) {
	var req createRackRequest
	if !decode(w, r, &req) {
		return
	}
	roomID, err := uuid.Parse(req.RoomID)
	if err != nil {
		invalid(w, r, "room_id", "Choose a room.")
		return
	}
	room, err := a.d.Auth.Queries().GetRoom(r.Context(), roomID)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, room.SiteID)) {
		notFound(w, r)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if !a.canWrite(w, r, room.SiteID) {
		return
	}
	req.Code, req.Name = strings.ToUpper(strings.TrimSpace(req.Code)), strings.TrimSpace(req.Name)
	if req.Numbering == "" {
		req.Numbering = "bottom_up"
	}
	if !unitCodePattern.MatchString(req.Code) {
		invalid(w, r, "code", "Code must be 1 to 32 characters: A-Z, 0-9, dot, underscore and hyphen.")
		return
	}
	if !validateRackFields(w, r, req.Name, req.HeightU, req.RatedPowerW, req.WidthMm, req.DepthMm, req.Numbering) || !validRackCurrent(w, r, req.RatedCurrentA) {
		return
	}
	var out store.GetRackSummaryRow
	err = a.inTx(r, func(q *store.Queries) error {
		rk, err := q.CreateRack(r.Context(), store.CreateRackParams{RoomID: roomID, SiteID: room.SiteID, Code: req.Code, Name: req.Name,
			HeightU: req.HeightU, RatedPowerW: req.RatedPowerW, WidthMm: req.WidthMm, DepthMm: req.DepthMm, Numbering: req.Numbering, RatedCurrentA: req.RatedCurrentA})
		if err != nil {
			return err
		}
		if out, err = q.GetRackSummary(r.Context(), rk.ID); err != nil {
			return err
		}
		return a.recordAudit(r, q, "racks.create", "rack", rk.ID, &room.SiteID, map[string]any{"code": rk.Code, "height_u": rk.HeightU})
	})
	if conflictOn(w, r, err, "racks_room_code_unique", "rack_code_taken", "A rack with this code already exists in the room.", map[string]any{"code": req.Code}) {
		return
	}
	a.finish(w, r, err, http.StatusCreated, func() any { return toRackDTO(out) })
}

// loadRack returns the rack summary when the caller may read its site.
func (a *api) loadRack(w http.ResponseWriter, r *http.Request) (store.GetRackSummaryRow, bool) {
	id, ok := parseID(w, r, "rackID")
	if !ok {
		return store.GetRackSummaryRow{}, false
	}
	rk, err := a.d.Auth.Queries().GetRackSummary(r.Context(), id)
	if err == pgx.ErrNoRows || (err == nil && !a.canRead2(r, rk.SiteID)) {
		notFound(w, r)
		return rk, false
	}
	if err != nil {
		a.internal(w, r, err)
		return rk, false
	}
	return rk, true
}

func (a *api) getRack(w http.ResponseWriter, r *http.Request) {
	if rk, ok := a.loadRack(w, r); ok {
		writeJSON(w, http.StatusOK, toRackDTO(rk))
	}
}

type updateRackRequest struct {
	RowVersion    int32             `json:"row_version"`
	Name          *string           `json:"name"`
	HeightU       *int32            `json:"height_u"`
	RatedPowerW   optional[int32]   `json:"rated_power_w"`
	RatedCurrentA optional[float64] `json:"rated_current_a"`
	WidthMm       optional[int32]   `json:"width_mm"`
	DepthMm       optional[int32]   `json:"depth_mm"`
	Numbering     *string           `json:"numbering"`
	Status        *string           `json:"status"`
}

func (a *api) updateRack(w http.ResponseWriter, r *http.Request) {
	cur, ok := a.loadRack(w, r)
	if !ok || !a.canWrite(w, r, cur.SiteID) {
		return
	}
	var req updateRackRequest
	if !decode(w, r, &req) {
		return
	}
	in := inventory.RackUpdate{RackID: cur.ID, ExpectedVersion: req.RowVersion, Name: cur.Name, HeightU: cur.HeightU,
		RatedPowerW: req.RatedPowerW.or(cur.RatedPowerW), RatedCurrentA: req.RatedCurrentA.or(cur.RatedCurrentA), WidthMm: req.WidthMm.or(cur.WidthMm), DepthMm: req.DepthMm.or(cur.DepthMm),
		Numbering: cur.Numbering, Status: cur.Status}
	if req.Name != nil {
		in.Name = strings.TrimSpace(*req.Name)
	}
	if req.HeightU != nil {
		in.HeightU = *req.HeightU
	}
	if req.Numbering != nil {
		in.Numbering = *req.Numbering
	}
	if req.Status != nil {
		if *req.Status != "active" && *req.Status != "archived" {
			invalid(w, r, "status", "Status must be active or archived.")
			return
		}
		in.Status = *req.Status
	}
	if !validateRackFields(w, r, in.Name, in.HeightU, in.RatedPowerW, in.WidthMm, in.DepthMm, in.Numbering) || !validRackCurrent(w, r, in.RatedCurrentA) {
		return
	}
	updated, err := a.inv.UpdateRack(r.Context(), in, func(q *store.Queries, rk store.Rack) error {
		return a.recordAudit(r, q, "racks.update", "rack", rk.ID, &rk.SiteID,
			map[string]any{"code": rk.Code, "height_u": rk.HeightU, "status": rk.Status})
	})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sum, err := a.d.Auth.Queries().GetRackSummary(r.Context(), updated.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, toRackDTO(sum))
}
