package inventory

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/store"
)

// Service runs the multi-statement inventory transactions. Every method takes
// its row locks in a fixed order (device, then racks by id) so concurrent
// moves serialise instead of deadlocking.
type Service struct{ pool *pgxpool.Pool }

func NewService(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

// errDryRun aborts a transaction after validation succeeded.
// ErrDryRun is returned by PlaceTx after a dry-run validation succeeded; the
// caller rolls back its transaction or savepoint.
var ErrDryRun = errors.New("dry run")
var errDryRun = ErrDryRun

// Conflict describes one thing that already sits on the requested units.
type Conflict struct {
	Face              string  `json:"face"`
	StartU            int32   `json:"start_u"`
	EndU              int32   `json:"end_u"`
	DeviceID          *string `json:"device_id,omitempty"`
	DeviceName        *string `json:"device_name,omitempty"`
	ReservationReason *string `json:"reservation_reason,omitempty"`
}

func conflictsFrom(rows []store.ListConflictsRow) []Conflict {
	out := make([]Conflict, 0, len(rows))
	for _, r := range rows {
		c := Conflict{Face: r.Face, StartU: r.StartU, EndU: r.EndU, DeviceName: r.DeviceName, ReservationReason: r.ReservationReason}
		if r.DeviceID != nil {
			s := r.DeviceID.String()
			c.DeviceID = &s
		}
		out = append(out, c)
	}
	return out
}

func occupiedErr(rackID uuid.UUID, startU, heightU int32, conflicts []Conflict) *Error {
	return newErr(KindConflict, "rack_occupied", "The requested rack units are occupied.", map[string]any{
		"rack_id": rackID.String(), "start_u": startU, "height_u": heightU, "conflicts": conflicts})
}

// mapPgError turns database constraint violations that slip past the service
// checks into stable domain errors. Anything else is returned unchanged.
func mapPgError(err error) error {
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		return err
	}
	switch {
	case pg.Code == "23P01" && pg.ConstraintName == "rack_no_overlap":
		return newErr(KindConflict, "rack_occupied", "The requested rack units are occupied.", nil)
	case pg.Code == "23514" && pg.ConstraintName == "rack_occupancy_within_height":
		return newErr(KindInvalid, "rack_out_of_bounds", "The requested rack units are outside the rack.", nil)
	case pg.Code == "23514" && pg.ConstraintName == "rack_height_covers_occupancy":
		return newErr(KindConflict, "rack_has_occupancy", "The rack cannot shrink below its existing occupancy.", nil)
	case pg.Code == "23514" && pg.ConstraintName == "rack_archive_requires_empty":
		return newErr(KindConflict, "rack_not_empty", "Release every placement and reservation before archiving the rack.", nil)
	}
	return err
}

// expireReservations marks overdue reservations expired and frees their
// units in the same transaction that wants them. The rack must be locked.
func expireReservations(ctx context.Context, q *store.Queries, rackID uuid.UUID) error {
	ids, err := q.ExpireReservations(ctx, rackID)
	if err != nil || len(ids) == 0 {
		return err
	}
	return q.DeleteOccupancyForReservations(ctx, ids)
}

type PlaceInput struct {
	DeviceID        uuid.UUID
	RackID          uuid.UUID
	StartU          int32
	Face            string // front, rear or full; empty means full
	ExpectedVersion int32
	Reason          string
	ActorID         uuid.UUID
	DryRun          bool
}

type PlaceResult struct {
	Kind      string // "place" or "move"
	DryRun    bool
	Device    store.Device
	Placement store.RackPlacement
	From      *store.RackPlacement
	SiteID    uuid.UUID
}

// Place puts an unplaced device into a rack or moves a placed one. The whole
// move is one transaction: on any failure the old placement is untouched.
// inTx runs inside the transaction so the audit row commits with the change.
func (s *Service) Place(ctx context.Context, in PlaceInput, inTx func(*store.Queries, PlaceResult) error) (PlaceResult, error) {
	var res PlaceResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		var err error
		if res, err = PlaceTx(ctx, q, in); err != nil {
			return err
		}
		if inTx != nil {
			return inTx(q, res)
		}
		return nil
	})
	if errors.Is(err, errDryRun) {
		return PlaceResult{DryRun: true}, nil
	}
	if err != nil {
		return PlaceResult{}, mapPgError(err)
	}
	return res, nil
}

// PlaceTx is Place inside a transaction the caller owns (for example the
// import commit, which wraps each row in a savepoint). It returns errDryRun's
// public equivalent via PlaceResult.DryRun when in.DryRun is set; the caller
// must roll back in that case. Database constraint errors are mapped.
func PlaceTx(ctx context.Context, q *store.Queries, in PlaceInput) (PlaceResult, error) {
	res, err := placeCore(ctx, q, in)
	if errors.Is(err, errDryRun) {
		return PlaceResult{DryRun: true}, errDryRun
	}
	if err != nil {
		return PlaceResult{}, mapPgError(err)
	}
	return res, nil
}

func placeCore(ctx context.Context, q *store.Queries, in PlaceInput) (PlaceResult, error) {
	var res PlaceResult
	err := func() error {
		dev, err := q.LockDevice(ctx, in.DeviceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return errDeviceNotFound
		}
		if err != nil {
			return err
		}
		if dev.ArchivedAt != nil {
			return newErr(KindConflict, "device_archived", "An archived device cannot be placed.", nil)
		}
		if dev.RowVersion != in.ExpectedVersion {
			return errStale
		}
		typ, err := q.GetDeviceType(ctx, dev.TypeID)
		if err != nil {
			return err
		}
		if typ.HeightU < 1 {
			return newErr(KindInvalid, "device_not_rackable", "This device type is 0U or non-rack and does not occupy rack units.", nil)
		}

		old, err := q.GetPlacementByDeviceForUpdate(ctx, dev.ID)
		hasOld := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		lockIDs := []uuid.UUID{in.RackID}
		if hasOld && old.RackID != in.RackID {
			lockIDs = append(lockIDs, old.RackID)
		}
		racks, err := q.LockRacks(ctx, lockIDs)
		if err != nil {
			return err
		}
		var dest *store.Rack
		for i := range racks {
			if racks[i].ID == in.RackID {
				dest = &racks[i]
			}
		}
		if dest == nil {
			return errDeviceNotFound
		}
		if dest.Status != "active" {
			return newErr(KindConflict, "rack_archived", "The destination rack is archived.", nil)
		}
		if dest.SiteID != dev.SiteID {
			return newErr(KindInvalid, "site_mismatch", "The device and the rack belong to different sites.", nil)
		}
		site, err := q.GetSite(ctx, dev.SiteID)
		if err != nil {
			return err
		}
		face, ferr := ResolveDeviceFace(typ.Depth, site.AllowHalfDepth, in.Face)
		if ferr != nil {
			return ferr
		}
		if berr := CheckBounds(dest.HeightU, in.StartU, typ.HeightU); berr != nil {
			return berr
		}
		if err := expireReservations(ctx, q, dest.ID); err != nil {
			return err
		}
		var exclude *uuid.UUID
		if hasOld {
			exclude = &old.ID
		}
		span := NewSpan(in.StartU, typ.HeightU)
		found, err := q.ListConflicts(ctx, store.ListConflictsParams{
			RackID: dest.ID, Faces: Lanes(face), StartU: span.Start, EndU: span.End + 1, ExcludePlacement: exclude})
		if err != nil {
			return err
		}
		if len(found) > 0 {
			return occupiedErr(dest.ID, in.StartU, typ.HeightU, conflictsFrom(found))
		}
		if in.DryRun {
			return errDryRun
		}

		kind := "place"
		if hasOld {
			kind = "move"
			if err := q.DeleteOccupancyForPlacement(ctx, &old.ID); err != nil {
				return err
			}
			if err := q.DeletePlacement(ctx, old.ID); err != nil {
				return err
			}
		}
		actor := in.ActorID
		pl, err := q.CreatePlacement(ctx, store.CreatePlacementParams{
			DeviceID: dev.ID, RackID: dest.ID, SiteID: dev.SiteID, StartU: in.StartU, HeightU: typ.HeightU, Face: face, PlacedBy: &actor})
		if err != nil {
			return err
		}
		for _, lane := range Lanes(face) {
			if err := q.InsertOccupancyForPlacement(ctx, store.InsertOccupancyForPlacementParams{
				RackID: dest.ID, Face: lane, PlacementID: &pl.ID, StartU: span.Start, EndU: span.End + 1}); err != nil {
				return err
			}
		}
		h := store.InsertPlacementHistoryParams{
			DeviceID: dev.ID, Kind: kind, ToRackID: &dest.ID, ToStartU: &in.StartU, ToHeightU: &typ.HeightU, ToFace: &face,
			Reason: in.Reason, ActorUserID: &actor}
		if hasOld {
			h.FromRackID, h.FromStartU, h.FromHeightU, h.FromFace = &old.RackID, &old.StartU, &old.HeightU, &old.Face
		}
		if err := q.InsertPlacementHistory(ctx, h); err != nil {
			return err
		}
		after, err := q.BumpDeviceVersion(ctx, store.BumpDeviceVersionParams{ID: dev.ID, RowVersion: dev.RowVersion})
		if err != nil {
			return err
		}
		// Installing a planned device makes it threshold (ADR-0017); a move changes nothing.
		if after, err = ApplyStatusTx(ctx, q, after, after.Hostname, true, in.ActorID, "install", in.Reason); err != nil {
			return err
		}
		res = PlaceResult{Kind: kind, Device: after, Placement: pl, SiteID: dev.SiteID}
		if hasOld {
			o := old
			res.From = &o
		}
		return nil
	}()
	return res, err
}

type ReleaseInput struct {
	DeviceID        uuid.UUID
	ExpectedVersion int32
	Reason          string
	ActorID         uuid.UUID
}

type ReleaseResult struct {
	Device  store.Device
	Removed store.RackPlacement
	SiteID  uuid.UUID
}

// releaseLocked frees a placement. The device row and the placement's rack
// must already be locked by the caller.
func releaseLocked(ctx context.Context, q *store.Queries, pl store.RackPlacement, deviceID uuid.UUID, reason string, actor uuid.UUID) error {
	if err := q.DeleteOccupancyForPlacement(ctx, &pl.ID); err != nil {
		return err
	}
	if err := q.DeletePlacement(ctx, pl.ID); err != nil {
		return err
	}
	return q.InsertPlacementHistory(ctx, store.InsertPlacementHistoryParams{
		DeviceID: deviceID, Kind: "release", FromRackID: &pl.RackID, FromStartU: &pl.StartU, FromHeightU: &pl.HeightU,
		FromFace: &pl.Face, Reason: reason, ActorUserID: &actor})
}

// Release takes a device out of its rack without archiving it.
func (s *Service) Release(ctx context.Context, in ReleaseInput, inTx func(*store.Queries, ReleaseResult) error) (ReleaseResult, error) {
	var res ReleaseResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		dev, err := q.LockDevice(ctx, in.DeviceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return errDeviceNotFound
		}
		if err != nil {
			return err
		}
		if dev.RowVersion != in.ExpectedVersion {
			return errStale
		}
		pl, err := q.GetPlacementByDeviceForUpdate(ctx, dev.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			return newErr(KindConflict, "device_not_placed", "The device is not placed in a rack.", nil)
		}
		if err != nil {
			return err
		}
		if _, err := q.LockRacks(ctx, []uuid.UUID{pl.RackID}); err != nil {
			return err
		}
		if err := releaseLocked(ctx, q, pl, dev.ID, in.Reason, in.ActorID); err != nil {
			return err
		}
		after, err := q.BumpDeviceVersion(ctx, store.BumpDeviceVersionParams{ID: dev.ID, RowVersion: dev.RowVersion})
		if err != nil {
			return err
		}
		// The hostname exists only while the device is installed (ADR-0017).
		if after, err = ApplyStatusTx(ctx, q, after, nil, false, in.ActorID, "release", in.Reason); err != nil {
			return err
		}
		res = ReleaseResult{Device: after, Removed: pl, SiteID: dev.SiteID}
		if inTx != nil {
			return inTx(q, res)
		}
		return nil
	})
	if err != nil {
		return ReleaseResult{}, mapPgError(err)
	}
	return res, nil
}

type ArchiveInput struct {
	DeviceID        uuid.UUID
	ExpectedVersion int32
	// ConfirmRelease must be true when the device is still in a rack. Archiving
	// never frees rack units without it.
	ConfirmRelease bool
	Reason         string
	ActorID        uuid.UUID
}

type ArchiveResult struct {
	Device   store.Device
	Released *store.RackPlacement
}

// ArchiveDevice decommissions a device and keeps its history. A placed device
// needs ConfirmRelease; otherwise the call fails with placement_release_required.
func (s *Service) ArchiveDevice(ctx context.Context, in ArchiveInput, inTx func(*store.Queries, ArchiveResult) error) (ArchiveResult, error) {
	var res ArchiveResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		dev, err := q.LockDevice(ctx, in.DeviceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return errDeviceNotFound
		}
		if err != nil {
			return err
		}
		if dev.ArchivedAt != nil {
			return newErr(KindConflict, "device_archived", "The device is already archived.", nil)
		}
		if dev.RowVersion != in.ExpectedVersion {
			return errStale
		}
		cables, err := q.CountDeviceCables(ctx, dev.ID)
		if err != nil {
			return err
		}
		if cables > 0 {
			return newErr(KindConflict, "device_has_cables", "Disconnect the device's cables before archiving it.",
				map[string]any{"cable_count": cables})
		}
		addrs, err := q.CountDeviceAddresses(ctx, dev.ID)
		if err != nil {
			return err
		}
		if addrs > 0 {
			return newErr(KindConflict, "device_has_addresses", "Release the device's IP addresses before archiving it.",
				map[string]any{"address_count": addrs})
		}
		parts, err := q.CountDeviceParts(ctx, dev.ID)
		if err != nil {
			return err
		}
		if parts > 0 {
			return newErr(KindConflict, "device_has_parts", "Remove the device's parts before archiving it.",
				map[string]any{"part_count": parts})
		}
		bmcs, err := q.CountDeviceBmcEndpoints(ctx, dev.ID)
		if err != nil {
			return err
		}
		if bmcs > 0 {
			return newErr(KindConflict, "device_has_bmc", "Archive the device's BMC endpoint before archiving the device.", nil)
		}
		pl, err := q.GetPlacementByDeviceForUpdate(ctx, dev.ID)
		placed := err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if placed {
			if !in.ConfirmRelease {
				return newErr(KindConflict, "placement_release_required",
					"The device is still in a rack. Confirm that its rack units will be released.",
					map[string]any{"rack_id": pl.RackID.String(), "start_u": pl.StartU, "height_u": pl.HeightU})
			}
			if _, err := q.LockRacks(ctx, []uuid.UUID{pl.RackID}); err != nil {
				return err
			}
			if err := releaseLocked(ctx, q, pl, dev.ID, in.Reason, in.ActorID); err != nil {
				return err
			}
			res.Released = &pl
		}
		after, err := q.ArchiveDevice(ctx, store.ArchiveDeviceParams{ID: dev.ID, RowVersion: dev.RowVersion})
		if err != nil {
			return err
		}
		res.Device = after
		if inTx != nil {
			return inTx(q, res)
		}
		return nil
	})
	if err != nil {
		return ArchiveResult{}, mapPgError(err)
	}
	return res, nil
}

type ReserveInput struct {
	RackID    uuid.UUID
	StartU    int32
	HeightU   int32
	Face      string
	Reason    string
	ExpiresAt *time.Time
	ActorID   uuid.UUID
}

type ReserveResult struct {
	Reservation store.RackReservation
	SiteID      uuid.UUID
}

// Reserve blocks units for planned equipment with the same overlap rules as a
// device placement.
func (s *Service) Reserve(ctx context.Context, in ReserveInput, inTx func(*store.Queries, ReserveResult) error) (ReserveResult, error) {
	switch in.Face {
	case FaceFront, FaceRear, FaceFull:
	default:
		return ReserveResult{}, newErr(KindInvalid, "validation_failed", "Face must be front, rear or full.", map[string]any{"field": "face"})
	}
	if in.ExpiresAt != nil && !in.ExpiresAt.After(time.Now()) {
		return ReserveResult{}, newErr(KindInvalid, "validation_failed", "Expiry must be in the future.", map[string]any{"field": "expires_at"})
	}
	var res ReserveResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		racks, err := q.LockRacks(ctx, []uuid.UUID{in.RackID})
		if err != nil {
			return err
		}
		if len(racks) == 0 {
			return errDeviceNotFound
		}
		rack := racks[0]
		if rack.Status != "active" {
			return newErr(KindConflict, "rack_archived", "The rack is archived.", nil)
		}
		if berr := CheckBounds(rack.HeightU, in.StartU, in.HeightU); berr != nil {
			return berr
		}
		if err := expireReservations(ctx, q, rack.ID); err != nil {
			return err
		}
		span := NewSpan(in.StartU, in.HeightU)
		found, err := q.ListConflicts(ctx, store.ListConflictsParams{RackID: rack.ID, Faces: Lanes(in.Face), StartU: span.Start, EndU: span.End + 1})
		if err != nil {
			return err
		}
		if len(found) > 0 {
			return occupiedErr(rack.ID, in.StartU, in.HeightU, conflictsFrom(found))
		}
		actor := in.ActorID
		rsv, err := q.CreateReservation(ctx, store.CreateReservationParams{
			RackID: rack.ID, SiteID: rack.SiteID, StartU: in.StartU, HeightU: in.HeightU, Face: in.Face,
			Reason: in.Reason, ExpiresAt: in.ExpiresAt, CreatedBy: &actor})
		if err != nil {
			return err
		}
		for _, lane := range Lanes(in.Face) {
			if err := q.InsertOccupancyForReservation(ctx, store.InsertOccupancyForReservationParams{
				RackID: rack.ID, Face: lane, ReservationID: &rsv.ID, StartU: span.Start, EndU: span.End + 1}); err != nil {
				return err
			}
		}
		res = ReserveResult{Reservation: rsv, SiteID: rack.SiteID}
		if inTx != nil {
			return inTx(q, res)
		}
		return nil
	})
	if err != nil {
		return ReserveResult{}, mapPgError(err)
	}
	return res, nil
}

// ReleaseReservation frees a reservation of the given rack.
func (s *Service) ReleaseReservation(ctx context.Context, rackID, reservationID, actor uuid.UUID, inTx func(*store.Queries, ReserveResult) error) (ReserveResult, error) {
	var res ReserveResult
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		racks, err := q.LockRacks(ctx, []uuid.UUID{rackID})
		if err != nil {
			return err
		}
		if len(racks) == 0 {
			return errDeviceNotFound
		}
		cur, err := q.LockReservation(ctx, reservationID)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && cur.RackID != rackID) {
			return errDeviceNotFound
		}
		if err != nil {
			return err
		}
		if cur.Status != "active" {
			return newErr(KindConflict, "reservation_not_active", "The reservation is already released or expired.", nil)
		}
		rsv, err := q.ReleaseReservation(ctx, store.ReleaseReservationParams{ID: cur.ID, ReleasedBy: &actor})
		if err != nil {
			return err
		}
		if err := q.DeleteOccupancyForReservation(ctx, &cur.ID); err != nil {
			return err
		}
		res = ReserveResult{Reservation: rsv, SiteID: racks[0].SiteID}
		if inTx != nil {
			return inTx(q, res)
		}
		return nil
	})
	if err != nil {
		return ReserveResult{}, mapPgError(err)
	}
	return res, nil
}

type RackUpdate struct {
	RackID          uuid.UUID
	ExpectedVersion int32
	Name            string
	HeightU         int32
	RatedPowerW     *int32
	RatedCurrentA   *float64
	WidthMm         *int32
	DepthMm         *int32
	Numbering       string
	Status          string
}

// UpdateRack changes a rack. Shrinking below the highest occupied unit and
// archiving a rack that still holds placements or reservations are refused.
func (s *Service) UpdateRack(ctx context.Context, in RackUpdate, inTx func(*store.Queries, store.Rack) error) (store.Rack, error) {
	var out store.Rack
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		racks, err := q.LockRacks(ctx, []uuid.UUID{in.RackID})
		if err != nil {
			return err
		}
		if len(racks) == 0 {
			return errDeviceNotFound
		}
		cur := racks[0]
		if cur.RowVersion != in.ExpectedVersion {
			return errStale
		}
		if err := expireReservations(ctx, q, cur.ID); err != nil {
			return err
		}
		ext, err := q.RackOccupancyExtent(ctx, cur.ID)
		if err != nil {
			return err
		}
		if in.HeightU < ext.MaxU {
			return newErr(KindConflict, "rack_has_occupancy", "The rack cannot shrink below its highest occupied unit.",
				map[string]any{"highest_occupied_u": ext.MaxU, "requested_height_u": in.HeightU})
		}
		if in.Status == "archived" && cur.Status != "archived" && ext.LaneCount > 0 {
			return newErr(KindConflict, "rack_not_empty", "Release every placement and reservation before archiving the rack.",
				map[string]any{"lanes_in_use": ext.LaneCount})
		}
		out, err = q.UpdateRack(ctx, store.UpdateRackParams{
			ID: cur.ID, Name: in.Name, HeightU: in.HeightU, RatedPowerW: in.RatedPowerW, RatedCurrentA: in.RatedCurrentA, WidthMm: in.WidthMm,
			DepthMm: in.DepthMm, Numbering: in.Numbering, Status: in.Status, RowVersion: in.ExpectedVersion})
		if err != nil {
			return err
		}
		if inTx != nil {
			return inTx(q, out)
		}
		return nil
	})
	if err != nil {
		return store.Rack{}, mapPgError(err)
	}
	return out, nil
}
