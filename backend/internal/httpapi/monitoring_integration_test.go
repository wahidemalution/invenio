//go:build integration

package httpapi

import (
	"context"
	"testing"
)

// monitoredDevice enrols a BMC, marks it ready and enables monitoring via
// the API, returning device and endpoint ids.
func (e *env) monitoredDevice(admin *client, l bmcLab, name, host string) (dev, ep string) {
	e.t.Helper()
	dev, _ = admin.device(l.lab, l.server, name)
	r := admin.enrol(e.t, dev, host, "u", "FAKE_PASSWORD_1")
	expect(e.t, r, 201, "")
	ep = str(e.t, r, "id")
	e.markReady(ep)
	cur := admin.do("GET", "/bmc/endpoints/"+ep, nil)
	expect(e.t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(cur, "row_version"), "enabled": true}), 200, "")
	return dev, ep
}

func (e *env) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.admin.Exec(context.Background(), sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

func group(t *testing.T, r resp, name string) map[string]any {
	t.Helper()
	for _, g := range r.body["groups"].([]any) {
		if m := g.(map[string]any); m["group"] == name {
			return m
		}
	}
	t.Fatalf("group %s missing: %s", name, r.raw)
	return nil
}

func TestEnableMonitoringCreatesSchedules(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MON1")
	_, ep := e.monitoredDevice(admin, l, "srv-mon1", "192.0.2.61")
	if n := e.sqlCount(`SELECT count(*) FROM poll_schedules WHERE endpoint_id = $1 AND next_due_at <= now()`, ep); n != 4 {
		t.Fatalf("schedules %d", n)
	}
	cur := admin.do("GET", "/bmc/endpoints/"+ep, nil)
	expect(t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(cur, "row_version"), "enabled": false}), 200, "")
	if n := e.sqlCount(`SELECT count(*) FROM poll_schedules WHERE endpoint_id = $1`, ep); n != 0 {
		t.Fatalf("schedules after disable %d", n)
	}
	// An edit that resets the endpoint also stops polling.
	cur = admin.do("GET", "/bmc/endpoints/"+ep, nil)
	expect(t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(cur, "row_version"), "enabled": true}), 200, "")
	cur = admin.do("GET", "/bmc/endpoints/"+ep, nil)
	expect(t, admin.do("PATCH", "/bmc/endpoints/"+ep, map[string]any{"row_version": num(cur, "row_version"), "host": "192.0.2.62",
		"credential": map[string]any{"username": "u", "password": "FAKE_PASSWORD_1"}}), 200, "")
	if n := e.sqlCount(`SELECT count(*) FROM poll_schedules WHERE endpoint_id = $1`, ep); n != 0 {
		t.Fatalf("schedules after reset %d", n)
	}
}

// T31/T32 (API half): host power, host health and BMC connectivity are
// separate axes; freshness is computed on read.
func TestDeviceMonitoringAxes(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MON2")
	dev, ep := e.monitoredDevice(admin, l, "srv-mon2", "192.0.2.63")
	// Host off, BMC reachable, fresh.
	e.exec(`INSERT INTO bmc_snapshots (endpoint_id, grp, generation, observed_at, last_attempt_at, last_success_at, completeness, data)
		VALUES ($1, 'state', 1, now(), now(), now(), 'complete', '{"power":"off","power_raw":"Off","health":"ok","health_raw":"OK"}')`, ep)
	r := admin.do("GET", "/devices/"+dev+"/monitoring", nil)
	expect(t, r, 200, "")
	host := r.body["host"].(map[string]any)
	if host["power"] != "off" || host["health"] != "ok" || host["freshness"] != "fresh" || r.body["connectivity"] != "reachable" || r.body["endpoint_id"] != ep {
		t.Fatalf("%s", r.raw)
	}
	if g := group(t, r, "telemetry"); g["freshness"] != "never_observed" || g["completeness"] != nil {
		t.Fatalf("telemetry %v", g)
	}
	// BMC unreachable now: last known host state stays, marked stale.
	e.exec(`UPDATE bmc_snapshots SET observed_at = now() - interval '5 minutes', last_success_at = now() - interval '5 minutes',
		completeness = 'failed', error_code = 'unreachable' WHERE endpoint_id = $1`, ep)
	e.exec(`UPDATE bmc_endpoints SET connectivity = 'unreachable' WHERE id = $1`, ep)
	r = admin.do("GET", "/devices/"+dev+"/monitoring", nil)
	host = r.body["host"].(map[string]any)
	if host["power"] != "off" || host["freshness"] != "stale" || r.body["connectivity"] != "unreachable" {
		t.Fatalf("%s", r.raw)
	}
	if g := group(t, r, "state"); g["error_code"] != "unreachable" || g["completeness"] != "failed" || g["last_success_at"] == nil {
		t.Fatalf("state group %v", g)
	}
	// No BMC at all: every value null, nothing invented.
	other, _ := admin.device(l.lab, l.server, "srv-nobmc")
	r = admin.do("GET", "/devices/"+other+"/monitoring", nil)
	expect(t, r, 200, "")
	host = r.body["host"].(map[string]any)
	if r.body["endpoint_id"] != nil || host["power"] != nil || host["observed_at"] != nil || host["freshness"] != "never_observed" || len(r.body["readings"].([]any)) != 0 {
		t.Fatalf("%s", r.raw)
	}
}

func TestMissingReadingIsNull(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MON3")
	dev, ep := e.monitoredDevice(admin, l, "srv-mon3", "192.0.2.64")
	e.exec(`INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, value, unit, quality, source_path, sample_at, generation)
		VALUES ($1, $2, 'power_consumed_w', '', NULL, 'W', 'invalid', '/x', now(), 1),
		       ($1, $2, 'temperature_c', 'Inlet', 23, 'Cel', 'ok', '/y', now() - interval '10 minutes', 1)`, ep, l.site)
	r := admin.do("GET", "/devices/"+dev+"/monitoring", nil)
	expect(t, r, 200, "")
	rd := r.body["readings"].([]any)
	if len(rd) != 2 {
		t.Fatalf("%s", r.raw)
	}
	for _, x := range rd {
		m := x.(map[string]any)
		switch m["key"] {
		case "power_consumed_w":
			if m["value"] != nil || m["quality"] != "invalid" {
				t.Fatalf("invalid reading shown as %v", m)
			}
		case "temperature_c":
			if m["value"] != 23.0 || m["freshness"] != "stale" {
				t.Fatalf("old reading %v", m)
			}
		}
	}
}

func TestSyncNowRateLimitAndPermission(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MON4")
	dev, ep := e.monitoredDevice(admin, l, "srv-mon4", "192.0.2.65")
	e.exec(`UPDATE poll_schedules SET next_due_at = now() + interval '1 hour' WHERE endpoint_id = $1`, ep)
	viewer := e.mkUser(admin, "view.a", "viewer", &l.site)
	noc := e.mkUser(admin, "noc.a", "noc_operator", &l.site)
	expect(t, viewer.do("POST", "/devices/"+dev+"/monitoring/sync", nil), 403, "forbidden")
	expect(t, noc.do("POST", "/devices/"+dev+"/monitoring/sync", nil), 202, "")
	if n := e.sqlCount(`SELECT count(*) FROM poll_schedules WHERE endpoint_id = $1 AND next_due_at <= now()`, ep); n != 4 {
		t.Fatalf("due after sync %d", n)
	}
	expect(t, noc.do("POST", "/devices/"+dev+"/monitoring/sync", nil), 429, "sync_rate_limited")
	plain, _ := admin.device(l.lab, l.server, "srv-plain")
	expect(t, noc.do("POST", "/devices/"+plain+"/monitoring/sync", nil), 409, "monitoring_disabled")
	if n := e.sqlCount(`SELECT count(*) FROM audit_events WHERE action = 'monitoring.sync_requested'`); n != 1 {
		t.Fatalf("sync audits %d", n)
	}
}

func TestMonitoringSiteIsolation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "MONA")
	b := bmcLab{lab: e.lab(admin, "MONB"), server: a.server}
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "198.51.100.0/24"}), 201, "")
	devA, epA := e.monitoredDevice(admin, a, "srv-a", "192.0.2.66")
	_, epB := e.monitoredDevice(admin, b, "srv-b", "198.51.100.67")
	for _, x := range []struct{ ep, site string }{{epA, a.site}, {epB, b.site}} {
		e.exec(`INSERT INTO hardware_events (endpoint_id, device_id, site_id, log_uri, entry_id, fingerprint, severity, message, received_at)
			SELECT id, device_id, site_id, '/l', '1', sha256(gen_random_uuid()::text::bytea), 'critical', 'DIMM failed', now() FROM bmc_endpoints WHERE id = $1`, x.ep)
		e.exec(`INSERT INTO bmc_snapshots (endpoint_id, grp, generation, observed_at, last_attempt_at, last_success_at, completeness, data)
			VALUES ($1, 'state', 1, now(), now(), now(), 'complete', '{"power":"on","health":"ok"}')`, x.ep)
	}
	noc := e.mkUser(admin, "noc.b", "noc_operator", &b.site)
	for _, path := range []string{"/monitoring", "/components", "/component-changes", "/events", "/power-transitions"} {
		expect(t, noc.do("GET", "/devices/"+devA+path, nil), 404, "not_found")
	}
	expect(t, noc.do("POST", "/devices/"+devA+"/monitoring/sync", nil), 404, "not_found")
	r := noc.do("GET", "/monitoring/events", nil)
	expect(t, r, 200, "")
	if got := items(t, r); len(got) != 1 || got[0]["site_id"] != b.site {
		t.Fatalf("events leak across sites: %s", r.raw)
	}
	r = noc.do("GET", "/monitoring/health", nil)
	expect(t, r, 200, "")
	if got := items(t, r); len(got) != 1 || got[0]["device_name"] != "srv-b" || got[0]["power"] != "on" || got[0]["freshness"] != "fresh" {
		t.Fatalf("health rows: %s", r.raw)
	}
	expect(t, noc.do("GET", "/monitoring/events?site_id="+a.site, nil), 200, "")
	if got := items(t, noc.do("GET", "/monitoring/events?site_id="+a.site, nil)); len(got) != 0 {
		t.Fatal("site filter bypasses scope")
	}
	r = admin.do("GET", "/monitoring/events?severity=critical", nil)
	if got := items(t, r); len(got) != 2 {
		t.Fatalf("admin events %s", r.raw)
	}
	expect(t, noc.do("GET", "/monitoring/collector", nil), 200, "")
}
