package httpapi

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"invenio/backend/internal/inventory"
	"invenio/backend/internal/store"
)

type reservationDTO struct {
	ID        string     `json:"id"`
	RackID    string     `json:"rack_id"`
	StartU    int32      `json:"start_u"`
	HeightU   int32      `json:"height_u"`
	Face      string     `json:"face"`
	Reason    string     `json:"reason"`
	ExpiresAt *time.Time `json:"expires_at"`
	Status    string     `json:"status"`
	CreatedAt time.Time  `json:"created_at"`
}

func toReservationDTO(m store.RackReservation) reservationDTO {
	return reservationDTO{ID: m.ID.String(), RackID: m.RackID.String(), StartU: m.StartU, HeightU: m.HeightU, Face: m.Face,
		Reason: m.Reason, ExpiresAt: m.ExpiresAt, Status: m.Status, CreatedAt: m.CreatedAt}
}

type elevationPlacementDTO struct {
	PlacementID      string  `json:"placement_id"`
	DeviceID         string  `json:"device_id"`
	DeviceName       string  `json:"device_name"`
	Lifecycle        string  `json:"lifecycle"`
	AssetTag         *string `json:"asset_tag"`
	ManufacturerName string  `json:"manufacturer_name"`
	TypeModel        string  `json:"type_model"`
	Category         string  `json:"category"`
	StartU           int32   `json:"start_u"`
	HeightU          int32   `json:"height_u"`
	Face             string  `json:"face"`
}

type elevationUnplacedDTO struct {
	DeviceID         string  `json:"device_id"`
	DeviceName       string  `json:"device_name"`
	Lifecycle        string  `json:"lifecycle"`
	MountingNote     *string `json:"mounting_note"`
	TypeModel        string  `json:"type_model"`
	Category         string  `json:"category"`
	ManufacturerName string  `json:"manufacturer_name"`
}

type elevationDTO struct {
	Rack           rackDTO                 `json:"rack"`
	Placements     []elevationPlacementDTO `json:"placements"`
	Reservations   []reservationDTO        `json:"reservations"`
	NonRackDevices []elevationUnplacedDTO  `json:"non_rack_devices"`
	FreeU          int32                   `json:"free_u"`
}

func (a *api) rackElevation(w http.ResponseWriter, r *http.Request) {
	rk, ok := a.loadRack(w, r)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	placements, err := q.ListRackPlacements(r.Context(), rk.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	reservations, err := q.ListActiveReservations(r.Context(), rk.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	unplaced, err := q.ListRackUnplacedDevices(r.Context(), rk.SiteID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := elevationDTO{Rack: toRackDTO(rk), Placements: []elevationPlacementDTO{}, Reservations: []reservationDTO{}, NonRackDevices: []elevationUnplacedDTO{}}
	var spans []inventory.Span
	for _, p := range placements {
		out.Placements = append(out.Placements, elevationPlacementDTO{PlacementID: p.PlacementID.String(), DeviceID: p.DeviceID.String(),
			DeviceName: p.DeviceName, Lifecycle: p.Lifecycle, AssetTag: p.AssetTag, ManufacturerName: p.ManufacturerName,
			TypeModel: p.TypeModel, Category: p.Category, StartU: p.StartU, HeightU: p.HeightU, Face: p.Face})
		spans = append(spans, inventory.NewSpan(p.StartU, p.HeightU))
	}
	for _, rv := range reservations {
		out.Reservations = append(out.Reservations, toReservationDTO(rv))
		spans = append(spans, inventory.NewSpan(rv.StartU, rv.HeightU))
	}
	for _, u := range unplaced {
		out.NonRackDevices = append(out.NonRackDevices, elevationUnplacedDTO{DeviceID: u.ID.String(), DeviceName: u.Name,
			Lifecycle: u.Lifecycle, MountingNote: u.MountingNote, TypeModel: u.TypeModel, Category: u.Category, ManufacturerName: u.ManufacturerName})
	}
	out.FreeU = inventory.FreeUnits(rk.HeightU, spans)
	writeJSON(w, http.StatusOK, out)
}

type createReservationRequest struct {
	StartU    int32      `json:"start_u"`
	HeightU   int32      `json:"height_u"`
	Face      string     `json:"face"`
	Reason    string     `json:"reason"`
	ExpiresAt *time.Time `json:"expires_at"`
}

func (a *api) createReservation(w http.ResponseWriter, r *http.Request) {
	rk, ok := a.loadRack(w, r)
	if !ok || !a.canWrite(w, r, rk.SiteID) {
		return
	}
	var req createReservationRequest
	if !decode(w, r, &req) {
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(req.Reason); n < 1 || n > 500 {
		invalid(w, r, "reason", "Reason must be 1 to 500 characters.")
		return
	}
	_, p := authFrom(r.Context())
	res, err := a.inv.Reserve(r.Context(), inventory.ReserveInput{RackID: rk.ID, StartU: req.StartU, HeightU: req.HeightU,
		Face: req.Face, Reason: req.Reason, ExpiresAt: req.ExpiresAt, ActorID: p.UserID},
		func(q *store.Queries, rs inventory.ReserveResult) error {
			return a.recordAudit(r, q, "racks.reserve", "rack", rk.ID, &rs.SiteID,
				map[string]any{"reservation_id": rs.Reservation.ID.String(), "start_u": rs.Reservation.StartU, "height_u": rs.Reservation.HeightU, "face": rs.Reservation.Face})
		})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, toReservationDTO(res.Reservation))
}

func (a *api) releaseReservation(w http.ResponseWriter, r *http.Request) {
	rk, ok := a.loadRack(w, r)
	if !ok || !a.canWrite(w, r, rk.SiteID) {
		return
	}
	rid, ok := parseID(w, r, "reservationID")
	if !ok {
		return
	}
	_, p := authFrom(r.Context())
	res, err := a.inv.ReleaseReservation(r.Context(), rk.ID, rid, p.UserID, func(q *store.Queries, rs inventory.ReserveResult) error {
		return a.recordAudit(r, q, "racks.release_reservation", "rack", rk.ID, &rs.SiteID, map[string]any{"reservation_id": rid.String()})
	})
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, toReservationDTO(res.Reservation))
}

type historyDTO struct {
	ID           int64      `json:"id"`
	DeviceID     string     `json:"device_id"`
	DeviceName   *string    `json:"device_name"`
	Kind         string     `json:"kind"`
	FromRackID   *uuid.UUID `json:"from_rack_id"`
	FromRackCode *string    `json:"from_rack_code"`
	FromStartU   *int32     `json:"from_start_u"`
	FromHeightU  *int32     `json:"from_height_u"`
	FromFace     *string    `json:"from_face"`
	ToRackID     *uuid.UUID `json:"to_rack_id"`
	ToRackCode   *string    `json:"to_rack_code"`
	ToStartU     *int32     `json:"to_start_u"`
	ToHeightU    *int32     `json:"to_height_u"`
	ToFace       *string    `json:"to_face"`
	Reason       string     `json:"reason"`
	ActorName    *string    `json:"actor_username"`
	OccurredAt   time.Time  `json:"occurred_at"`
}

func (a *api) rackPlacementHistory(w http.ResponseWriter, r *http.Request) {
	rk, ok := a.loadRack(w, r)
	if !ok {
		return
	}
	before, ok := numericCursor(w, r)
	if !ok {
		return
	}
	limit := pageLimit(r)
	rows, err := a.d.Auth.Queries().ListPlacementHistoryByRack(r.Context(), store.ListPlacementHistoryByRackParams{
		RackID: rk.ID, BeforeID: before, PageLimit: limit + 1})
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
		name := h.DeviceName
		out.Items = append(out.Items, historyDTO{ID: h.ID, DeviceID: h.DeviceID.String(), DeviceName: &name, Kind: h.Kind,
			FromRackID: h.FromRackID, FromRackCode: h.FromRackCode, FromStartU: h.FromStartU, FromHeightU: h.FromHeightU, FromFace: h.FromFace,
			ToRackID: h.ToRackID, ToRackCode: h.ToRackCode, ToStartU: h.ToStartU, ToHeightU: h.ToHeightU, ToFace: h.ToFace,
			Reason: h.Reason, ActorName: h.ActorUsername, OccurredAt: h.OccurredAt})
	}
	writeJSON(w, http.StatusOK, out)
}
