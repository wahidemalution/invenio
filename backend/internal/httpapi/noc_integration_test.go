//go:build integration

package httpapi

import (
	"bufio"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"
)

func (e *env) openAlert(site, ep, rule, scope, severity string) string {
	e.t.Helper()
	var id string
	err := e.admin.QueryRow(e.t.Context(), `INSERT INTO alerts (rule, site_id, endpoint_id, device_id, scope, severity, title, evidence)
		SELECT $1, $2::uuid, e.id, e.device_id, $3, $4, 'Critical component', '{"slot":"DIMM_A1"}' FROM bmc_endpoints e WHERE e.id = $5::uuid
		RETURNING id`, rule, site, scope, severity, ep).Scan(&id)
	if err != nil {
		e.t.Fatal(err)
	}
	e.exec(`INSERT INTO alert_history (alert_id, kind) VALUES ($1, 'opened')`, id)
	return id
}

func TestAlertAckResolvePermissions(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "ALR1")
	_, ep := e.monitoredDevice(admin, l, "srv-alr1", "192.0.2.71")
	id := e.openAlert(l.site, ep, "component_critical", "memory:DIMM_A1", "critical")
	viewer := e.mkUser(admin, "view.alr", "viewer", &l.site)
	noc := e.mkUser(admin, "noc.alr", "noc_operator", &l.site)

	r := viewer.do("GET", "/alerts", nil)
	expect(t, r, 200, "")
	if got := items(t, r); len(got) != 1 || got[0]["status"] != "open" || got[0]["device_name"] != "srv-alr1" {
		t.Fatalf("%s", r.raw)
	}
	expect(t, viewer.do("POST", "/alerts/"+id+"/ack", map[string]any{}), 403, "forbidden")
	r = noc.do("POST", "/alerts/"+id+"/ack", map[string]any{"note": "Teknisi menuju lokasi"})
	expect(t, r, 200, "")
	if r.body["status"] != "acknowledged" || r.body["acknowledged_by"] != "noc.alr" {
		t.Fatalf("%s", r.raw)
	}
	expect(t, noc.do("POST", "/alerts/"+id+"/ack", map[string]any{}), 409, "alert_not_open")
	expect(t, noc.do("POST", "/alerts/"+id+"/resolve", map[string]any{"reason": ""}), 422, "validation_failed")
	r = noc.do("POST", "/alerts/"+id+"/resolve", map[string]any{"reason": "DIMM diganti, tiket INC-1"})
	expect(t, r, 200, "")
	if r.body["status"] != "resolved" || r.body["resolution"] != "manual" || r.body["resolve_reason"] != "DIMM diganti, tiket INC-1" {
		t.Fatalf("%s", r.raw)
	}
	hist := r.body["history"].([]any)
	if len(hist) != 3 || hist[1].(map[string]any)["kind"] != "acknowledged" || hist[1].(map[string]any)["note"] != "Teknisi menuju lokasi" {
		t.Fatalf("history %v", hist)
	}
	expect(t, noc.do("POST", "/alerts/"+id+"/resolve", map[string]any{"reason": "lagi"}), 409, "alert_resolved")
	if n := e.sqlCount(`SELECT count(*) FROM audit_events WHERE action IN ('alert.acknowledged', 'alert.resolved')`); n != 2 {
		t.Fatalf("audits %d", n)
	}
	if got := items(t, viewer.do("GET", "/alerts?status=resolved", nil)); len(got) != 1 {
		t.Fatal("resolved filter")
	}
	if got := items(t, viewer.do("GET", "/alerts", nil)); len(got) != 0 {
		t.Fatal("resolved alert still active")
	}
}

// Alerts the worker stored before ADR-0015 are shown in English without
// rewriting them; a person's text and unknown titles stay as written.
func TestLegacyAlertTextShownInEnglish(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "ALLG")
	_, ep := e.monitoredDevice(admin, l, "srv-gudang", "192.0.2.74")
	comp := e.openAlert(l.site, ep, "component_critical", "memory:DIMM_A2", "critical")
	e.exec(`UPDATE alerts SET title = 'Komponen kritis: srv-gudang DIMM_A2' WHERE id = $1`, comp)
	var auto, manual, custom string
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(e.admin.QueryRow(t.Context(), `INSERT INTO alerts (rule, site_id, endpoint_id, device_id, scope, severity, title, status, resolved_at, resolution, resolve_reason)
		SELECT 'bmc_unreachable', $1::uuid, e.id, e.device_id, '', 'critical', 'BMC tidak menjawab: srv-gudang', 'resolved', now(), 'auto', 'Pemantauan BMC dihentikan'
		FROM bmc_endpoints e WHERE e.id = $2::uuid RETURNING id`, l.site, ep).Scan(&auto))
	e.exec(`INSERT INTO alert_history (alert_id, kind, note) VALUES ($1, 'opened', NULL), ($1, 'resolved', 'Pemantauan BMC dihentikan')`, auto)
	must(e.admin.QueryRow(t.Context(), `INSERT INTO alerts (rule, severity, title, status, resolved_at, resolution, resolve_reason)
		VALUES ('backup_overdue', 'critical', 'Backup terlambat', 'resolved', now(), 'manual', 'Pemantauan BMC dihentikan') RETURNING id`).Scan(&manual))
	must(e.admin.QueryRow(t.Context(), `INSERT INTO alerts (rule, severity, title) VALUES ('poll_lag', 'warning', 'Judul lama yang lain') RETURNING id`).Scan(&custom))

	titles := map[string]any{}
	for _, x := range items(t, admin.do("GET", "/alerts?status=all", nil)) {
		titles[x["id"].(string)] = x["title"]
	}
	for id, want := range map[string]string{comp: "Critical component: srv-gudang DIMM_A2", auto: "BMC unreachable: srv-gudang",
		manual: "Backup overdue", custom: "Judul lama yang lain"} {
		if titles[id] != want {
			t.Errorf("list title of %s = %v, want %s", id, titles[id], want)
		}
	}
	r := admin.do("GET", "/alerts/"+auto, nil)
	hist := r.body["history"].([]any)
	if r.body["title"] != "BMC unreachable: srv-gudang" || r.body["resolve_reason"] != "BMC monitoring stopped" ||
		hist[1].(map[string]any)["note"] != "BMC monitoring stopped" {
		t.Fatalf("auto-resolved legacy alert: %s", r.raw)
	}
	// A person's reason is never translated, even when it matches.
	if r := admin.do("GET", "/alerts/"+manual, nil); r.body["resolve_reason"] != "Pemantauan BMC dihentikan" {
		t.Fatalf("manual reason: %s", r.raw)
	}
	// Nothing is rewritten in the database.
	var stored, reason string
	must(e.admin.QueryRow(t.Context(), `SELECT title, resolve_reason FROM alerts WHERE id = $1`, auto).Scan(&stored, &reason))
	if stored != "BMC tidak menjawab: srv-gudang" || reason != "Pemantauan BMC dihentikan" {
		t.Fatalf("stored row changed: %q %q", stored, reason)
	}
}

func TestAlertSiteIsolation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "ALRA")
	b := bmcLab{lab: e.lab(admin, "ALRB"), server: a.server}
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "198.51.100.0/24"}), 201, "")
	_, epA := e.monitoredDevice(admin, a, "srv-ia", "192.0.2.72")
	_, epB := e.monitoredDevice(admin, b, "srv-ib", "198.51.100.72")
	idA := e.openAlert(a.site, epA, "component_critical", "memory:DIMM_A1", "critical")
	e.openAlert(b.site, epB, "component_critical", "memory:DIMM_A1", "critical")
	e.exec(`INSERT INTO alerts (rule, severity, title) VALUES ('collector_offline', 'critical', 'Collector offline')`)
	noc := e.mkUser(admin, "noc.ib", "noc_operator", &b.site)
	r := noc.do("GET", "/alerts", nil)
	got := items(t, r)
	if len(got) != 2 {
		t.Fatalf("want own site + global: %s", r.raw)
	}
	for _, x := range got {
		if x["site_id"] == a.site {
			t.Fatalf("leak: %s", r.raw)
		}
	}
	expect(t, noc.do("GET", "/alerts/"+idA, nil), 404, "not_found")
	expect(t, noc.do("POST", "/alerts/"+idA+"/ack", map[string]any{}), 404, "not_found")
	if c := noc.do("GET", "/overview", nil); c.body["alerts"].(map[string]any)["critical"].(float64) != 2 {
		t.Fatalf("overview counts %s", c.raw)
	}
	// Filtering by site keeps the global cause in view.
	if got := items(t, noc.do("GET", "/alerts?site_id="+b.site, nil)); len(got) != 2 {
		t.Fatalf("site filter hides the global alert: %v", got)
	}
	// An evaluator that never ran or stopped is said so.
	evaluation := func() (any, any) {
		c := noc.do("GET", "/overview", nil)
		m := c.body["alerts"].(map[string]any)
		return m["evaluated_at"], m["evaluation_late"]
	}
	e.exec(`DELETE FROM alert_engine`)
	if at, late := evaluation(); at != nil || late != true {
		t.Fatalf("never evaluated: %v %v", at, late)
	}
	e.exec(`INSERT INTO alert_engine (evaluated_at) VALUES (now())`)
	if at, late := evaluation(); at == nil || late != false {
		t.Fatalf("just evaluated: %v %v", at, late)
	}
	e.exec(`UPDATE alert_engine SET evaluated_at = now() - interval '3 minutes'`)
	if at, late := evaluation(); at == nil || late != true {
		t.Fatalf("stopped evaluator: %v %v", at, late)
	}
}

func TestMaintenanceWindowValidation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MW1")
	dev, _ := e.monitoredDevice(admin, l, "srv-mw1", "192.0.2.73")
	otherDev, _ := admin.device(e.lab(admin, "MW2"), l.server, "srv-mw2")
	noc := e.mkUser(admin, "noc.mw", "noc_operator", &l.site)
	viewer := e.mkUser(admin, "view.mw", "viewer", &l.site)
	now := time.Now().UTC()
	body := func(start, end time.Time, devs []string) map[string]any {
		m := map[string]any{"site_id": l.site, "starts_at": start.Format(time.RFC3339), "ends_at": end.Format(time.RFC3339), "reason": "Ganti DIMM rack A01"}
		if devs != nil {
			m["device_ids"] = devs
		}
		return m
	}
	expect(t, viewer.do("POST", "/maintenance-windows", body(now, now.Add(time.Hour), nil)), 403, "forbidden")
	expect(t, noc.do("POST", "/maintenance-windows", body(now.Add(time.Hour), now, nil)), 422, "validation_failed")
	expect(t, noc.do("POST", "/maintenance-windows", body(now, now.Add(15*24*time.Hour), nil)), 422, "validation_failed")
	expect(t, noc.do("POST", "/maintenance-windows", body(now.Add(-2*time.Hour), now.Add(-time.Hour), nil)), 422, "validation_failed")
	expect(t, noc.do("POST", "/maintenance-windows", body(now, now.Add(time.Hour), []string{otherDev})), 422, "validation_failed")
	r := noc.do("POST", "/maintenance-windows", body(now, now.Add(time.Hour), []string{dev}))
	expect(t, r, 201, "")
	id := str(t, r, "id")
	if r.body["active"] != true || r.body["created_by"] != "noc.mw" {
		t.Fatalf("%s", r.raw)
	}
	if got := items(t, viewer.do("GET", "/maintenance-windows", nil)); len(got) != 1 {
		t.Fatal("list")
	}
	expect(t, viewer.do("POST", "/maintenance-windows/"+id+"/end", nil), 403, "forbidden")
	expect(t, noc.do("POST", "/maintenance-windows/"+id+"/end", nil), 204, "")
	expect(t, noc.do("POST", "/maintenance-windows/"+id+"/end", nil), 409, "window_not_active")
	if got := items(t, viewer.do("GET", "/maintenance-windows", nil)); len(got) != 0 {
		t.Fatal("ended window still listed as current")
	}
	if n := e.sqlCount(`SELECT count(*) FROM audit_events WHERE action IN ('maintenance.created', 'maintenance.ended')`); n != 2 {
		t.Fatalf("audits %d", n)
	}
}

// T34/T35 through the API: 300 W for 24 h is 7.2 kWh; a 6 h gap is not
// integrated and lowers coverage.
func TestMetricsRangeAndEnergy(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "MET1")
	dev, ep := e.monitoredDevice(admin, l, "srv-met1", "192.0.2.74")
	e.exec(`SELECT monitoring_ensure_partitions_for(current_date - 2), monitoring_ensure_partitions_for(current_date - 1)`)
	e.exec(`INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, value, unit, quality, source_path, sample_at, generation)
		SELECT $1, $2, 'power_consumed_w', '', 300, 'W', 'ok', '/p', now() - make_interval(secs => g * 60), 1
		FROM generate_series(0, 1440) g`, ep, l.site)
	r := admin.do("GET", "/devices/"+dev+"/metrics?key=power_consumed_w&range=24h", nil)
	expect(t, r, 200, "")
	en := r.body["energy"].(map[string]any)
	if kwh := en["kwh"].(float64); math.Abs(kwh-7.2) > 0.02 || en["coverage"].(float64) < 0.99 {
		t.Fatalf("energy %v", en)
	}
	if r.body["resolution"] != "5m" || len(r.body["buckets"].([]any)) < 280 || len(r.body["buckets"].([]any)) > 290 {
		t.Fatalf("buckets %v %d", r.body["resolution"], len(r.body["buckets"].([]any)))
	}
	e.exec(`DELETE FROM metric_samples WHERE endpoint_id = $1 AND sample_at BETWEEN now() - interval '12 hours' AND now() - interval '6 hours'`, ep)
	r = admin.do("GET", "/devices/"+dev+"/metrics?key=power_consumed_w&range=24h", nil)
	en = r.body["energy"].(map[string]any)
	if kwh := en["kwh"].(float64); math.Abs(kwh-5.4) > 0.05 || math.Abs(en["coverage"].(float64)-0.75) > 0.01 {
		t.Fatalf("gap energy %v", en)
	}
	r = admin.do("GET", "/devices/"+dev+"/metrics?key=power_consumed_w&range=1h", nil)
	if r.body["resolution"] != "raw" || len(r.body["buckets"].([]any)) < 59 {
		t.Fatalf("raw %s", r.raw[:200])
	}
	expect(t, admin.do("GET", "/devices/"+dev+"/metrics?key=power_consumed_w&range=2d", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/devices/"+dev+"/metrics?key=voltage", nil), 422, "validation_failed")
	r = admin.do("GET", "/devices/"+dev+"/metrics", nil)
	if s := r.body["series"].([]any); len(s) != 1 || s[0].(map[string]any)["key"] != "power_consumed_w" {
		t.Fatalf("series %s", r.raw)
	}
	// A BMC silent for days still offers the series it stored.
	e.exec(`DELETE FROM metric_samples WHERE endpoint_id = $1`, ep)
	e.exec(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds)
		VALUES ($1, $2, 'temperature_c', 'Inlet', '1h', date_trunc('hour', now()) - interval '3 days', 60, 20, 22, 21, 3600)`, ep, l.site)
	r = admin.do("GET", "/devices/"+dev+"/metrics?key=temperature_c&scope=Inlet&range=30d", nil)
	if s := r.body["series"].([]any); len(s) != 1 || s[0].(map[string]any)["unit"] != "Cel" || len(r.body["buckets"].([]any)) != 1 {
		t.Fatalf("stored history hidden: %s", r.raw)
	}
}

// T36: stale or unmonitored servers count in coverage, never as 0 W; one
// reading per device.
func TestSitePowerCoverage(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "PWR1")
	dev1, ep1 := e.monitoredDevice(admin, l, "srv-pw1", "192.0.2.75")
	_, ep2 := e.monitoredDevice(admin, l, "srv-pw2", "192.0.2.76")
	admin.device(l.lab, l.server, "srv-pw3") // not monitored
	admin.device(l.lab, l.server, "srv-pw4")
	e.exec(`INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, value, unit, quality, source_path, sample_at, generation) VALUES
		($1, $3, 'power_consumed_w', '', 300, 'W', 'ok', '/p', now() - interval '30 seconds', 1),
		($1, $3, 'power_consumed_w', 'PSU1', 150, 'W', 'ok', '/p', now() - interval '30 seconds', 1),
		($1, $3, 'current_a', '', 1.2, 'A', 'ok', '/p', now() - interval '30 seconds', 1),
		($1, $3, 'current_a', 'PS1', 0.6, 'A', 'ok', '/p', now() - interval '30 seconds', 1),
		($2, $3, 'current_a', '', 2, 'A', 'ok', '/p', now() - interval '50 minutes', 1),
		($2, $3, 'power_consumed_w', '', 500, 'W', 'ok', '/p', now() - interval '50 minutes', 1)`, ep1, ep2, l.site)
	r := admin.do("GET", "/monitoring/power", nil)
	expect(t, r, 200, "")
	tot := r.body["total"].(map[string]any)
	if tot["watts"].(float64) != 300 || tot["fresh"].(float64) != 1 || tot["monitored"].(float64) != 2 || tot["total"].(float64) != 4 {
		t.Fatalf("total %v", tot)
	}
	if tot["amps"].(float64) != 1.2 || tot["amps_fresh"].(float64) != 1 {
		t.Fatalf("current: one fresh server aggregate, got %v", tot)
	}
	if d := r.body["devices"]; d != nil {
		t.Fatalf("devices only for one rack: %v", d)
	}
	row := admin.do("GET", "/devices/"+dev1, nil)
	expect(t, row, 200, "")
	expect(t, admin.do("POST", "/devices/"+dev1+"/placements", map[string]any{"rack_id": l.rack, "start_u": 1, "row_version": row.body["row_version"], "reason": "uji"}), 200, "")
	e.openAlert(l.site, ep1, "component_warning", "Fan1", "warning")
	gone := e.openAlert(l.site, ep1, "component_warning", "Fan2", "warning")
	e.exec(`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'manual' WHERE id = $1`, gone)
	r = admin.do("GET", "/monitoring/power?rack_id="+l.rack, nil)
	expect(t, r, 200, "")
	// ADR-0014: open issues per rack and per server; resolved alerts do not count.
	if k := r.body["racks"].([]any)[0].(map[string]any); k["open_alerts"].(float64) != 1 || r.body["total"].(map[string]any)["open_alerts"].(float64) != 1 ||
		r.body["devices"].([]any)[0].(map[string]any)["open_alerts"].(float64) != 1 {
		t.Fatalf("open alerts %s", r.raw)
	}
	devs := r.body["devices"].([]any)
	if d := devs[0].(map[string]any); len(devs) != 1 || d["device_id"] != dev1 || d["watts"].(float64) != 300 || d["amps"].(float64) != 1.2 || r.body["total"].(map[string]any)["total"].(float64) != 1 {
		t.Fatalf("rack power %s", r.raw)
	}
	// The rack's hand-entered ampere limit travels with its measured current.
	if k := r.body["racks"].([]any)[0].(map[string]any); k["rated_current_a"] != nil {
		t.Fatalf("no limit entered must be null: %s", r.raw)
	}
	e.exec(`UPDATE racks SET rated_current_a = 16 WHERE id = $1`, l.rack)
	if r := admin.do("GET", "/monitoring/power?rack_id="+l.rack, nil); r.body["racks"].([]any)[0].(map[string]any)["rated_current_a"] != 16.0 {
		t.Fatalf("rack limit %s", r.raw)
	}
	if m := admin.do("GET", "/devices/"+dev1+"/metrics?key=current_a&range=1h", nil); m.body["unit"] != "A" || len(m.body["buckets"].([]any)) != 1 {
		t.Fatalf("current history %s", m.raw)
	}
	r = admin.do("GET", "/overview?site_id="+l.site, nil)
	if p := r.body["power"].(map[string]any); p["watts"].(float64) != 300 || p["fresh"].(float64) != 1 {
		t.Fatalf("overview power %s", r.raw)
	}
	e.exec(`DELETE FROM metric_samples WHERE endpoint_id = $1`, ep1)
	r = admin.do("GET", "/monitoring/power", nil)
	if tot := r.body["total"].(map[string]any); tot["watts"] != nil || tot["fresh"].(float64) != 0 {
		t.Fatalf("no fresh reading must be null: %v", tot)
	}
	if tot := r.body["total"].(map[string]any); tot["amps"] != nil || tot["amps_fresh"].(float64) != 0 {
		t.Fatalf("no fresh current must be null: %v", tot)
	}
}

// ADR-0021: PSU 1 is A, PSU 2 is B; a rack's A and B always belong to the
// servers counted in its A+B.
func TestPowerPerSupply(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "PSU1")
	place := func(dev string, u int) {
		row := admin.do("GET", "/devices/"+dev, nil)
		expect(t, admin.do("POST", "/devices/"+dev+"/placements", map[string]any{"rack_id": l.rack, "start_u": u, "row_version": row.body["row_version"], "reason": "uji"}), 200, "")
	}
	read := func(ep, scope string, v float64, age string) {
		e.exec(`INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'current_a', $3, $4, 'A', 'ok', '/p', date_trunc('minute', now()) - $5::interval, 1)`, ep, l.site, scope, v, age)
	}
	dev1, ep1 := e.monitoredDevice(admin, l, "srv-b", "192.0.2.75")
	dev2, ep2 := e.monitoredDevice(admin, l, "srv-a", "192.0.2.76")
	place(dev1, 1)
	place(dev2, 5)
	read(ep1, "PS1 Current 1", 0.7, "0")
	read(ep1, "PS2 Current 2", 0.5, "0")
	read(ep1, "", 1.2, "0")
	// An older poll must not be mixed in.
	read(ep1, "PS1 Current 1", 9, "5 minutes")
	// One supply unreadable: its own reading shows, but it adds nothing to the rack.
	read(ep2, "PS1 Current 1", 0.4, "0")

	near := func(v any, want float64) bool { f, ok := v.(float64); return ok && math.Abs(f-want) < 1e-9 }
	get := func() (rack map[string]any, devs []any) {
		r := admin.do("GET", "/monitoring/power?rack_id="+l.rack, nil)
		expect(t, r, 200, "")
		return r.body["racks"].([]any)[0].(map[string]any), r.body["devices"].([]any)
	}
	k, devs := get()
	if !near(k["amps_a"], 0.7) || !near(k["amps_b"], 0.5) || !near(k["amps"], 1.2) || k["amps_fresh"] != 1.0 {
		t.Fatalf("rack %v", k)
	}
	a, b := devs[0].(map[string]any), devs[1].(map[string]any)
	if a["name"] != "srv-a" || !near(a["amps_a"], 0.4) || a["amps_b"] != nil || a["amps"] != nil {
		t.Fatalf("partly read server %v", a)
	}
	if b["name"] != "srv-b" || !near(b["amps_a"], 0.7) || !near(b["amps_b"], 0.5) || !near(b["amps"], 1.2) {
		t.Fatalf("server %v", b)
	}
	// A third supply has no letter: the rack cannot be split, its total stays.
	read(ep2, "PS2 Current 2", 0.4, "0")
	read(ep2, "PS3 Current 3", 0.4, "0")
	read(ep2, "", 1.2, "0")
	if k, _ = get(); k["amps_a"] != nil || k["amps_b"] != nil || !near(k["amps"], 2.4) {
		t.Fatalf("unsplit rack %v", k)
	}
	// Stale readings are missing, not old numbers.
	e.exec(`UPDATE metric_samples SET sample_at = sample_at - interval '40 minutes'`)
	if k, devs = get(); k["amps_a"] != nil || k["amps"] != nil || devs[1].(map[string]any)["amps_a"] != nil {
		t.Fatalf("stale %v %v", k, devs)
	}
}

func TestStreamSiteScoped(t *testing.T) {
	old := streamHeartbeat
	streamHeartbeat = 300 * time.Millisecond
	t.Cleanup(func() { streamHeartbeat = old })
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "SSEA")
	b := bmcLab{lab: e.lab(admin, "SSEB"), server: a.server}
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "198.51.100.0/24"}), 201, "")
	_, epA := e.monitoredDevice(admin, a, "srv-sa", "192.0.2.77")
	_, epB := e.monitoredDevice(admin, b, "srv-sb", "198.51.100.77")
	noc := e.mkUser(admin, "noc.sse", "noc_operator", &b.site)

	req, _ := http.NewRequestWithContext(t.Context(), "GET", e.srv.URL+"/api/v1/events/stream", nil)
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: noc.cookie})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("status %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}
	lines := make(chan string, 100)
	go func() {
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
	}()
	time.Sleep(200 * time.Millisecond) // listener attached
	idA := e.openAlert(a.site, epA, "component_critical", "memory:DIMM_A1", "critical")
	idB := e.openAlert(b.site, epB, "component_critical", "memory:DIMM_A1", "critical")
	deadline := time.After(5 * time.Second)
	sawB := false
	for !sawB {
		select {
		case l, ok := <-lines:
			if !ok {
				t.Fatal("stream closed early")
			}
			if strings.Contains(l, idA) {
				t.Fatalf("event of another site leaked: %s", l)
			}
			if strings.HasPrefix(l, "data:") && strings.Contains(l, idB) && strings.Contains(l, `"alert.changed"`) {
				sawB = true
			}
		case <-deadline:
			t.Fatal("no event for own site")
		}
	}
	expect(t, noc.do("POST", "/auth/logout", nil), 204, "")
	deadline = time.After(5 * time.Second)
	for {
		select {
		case _, ok := <-lines:
			if !ok {
				return // closed after the session ended
			}
		case <-deadline:
			t.Fatal("stream still open after logout")
		}
	}
}

// An open stream re-checks its session but must not keep it alive.
func TestStreamCheckDoesNotExtendIdle(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	e.exec(`UPDATE sessions SET idle_expires_at = now() + interval '3 minutes'`)
	if _, _, err := e.svc.Check(t.Context(), admin.cookie); err != nil {
		t.Fatal(err)
	}
	if n := e.sqlCount(`SELECT count(*) FROM sessions WHERE idle_expires_at > now() + interval '4 minutes'`); n != 0 {
		t.Fatal("Check extended the idle window")
	}
	expect(t, admin.do("GET", "/auth/me", nil), 200, "")
	if n := e.sqlCount(`SELECT count(*) FROM sessions WHERE idle_expires_at > now() + interval '4 minutes'`); n != 1 {
		t.Fatal("a normal request should extend the idle window")
	}
}
