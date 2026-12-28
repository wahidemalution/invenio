//go:build integration

package collector

import (
	"log/slog"
	"math"
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/store"
)

func (h *harness) maintainer(now time.Time) *Maintainer {
	h.t.Helper()
	wp, err := store.Open(h.ctx, readURL(h.t, "TEST_WORKER_DATABASE_URL_FILE"), "t-worker")
	must(h.t, err)
	h.t.Cleanup(wp.Close)
	opt := DefaultMaintainOptions()
	opt.Owner = "test-worker"
	opt.Now = func() time.Time { return now }
	return NewMaintainer(wp, slog.New(slog.NewJSONHandler(h.logs, nil)), opt)
}

func (h *harness) sample(ep uuid.UUID, key string, at time.Time, v *float64, quality string) {
	h.t.Helper()
	unit := map[string]string{"power_consumed_w": "W", "temperature_c": "Cel"}[key]
	_, err := h.admin.Exec(h.ctx, `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, value, unit, quality, source_path, sample_at, generation)
		VALUES ($1, $2, $3, '', $4, $5, $6, '/x', $7, 1)`, ep, h.site, key, v, unit, quality, at)
	must(h.t, err)
}

type rollup struct {
	Count             int
	Min, Max, Avg, Wh *float64
	Covered           float64
}

func (h *harness) rollup(ep uuid.UUID, key, res string, at time.Time) *rollup {
	var r rollup
	if err := h.admin.QueryRow(h.ctx, `SELECT count, min, max, avg, energy_wh, covered_seconds FROM metric_rollups
		WHERE endpoint_id = $1 AND metric_key = $2 AND resolution = $3 AND bucket_start = $4`, ep, key, res, at).
		Scan(&r.Count, &r.Min, &r.Max, &r.Avg, &r.Wh, &r.Covered); err != nil {
		return nil
	}
	return &r
}

func fv(v float64) *float64 { return &v }

func TestRollupsAndRetention(t *testing.T) {
	h := newHarness(t)
	ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	now := time.Now().UTC().Truncate(time.Hour).Add(-2 * time.Hour) // closed, and past the grace time at any minute
	b0 := now                                                       // 5m bucket [b0, b0+5m)
	for i := 0; i <= 10; i++ {                                      // 300 W, then 600 W, one per minute
		w := 300.0
		if i >= 5 {
			w = 600
		}
		h.sample(ep, "power_consumed_w", b0.Add(time.Duration(i)*time.Minute), fv(w), "ok")
	}
	h.sample(ep, "temperature_c", b0.Add(time.Minute), nil, "invalid")
	h.sample(ep, "temperature_c", b0.Add(2*time.Minute), fv(24), "ok")
	// An old day: 20 days ago, beyond raw retention.
	old := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour).Add(time.Hour)
	_, err := h.admin.Exec(h.ctx, `SELECT monitoring_ensure_partitions_for($1::date)`, old)
	must(t, err)
	h.sample(ep, "power_consumed_w", old, fv(100), "ok")
	h.sample(ep, "power_consumed_w", old.Add(time.Minute), fv(100), "ok")
	oldPart := "metric_samples_" + old.Format("20060102")

	m := h.maintainer(time.Now().UTC())
	must(t, m.RunOnce(h.ctx))

	r := h.rollup(ep, "power_consumed_w", "5m", b0)
	if r == nil || r.Count != 5 || *r.Min != 300 || *r.Max != 300 || *r.Avg != 300 || r.Covered != 300 || math.Abs(*r.Wh-27.5) > 1e-9 {
		t.Fatalf("5m bucket 0: %+v", r)
	}
	r = h.rollup(ep, "power_consumed_w", "5m", b0.Add(5*time.Minute))
	// The 00:04 (300 W) → 00:05 (600 W) segment ends on the edge: it is all bucket 0 (4×300 + 1×450 W·min = 27.5 Wh).
	if r == nil || r.Count != 5 || *r.Min != 600 || r.Covered != 300 || math.Abs(*r.Wh-50) > 1e-9 {
		t.Fatalf("5m bucket 1: %+v", r)
	}
	if r := h.rollup(ep, "temperature_c", "5m", b0); r == nil || r.Count != 1 || *r.Avg != 24 || r.Wh != nil {
		t.Fatalf("temperature: %+v", r)
	}
	h1 := h.rollup(ep, "power_consumed_w", "1h", b0)
	if h1 == nil || h1.Count != 11 || h1.Covered != 600 || math.Abs(*h1.Wh-77.5) > 1e-9 {
		t.Fatalf("1h: %+v", h1)
	}
	// Old day: rolled up first, then dropped.
	if r := h.rollup(ep, "power_consumed_w", "5m", old); r == nil {
		t.Fatal("old day not rolled up before drop")
	}
	if n := h.count(`SELECT count(*) FROM pg_class WHERE relname = $1`, oldPart); n != 0 {
		t.Fatal("old partition kept")
	}
	if n := h.count(`SELECT count(*) FROM pg_class WHERE relname = $1`, "metric_samples_"+time.Now().UTC().AddDate(0, 0, 3).Format("20060102")); n != 1 {
		t.Fatal("future partition not ensured")
	}
	before := h.count(`SELECT count(*) FROM metric_rollups WHERE endpoint_id = $1`, ep)
	must(t, m.RunOnce(h.ctx))
	if after := h.count(`SELECT count(*) FROM metric_rollups WHERE endpoint_id = $1`, ep); after != before {
		t.Fatalf("second run not idempotent: %d → %d", before, after)
	}
	// Rollup retention: a 5m rollup older than 90 days goes, a 1h one younger than 365 stays.
	_, err = h.admin.Exec(h.ctx, `INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, covered_seconds)
		VALUES ($1, $2, 'power_consumed_w', '', '5m', now() - interval '91 days', 0, 0), ($1, $2, 'power_consumed_w', '', '1h', now() - interval '100 days', 0, 0)`, ep, h.site)
	must(t, err)
	must(t, m.RunOnce(h.ctx))
	if n := h.count(`SELECT count(*) FROM metric_rollups WHERE endpoint_id = $1 AND bucket_start < now() - interval '89 days'`, ep); n != 1 {
		t.Fatalf("rollup retention left %d old rows, want only the 1h one", n)
	}
}

// A day whose samples have no rollup is never dropped.
func TestUnrolledDayKept(t *testing.T) {
	h := newHarness(t)
	ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	old := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour).Add(time.Hour)
	_, err := h.admin.Exec(h.ctx, `SELECT monitoring_ensure_partitions_for($1::date)`, old)
	must(t, err)
	h.sample(ep, "power_consumed_w", old, fv(100), "ok")
	var dropped int
	must(t, h.admin.QueryRow(h.ctx, `SELECT monitoring_drop_partitions((now() - interval '14 days')::date)`).Scan(&dropped))
	if n := h.count(`SELECT count(*) FROM pg_class WHERE relname = $1`, "metric_samples_"+old.Format("20060102")); n != 1 {
		t.Fatal("unrolled day dropped")
	}
}

// T33 (storage half): telemetry stores samples; a missing fan reading
// stores nothing; an explicit 0 W is stored as 0.
func TestSamplesWrittenByPoller(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	env := s.Resource("/redfish/v1/Chassis/System.Embedded.1/EnvironmentMetrics")
	env["PowerWatts"] = map[string]any{"Reading": 0}
	s.Set("/redfish/v1/Chassis/System.Embedded.1/EnvironmentMetrics", env)
	fan := s.Resource("/redfish/v1/Chassis/System.Embedded.1/ThermalSubsystem/Fans/1")
	fan["SpeedPercent"] = map[string]any{"Reading": nil}
	s.Set("/redfish/v1/Chassis/System.Embedded.1/ThermalSubsystem/Fans/1", fan)
	p := h.poller()
	h.pollGroup(p, ep, "telemetry")
	var w *float64
	must(t, h.admin.QueryRow(h.ctx, `SELECT value FROM metric_samples WHERE endpoint_id = $1 AND metric_key = 'power_consumed_w'`, ep).Scan(&w))
	if w == nil || *w != 0 {
		t.Fatalf("0 W stored as %v", w)
	}
	if n := h.count(`SELECT count(*) FROM metric_samples WHERE endpoint_id = $1 AND metric_key = 'temperature_c' AND quality = 'ok'`, ep); n != 2 {
		t.Fatalf("temperatures %d", n)
	}
	if n := h.count(`SELECT count(*) FROM metric_samples WHERE endpoint_id = $1 AND metric_key = 'fan_percent'`, ep); n != 1 {
		t.Fatalf("fan rows %d, want 1 (the null fan stores nothing)", n)
	}
	if n := h.count(`SELECT count(*) FROM metric_samples WHERE endpoint_id = $1 AND generation <> (SELECT fence FROM poll_schedules WHERE endpoint_id = $1 AND grp = 'telemetry')`, ep); n != 0 {
		t.Fatal("samples not stamped with the claim fence")
	}
}

// Samples of a deleted endpoint (samples have no foreign key) neither stop
// maintenance nor keep their day from being dropped.
func TestOrphanSamplesDoNotBlockMaintenance(t *testing.T) {
	h := newHarness(t)
	ep := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	gone := uuid.New()
	old := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour).Add(time.Hour)
	_, err := h.admin.Exec(h.ctx, `SELECT monitoring_ensure_partitions_for($1::date)`, old)
	must(t, err)
	h.sample(gone, "power_consumed_w", old, fv(100), "ok")
	h.sample(ep, "power_consumed_w", old, fv(100), "ok")
	recent := time.Now().UTC().Truncate(time.Hour).Add(-time.Hour)
	h.sample(gone, "power_consumed_w", recent, fv(100), "ok")
	h.sample(ep, "power_consumed_w", recent, fv(100), "ok")
	m := h.maintainer(time.Now().UTC())
	must(t, m.RunOnce(h.ctx))
	if r := h.rollup(ep, "power_consumed_w", "5m", recent); r == nil {
		t.Fatal("live endpoint not rolled up")
	}
	if n := h.count(`SELECT count(*) FROM pg_class WHERE relname = $1`, "metric_samples_"+old.Format("20060102")); n != 0 {
		t.Fatal("orphan samples kept their day from being dropped")
	}
}
