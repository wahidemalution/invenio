//go:build integration

package collector

import (
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/store"
)

type alertRow struct {
	ID           uuid.UUID
	Status       string
	Severity     string
	Scope        string
	Evidence     map[string]any
	SuppressedBy *uuid.UUID
}

func (h *harness) evaluator() *AlertEvaluator {
	h.t.Helper()
	wp, err := store.Open(h.ctx, readURL(h.t, "TEST_WORKER_DATABASE_URL_FILE"), "t-alerts")
	must(h.t, err)
	h.t.Cleanup(wp.Close)
	_, err = h.admin.Exec(h.ctx, `TRUNCATE alerts, maintenance_windows CASCADE`)
	must(h.t, err)
	return NewAlertEvaluator(wp, slog.New(slog.NewJSONHandler(h.logs, nil)), DefaultAlertOptions())
}

// collectorAlive records a fresh collector heartbeat, as a running poller does.
func (h *harness) collectorAlive() {
	h.t.Helper()
	_, err := h.admin.Exec(h.ctx, `INSERT INTO collector_heartbeats (owner, role, started_at, last_seen_at) VALUES ('test-poller', 'collector', now(), now())
		ON CONFLICT (owner) DO UPDATE SET role = 'collector', last_seen_at = now()`)
	must(h.t, err)
}

func (h *harness) collectorDead() {
	h.t.Helper()
	_, err := h.admin.Exec(h.ctx, `UPDATE collector_heartbeats SET last_seen_at = now() - interval '1 hour'`)
	must(h.t, err)
}

func (h *harness) eval(e *AlertEvaluator) {
	h.t.Helper()
	must(h.t, e.RunOnce(h.ctx))
}

func (h *harness) alerts(rule string) []alertRow {
	h.t.Helper()
	rows, err := h.admin.Query(h.ctx, `SELECT id, status, severity, scope, evidence, suppressed_by FROM alerts WHERE rule = $1 ORDER BY opened_at, id`, rule)
	must(h.t, err)
	defer rows.Close()
	var out []alertRow
	for rows.Next() {
		var a alertRow
		must(h.t, rows.Scan(&a.ID, &a.Status, &a.Severity, &a.Scope, &a.Evidence, &a.SuppressedBy))
		out = append(out, a)
	}
	return out
}

func (h *harness) history(id uuid.UUID) []string {
	h.t.Helper()
	rows, err := h.admin.Query(h.ctx, `SELECT kind FROM alert_history WHERE alert_id = $1 ORDER BY id`, id)
	must(h.t, err)
	defer rows.Close()
	var out []string
	for rows.Next() {
		var k string
		must(h.t, rows.Scan(&k))
		out = append(out, k)
	}
	return out
}

func setDimmHealth(s *mock.Server, slot, health string) {
	d := s.Resource(dellSys + "/Memory/" + slot)
	d["Status"] = map[string]any{"Health": health, "State": "Enabled"}
	s.Set(dellSys+"/Memory/"+slot, d)
}

// T26: a DIMM reported Critical opens one critical alert carrying slot,
// serial and source URI.
func TestDimmCriticalOpensAlert(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	h.pollGroup(p, ep, "components")
	h.eval(e)
	if a := h.alerts("component_critical"); len(a) != 0 {
		t.Fatalf("healthy DIMMs opened alerts: %+v", a)
	}
	setDimmHealth(s, "DIMM_A1", "Critical")
	h.pollGroup(p, ep, "components")
	h.eval(e)
	h.eval(e)
	a := h.alerts("component_critical")
	if len(a) != 1 || a[0].Status != "open" || a[0].Severity != "critical" || a[0].Scope != "memory:DIMM_A1" {
		t.Fatalf("%+v", a)
	}
	ev := a[0].Evidence
	if ev["slot"] != "DIMM_A1" || ev["serial"] != "SYNTH-DIMM-1-1" || ev["uri"] != dellSys+"/Memory/DIMM_A1" || ev["observed_at"] == nil {
		t.Fatalf("evidence %v", ev)
	}
}

// T28: suspected missing after two complete inventories opens a warning
// with the change record as evidence; no cause is invented.
func TestSuspectedMissingOpensAlert(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	h.pollGroup(p, ep, "components")
	mem := s.Resource(dellSys + "/Memory")
	mem["Members"] = []any{map[string]any{"@odata.id": dellSys + "/Memory/DIMM_A1"}}
	mem["Members@odata.count"] = 1
	s.Set(dellSys+"/Memory", mem)
	h.pollGroup(p, ep, "components")
	h.eval(e)
	if a := h.alerts("component_missing"); len(a) != 0 {
		t.Fatalf("one omission opened an alert: %+v", a)
	}
	h.pollGroup(p, ep, "components")
	h.eval(e)
	a := h.alerts("component_missing")
	if len(a) != 1 || a[0].Severity != "warning" || a[0].Scope != "memory:DIMM_A2" || a[0].Evidence["serial"] != "SYNTH-DIMM-1-2" {
		t.Fatalf("%+v", a)
	}
	if _, ok := a[0].Evidence["cause"]; ok {
		t.Fatal("cause invented")
	}
}

// T41: repeated evaluation keeps one alert; acknowledge does not stop
// evaluation; stale data does not resolve; two fresh healthy polls do; a
// recurrence opens a new alert and history is kept.
func TestAlertLifecycleAckRecover(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	setDimmHealth(s, "DIMM_A1", "Critical")
	for i := 0; i < 3; i++ {
		h.pollGroup(p, ep, "components")
		h.eval(e)
	}
	a := h.alerts("component_critical")
	if len(a) != 1 {
		t.Fatalf("repeated: %d alerts", len(a))
	}
	_, err := h.admin.Exec(h.ctx, `UPDATE alerts SET status = 'acknowledged', acknowledged_at = now() WHERE id = $1`, a[0].ID)
	must(t, err)
	h.pollGroup(p, ep, "components")
	h.eval(e)
	if a := h.alerts("component_critical"); len(a) != 1 || a[0].Status != "acknowledged" {
		t.Fatalf("ack lost or duplicated: %+v", a)
	}
	setDimmHealth(s, "DIMM_A1", "OK")
	h.pollGroup(p, ep, "components")
	h.eval(e)
	// The components group goes stale: no further fresh evidence.
	_, err = h.admin.Exec(h.ctx, `UPDATE bmc_snapshots SET last_success_at = now() - interval '1 hour', observed_at = now() - interval '1 hour' WHERE endpoint_id = $1 AND grp = 'components'`, ep)
	must(t, err)
	h.eval(e)
	h.eval(e)
	if a := h.alerts("component_critical"); a[0].Status == "resolved" {
		t.Fatal("resolved without a second fresh healthy observation")
	}
	h.pollGroup(p, ep, "components")
	h.eval(e)
	a = h.alerts("component_critical")
	if a[0].Status != "resolved" {
		t.Fatalf("not resolved after two fresh healthy polls: %+v", a[0])
	}
	if got := h.history(a[0].ID); len(got) != 2 || got[0] != "opened" || got[1] != "resolved" {
		t.Fatalf("history %v", got)
	}
	setDimmHealth(s, "DIMM_A1", "Critical")
	h.pollGroup(p, ep, "components")
	h.eval(e)
	if a := h.alerts("component_critical"); len(a) != 2 || a[0].Status != "resolved" || a[1].Status != "open" {
		t.Fatalf("recurrence: %+v", a)
	}
}

// With the collector offline, one parent alert opens and no per-device
// unreachable or stale alerts.
func TestCollectorOfflineSuppressesDeviceAlerts(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	h.pollAll(p)
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_snapshots SET last_success_at = now() - interval '1 hour', observed_at = now() - interval '1 hour', error_code = 'unreachable' WHERE endpoint_id = $1`, ep)
	must(t, err)
	_, err = h.admin.Exec(h.ctx, `UPDATE poll_schedules SET failures = 5 WHERE endpoint_id = $1`, ep)
	must(t, err)
	h.collectorDead()
	h.eval(e)
	if a := h.alerts("collector_offline"); len(a) != 1 || a[0].Severity != "critical" {
		t.Fatalf("parent: %+v", a)
	}
	if n := len(h.alerts("bmc_unreachable")) + len(h.alerts("data_stale")); n != 0 {
		t.Fatalf("%d per-device alerts during a collector outage", n)
	}
	h.collectorAlive()
	h.eval(e)
	if a := h.alerts("bmc_unreachable"); len(a) != 1 {
		t.Fatalf("own cause after the outage: %+v", a)
	}
}

// T40: inside a maintenance window the alert opens, is marked suppressed
// with the window, and polling continues; after the window the mark clears
// without a second alert.
func TestMaintenanceSuppressesNotCollection(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	var user, win uuid.UUID
	must(t, h.admin.QueryRow(h.ctx, `INSERT INTO users (username, display_name, password_hash) VALUES ('mw-'||gen_random_uuid(), 'MW', 'x') RETURNING id`).Scan(&user))
	must(t, h.admin.QueryRow(h.ctx, `INSERT INTO maintenance_windows (site_id, starts_at, ends_at, reason, created_by)
		VALUES ($1, now() - interval '1 minute', now() + interval '1 hour', 'Ganti DIMM', $2) RETURNING id`, h.site, user).Scan(&win))
	setDimmHealth(s, "DIMM_A1", "Critical")
	h.pollGroup(p, ep, "components")
	before := h.snap(ep, "components").Generation
	h.eval(e)
	a := h.alerts("component_critical")
	if len(a) != 1 || a[0].SuppressedBy == nil || *a[0].SuppressedBy != win {
		t.Fatalf("not suppressed: %+v", a)
	}
	h.due(ep)
	h.pollGroup(p, ep, "components")
	if h.snap(ep, "components").Generation <= before {
		t.Fatal("collection stopped during maintenance")
	}
	_, err := h.admin.Exec(h.ctx, `UPDATE maintenance_windows SET ends_at = now() - interval '1 second', starts_at = now() - interval '2 minutes' WHERE id = $1`, win)
	must(t, err)
	h.eval(e)
	a = h.alerts("component_critical")
	if len(a) != 1 || a[0].SuppressedBy != nil || a[0].Status != "open" {
		t.Fatalf("after window: %+v", a)
	}
	if got := h.history(a[0].ID); len(got) != 3 || got[1] != "suppressed" || got[2] != "unsuppressed" {
		t.Fatalf("history %v", got)
	}
}

// Inlet temperature: only after three consecutive fresh samples above the
// threshold, and only from a sensor whose role is inlet.
func TestInletNeedsThreeSamples(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	e := h.evaluator()
	h.collectorAlive()
	ins := func(scope, role string, v float64, ago time.Duration) {
		_, err := h.admin.Exec(h.ctx, `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, role, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'temperature_c', $3, $4, $5, 'Cel', 'ok', '/t', now() - $6::interval, 1)`, ep, h.site, scope, role, v, ago.String())
		must(t, err)
	}
	ins("Inlet", "inlet", 41, 3*time.Minute)
	ins("Inlet", "inlet", 42, 2*time.Minute)
	ins("CPU1", "cpu", 90, 2*time.Minute)
	ins("CPU1", "cpu", 91, time.Minute)
	ins("CPU1", "cpu", 92, 30*time.Second)
	h.eval(e)
	if a := h.alerts("inlet_temperature"); len(a) != 0 {
		t.Fatalf("two samples or a CPU sensor opened: %+v", a)
	}
	ins("Inlet", "inlet", 43, time.Minute)
	h.eval(e)
	if a := h.alerts("inlet_temperature"); len(a) != 1 || a[0].Severity != "critical" || a[0].Scope != "Inlet" {
		t.Fatalf("%+v", a)
	}
}

func (h *harness) sql(q string, args ...any) {
	h.t.Helper()
	_, err := h.admin.Exec(h.ctx, q, args...)
	must(h.t, err)
}

// setDimms changes which modules the BMC lists.
func setDimms(s *mock.Server, slots ...string) {
	mem := s.Resource(dellSys + "/Memory")
	var m []any
	for _, x := range slots {
		m = append(m, map[string]any{"@odata.id": dellSys + "/Memory/" + x})
	}
	mem["Members"], mem["Members@odata.count"] = m, len(m)
	s.Set(dellSys+"/Memory", mem)
}

func active(rows []alertRow) int {
	n := 0
	for _, a := range rows {
		if a.Status != "resolved" {
			n++
		}
	}
	return n
}

// After an outage every device is stale until its first poll. That is the
// collector's fault, already reported; only a poll attempt that ran and
// left the data stale is the device's own problem.
func TestDataStaleWaitsForAPollAttempt(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.pollAll(p)
	h.sql(`UPDATE bmc_snapshots SET last_success_at = now() - interval '10 minutes', observed_at = now() - interval '10 minutes', last_attempt_at = now() - interval '10 minutes' WHERE endpoint_id = $1`, ep)
	h.collectorAlive()
	h.eval(e)
	if a := h.alerts("data_stale"); len(a) != 0 {
		t.Fatalf("opened before the recovered collector polled: %+v", a)
	}
	h.sql(`UPDATE bmc_snapshots SET last_attempt_at = now(), error_code = 'protocol_error' WHERE endpoint_id = $1`, ep)
	h.eval(e)
	if a := h.alerts("data_stale"); len(a) != 1 {
		t.Fatalf("failed attempt with stale data: %+v", a)
	}
}

// A removed part is not evidence of its last health, and resolving the
// "missing" alert by hand accepts that removal until it happens again.
func TestRemovedComponentAlertsCanBeClosed(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	setDimmHealth(s, "DIMM_A2", "Critical")
	poll := func(n int) {
		for range n {
			h.pollGroup(p, ep, "components")
			h.eval(e)
		}
	}
	poll(1)
	setDimms(s, "DIMM_A1")
	poll(3)
	if c, m := active(h.alerts("component_critical")), active(h.alerts("component_missing")); c != 1 || m != 1 {
		t.Fatalf("before closing: critical %d, missing %d", c, m)
	}
	h.sql(`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'manual', resolve_reason = 'DIMM dilepas'`)
	poll(2)
	if c, m := active(h.alerts("component_critical")), active(h.alerts("component_missing")); c != 0 || m != 0 {
		t.Fatalf("reopened for the same removal: critical %d, missing %d", c, m)
	}
	setDimmHealth(s, "DIMM_A2", "OK")
	setDimms(s, "DIMM_A1", "DIMM_A2")
	poll(1)
	setDimms(s, "DIMM_A1")
	poll(2)
	if m := active(h.alerts("component_missing")); m != 1 {
		t.Fatalf("a second removal must open again, got %d", m)
	}
}

// Empty slots some BMCs list as Absent were never installed.
func TestEmptySlotsDoNotAlert(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	s.Set(dellSys+"/Memory/DIMM_A2", map[string]any{"@odata.id": dellSys + "/Memory/DIMM_A2", "Id": "DIMM_A2", "Status": map[string]any{"State": "Absent"}})
	for range 4 {
		h.pollGroup(p, ep, "components")
		h.eval(e)
	}
	if a := h.alerts("component_missing"); len(a) != 0 {
		t.Fatalf("empty slot: %+v", a)
	}
}

// One alert that cannot be stored must not stop the others.
func TestOneBadAlertDoesNotStopEvaluation(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	setDimmHealth(s, "DIMM_A1", "Critical")
	setDimmHealth(s, "DIMM_A2", "Critical")
	h.pollGroup(p, ep, "components")
	// A device name and a slot name at their longest.
	h.sql(`UPDATE devices SET name = repeat('n', 200) WHERE id = (SELECT device_id FROM bmc_endpoints WHERE id = $1)`, ep)
	h.sql(`UPDATE hardware_components SET slot_key = repeat('s', 250) WHERE endpoint_id = $1 AND slot_key = 'DIMM_A1'`, ep)
	h.eval(e)
	if a := h.alerts("component_critical"); len(a) != 2 {
		t.Fatalf("long names: %d alerts", len(a))
	}
	h.sql(`TRUNCATE alerts CASCADE`)
	h.sql(`ALTER TABLE alerts ADD CONSTRAINT test_reject CHECK (scope <> 'memory:DIMM_A2')`)
	t.Cleanup(func() { h.sql(`ALTER TABLE alerts DROP CONSTRAINT IF EXISTS test_reject`) })
	h.eval(e)
	if a := h.alerts("component_critical"); len(a) != 1 {
		t.Fatalf("one rejected row stopped the rest: %d alerts", len(a))
	}
	var fresh bool
	must(t, h.admin.QueryRow(h.ctx, `SELECT evaluated_at > now() - interval '1 minute' FROM alert_engine`).Scan(&fresh))
	if !fresh {
		t.Fatal("evaluation time not recorded")
	}
}

// Switching monitoring off ends the alerts with a reason that does not
// claim recovery.
func TestUnmonitoredEndpointClosesAlerts(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	setDimmHealth(s, "DIMM_A1", "Critical")
	h.pollGroup(p, ep, "components")
	h.eval(e)
	h.sql(`UPDATE bmc_endpoints SET monitoring_enabled = false WHERE id = $1`, ep)
	h.eval(e)
	var status string
	var reason *string
	must(t, h.admin.QueryRow(h.ctx, `SELECT status, resolve_reason FROM alerts WHERE rule = 'component_critical'`).Scan(&status, &reason))
	if status != "resolved" || reason == nil || *reason != "Pemantauan BMC dihentikan" {
		t.Fatalf("status %s reason %v", status, reason)
	}
}

// Thresholds of a site row win; an escalation needs a new acknowledgement.
func TestSiteThresholdsAndEscalation(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	e := h.evaluator()
	h.collectorAlive()
	h.sql(`INSERT INTO alert_settings (site_id, inlet_warn_c, inlet_crit_c) VALUES ($1, 28, 32)`, h.site)
	ins := func(v float64, ago string) {
		h.sql(`INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, role, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'temperature_c', 'Inlet', 'inlet', $3, 'Cel', 'ok', '/t', now() - $4::interval, 1)`, ep, h.site, v, ago)
	}
	ins(30, "170 seconds")
	ins(30, "160 seconds")
	ins(30, "150 seconds")
	h.eval(e)
	a := h.alerts("inlet_temperature")
	if len(a) != 1 || a[0].Severity != "warning" {
		t.Fatalf("site threshold ignored: %+v", a)
	}
	h.sql(`UPDATE alerts SET status = 'acknowledged', acknowledged_at = now()`)
	ins(33, "30 seconds")
	ins(33, "20 seconds")
	ins(33, "10 seconds")
	h.eval(e)
	a = h.alerts("inlet_temperature")
	if len(a) != 1 || a[0].Severity != "critical" || a[0].Status != "open" {
		t.Fatalf("escalated alert stays acknowledged: %+v", a)
	}
}

// A healthy read that has gone stale since is not counted, even if it is
// newer than the last observation the alert used.
func TestStaleHealthyReadIsNotCounted(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	e := h.evaluator()
	h.collectorAlive()
	setDimmHealth(s, "DIMM_A1", "Critical")
	h.pollGroup(p, ep, "components")
	h.eval(e)
	setDimmHealth(s, "DIMM_A1", "OK")
	h.pollGroup(p, ep, "components")
	h.sql(`UPDATE alerts SET last_observed_at = now() - interval '2 hours'`)
	h.sql(`UPDATE bmc_snapshots SET last_success_at = now() - interval '1 hour' WHERE endpoint_id = $1`, ep)
	h.eval(e)
	var streak int
	must(t, h.admin.QueryRow(h.ctx, `SELECT healthy_streak FROM alerts WHERE rule = 'component_critical'`).Scan(&streak))
	if streak != 0 {
		t.Fatal("stale healthy read counted")
	}
}
