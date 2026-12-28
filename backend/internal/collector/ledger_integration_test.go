//go:build integration

package collector

import (
	"math"
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish/mock"
)

type ledgerRow struct {
	Wh                *float64
	Covered, Expected float64
	Peak              *float64
}

func (h *harness) ledger(dev uuid.UUID, rack *uuid.UUID, day string) *ledgerRow {
	h.t.Helper()
	var r ledgerRow
	if err := h.admin.QueryRow(h.ctx, `SELECT energy_wh, covered_seconds, expected_seconds, peak_w FROM energy_daily
		WHERE device_id = $1 AND rack_id IS NOT DISTINCT FROM $2 AND day = $3::date`, dev, rack, day).Scan(&r.Wh, &r.Covered, &r.Expected, &r.Peak); err != nil {
		return nil
	}
	return &r
}

func (h *harness) rack(code string) uuid.UUID {
	h.t.Helper()
	var id uuid.UUID
	must(h.t, h.admin.QueryRow(h.ctx, `WITH r AS (INSERT INTO rooms (site_id, code, name) VALUES ($1, $2, $2) RETURNING id, site_id)
		INSERT INTO racks (room_id, site_id, code, name, height_u) SELECT id, site_id, $2, $2, 42 FROM r RETURNING id`, h.site, code).Scan(&id))
	return id
}

// fiveMin stores 5-minute rollups of constant power over [from, to).
func (h *harness) fiveMin(ep uuid.UUID, from, to time.Time, watts float64) {
	h.t.Helper()
	h.sql(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds, energy_wh)
		SELECT $1, $2, 'power_consumed_w', '', '5m', g, 5, $5::float8, $5::float8, $5::float8, 300, $5::float8 / 12
		FROM generate_series($3::timestamptz, $4::timestamptz - interval '5 minutes', interval '5 minutes') g`, ep, h.site, from, to, watts)
}

// inServiceFrom backdates the service period that the lifecycle trigger opened.
func (h *harness) inServiceFrom(dev uuid.UUID, at time.Time) {
	h.t.Helper()
	h.sql(`UPDATE devices SET lifecycle = 'threshold' WHERE id = $1`, dev)
	h.sql(`UPDATE device_service_periods SET from_at = $2 WHERE device_id = $1`, dev, at)
}

func near(p *float64, want float64) bool { return p != nil && math.Abs(*p-want) < 1e-6 }

// ADR-0010: days follow the site's clock, a move splits the day between both
// racks, servers without readings count in the expected time only, and the
// rack peak is the highest simultaneous load.
func TestEnergyLedgerPerRackAndDay(t *testing.T) {
	h := newHarness(t)
	wib := time.FixedZone("WIB", 7*3600)
	now := time.Now().In(wib)
	day0 := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, wib).AddDate(0, 0, -1)
	day, prev := day0.Format("2006-01-02"), day0.AddDate(0, 0, -1).Format("2006-01-02")
	a, b := h.rack("RA"), h.rack("RB")
	ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	var dev uuid.UUID
	must(t, h.admin.QueryRow(h.ctx, `SELECT device_id FROM bmc_endpoints WHERE id = $1`, ep).Scan(&dev))
	var silent, planned uuid.UUID
	for name, d := range map[string]*uuid.UUID{"threshold": &silent, "planned": &planned} {
		must(t, h.admin.QueryRow(h.ctx, `INSERT INTO devices (name, type_id, manufacturer_id, site_id, lifecycle, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
			"silent-"+name, h.typ, h.mfr, h.site, name, day0.AddDate(0, 0, -10)).Scan(d))
		h.sql(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at) VALUES ($1, 'place', $2, 1, 1, 'full', 'x', $3)`, *d, a, day0.AddDate(0, 0, -10))
	}
	noon := day0.Add(12 * time.Hour)
	h.inServiceFrom(silent, day0.AddDate(0, 0, -10))
	h.inServiceFrom(dev, day0.AddDate(0, 0, -10))
	h.sql(`UPDATE devices SET created_at = $2 WHERE id = $1`, dev, day0.AddDate(0, 0, -10))
	h.sql(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at) VALUES ($1, 'place', $2, 2, 1, 'full', 'x', $3)`, dev, a, day0.AddDate(0, 0, -10))
	h.sql(`INSERT INTO placement_history (device_id, kind, from_rack_id, from_start_u, from_height_u, from_face, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at)
		VALUES ($1, 'move', $2, 2, 1, 'full', $3, 2, 1, 'full', 'x', $4)`, dev, a, b, noon)
	h.fiveMin(ep, day0.Add(-time.Hour), day0, 600) // 23:00-24:00 WIB of the day before
	h.fiveMin(ep, day0, noon, 100)
	h.fiveMin(ep, noon, day0.Add(18*time.Hour), 200) // silent after 18:00

	m := h.maintainer(time.Now())
	must(t, m.RunOnce(h.ctx))
	if r := h.ledger(dev, &a, day); r == nil || !near(r.Wh, 1200) || r.Covered != 43200 || r.Expected != 43200 || !near(r.Peak, 100) {
		t.Fatalf("rack A: %+v", r)
	}
	if r := h.ledger(dev, &b, day); r == nil || !near(r.Wh, 1200) || r.Covered != 21600 || r.Expected != 43200 || !near(r.Peak, 200) {
		t.Fatalf("rack B: %+v", r)
	}
	if r := h.ledger(dev, &a, prev); r == nil || !near(r.Wh, 600) || r.Expected != 86400 {
		t.Fatalf("23:00 WIB belongs to the day before: %+v", r)
	}
	if r := h.ledger(silent, &a, day); r == nil || r.Wh != nil || r.Covered != 0 || r.Expected != 86400 {
		t.Fatalf("a server without readings must be recorded as such: %+v", r)
	}
	if r := h.ledger(planned, &a, day); r != nil {
		t.Fatalf("planned server counted: %+v", r)
	}
	var peak float64
	must(t, h.admin.QueryRow(h.ctx, `SELECT peak_w FROM power_peaks_daily WHERE rack_id = $1 AND day = $2::date`, b, day).Scan(&peak))
	if peak != 200 {
		t.Fatalf("rack peak %v", peak)
	}

	// Retention removes rollups later; the ledger keeps the full day.
	h.sql(`DELETE FROM metric_rollups WHERE endpoint_id = $1 AND bucket_start >= $2 AND bucket_start < $3`, ep, day0.Add(2*time.Hour), day0.AddDate(0, 0, 1))
	must(t, h.maintainer(time.Now()).RunOnce(h.ctx))
	if r := h.ledger(dev, &a, day); r == nil || !near(r.Wh, 1200) || r.Covered != 43200 {
		t.Fatalf("a poorer rewrite replaced the record: %+v", r)
	}
}

// Two servers: the rack peak adds readings of the same moment only.
func TestRackPeakIsSimultaneous(t *testing.T) {
	h := newHarness(t)
	now := time.Now().UTC()
	from := now.Truncate(time.Hour).Add(-3 * time.Hour)
	r := h.rack("RP")
	var eps []uuid.UUID
	for _, sn := range []string{"SYNTH-0001", "SYNTH9A"} {
		fx := map[string]string{"SYNTH-0001": "generic", "SYNTH9A": "dell-idrac9"}[sn]
		ep := h.monitored(mock.New(t, fx, mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), sn)
		h.sql(`UPDATE devices SET created_at = $2 WHERE id = (SELECT device_id FROM bmc_endpoints WHERE id = $1)`, ep, from.AddDate(0, 0, -5))
		h.sql(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at)
			SELECT device_id, 'place', $2, 1, 1, 'full', 'x', $3 FROM bmc_endpoints WHERE id = $1`, ep, r, from.AddDate(0, 0, -5))
		eps = append(eps, ep)
	}
	h.fiveMin(eps[0], from, from.Add(10*time.Minute), 500)
	h.fiveMin(eps[0], from.Add(10*time.Minute), from.Add(20*time.Minute), 100)
	h.fiveMin(eps[1], from, from.Add(10*time.Minute), 100)
	h.fiveMin(eps[1], from.Add(10*time.Minute), from.Add(20*time.Minute), 450)
	must(t, h.maintainer(time.Now()).RunOnce(h.ctx))
	var peak float64
	var at time.Time
	must(t, h.admin.QueryRow(h.ctx, `SELECT peak_w, peak_at FROM power_peaks_daily WHERE rack_id = $1 ORDER BY peak_w DESC LIMIT 1`, r).Scan(&peak, &at))
	if peak != 600 || !at.Equal(from) {
		t.Fatalf("peak %v at %v, want 600 (not 950) at %v", peak, at, from)
	}
	must(t, h.admin.QueryRow(h.ctx, `SELECT max(peak_w) FROM power_peaks_daily WHERE site_id = $1 AND rack_id IS NULL`, h.site).Scan(&peak))
	if peak != 600 {
		t.Fatalf("site peak %v", peak)
	}
}

// ledgerDays sums what a device has recorded over all days.
func (h *harness) ledgerDays(dev uuid.UUID) (days int, wh, expected float64) {
	h.t.Helper()
	must(h.t, h.admin.QueryRow(h.ctx, `SELECT count(*), COALESCE(sum(energy_wh), 0), COALESCE(sum(expected_seconds), 0) FROM energy_daily WHERE device_id = $1`, dev).Scan(&days, &wh, &expected))
	return
}

// A server is expected only while it is in service: activating a planned one
// today says nothing about last month, and one archived unused leaves no trace.
func TestLedgerExpectsServersOnlyInService(t *testing.T) {
	h := newHarness(t)
	now := time.Now().UTC()
	mk := func(name string) (id uuid.UUID) {
		must(t, h.admin.QueryRow(h.ctx, `INSERT INTO devices (name, type_id, manufacturer_id, site_id, lifecycle, created_at) VALUES ($1, $2, $3, $4, 'planned', $5) RETURNING id`,
			name, h.typ, h.mfr, h.site, now.AddDate(0, 0, -60)).Scan(&id))
		return
	}
	late, cancelled := mk("late"), mk("cancelled")
	h.sql(`UPDATE devices SET lifecycle = 'threshold' WHERE id = $1`, late)
	h.sql(`UPDATE device_service_periods SET from_at = $2 WHERE device_id = $1`, late, now.Add(-time.Hour))
	h.sql(`UPDATE devices SET lifecycle = 'decommissioned', archived_at = now() WHERE id = $1`, cancelled)
	h.backfill(now)
	if _, _, expected := h.ledgerDays(late); math.Abs(expected-3600) > 1 {
		t.Fatalf("expected %v s, want the hour since activation", expected)
	}
	if n, _, _ := h.ledgerDays(cancelled); n != 0 {
		t.Fatalf("a server that never ran has %d days", n)
	}
}

// backfill runs maintenance until the ledger has looked at every stored day.
func (h *harness) backfill(now time.Time) *Maintainer {
	h.t.Helper()
	m := h.maintainer(now)
	for i := 0; i < 40; i++ {
		must(h.t, m.RunOnce(h.ctx))
		if m.ledgerCursor.IsZero() {
			return m
		}
	}
	h.t.Fatal("backfill did not finish")
	return nil
}

// Correcting a site's timezone keeps recorded days as they are; every hour
// stays in exactly one day.
func TestLedgerTimezoneChangeKeepsEveryHourOnce(t *testing.T) {
	for _, zones := range [][2]string{{"UTC", "Asia/Jakarta"}, {"Asia/Jakarta", "UTC"}} {
		t.Run(zones[0]+" to "+zones[1], func(t *testing.T) {
			h := newHarness(t)
			h.sql(`UPDATE sites SET timezone = $2 WHERE id = $1`, h.site, zones[0])
			ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
			var dev uuid.UUID
			must(t, h.admin.QueryRow(h.ctx, `SELECT device_id FROM bmc_endpoints WHERE id = $1`, ep).Scan(&dev))
			end := time.Now().UTC().Truncate(24 * time.Hour)
			start := end.AddDate(0, 0, -10)
			h.sql(`UPDATE devices SET created_at = $2 WHERE id = $1`, dev, start)
			h.inServiceFrom(dev, start)
			h.fiveMin(ep, start, end, 100)
			h.backfill(end.AddDate(0, 0, -4))
			h.sql(`UPDATE sites SET timezone = $2 WHERE id = $1`, h.site, zones[1])
			h.backfill(end.Add(5 * time.Minute))
			if _, wh, _ := h.ledgerDays(dev); math.Abs(wh-24000) > 1e-6 {
				t.Fatalf("%v Wh recorded, want 24000", wh)
			}
		})
	}
}

// Moving a server inside its rack must not shorten the day it happened on.
func TestLedgerKeepsWholeDayAfterMoveInRack(t *testing.T) {
	h := newHarness(t)
	h.sql(`UPDATE sites SET timezone = 'UTC' WHERE id = $1`, h.site)
	day := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -4)
	r := h.rack("RM")
	var dev uuid.UUID
	must(t, h.admin.QueryRow(h.ctx, `INSERT INTO devices (name, type_id, manufacturer_id, site_id, lifecycle, created_at) VALUES ('mover', $1, $2, $3, 'threshold', $4) RETURNING id`,
		h.typ, h.mfr, h.site, day.AddDate(0, 0, -3)).Scan(&dev))
	h.inServiceFrom(dev, day.AddDate(0, 0, -3))
	h.sql(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at) VALUES ($1, 'place', $2, 1, 1, 'full', 'x', $3)`, dev, r, day.AddDate(0, 0, -3))
	h.sql(`INSERT INTO placement_history (device_id, kind, from_rack_id, from_start_u, from_height_u, from_face, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at)
		VALUES ($1, 'move', $2, 1, 1, 'full', $2, 9, 1, 'full', 'x', $3)`, dev, r, day.Add(10*time.Hour))
	for _, at := range []time.Duration{30 * time.Hour, 59 * time.Hour} {
		h.backfill(day.Add(at))
		must(t, h.maintainer(day.Add(at)).RunOnce(h.ctx))
		if row := h.ledger(dev, &r, day.Format("2006-01-02")); row == nil || row.Expected != 86400 {
			t.Fatalf("after %v: %+v", at, row)
		}
	}
}

// A ledger that cannot be written must not stop retention of raw samples.
func TestLedgerFailureDoesNotStopRetention(t *testing.T) {
	h := newHarness(t)
	ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	old := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour).Add(time.Hour)
	_, err := h.admin.Exec(h.ctx, `SELECT monitoring_ensure_partitions_for($1::date)`, old)
	must(t, err)
	h.sample(ep, "power_consumed_w", old, fv(100), "ok")
	h.sql(`REVOKE INSERT ON energy_daily FROM dcim_worker`)
	t.Cleanup(func() { h.sql(`GRANT INSERT ON energy_daily TO dcim_worker`) })
	h.sql(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, covered_seconds)
		VALUES ($1, $2, 'power_consumed_w', '', '5m', now() - interval '91 days', 0, 0)`, ep, h.site)
	_ = h.maintainer(time.Now().UTC()).RunOnce(h.ctx)
	if n := h.count(`SELECT count(*) FROM pg_class WHERE relname = $1`, "metric_samples_"+old.Format("20060102")); n != 0 {
		t.Fatal("raw partition kept")
	}
	if n := h.count(`SELECT count(*) FROM metric_rollups WHERE endpoint_id = $1 AND bucket_start < now() - interval '90 days'`, ep); n != 1 {
		t.Fatal("5m rollups deleted although the ledger could not record them")
	}
}

// ADR-0022: the rack adds servers up in the same 5 minutes, A and B belong to
// that moment, and retention cannot erode the record.
func TestCurrentLedger(t *testing.T) {
	h := newHarness(t)
	from := time.Now().UTC().Truncate(24 * time.Hour).Add(-20 * time.Hour)
	day := from.Format("2006-01-02")
	h.sql(`UPDATE sites SET timezone = 'UTC'`)
	r := h.rack("RC")
	var eps, devs []uuid.UUID
	for _, sn := range []string{"SYNTH-0001", "SYNTH9A"} {
		fx := map[string]string{"SYNTH-0001": "generic", "SYNTH9A": "dell-idrac9"}[sn]
		ep := h.monitored(mock.New(t, fx, mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), sn)
		h.sql(`UPDATE devices SET created_at = $2 WHERE id = (SELECT device_id FROM bmc_endpoints WHERE id = $1)`, ep, from.AddDate(0, 0, -5))
		h.sql(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at)
			SELECT device_id, 'place', $2, 1, 1, 'full', 'x', $3 FROM bmc_endpoints WHERE id = $1`, ep, r, from.AddDate(0, 0, -5))
		var dev uuid.UUID
		must(t, h.admin.QueryRow(h.ctx, `SELECT device_id FROM bmc_endpoints WHERE id = $1`, ep).Scan(&dev))
		eps, devs = append(eps, ep), append(devs, dev)
	}
	put := func(ep uuid.UUID, scope string, bucket int, v float64) {
		h.sql(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds)
			VALUES ($1, $2, 'current_a', $3, '5m', $4, 5, $5, $5, $5, 300)`, ep, h.site, scope, from.Add(time.Duration(bucket)*5*time.Minute), v)
	}
	both := func(ep uuid.UUID, bucket int, a, b float64) {
		put(ep, "PS1 Current 1", bucket, a)
		put(ep, "PS2 Current 2", bucket, b)
		put(ep, "", bucket, a+b)
	}
	both(eps[0], 0, 0.5, 0.5)
	both(eps[0], 1, 1, 0.5) // its own highest
	both(eps[1], 0, 1, 1)   // together 3.0: the rack's highest
	both(eps[1], 1, 0.5, 0.5)
	type rec struct {
		AvgA, AvgB, HighA, HighB *float64
		Avg, High                float64
		At                       time.Time
		Servers, Buckets         int
	}
	get := func(dev *uuid.UUID) (x rec) {
		must(t, h.admin.QueryRow(h.ctx, `SELECT avg_a, avg_b, high_a, high_b, avg_total, high_total, high_at, servers, buckets FROM current_daily
			WHERE rack_id = $1 AND device_id IS NOT DISTINCT FROM $2 AND day = $3::date`, r, dev, day).Scan(&x.AvgA, &x.AvgB, &x.HighA, &x.HighB, &x.Avg, &x.High, &x.At, &x.Servers, &x.Buckets))
		return x
	}
	must(t, h.maintainer(time.Now()).RunOnce(h.ctx))
	if x := get(nil); !near(&x.High, 3) || !near(x.HighA, 1.5) || !near(x.HighB, 1.5) || !x.At.Equal(from) || !near(&x.Avg, 2.75) || !near(x.AvgA, 1.5) || !near(x.AvgB, 1.25) || x.Servers != 2 || x.Buckets != 2 {
		t.Fatalf("rack %+v", x)
	}
	if x := get(&devs[0]); !near(&x.High, 1.5) || !near(x.HighA, 1) || !x.At.Equal(from.Add(5*time.Minute)) || !near(&x.Avg, 1.25) || x.Servers != 1 {
		t.Fatalf("server %+v", x)
	}
	// A third supply cannot be told apart: the total stays, A and B are unknown.
	put(eps[0], "", 2, 6)
	put(eps[0], "PS1 Current 1", 2, 2)
	must(t, h.maintainer(time.Now()).RunOnce(h.ctx))
	if x := get(nil); !near(&x.High, 6) || x.HighA != nil || x.HighB != nil || x.Buckets != 3 || !near(x.AvgA, 1.5) {
		t.Fatalf("unsplit %+v", x)
	}
	h.sql(`DELETE FROM metric_rollups WHERE metric_key = 'current_a' AND bucket_start > $1`, from)
	must(t, h.maintainer(time.Now()).RunOnce(h.ctx))
	if x := get(nil); x.Buckets != 3 {
		t.Fatalf("a poorer rewrite replaced the record: %+v", x)
	}
}
