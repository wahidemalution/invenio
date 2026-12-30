//go:build integration

package inventory

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/store"
)

func readURL(t *testing.T, env string) string {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Skip(env + " not set")
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(b))
}

type fx struct {
	t     *testing.T
	ctx   context.Context
	admin *pgxpool.Pool // migrator: fixtures and direct constraint probes
	api   *pgxpool.Pool // runtime role the service really uses
	svc   *Service
	adm   *store.Queries
	actor uuid.UUID
	n     int
}

func setup(t *testing.T) *fx {
	t.Helper()
	ctx := context.Background()
	migURL := readURL(t, "TEST_DATABASE_URL_FILE")
	apiURL := readURL(t, "TEST_API_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	admin, err := store.Open(ctx, migURL, "dcim-inv-admin")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	api, err := store.Open(ctx, apiURL, "dcim-inv-api")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(api.Close)
	if _, err := admin.Exec(ctx, `TRUNCATE audit_events, sessions, mfa_recovery_codes, mfa_totp, secret_envelopes,
		user_role_grants, users, sites, manufacturers CASCADE`); err != nil {
		t.Fatal(err)
	}
	f := &fx{t: t, ctx: ctx, admin: admin, api: api, svc: NewService(api), adm: store.New(admin)}
	if err := admin.QueryRow(ctx, `INSERT INTO users (username, display_name, password_hash) VALUES ('inv-test', 'Inv Test', 'x') RETURNING id`).Scan(&f.actor); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *fx) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *fx) site(half bool) store.Site {
	f.t.Helper()
	f.n++
	s, err := f.adm.CreateSite(f.ctx, store.CreateSiteParams{Code: "S" + itoa(f.n), Name: "Site " + itoa(f.n), Timezone: "Asia/Jakarta", Status: "active"})
	f.must(err)
	if half {
		_, err = f.admin.Exec(f.ctx, `UPDATE sites SET allow_half_depth = true WHERE id = $1`, s.ID)
		f.must(err)
		s.AllowHalfDepth = true
	}
	return s
}

func (f *fx) rack(site store.Site, height int32) store.Rack {
	f.t.Helper()
	f.n++
	room, err := f.adm.CreateRoom(f.ctx, store.CreateRoomParams{SiteID: site.ID, Code: "R" + itoa(f.n), Name: "Room"})
	f.must(err)
	rk, err := f.adm.CreateRack(f.ctx, store.CreateRackParams{RoomID: room.ID, SiteID: site.ID, Code: "K" + itoa(f.n), Name: "Rack", HeightU: height, Numbering: "bottom_up"})
	f.must(err)
	return rk
}

func (f *fx) typ(model, category string, height int32, depth string) store.DeviceType {
	f.t.Helper()
	m, err := f.adm.UpsertManufacturer(f.ctx, "TestVendor")
	f.must(err)
	dt, err := f.adm.CreateDeviceType(f.ctx, store.CreateDeviceTypeParams{ManufacturerID: m.ID, Model: model + itoa(f.n), Category: category, HeightU: height, Depth: depth})
	f.n++
	f.must(err)
	return dt
}

func (f *fx) device(site store.Site, dt store.DeviceType, name string) store.Device {
	f.t.Helper()
	d, err := f.adm.CreateDevice(f.ctx, store.CreateDeviceParams{Name: name, TypeID: dt.ID, ManufacturerID: dt.ManufacturerID, SiteID: site.ID, Lifecycle: "planned"})
	f.must(err)
	return d
}

func (f *fx) place(d store.Device, rk store.Rack, start int32, face string) (PlaceResult, error) {
	cur, err := f.adm.GetDevice(f.ctx, d.ID)
	f.must(err)
	return f.svc.Place(f.ctx, PlaceInput{DeviceID: d.ID, RackID: rk.ID, StartU: start, Face: face, ExpectedVersion: cur.RowVersion, Reason: "test", ActorID: f.actor}, nil)
}

func (f *fx) count(sql string, args ...any) int {
	f.t.Helper()
	var n int
	f.must(f.admin.QueryRow(f.ctx, sql, args...).Scan(&n))
	return n
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

func wantCode(t *testing.T, err error, code string) *Error {
	t.Helper()
	var de *Error
	if !errors.As(err, &de) || de.Code != code {
		t.Fatalf("want domain error %q, got %v", code, err)
	}
	return de
}

// T04: a 42U rack with a 2U server at U10 and a 1U switch at U42.
func TestPlaceServerAndSwitchInRack(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	srv := f.device(site, f.typ("Server2U", "server", 2, "full"), "srv-01")
	sw := f.device(site, f.typ("Switch1U", "switch", 1, "full"), "sw-01")

	r1, err := f.place(srv, rk, 10, "")
	f.must(err)
	if r1.Kind != "place" || r1.Placement.StartU != 10 || r1.Placement.HeightU != 2 || r1.Placement.Face != FaceFull {
		t.Fatalf("unexpected placement %+v", r1.Placement)
	}
	_, err = f.place(sw, rk, 42, "")
	f.must(err)

	var lo, hi int
	f.must(f.admin.QueryRow(f.ctx, `SELECT lower(occupied_u), upper(occupied_u) FROM rack_occupancies o JOIN rack_placements p ON p.id = o.placement_id
		WHERE p.device_id = $1 AND o.face = 'front'`, srv.ID).Scan(&lo, &hi))
	if lo != 10 || hi != 12 {
		t.Fatalf("2U at U10 must be stored as [10,12), got [%d,%d)", lo, hi)
	}
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE rack_id = $1`, rk.ID); n != 4 {
		t.Fatalf("2 full-depth placements need 4 lane rows, got %d", n)
	}
	sum, err := f.adm.GetRackSummary(f.ctx, rk.ID)
	f.must(err)
	if sum.UsedU != 3 || sum.DeviceCount != 2 {
		t.Fatalf("summary used=%d devices=%d, want 3 and 2", sum.UsedU, sum.DeviceCount)
	}
	if n := f.count(`SELECT count(*) FROM placement_history WHERE device_id = $1 AND kind = 'place'`, srv.ID); n != 1 {
		t.Fatalf("want one place history row, got %d", n)
	}
}

// T05: overlap and out-of-bounds are rejected and leave no partial rows.
func TestOverlapAndBoundsRejectedWithoutResidue(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	two := f.typ("Server2U", "server", 2, "full")
	a, b, c := f.device(site, two, "a"), f.device(site, two, "b"), f.device(site, two, "c")
	_, err := f.place(a, rk, 10, "")
	f.must(err)

	before := f.count(`SELECT count(*) FROM rack_occupancies`)
	_, err = f.place(b, rk, 11, "") // U11 collides with a's U10-U11
	de := wantCode(t, err, "rack_occupied")
	if de.Kind != KindConflict {
		t.Fatalf("overlap must be a conflict, got kind %v", de.Kind)
	}
	if cs, _ := de.Details["conflicts"].([]Conflict); len(cs) == 0 || cs[0].DeviceName == nil || *cs[0].DeviceName != "a" {
		t.Fatalf("conflict details should name the occupying device: %+v", de.Details)
	}
	_, err = f.place(c, rk, 42, "") // 2U at U42 needs U43
	wantCode(t, err, "rack_out_of_bounds")
	_, err = f.place(c, rk, 0, "")
	wantCode(t, err, "rack_out_of_bounds")

	if after := f.count(`SELECT count(*) FROM rack_occupancies`); after != before {
		t.Fatalf("rejected placements left rows: %d -> %d", before, after)
	}
	if n := f.count(`SELECT count(*) FROM rack_placements WHERE device_id IN ($1, $2)`, b.ID, c.ID); n != 0 {
		t.Fatalf("rejected devices must stay unplaced, found %d placements", n)
	}
	if n := f.count(`SELECT count(*) FROM placement_history WHERE device_id IN ($1, $2)`, b.ID, c.ID); n != 0 {
		t.Fatalf("rejected placements must not write history, found %d", n)
	}
}

// T06: concurrent overlapping placements, exactly one wins.
func TestConcurrentOverlappingPlacementsOneWins(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	two := f.typ("Server2U", "server", 2, "full")
	const n = 8
	devs := make([]store.Device, n)
	for i := range devs {
		devs[i] = f.device(site, two, "race-"+itoa(i))
	}
	var wg sync.WaitGroup
	results := make([]error, n)
	start := make(chan struct{})
	for i := range devs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			// Staggered starts overlap pairwise: U20-21, U21-22, U20-21, ...
			_, results[i] = f.place(devs[i], rk, int32(20+i%2), "")
		}()
	}
	close(start)
	wg.Wait()

	ok, conflicts := 0, 0
	for _, err := range results {
		switch {
		case err == nil:
			ok++
		default:
			var de *Error
			if errors.As(err, &de) && de.Code == "rack_occupied" && de.Kind == KindConflict {
				conflicts++
			} else {
				t.Fatalf("unexpected error: %v", err)
			}
		}
	}
	if ok != 1 || conflicts != n-1 {
		t.Fatalf("want 1 success and %d conflicts, got %d and %d", n-1, ok, conflicts)
	}
	if rows := f.count(`SELECT count(*) FROM rack_occupancies WHERE rack_id = $1`, rk.ID); rows != 2 {
		t.Fatalf("one 2U full-depth device = 2 lane rows, got %d", rows)
	}
}

// T07: half-depth lanes coexist only when the site allows it; full blocks both.
func TestHalfDepthLanesAndSitePolicy(t *testing.T) {
	f := setup(t)
	strict := f.site(false)
	rkStrict := f.rack(strict, 42)
	half := f.typ("Half1U", "other", 1, "half")
	full := f.typ("Full1U", "server", 1, "full")

	h1 := f.device(strict, half, "half-strict")
	_, err := f.place(h1, rkStrict, 5, FaceFront)
	wantCode(t, err, "face_not_allowed")

	open := f.site(true)
	rk := f.rack(open, 42)
	front, rear := f.device(open, half, "half-front"), f.device(open, half, "half-rear")
	_, err = f.place(front, rk, 5, FaceFront)
	f.must(err)
	_, err = f.place(rear, rk, 5, FaceRear)
	f.must(err) // same U, other lane: allowed by policy

	third := f.device(open, half, "half-front-2")
	_, err = f.place(third, rk, 5, FaceFront)
	wantCode(t, err, "rack_occupied")

	fd := f.device(open, full, "full-depth")
	de := func() *Error { _, err := f.place(fd, rk, 5, ""); return wantCode(t, err, "rack_occupied") }()
	if cs, _ := de.Details["conflicts"].([]Conflict); len(cs) != 2 {
		t.Fatalf("a full device must conflict on both lanes, got %+v", de.Details["conflicts"])
	}
	_, err = f.place(f.device(open, full, "full-ok"), rk, 6, "")
	f.must(err)
}

// T08: moving to an occupied spot rolls everything back.
func TestMoveToOccupiedRollsBack(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	r1, r2 := f.rack(site, 42), f.rack(site, 42)
	one := f.typ("Server1U", "server", 1, "full")
	a, b := f.device(site, one, "mover"), f.device(site, one, "blocker")
	_, err := f.place(a, r1, 7, "")
	f.must(err)
	_, err = f.place(b, r2, 3, "")
	f.must(err)

	verBefore := f.mustDevice(a.ID).RowVersion
	histBefore := f.count(`SELECT count(*) FROM placement_history`)
	_, err = f.place(a, r2, 3, "")
	wantCode(t, err, "rack_occupied")

	pl, err := f.adm.GetPlacementByDevice(f.ctx, a.ID)
	f.must(err)
	if pl.RackID != r1.ID || pl.StartU != 7 {
		t.Fatalf("original placement must survive, got rack %s U%d", pl.RackID, pl.StartU)
	}
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE placement_id = $1`, pl.ID); n != 2 {
		t.Fatalf("original lanes must survive, got %d rows", n)
	}
	if v := f.mustDevice(a.ID).RowVersion; v != verBefore {
		t.Fatalf("failed move bumped row_version %d -> %d", verBefore, v)
	}
	if h := f.count(`SELECT count(*) FROM placement_history`); h != histBefore {
		t.Fatalf("failed move wrote history")
	}
}

func (f *fx) mustDevice(id uuid.UUID) store.Device {
	f.t.Helper()
	d, err := f.adm.GetDevice(f.ctx, id)
	f.must(err)
	return d
}

func TestMoveWithinRackMayOverlapItself(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	two := f.typ("Server2U", "server", 2, "full")
	a := f.device(site, two, "shifter")
	_, err := f.place(a, rk, 10, "")
	f.must(err)
	r, err := f.place(a, rk, 11, "") // U11-U12 overlaps its own U10-U11
	f.must(err)
	if r.Kind != "move" || r.From == nil || r.From.StartU != 10 || r.Placement.StartU != 11 {
		t.Fatalf("unexpected move result %+v", r)
	}
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE rack_id = $1`, rk.ID); n != 2 {
		t.Fatalf("a move must replace lanes, not add: %d rows", n)
	}
	if n := f.count(`SELECT count(*) FROM placement_history WHERE device_id = $1 AND kind = 'move'`, a.ID); n != 1 {
		t.Fatalf("want one move history row, got %d", n)
	}
}

func TestMoveToDifferentSiteRackRejected(t *testing.T) {
	f := setup(t)
	s1, s2 := f.site(false), f.site(false)
	rk2 := f.rack(s2, 42)
	one := f.typ("Server1U", "server", 1, "full")
	d := f.device(s1, one, "site-a-device")
	_, err := f.place(d, rk2, 1, "")
	wantCode(t, err, "site_mismatch")
}

func TestStaleVersionAndZeroUDevice(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	one := f.typ("Server1U", "server", 1, "full")
	a := f.device(site, one, "stale")
	_, err := f.svc.Place(f.ctx, PlaceInput{DeviceID: a.ID, RackID: rk.ID, StartU: 1, ExpectedVersion: a.RowVersion + 5, Reason: "x", ActorID: f.actor}, nil)
	if de := wantCode(t, err, "stale_version"); de.Kind != KindStale {
		t.Fatalf("kind %v", de.Kind)
	}
	pdu := f.device(site, f.typ("PDU0U", "pdu", 0, "full"), "pdu-0u")
	_, err = f.place(pdu, rk, 1, "")
	wantCode(t, err, "device_not_rackable")
}

// T09: shrinking below occupancy and archiving a used rack are blocked.
func TestRackShrinkAndArchiveBlocked(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	one := f.typ("Server1U", "server", 1, "full")
	d := f.device(site, one, "top")
	_, err := f.place(d, rk, 40, "")
	f.must(err)

	upd := RackUpdate{RackID: rk.ID, ExpectedVersion: rk.RowVersion, Name: rk.Name, HeightU: 30, Numbering: "bottom_up", Status: "active"}
	_, err = f.svc.UpdateRack(f.ctx, upd, nil)
	de := wantCode(t, err, "rack_has_occupancy")
	if de.Details["highest_occupied_u"] != int32(40) {
		t.Fatalf("details should report U40, got %+v", de.Details)
	}
	upd.HeightU, upd.Status = 42, "archived"
	_, err = f.svc.UpdateRack(f.ctx, upd, nil)
	wantCode(t, err, "rack_not_empty")

	// A shrink that still covers the device is fine.
	upd.HeightU, upd.Status = 40, "active"
	got, err := f.svc.UpdateRack(f.ctx, upd, nil)
	f.must(err)
	if got.HeightU != 40 || got.RowVersion != rk.RowVersion+1 {
		t.Fatalf("update result %+v", got)
	}

	// Release, then archive works.
	cur := f.mustDevice(d.ID)
	_, err = f.svc.Release(f.ctx, ReleaseInput{DeviceID: d.ID, ExpectedVersion: cur.RowVersion, Reason: "decom", ActorID: f.actor}, nil)
	f.must(err)
	upd.ExpectedVersion, upd.Status = got.RowVersion, "archived"
	if _, err = f.svc.UpdateRack(f.ctx, upd, nil); err != nil {
		t.Fatal(err)
	}
}

func TestDatabaseConstraintsHoldWithoutService(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 10)
	one := f.typ("Server1U", "server", 1, "full")
	d := f.device(site, one, "direct")
	_, err := f.place(d, rk, 5, "")
	f.must(err)
	pl, err := f.adm.GetPlacementByDevice(f.ctx, d.ID)
	f.must(err)

	code := func(err error) string {
		var pg *pgconn.PgError
		if errors.As(err, &pg) {
			return pg.Code + "/" + pg.ConstraintName
		}
		return "none"
	}
	// Same lane, overlapping range, straight to the table.
	_, err = f.admin.Exec(f.ctx, `INSERT INTO rack_occupancies (rack_id, face, occupied_u, placement_id) VALUES ($1, 'front', int4range(5, 6), $2)`, rk.ID, pl.ID)
	if got := code(err); got != "23P01/rack_no_overlap" {
		t.Fatalf("overlap must hit the exclusion constraint, got %s", got)
	}
	// Above the rack height.
	d2 := f.device(site, one, "direct2")
	pl2, err := f.adm.CreatePlacement(f.ctx, store.CreatePlacementParams{DeviceID: d2.ID, RackID: rk.ID, SiteID: site.ID, StartU: 11, HeightU: 1, Face: "front"})
	f.must(err)
	_, err = f.admin.Exec(f.ctx, `INSERT INTO rack_occupancies (rack_id, face, occupied_u, placement_id) VALUES ($1, 'front', int4range(11, 12), $2)`, rk.ID, pl2.ID)
	if got := code(err); got != "23514/rack_occupancy_within_height" {
		t.Fatalf("height guard, got %s", got)
	}
	// Occupancy that disagrees with its placement.
	_, err = f.admin.Exec(f.ctx, `INSERT INTO rack_occupancies (rack_id, face, occupied_u, placement_id) VALUES ($1, 'front', int4range(8, 9), $2)`, rk.ID, pl2.ID)
	if got := code(err); got != "23514/rack_occupancy_matches_owner" {
		t.Fatalf("owner guard, got %s", got)
	}
	// Shrinking the rack under its occupancy, directly.
	_, err = f.admin.Exec(f.ctx, `UPDATE racks SET height_u = 4 WHERE id = $1`, rk.ID)
	if got := code(err); got != "23514/rack_height_covers_occupancy" {
		t.Fatalf("shrink guard, got %s", got)
	}
	// A device cannot be placed in a rack of another site (composite FK).
	other := f.site(false)
	_, err = f.adm.CreatePlacement(f.ctx, store.CreatePlacementParams{DeviceID: f.device(other, one, "x").ID, RackID: rk.ID, SiteID: other.ID, StartU: 1, HeightU: 1, Face: "front"})
	if got := code(err); !strings.HasPrefix(got, "23503/") {
		t.Fatalf("cross-site placement must violate a foreign key, got %s", got)
	}
	// The API role cannot rewrite history.
	_, err = f.api.Exec(f.ctx, `DELETE FROM placement_history`)
	if got := code(err); !strings.HasPrefix(got, "42501") {
		t.Fatalf("history must be append-only for the API role, got %s", got)
	}
	for _, sql := range []string{`DELETE FROM part_history`, `UPDATE part_history SET reason = 'x'`, `DELETE FROM parts`} {
		_, err = f.api.Exec(f.ctx, sql)
		if got := code(err); !strings.HasPrefix(got, "42501") {
			t.Fatalf("%s must be refused for the API role, got %s", sql, got)
		}
	}
}

func TestReservationBlocksAndExpires(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	two := f.typ("Server2U", "server", 2, "full")
	a, b := f.device(site, two, "wants-reserved"), f.device(site, two, "after-expiry")

	soon := time.Now().Add(time.Hour)
	rsv, err := f.svc.Reserve(f.ctx, ReserveInput{RackID: rk.ID, StartU: 20, HeightU: 4, Face: FaceFull, Reason: "planned storage", ExpiresAt: &soon, ActorID: f.actor}, nil)
	f.must(err)
	_, err = f.place(a, rk, 22, "")
	de := wantCode(t, err, "rack_occupied")
	if cs, _ := de.Details["conflicts"].([]Conflict); len(cs) == 0 || cs[0].ReservationReason == nil || *cs[0].ReservationReason != "planned storage" {
		t.Fatalf("conflict should carry the reservation reason: %+v", de.Details)
	}
	_, err = f.svc.Reserve(f.ctx, ReserveInput{RackID: rk.ID, StartU: 23, HeightU: 2, Face: FaceFront, Reason: "overlap", ActorID: f.actor}, nil)
	wantCode(t, err, "rack_occupied")

	// Expire it in the past; the next placement frees it lazily.
	_, err = f.admin.Exec(f.ctx, `UPDATE rack_reservations SET expires_at = now() - interval '1 minute' WHERE id = $1`, rsv.Reservation.ID)
	f.must(err)
	_, err = f.place(b, rk, 22, "")
	f.must(err)
	var status string
	f.must(f.admin.QueryRow(f.ctx, `SELECT status FROM rack_reservations WHERE id = $1`, rsv.Reservation.ID).Scan(&status))
	if status != "expired" {
		t.Fatalf("reservation status %q, want expired", status)
	}
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE reservation_id = $1`, rsv.Reservation.ID); n != 0 {
		t.Fatalf("expired reservation still holds %d lanes", n)
	}

	// Explicit release.
	r2, err := f.svc.Reserve(f.ctx, ReserveInput{RackID: rk.ID, StartU: 1, HeightU: 1, Face: FaceRear, Reason: "temp", ActorID: f.actor}, nil)
	f.must(err)
	_, err = f.svc.ReleaseReservation(f.ctx, rk.ID, r2.Reservation.ID, f.actor, nil)
	f.must(err)
	_, err = f.svc.ReleaseReservation(f.ctx, rk.ID, r2.Reservation.ID, f.actor, nil)
	wantCode(t, err, "reservation_not_active")
}

func TestArchiveNeedsConfirmationToReleaseUnits(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	d := f.device(site, f.typ("Server2U", "server", 2, "full"), "retire-me")
	_, err := f.place(d, rk, 10, "")
	f.must(err)
	ver := f.mustDevice(d.ID).RowVersion

	_, err = f.svc.ArchiveDevice(f.ctx, ArchiveInput{DeviceID: d.ID, ExpectedVersion: ver, Reason: "eol", ActorID: f.actor}, nil)
	wantCode(t, err, "placement_release_required")
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE rack_id = $1`, rk.ID); n != 2 {
		t.Fatalf("unconfirmed archive must keep the units, got %d lanes", n)
	}

	res, err := f.svc.ArchiveDevice(f.ctx, ArchiveInput{DeviceID: d.ID, ExpectedVersion: ver, ConfirmRelease: true, Reason: "eol", ActorID: f.actor}, nil)
	f.must(err)
	if res.Device.ArchivedAt == nil || res.Device.Lifecycle != "decommissioned" || res.Released == nil {
		t.Fatalf("archive result %+v", res)
	}
	if n := f.count(`SELECT count(*) FROM rack_occupancies WHERE rack_id = $1`, rk.ID); n != 0 {
		t.Fatalf("units must be free after confirmed archive, got %d", n)
	}
	if n := f.count(`SELECT count(*) FROM placement_history WHERE device_id = $1 AND kind = 'release'`, d.ID); n != 1 {
		t.Fatalf("history must record the release, got %d", n)
	}
	// History survives; the device row is kept.
	_, err = f.place(f.mustDevice(d.ID), rk, 10, "")
	wantCode(t, err, "device_archived")
}

func TestDryRunChangesNothing(t *testing.T) {
	f := setup(t)
	site := f.site(false)
	rk := f.rack(site, 42)
	d := f.device(site, f.typ("Server1U", "server", 1, "full"), "dry")
	r, err := f.svc.Place(f.ctx, PlaceInput{DeviceID: d.ID, RackID: rk.ID, StartU: 3, ExpectedVersion: d.RowVersion, Reason: "preview", ActorID: f.actor, DryRun: true}, nil)
	f.must(err)
	if !r.DryRun {
		t.Fatal("dry run flag missing")
	}
	if n := f.count(`SELECT count(*) FROM rack_placements`); n != 0 {
		t.Fatalf("dry run created %d placements", n)
	}
	if v := f.mustDevice(d.ID).RowVersion; v != d.RowVersion {
		t.Fatalf("dry run bumped the version")
	}
}
