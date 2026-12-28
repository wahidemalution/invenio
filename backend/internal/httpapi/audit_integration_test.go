//go:build integration

package httpapi

import (
	"strings"
	"testing"
)

func TestAuditPagesSearchAndDates(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "AUDA"), e.lab(admin, "AUDB")
	viewer := e.mkUser(admin, "sec.a", "security_admin", &a.site)
	// Known rows, far from today, around midnight of the test server's display zone (UTC).
	add := func(at, actor, action, site, ip, details string) {
		e.exec(`INSERT INTO audit_events (occurred_at, actor_username, action, entity_type, site_id, result, ip, details)
			VALUES ($1::timestamptz, $2, $3, 'rack', $4, 'success', $5::inet, $6::jsonb)`, at, actor, action, site, ip, details)
	}
	add("2020-03-01T23:59:59Z", "ana", "racks.create", a.site, "192.0.2.1", `{"code":"OLD_1","rack_id":"zzfind"}`)
	add("2020-03-02T00:00:00Z", "ana", "racks.create", a.site, "192.0.2.2", `{"code":"NEW-1"}`)
	add("2020-03-02T23:59:59Z", "bob", "racks.archive", b.site, "192.0.2.3", `{"code":"NEW-2"}`)
	add("2020-03-03T00:00:00Z", "bob", "racks.archive", b.site, "198.51.100.9", `{"code":"NEW-3"}`)

	list := func(c *client, query string, total int, ips ...string) {
		t.Helper()
		r := c.do("GET", "/audit?to=2020-12-31&"+query, nil)
		expect(t, r, 200, "")
		var got []string
		for _, it := range items(t, r) {
			got = append(got, it["ip"].(string))
		}
		if strings.Join(got, " ") != strings.Join(ips, " ") || num(r, "total") != total {
			t.Fatalf("%s: got %v, body %s", query, got, r.raw)
		}
	}
	list(admin, "limit=3&page=1", 4, "198.51.100.9", "192.0.2.3", "192.0.2.2")
	list(admin, "limit=3&page=2", 4, "192.0.2.1")
	list(admin, "limit=3&page=9", 4)
	// Both days are whole days of the display zone, the last one included.
	list(admin, "from=2020-03-02", 3, "198.51.100.9", "192.0.2.3", "192.0.2.2")
	r := admin.do("GET", "/audit?from=2020-03-02&to=2020-03-02", nil)
	if len(items(t, r)) != 2 || num(r, "total") != 2 {
		t.Fatalf("one day: %s", r.raw)
	}
	list(admin, "q=ANA", 2, "192.0.2.2", "192.0.2.1")
	list(admin, "q=192.0.2.3", 1, "192.0.2.3")
	list(admin, "q=racks.arch", 2, "198.51.100.9", "192.0.2.3")
	list(admin, "q=old_", 1, "192.0.2.1")
	list(admin, "q=code", 0)
	list(admin, "q=zzfind", 0)
	// Codes the caller shows under another name count as matches too.
	list(admin, "q=192.0.2.3&q_action=racks.create", 3, "192.0.2.3", "192.0.2.2", "192.0.2.1")
	list(admin, "q=bob&from=2020-03-03", 1, "198.51.100.9")
	// Scope comes first: site A's administrator finds and counts nothing of site B.
	list(viewer, "q=bob", 0)
	list(viewer, "q=ana", 2, "192.0.2.2", "192.0.2.1")

	for _, bad := range []string{"page=0", "from=yesterday", "to=2020-13-01", "from=2020-03-02&to=2020-03-01"} {
		expect(t, admin.do("GET", "/audit?"+bad, nil), 422, "validation_failed")
	}
}
