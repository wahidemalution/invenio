//go:build integration

package httpapi

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestEventLogPagesFiltersAndOrder(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "EVTA")
	b := bmcLab{lab: e.lab(admin, "EVTB"), server: a.server}
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "198.51.100.0/24"}), 201, "")
	devA, epA := e.monitoredDevice(admin, a, "srv-alpha", "192.0.2.66")
	_, epB := e.monitoredDevice(admin, b, "srv-beta", "198.51.100.67")
	add := func(ep, code, severity string, occurred any, received string) {
		e.exec(`INSERT INTO hardware_events (endpoint_id, device_id, site_id, log_uri, entry_id, fingerprint, severity, message_id, message, occurred_at, received_at)
			SELECT id, device_id, site_id, '/l', $2, sha256($2::text::bytea), $3, $2, 'Message of ' || $2, $4::timestamptz, $5::timestamptz FROM bmc_endpoints WHERE id = $1`,
			ep, code, severity, occurred, received)
	}
	// Arrival order differs from event order; E5 has no usable device time.
	add(epA, "E1", "critical", "2020-03-01T23:59:59Z", "2020-03-09T00:00:00Z")
	add(epA, "E2", "warning", "2020-03-02T00:00:00Z", "2020-03-08T00:00:00Z")
	add(epB, "E3", "ok", "2020-03-02T23:59:59Z", "2020-03-07T00:00:00Z")
	add(epB, "E4", "critical", "2020-03-03T00:00:00Z", "2020-03-06T00:00:00Z")
	add(epB, "E5", "unknown", nil, "2020-03-05T00:00:00Z")

	list := func(c *client, query string, total int, codes string) resp {
		t.Helper()
		r := c.do("GET", "/monitoring/events?page=1&"+query, nil)
		expect(t, r, 200, "")
		var got []string
		for _, it := range items(t, r) {
			got = append(got, it["message_id"].(string))
		}
		if strings.Join(got, " ") != codes || num(r, "total") != total {
			t.Fatalf("%s: got %v, body %s", query, got, r.raw)
		}
		return r
	}
	counts := func(r resp, want string) {
		t.Helper()
		c := r.body["counts"].(map[string]any)
		if got := fmt.Sprint(c["critical"], c["warning"], c["ok"], c["unknown"]); got != want {
			t.Fatalf("counts %s, want %s", got, want)
		}
	}
	// Newest event first; an unknown event time comes last in both directions.
	counts(list(admin, "", 5, "E4 E3 E2 E1 E5"), "2 1 1 1")
	list(admin, "sort=event_asc", 5, "E1 E2 E3 E4 E5")
	list(admin, "sort=received_desc", 5, "E1 E2 E3 E4 E5")
	list(admin, "sort=received_asc", 5, "E5 E4 E3 E2 E1")
	r := admin.do("GET", "/monitoring/events?page=2&limit=3", nil)
	if rows := items(t, r); len(rows) != 2 || rows[0]["message_id"] != "E1" || num(r, "total") != 5 || r.body["next_cursor"] != nil {
		t.Fatalf("page 2 %s", r.raw)
	}
	// Severity narrows the rows and the total; the counts keep every severity.
	counts(list(admin, "severity=critical", 2, "E4 E1"), "2 1 1 1")
	counts(list(admin, "q=ALPHA", 2, "E2 E1"), "1 1 0 0")
	list(admin, "q=of+e3", 1, "E3")
	list(admin, "q=e_", 0, "")
	list(admin, "device_id="+devA, 2, "E2 E1")
	list(admin, "site_id="+b.site+"&q=E", 3, "E4 E3 E5")
	// Whole days, on the chosen clock.
	list(admin, "from=2020-03-02&to=2020-03-02", 2, "E3 E2")
	list(admin, "from=2020-03-08&time=received", 2, "E2 E1")
	list(admin, "from=2020-03-08", 0, "")
	// A rolling range ends now: a BMC clock in the future is not "the last 24 hours".
	now := time.Now().UTC()
	add(epA, "N1", "ok", now.Add(-23*time.Hour).Format(time.RFC3339), now.Format(time.RFC3339))
	add(epA, "N2", "ok", now.Add(-25*time.Hour).Format(time.RFC3339), now.Format(time.RFC3339))
	add(epA, "N3", "ok", now.Add(48*time.Hour).Format(time.RFC3339), now.Format(time.RFC3339))
	list(admin, "last_hours=24", 1, "N1")

	// Another site's operator finds and counts only that site.
	noc := e.mkUser(admin, "noc.evtb", "noc_operator", &b.site)
	counts(list(noc, "", 3, "E4 E3 E5"), "1 0 1 1")
	counts(list(noc, "device_id="+devA, 0, ""), "0 0 0 0")
	counts(list(noc, "site_id="+a.site, 0, ""), "0 0 0 0")

	for _, bad := range []string{"page=0", "page=1&sort=name", "page=1&time=local", "page=1&last_hours=0", "page=1&last_hours=9000", "page=1&last_hours=24&from=2020-03-01",
		"page=1&from=2020-03-02&to=2020-03-01", "page=1&device_id=x", "page=1&severity=bad"} {
		expect(t, admin.do("GET", "/monitoring/events?"+bad, nil), 422, "validation_failed")
	}
	// Without a page the list stays as it was: by arrival, with a cursor.
	r = admin.do("GET", "/monitoring/events?limit=1&site_id="+b.site, nil)
	if rows := items(t, r); len(rows) != 1 || rows[0]["message_id"] != "E3" || r.body["next_cursor"] == nil || r.body["total"] != nil {
		t.Fatalf("cursor list %s", r.raw)
	}
}
