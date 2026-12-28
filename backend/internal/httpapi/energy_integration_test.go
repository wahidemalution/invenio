//go:build integration

package httpapi

import (
	"archive/zip"
	"io"
	"strings"
	"testing"
)

func (e *env) energyDay(dev, site string, rack any, day string, wh any, covered, expected float64) {
	e.t.Helper()
	e.exec(`INSERT INTO energy_daily (device_id, site_id, rack_id, day, energy_wh, covered_seconds, expected_seconds, peak_w, peak_at)
		VALUES ($1, $2, $3, $4::date, $5, $6, $7, CASE WHEN $5::float8 IS NULL THEN NULL ELSE 400 END, CASE WHEN $5::float8 IS NULL THEN NULL ELSE $4::date + interval '3 hours' END)`,
		dev, site, rack, day, wh, covered, expected)
}

func sheetText(t *testing.T, raw string) string {
	t.Helper()
	return zipPart(t, raw, "xl/worksheets/sheet1.xml")
}

func zipPart(t *testing.T, raw, name string) string {
	t.Helper()
	z, err := zip.NewReader(strings.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	f, err := z.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	b, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// The same ledger gives the same total whichever way it is grouped, and a
// server without readings lowers coverage instead of adding 0.
func TestEnergyReport(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "ENA")
	b := bmcLab{lab: e.lab(admin, "ENB"), server: a.server}
	d1, _ := admin.device(a.lab, a.server, "=cmd|srv-en1")
	d2, _ := admin.device(a.lab, a.server, "srv-en2")
	d3, _ := admin.device(b.lab, a.server, "srv-en3")
	// 2026-11-30 is a Monday; December starts inside that week.
	e.energyDay(d1, a.site, a.rack, "2026-11-30", 1000.0, 86400, 86400)
	e.energyDay(d1, a.site, a.rack, "2026-12-01", 2000.0, 43200, 86400)
	e.energyDay(d1, a.site, nil, "2026-12-02", 500.0, 86400, 86400)
	e.energyDay(d2, a.site, a.rack, "2026-12-01", nil, 0, 86400)
	e.energyDay(d3, b.site, b.rack, "2026-12-01", 7000.0, 86400, 86400)
	e.exec(`INSERT INTO power_peaks_daily (site_id, rack_id, day, peak_w, peak_at) VALUES ($1, $2, '2026-11-30', 900, '2026-11-30T05:00:00Z'), ($1, $2, '2026-12-01', 700, '2026-12-01T05:00:00Z'), ($1, NULL, '2026-12-01', 1100, '2026-12-01T06:00:00Z')`, a.site, a.rack)

	get := func(c *client, q string) ([]map[string]any, resp) {
		r := c.do("GET", "/reports/energy?"+q, nil)
		expect(t, r, 200, "")
		var out []map[string]any
		for _, x := range r.body["rows"].([]any) {
			out = append(out, x.(map[string]any))
		}
		return out, r
	}
	rows, r := get(admin, "group=rack&period=week&from=2026-12-01&to=2026-12-03&site_id="+a.site)
	if r.body["from"] != "2026-11-30" || r.body["to"] != "2026-12-06" {
		t.Fatalf("range not widened to whole weeks: %s", r.raw)
	}
	if len(rows) != 2 {
		t.Fatalf("want the rack and no-rack: %s", r.raw)
	}
	for _, x := range rows {
		if x["id"] == nil {
			if x["kwh"] != 0.5 || x["peak_w"] != nil {
				t.Fatalf("no rack: %v", x)
			}
			continue
		}
		if x["kwh"] != 3.0 || x["peak_w"] != 900.0 || x["coverage"] != 0.5 || x["servers"] != 2.0 || x["servers_read"] != 1.0 || x["period_start"] != "2026-11-30" || x["room_code"] != "DH1" {
			t.Fatalf("rack week: %v", x)
		}
	}
	rows, _ = get(admin, "group=site&period=month&from=2026-12-01&to=2026-12-31&site_id="+a.site)
	if len(rows) != 1 || rows[0]["kwh"] != 2.5 || rows[0]["peak_w"] != 1100.0 {
		t.Fatalf("site month: %v", rows)
	}
	rows, _ = get(admin, "group=site&period=year&from=2026-01-01&to=2026-12-31")
	if len(rows) != 2 {
		t.Fatalf("year: %v", rows)
	}
	rows, _ = get(admin, "group=device&period=day&from=2026-12-01&to=2026-12-01&rack_id="+a.rack)
	if len(rows) != 2 || rows[1]["name"] != "srv-en2" || rows[1]["kwh"] != nil || rows[1]["coverage"] != 0.0 {
		t.Fatalf("a server without readings is null, not 0: %v", rows)
	}

	noc := e.mkUser(admin, "noc.en", "noc_operator", &b.site)
	rows, r = get(noc, "group=device&period=day&from=2026-11-30&to=2026-12-02")
	if len(rows) != 1 || rows[0]["name"] != "srv-en3" || strings.Contains(r.raw, a.site) {
		t.Fatalf("site isolation: %s", r.raw)
	}
	if rows, _ = get(noc, "group=rack&period=day&from=2026-11-30&to=2026-12-02&rack_id="+a.rack); len(rows) != 0 {
		t.Fatalf("other site's rack: %v", rows)
	}
	for _, q := range []string{"group=x&period=day", "group=rack&period=hour", "group=rack&period=day&from=2026-13-01", "group=rack&period=day&from=2026-12-02&to=2026-12-01", "group=rack&period=day&from=2000-01-01&to=2026-12-01", "group=rack&period=day&format=pdf", "group=site&period=day&rack_id=" + a.rack} {
		expect(t, admin.do("GET", "/reports/energy?"+q, nil), 422, "validation_failed")
	}

	x := admin.do("GET", "/reports/energy?group=device&period=day&from=2026-12-01&to=2026-12-02&format=xlsx&site_id="+a.site, nil)
	if x.status != 200 {
		t.Fatalf("xlsx %d", x.status)
	}
	sheet := sheetText(t, x.raw)
	// English labels (ADR-0015).
	if wb := zipPart(t, x.raw, "xl/workbook.xml"); !strings.Contains(wb, `<sheet name="Energy"`) {
		t.Fatalf("sheet name: %s", wb)
	}
	for _, want := range []string{">Server energy report</t>", ">Date range</t>", ">2026-12-01 to 2026-12-02</t>", ">Daily</t>", ">Servers reporting</t>", ">Energy (kWh)</t>"} {
		if !strings.Contains(sheet, want) {
			t.Fatalf("missing %s in %s", want, sheet)
		}
	}
	rk := admin.do("GET", "/reports/energy?group=device&period=day&from=2026-12-01&to=2026-12-02&format=xlsx&rack_id="+a.rack, nil)
	if sh := sheetText(t, rk.raw); !strings.Contains(sh, ">Rack A01 · DH1 · ENA</t>") {
		t.Fatalf("the file must say which rack it covers: %s", sh)
	}
	// Text cells are inline strings, so a name starting with "=" is no formula.
	if !strings.Contains(sheet, `t="inlineStr"><is><t xml:space="preserve">=cmd|srv-en1</t>`) || strings.Contains(sheet, "<f>") || !strings.Contains(sheet, "<v>2</v>") {
		t.Fatalf("sheet %s", sheet)
	}
}

// The fleet chart sums servers per bucket and says how many were read.
func TestPowerHistory(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "PHI")
	d1, ep1 := e.monitoredDevice(admin, l, "srv-ph1", "192.0.2.81")
	_, ep2 := e.monitoredDevice(admin, l, "srv-ph2", "192.0.2.82")
	e.exec(`UPDATE devices SET created_at = now() - interval '40 days'`)
	e.exec(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at) VALUES ($1, 'place', $2, 1, 2, 'full', 'x', now() - interval '30 days')`, d1, l.rack)
	put := func(ep, res, ago string, w float64) {
		e.exec(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds, energy_wh)
			VALUES ($1, $2, 'power_consumed_w', '', $3, date_bin('1 hour', now() - $4::interval, '2000-01-01Z'), 5, $5::float8, $5::float8, $5::float8, 300, $5::float8 / 12)`, ep, l.site, res, ago, w)
	}
	put(ep1, "5m", "2 hours", 300)
	put(ep2, "5m", "2 hours", 200)
	put(ep1, "5m", "3 hours", 300)
	put(ep1, "1h", "3 days", 310)
	r := admin.do("GET", "/monitoring/power/history?range=24h&site_id="+l.site, nil)
	expect(t, r, 200, "")
	bs := r.body["buckets"].([]any)
	if r.body["resolution"] != "5m" || len(bs) != 2 {
		t.Fatalf("%s", r.raw)
	}
	first, second := bs[0].(map[string]any), bs[1].(map[string]any)
	if first["watts"] != 300.0 || first["servers"] != 1.0 || second["watts"] != 500.0 || second["servers"] != 2.0 {
		t.Fatalf("%s", r.raw)
	}
	r = admin.do("GET", "/monitoring/power/history?range=24h&rack_id="+l.rack, nil)
	if bs := r.body["buckets"].([]any); len(bs) != 2 || bs[1].(map[string]any)["watts"] != 300.0 {
		t.Fatalf("rack history: %s", r.raw)
	}
	r = admin.do("GET", "/monitoring/power/history?range=7d&site_id="+l.site, nil)
	if bs := r.body["buckets"].([]any); r.body["resolution"] != "1h" || len(bs) != 1 {
		t.Fatalf("hourly: %s", r.raw)
	}
	e.exec(`UPDATE metric_rollups SET energy_wh = NULL, covered_seconds = 0 WHERE site_id = $1`, l.site)
	if r = admin.do("GET", "/monitoring/power/history?range=24h&site_id="+l.site, nil); r.body["kwh"] != nil {
		t.Fatalf("unknown energy must be null: %v", r.body["kwh"])
	}
	expect(t, admin.do("GET", "/monitoring/power/history?range=2y", nil), 422, "validation_failed")
	other := e.lab(admin, "PHJ")
	noc := e.mkUser(admin, "noc.ph", "noc_operator", &other.site)
	if r = noc.do("GET", "/monitoring/power/history?range=24h", nil); len(r.body["buckets"].([]any)) != 0 {
		t.Fatalf("site isolation: %s", r.raw)
	}
}

// The ampere chart sums each server's total current per bucket and says how
// many servers were read; per-PSU scopes are not added on top (ADR-0014).
func TestCurrentHistory(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CHI")
	d1, ep1 := e.monitoredDevice(admin, l, "srv-ch1", "192.0.2.91")
	_, ep2 := e.monitoredDevice(admin, l, "srv-ch2", "192.0.2.92")
	e.exec(`UPDATE devices SET created_at = now() - interval '40 days'`)
	e.exec(`INSERT INTO placement_history (device_id, kind, to_rack_id, to_start_u, to_height_u, to_face, reason, occurred_at) VALUES ($1, 'place', $2, 1, 2, 'full', 'x', now() - interval '30 days')`, d1, l.rack)
	put := func(ep, key, scope, res, ago string, v float64) {
		e.exec(`INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds, energy_wh)
			VALUES ($1, $2, $3, $4, $5, date_bin('1 hour', now() - $6::interval, '2000-01-01Z'), 5, $7::float8, $7::float8, $7::float8, 300, NULL)`, ep, l.site, key, scope, res, ago, v)
	}
	put(ep1, "current_a", "", "5m", "2 hours", 1.2)
	put(ep1, "current_a", "PSU 1", "5m", "2 hours", 0.6)
	put(ep2, "current_a", "", "5m", "2 hours", 0.8)
	put(ep1, "current_a", "", "5m", "3 hours", 1.0)
	put(ep2, "power_consumed_w", "", "5m", "3 hours", 250)
	put(ep1, "current_a", "", "1h", "3 days", 1.1)
	r := admin.do("GET", "/monitoring/current/history?range=24h&site_id="+l.site, nil)
	expect(t, r, 200, "")
	bs := r.body["buckets"].([]any)
	if r.body["resolution"] != "5m" || r.body["bucket_seconds"] != 300.0 || len(bs) != 2 {
		t.Fatalf("%s", r.raw)
	}
	first, second := bs[0].(map[string]any), bs[1].(map[string]any)
	if first["amps"] != 1.0 || first["servers"] != 1.0 || second["amps"] != 2.0 || second["servers"] != 2.0 {
		t.Fatalf("%s", r.raw)
	}
	r = admin.do("GET", "/monitoring/current/history?range=24h&rack_id="+l.rack, nil)
	if bs := r.body["buckets"].([]any); len(bs) != 2 || bs[1].(map[string]any)["amps"] != 1.2 {
		t.Fatalf("rack history: %s", r.raw)
	}
	r = admin.do("GET", "/monitoring/current/history?range=7d&site_id="+l.site, nil)
	if bs := r.body["buckets"].([]any); r.body["resolution"] != "1h" || len(bs) != 1 {
		t.Fatalf("hourly: %s", r.raw)
	}
	expect(t, admin.do("GET", "/monitoring/current/history?range=2y", nil), 422, "validation_failed")
	other := e.lab(admin, "CHJ")
	noc := e.mkUser(admin, "noc.ch", "noc_operator", &other.site)
	if r = noc.do("GET", "/monitoring/current/history?range=24h", nil); len(r.body["buckets"].([]any)) != 0 {
		t.Fatalf("site isolation: %s", r.raw)
	}
	if r = noc.do("GET", "/monitoring/current/history?range=24h&site_id="+l.site, nil); len(r.body["buckets"].([]any)) != 0 {
		t.Fatalf("other site by filter: %s", r.raw)
	}
}

// A finished day is judged by the site's clock, not the display timezone.
func TestEnergyReportInProgressFollowsSite(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	first := e.bmcLab(admin, "TZKI")
	labs := map[string]bmcLab{"Pacific/Kiritimati": first, "Pacific/Pago_Pago": {lab: e.lab(admin, "TZPA"), server: first.server}}
	for tz, l := range labs { // always on different dates
		e.exec(`UPDATE sites SET timezone = $2 WHERE id = $1`, l.site, tz)
		d, _ := admin.device(l.lab, l.server, "srv-"+strings.ToLower(tz[8:10]))
		e.exec(`INSERT INTO energy_daily (device_id, site_id, rack_id, day, covered_seconds, expected_seconds)
			SELECT $1, $2, $3, (now() AT TIME ZONE $4)::date + n, 0, 100 FROM generate_series(-1, 0) n`, d, l.site, l.rack, tz)
		r := admin.do("GET", "/reports/energy?group=rack&period=day&site_id="+l.site, nil)
		rows := r.body["rows"].([]any)
		if len(rows) != 2 || rows[0].(map[string]any)["in_progress"] != false || rows[1].(map[string]any)["in_progress"] != true {
			t.Fatalf("%s: %s", tz, r.raw)
		}
	}
}

// ADR-0022: averages weigh the time read, the highest keeps its moment, and a
// rack never shows another site's data.
func TestCurrentReport(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "CUA")
	b := bmcLab{lab: e.lab(admin, "CUB"), server: a.server}
	d1, _ := admin.device(a.lab, a.server, "srv-cu1")
	d2, _ := admin.device(a.lab, a.server, "srv-cu2")
	put := func(l bmcLab, dev any, day string, avg, high float64, servers, buckets int) {
		e.exec(`INSERT INTO current_daily (site_id, rack_id, device_id, day, avg_a, avg_b, avg_total, high_a, high_b, high_total, high_at, servers, buckets)
			VALUES ($1, $2, $3, $4::date, $5::float8 / 2, $5::float8 / 2, $5, $6::float8 / 2, $6::float8 / 2, $6, $4::date + interval '3 hours', $7, $8)`, l.site, l.rack, dev, day, avg, high, servers, buckets)
	}
	put(a, nil, "2026-12-01", 10, 12, 1, 288)
	put(a, nil, "2026-12-02", 20, 21, 1, 96)
	put(a, d1, "2026-12-01", 10, 12, 1, 288)
	put(b, nil, "2026-12-01", 5, 6, 1, 288)
	e.energyDay(d1, a.site, a.rack, "2026-12-01", 1000.0, 86400, 86400)
	e.energyDay(d2, a.site, a.rack, "2026-12-01", nil, 0, 86400)
	e.exec(`UPDATE racks SET rated_current_a = 20 WHERE id = $1`, a.rack)
	get := func(c *client, q string) []any {
		r := c.do("GET", "/reports/current?"+q, nil)
		expect(t, r, 200, "")
		return r.body["rows"].([]any)
	}
	rows := get(admin, "group=rack&period=month&from=2026-12-01&to=2026-12-31&site_id="+a.site)
	if len(rows) != 1 {
		t.Fatalf("%v", rows)
	}
	x := rows[0].(map[string]any)
	avg, high := x["average"].(map[string]any), x["highest"].(map[string]any)
	if avg["total"] != 12.5 || avg["a"] != 6.25 || high["total"] != 21.0 || high["b"] != 10.5 || !strings.HasPrefix(x["highest_at"].(string), "2026-12-02") ||
		x["limit_a"] != 20.0 || x["servers"] != 1.0 || x["servers_total"] != 2.0 || x["hours_read"] != 32.0 || x["name"] != "Rack A01" {
		t.Fatalf("month %v", x)
	}
	if rows = get(admin, "group=rack&period=day&from=2026-12-01&to=2026-12-03"); len(rows) != 3 {
		t.Fatalf("days without a reading are left out: %v", rows)
	}
	rows = get(admin, "group=device&period=day&from=2026-12-01&to=2026-12-03&rack_id="+a.rack)
	if len(rows) != 1 || rows[0].(map[string]any)["name"] != "srv-cu1" || rows[0].(map[string]any)["limit_a"] != nil {
		t.Fatalf("servers %v", rows)
	}
	noc := e.mkUser(admin, "noc.cu", "noc_operator", &b.site)
	if rows = get(noc, "group=rack&period=day&from=2026-12-01&to=2026-12-03"); len(rows) != 1 || rows[0].(map[string]any)["site_id"] != b.site {
		t.Fatalf("site isolation: %v", rows)
	}
	if rows = get(noc, "group=device&period=day&from=2026-12-01&to=2026-12-03&rack_id="+a.rack); len(rows) != 0 {
		t.Fatalf("other site's rack: %v", rows)
	}
	for _, q := range []string{"group=site&period=day", "group=device&period=day", "group=rack&period=hour", "group=rack&period=day&format=pdf", "group=rack&period=day&value=min", "group=rack&period=day&from=2026-12-02&to=2026-12-01"} {
		expect(t, admin.do("GET", "/reports/current?"+q, nil), 422, "validation_failed")
	}
	f := admin.do("GET", "/reports/current?group=rack&period=day&from=2026-12-01&to=2026-12-02&format=xlsx&site_id="+a.site, nil)
	if f.status != 200 {
		t.Fatalf("xlsx %d", f.status)
	}
	sheet := sheetText(t, f.raw)
	// 12 of 20 A is plain, 21 of 20 A is critical.
	for _, want := range []string{">Rack A01</t>", ">A+B</t>", `s="6"><v>12</v>`, `s="8"><v>21</v>`, "<mergeCell "} {
		if !strings.Contains(sheet, want) {
			t.Fatalf("missing %s in %s", want, sheet)
		}
	}
}
