//go:build integration

package httpapi

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"
)

func (c *client) prefix(t *testing.T, network string, extra map[string]any) string {
	t.Helper()
	body := map[string]any{"network": network}
	for k, v := range extra {
		body[k] = v
	}
	r := c.do("POST", "/ipam/prefixes", body)
	expect(t, r, 201, "")
	return str(t, r, "id")
}

func (c *client) addr(address string, extra map[string]any) resp {
	body := map[string]any{"address": address}
	for k, v := range extra {
		body[k] = v
	}
	return c.do("POST", "/ipam/addresses", body)
}

func (c *client) allocate(prefixID string, extra map[string]any) resp {
	return c.do("POST", "/ipam/prefixes/"+prefixID+"/allocate", extra)
}

func (e *env) sqlCount(sql string, args ...any) int { return e.count(sql, args...) }

func (e *env) mkUser(admin *client, username, role string, site *string) *client {
	t := e.t
	t.Helper()
	u := admin.do("POST", "/users", map[string]string{"username": username, "display_name": username, "temporary_password": "FAKE_PASSWORD_tmp_001"})
	expect(t, u, 201, "")
	grant := map[string]any{"role_key": role}
	if site != nil {
		grant["site_id"] = *site
	}
	expect(t, admin.do("POST", "/users/"+str(t, u, "id")+"/grants", grant), 201, "")
	c := e.client()
	expect(t, c.login(username, "FAKE_PASSWORD_tmp_001"), 200, "")
	expect(t, c.do("POST", "/auth/password", map[string]string{"current_password": "FAKE_PASSWORD_tmp_001", "new_password": "FAKE_PASSWORD_new_001"}), 204, "")
	return c
}

func defaultVrf(t *testing.T, c *client) string {
	t.Helper()
	for _, v := range items(t, c.do("GET", "/ipam/vrfs", nil)) {
		if v["is_default"] == true {
			return v["id"].(string)
		}
	}
	t.Fatal("no default VRF")
	return ""
}

// T10: uniqueness per VRF, valid parents, canonical input, unusable addresses.
func TestIPAMPrefixesAddressesUniquenessAndExclusions(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	def := defaultVrf(t, admin)

	// Canonical input only.
	for _, bad := range []string{"192.0.2.5/24", "192.0.2.0", "nonsense", "::ffff:192.0.2.0/120", "0.0.0.0/0", "192.0.2.0/33", ""} {
		r := admin.do("POST", "/ipam/prefixes", map[string]any{"network": bad})
		expect(t, r, 422, "validation_failed")
	}
	p24 := admin.prefix(t, "192.0.2.0/24", nil)
	expect(t, admin.do("POST", "/ipam/prefixes", map[string]any{"network": "192.0.2.0/24"}), 409, "prefix_exists")
	r := admin.do("GET", "/ipam/prefixes/"+p24, nil)
	expect(t, r, 200, "")
	if r.body["parent_id"] != nil || num(r, "family") != 4 || r.body["vrf_id"] != def || r.body["network"] != "192.0.2.0/24" {
		t.Fatalf("prefix %s", r.raw)
	}

	// Same prefix and same address are fine in another VRF (T10), not twice in one.
	rv := admin.do("POST", "/ipam/vrfs", map[string]any{"name": "Lab", "description": "second"})
	expect(t, rv, 201, "")
	lab := str(t, rv, "id")
	expect(t, admin.do("POST", "/ipam/vrfs", map[string]any{"name": "lab"}), 409, "vrf_name_taken")
	admin.prefix(t, "192.0.2.0/24", map[string]any{"vrf_id": lab})
	expect(t, admin.addr("192.0.2.10", nil), 201, "")
	expect(t, admin.addr("192.0.2.10", map[string]any{"vrf_id": lab}), 201, "")
	expect(t, admin.addr("192.0.2.10", nil), 409, "address_taken")
	expect(t, admin.addr("198.51.100.5", nil), 422, "address_no_prefix")
	expect(t, admin.addr("192.0.2.10/24", nil), 422, "validation_failed")
	expect(t, admin.addr("::ffff:192.0.2.10", nil), 422, "validation_failed")

	// Unusable addresses and the /31, /32, /127, /128 exceptions.
	admin.prefix(t, "203.0.113.0/24", nil)
	expect(t, admin.addr("203.0.113.0", nil), 422, "address_unusable")
	expect(t, admin.addr("203.0.113.255", nil), 422, "address_unusable")
	expect(t, admin.addr("203.0.113.1", nil), 201, "")
	admin.prefix(t, "203.0.114.0/31", nil)
	expect(t, admin.addr("203.0.114.0", nil), 201, "")
	expect(t, admin.addr("203.0.114.1", nil), 201, "")
	admin.prefix(t, "203.0.115.7/32", nil)
	expect(t, admin.addr("203.0.115.7", nil), 201, "")
	admin.prefix(t, "2001:db8:1::/64", nil)
	expect(t, admin.addr("2001:db8:1::", nil), 422, "address_unusable")
	expect(t, admin.addr("2001:db8:1::1", nil), 201, "")
	admin.prefix(t, "2001:db8:2::/127", nil)
	expect(t, admin.addr("2001:db8:2::", nil), 201, "")
	admin.prefix(t, "2001:db8:3::9/128", nil)
	expect(t, admin.addr("2001:db8:3::9", nil), 201, "")

	// VRF rules.
	expect(t, admin.do("DELETE", "/ipam/vrfs/"+lab, nil), 409, "vrf_not_empty")
	expect(t, admin.do("DELETE", "/ipam/vrfs/"+def, nil), 409, "vrf_default_protected")
	if n := e.sqlCount(`SELECT count(*) FROM vrfs WHERE is_default`); n != 1 {
		t.Fatalf("default VRFs: %d", n)
	}
}

func TestIPAMHierarchyReparentingAndDelete(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	p24 := admin.prefix(t, "10.1.0.0/24", nil)
	p26 := admin.prefix(t, "10.1.0.0/26", nil)
	get := func(id, field string) any {
		r := admin.do("GET", "/ipam/prefixes/"+id, nil)
		expect(t, r, 200, "")
		return r.body[field]
	}
	if get(p26, "parent_id") != p24 {
		t.Fatal("the /26 must sit under the /24")
	}
	a10 := str(t, admin.addr("10.1.0.10", nil), "id")
	a200 := str(t, admin.addr("10.1.0.200", nil), "id")
	addrPrefix := func(id string) any {
		r := admin.do("GET", "/ipam/addresses/"+id, nil)
		expect(t, r, 200, "")
		return r.body["prefix_id"]
	}
	if addrPrefix(a10) != p26 || addrPrefix(a200) != p24 {
		t.Fatal("addresses must belong to their most specific prefix")
	}

	// An intermediate prefix adopts the existing child and keeps address ownership exact.
	p25 := admin.prefix(t, "10.1.0.0/25", nil)
	if get(p26, "parent_id") != p25 || get(p25, "parent_id") != p24 {
		t.Fatalf("parents after inserting a /25: /26=%v /25=%v", get(p26, "parent_id"), get(p25, "parent_id"))
	}
	if addrPrefix(a10) != p26 || addrPrefix(a200) != p24 {
		t.Fatal("inserting an intermediate prefix must not move addresses that stay in a deeper prefix")
	}
	// A more specific prefix takes over the addresses inside it.
	p27 := admin.prefix(t, "10.1.0.0/27", nil)
	if get(p27, "parent_id") != p26 || addrPrefix(a10) != p27 {
		t.Fatalf("the /27 must adopt 10.1.0.10 (prefix %v)", addrPrefix(a10))
	}
	// A sibling /27 under the same /26 does not disturb the first.
	p27b := admin.prefix(t, "10.1.0.32/27", nil)
	if get(p27b, "parent_id") != p26 || get(p27, "parent_id") != p26 {
		t.Fatal("siblings share the parent")
	}

	// Deletion never orphans.
	expect(t, admin.do("DELETE", "/ipam/prefixes/"+p24, nil), 409, "prefix_has_children")
	expect(t, admin.do("DELETE", "/ipam/prefixes/"+p27, nil), 409, "prefix_has_addresses")
	expect(t, admin.do("DELETE", "/ipam/addresses/"+a10, nil), 204, "")
	expect(t, admin.do("DELETE", "/ipam/prefixes/"+p27, nil), 204, "")
	expect(t, admin.do("GET", "/ipam/prefixes/"+p27, nil), 404, "not_found")

	// Immutable identity and optimistic versions.
	r := admin.do("PATCH", "/ipam/prefixes/"+p25, map[string]any{"row_version": 1, "status": "reserved", "role": "servers", "description": "x"})
	expect(t, r, 200, "")
	if r.body["status"] != "reserved" || r.body["role"] != "servers" {
		t.Fatal(r.raw)
	}
	expect(t, admin.do("PATCH", "/ipam/prefixes/"+p25, map[string]any{"row_version": 1, "status": "active"}), 409, "stale_version")
	expect(t, admin.do("PATCH", "/ipam/prefixes/"+p25, map[string]any{"row_version": 2, "status": "bogus"}), 422, "validation_failed")
	if _, err := e.admin.Exec(contextBackground(), `UPDATE prefixes SET network = '10.9.0.0/24' WHERE id = $1`, p25); err == nil {
		t.Fatal("the network of a prefix must be immutable in the database")
	}

	// IPv6 hierarchy.
	v6 := admin.prefix(t, "2001:db8::/32", nil)
	v6c := admin.prefix(t, "2001:db8:abcd::/48", nil)
	if get(v6c, "parent_id") != v6 {
		t.Fatal("IPv6 parent")
	}
	if get(v6, "family") != float64(6) {
		t.Fatal("family 6")
	}
}

func TestIPAMListFiltersAndPagination(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	want := []string{}
	for i := 1; i <= 7; i++ {
		n := fmt.Sprintf("198.18.%d.0/24", i)
		admin.prefix(t, n, nil)
		want = append(want, n)
	}
	admin.prefix(t, "2001:db8:ffff::/48", nil)
	var got []string
	cursor := ""
	for pages := 0; pages < 10; pages++ {
		path := "/ipam/prefixes?family=4&limit=3"
		if cursor != "" {
			path += "&cursor=" + url.QueryEscape(cursor)
		}
		r := admin.do("GET", path, nil)
		expect(t, r, 200, "")
		for _, it := range items(t, r) {
			got = append(got, it["network"].(string))
		}
		next, _ := r.body["next_cursor"].(string)
		if next == "" {
			break
		}
		cursor = next
	}
	if len(got) != len(want) || !sort.StringsAreSorted(got) {
		t.Fatalf("paged prefixes %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("page order %v", got)
		}
	}
	if n := len(items(t, admin.do("GET", "/ipam/prefixes?family=6", nil))); n != 1 {
		t.Fatalf("family filter returned %d", n)
	}
	if n := len(items(t, admin.do("GET", "/ipam/prefixes?contains=198.18.3.77", nil))); n != 1 {
		t.Fatalf("contains filter returned %d", n)
	}
	expect(t, admin.do("GET", "/ipam/prefixes?family=5", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/ipam/prefixes?cursor=nonsense", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/ipam/prefixes?contains=zzz", nil), 422, "validation_failed")
}

// T11: concurrent allocation never hands out one address twice.
func TestIPAMAllocationSequenceGapsAndRules(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	p := admin.prefix(t, "192.0.2.16/28", nil) // 14 usable: .17 to .30
	var ids []string
	for i := 1; i <= 14; i++ {
		r := admin.allocate(p, map[string]any{"description": fmt.Sprintf("n%d", i)})
		expect(t, r, 201, "")
		if want := fmt.Sprintf("192.0.2.%d", 16+i); r.body["address"] != want {
			t.Fatalf("allocation %d returned %v, want %s", i, r.body["address"], want)
		}
		ids = append(ids, str(t, r, "id"))
	}
	expect(t, admin.allocate(p, nil), 409, "prefix_full")
	expect(t, admin.do("DELETE", "/ipam/addresses/"+ids[4], nil), 204, "") // frees .21
	r := admin.allocate(p, nil)
	expect(t, r, 201, "")
	if r.body["address"] != "192.0.2.21" {
		t.Fatalf("the lowest hole must be reused, got %v", r.body["address"])
	}

	// Parents do not allocate; non-active prefixes do not allocate.
	parent := admin.prefix(t, "172.16.0.0/16", nil)
	admin.prefix(t, "172.16.1.0/24", nil)
	expect(t, admin.allocate(parent, nil), 409, "prefix_not_leaf")
	res := admin.prefix(t, "172.17.0.0/24", map[string]any{"status": "reserved"})
	expect(t, admin.allocate(res, nil), 409, "prefix_not_active")

	// /31 gives two, /32 one; IPv6 starts after the anycast address.
	p31 := admin.prefix(t, "172.18.0.0/31", nil)
	expect(t, admin.allocate(p31, nil), 201, "")
	expect(t, admin.allocate(p31, nil), 201, "")
	expect(t, admin.allocate(p31, nil), 409, "prefix_full")
	p32 := admin.prefix(t, "172.18.0.9/32", nil)
	if r := admin.allocate(p32, nil); r.body["address"] != "172.18.0.9" {
		t.Fatalf("/32 allocation: %s", r.raw)
	}
	expect(t, admin.allocate(p32, nil), 409, "prefix_full")
	p64 := admin.prefix(t, "2001:db8:a::/64", nil)
	if r := admin.allocate(p64, nil); r.body["address"] != "2001:db8:a::1" {
		t.Fatalf("IPv6 allocation: %s", r.raw)
	}
	if r := admin.allocate(p64, nil); r.body["address"] != "2001:db8:a::2" {
		t.Fatalf("IPv6 second allocation: %s", r.raw)
	}
	p127 := admin.prefix(t, "2001:db8:b::/127", nil)
	expect(t, admin.allocate(p127, nil), 201, "")
	expect(t, admin.allocate(p127, nil), 201, "")
	expect(t, admin.allocate(p127, nil), 409, "prefix_full")
}

func TestIPAMConcurrentAllocationAndManualCreates(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	p := admin.prefix(t, "192.0.2.64/26", nil) // 62 usable
	const workers = 24
	var wg sync.WaitGroup
	start := make(chan struct{})
	codes := make([]int, workers)
	addrs := make([]string, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			r := admin.allocate(p, nil)
			codes[i] = r.status
			if r.status == 201 {
				addrs[i], _ = r.body["address"].(string)
			}
		}()
	}
	close(start)
	wg.Wait()
	seen := map[string]bool{}
	for i, c := range codes {
		if c != 201 {
			t.Fatalf("allocation %d answered %d", i, c)
		}
		if seen[addrs[i]] {
			t.Fatalf("address %s handed out twice", addrs[i])
		}
		seen[addrs[i]] = true
	}
	if n := e.sqlCount(`SELECT count(*) FROM ip_addresses`); n != workers {
		t.Fatalf("%d rows for %d allocations", n, workers)
	}

	// Allocation racing manual creation of the same low addresses: no duplicate, no server error.
	q := admin.prefix(t, "192.0.2.128/26", nil)
	var wg2 sync.WaitGroup
	start2 := make(chan struct{})
	out := make([]resp, 20)
	for i := 0; i < 20; i++ {
		wg2.Add(1)
		go func() {
			defer wg2.Done()
			<-start2
			if i%2 == 0 {
				out[i] = admin.allocate(q, nil)
			} else {
				out[i] = admin.addr(fmt.Sprintf("192.0.2.%d", 129+i/2), nil)
			}
		}()
	}
	close(start2)
	wg2.Wait()
	created := 0
	for i, r := range out {
		switch {
		case r.status == 201:
			created++
		case r.status == 409 && (code(r) == "address_taken" || code(r) == "allocation_contended"):
		default:
			t.Fatalf("racer %d answered %d %s\nserver log: %s", i, r.status, r.raw, e.logs.String())
		}
		if i%2 == 0 && r.status != 201 && code(r) != "allocation_contended" {
			t.Fatalf("an allocation must succeed or report contention, got %d %s", r.status, r.raw)
		}
	}
	if n := e.sqlCount(`SELECT count(*) FROM ip_addresses WHERE prefix_id = $1`, q); n != created {
		t.Fatalf("%d rows for %d created", n, created)
	}
	if n := e.sqlCount(`SELECT count(DISTINCT address) FROM ip_addresses WHERE prefix_id = $1`, q); n != created {
		t.Fatalf("duplicate addresses stored: %d distinct of %d", n, created)
	}
}

// T12 and the utilization rules.
func TestIPAMUtilizationExactAndNoDoubleCounting(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	parent := admin.prefix(t, "10.20.0.0/24", nil)
	child := admin.prefix(t, "10.20.0.0/25", nil)
	expect(t, admin.addr("10.20.0.5", nil), 201, "")                                    // in the child
	expect(t, admin.addr("10.20.0.200", map[string]any{"status": "reserved"}), 201, "") // parent only
	expect(t, admin.addr("10.20.0.201", map[string]any{"status": "deprecated"}), 201, "")

	u := admin.do("GET", "/ipam/prefixes/"+parent+"/utilization", nil)
	expect(t, u, 200, "")
	want := map[string]string{"size": "256", "excluded": "2", "usable": "254", "used": "2", "reserved": "1", "available": "251", "child_covered": "128"}
	for k, v := range want {
		if u.body[k] != v {
			t.Errorf("parent %s = %v, want %s (%s)", k, u.body[k], v, u.raw)
		}
	}
	if u.body["leaf"] != false || num(u, "child_count") != 1 {
		t.Errorf("parent flags: %s", u.raw)
	}
	if pct, _ := u.body["used_percent"].(float64); pct != 1.18 {
		t.Errorf("used_percent = %v, want 1.18", u.body["used_percent"])
	}
	c := admin.do("GET", "/ipam/prefixes/"+child+"/utilization", nil)
	expect(t, c, 200, "")
	for k, v := range map[string]string{"size": "128", "usable": "126", "used": "1", "reserved": "0", "available": "125", "child_covered": "0"} {
		if c.body[k] != v {
			t.Errorf("child %s = %v, want %s", k, c.body[k], v)
		}
	}
	if c.body["leaf"] != true {
		t.Error("child is a leaf")
	}

	// Huge IPv6 prefixes stay exact and instant.
	big := admin.prefix(t, "2001:db8::/32", nil)
	v := admin.do("GET", "/ipam/prefixes/"+big+"/utilization", nil)
	expect(t, v, 200, "")
	if v.body["size"] != "79228162514264337593543950336" || v.body["usable"] != "79228162514264337593543950335" || v.body["used"] != "0" || v.body["available"] != "79228162514264337593543950335" {
		t.Fatalf("IPv6 /32 utilization: %s", v.raw)
	}
	if pct, ok := v.body["used_percent"].(float64); !ok || pct != 0 {
		t.Fatalf("IPv6 percent: %s", v.raw)
	}
	host := admin.prefix(t, "2001:db8:5::/128", nil)
	h := admin.do("GET", "/ipam/prefixes/"+host+"/utilization", nil)
	if h.body["size"] != "1" || h.body["usable"] != "1" || h.body["excluded"] != "0" {
		t.Fatalf("/128 utilization: %s", h.raw)
	}
}

// ADR-0025: the addresses of a prefix without a record, in order and in pages.
func TestIPAMAvailableAddresses(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	list := func(id, query string) string {
		t.Helper()
		r := admin.do("GET", "/ipam/prefixes/"+id+"/available"+query, nil)
		expect(t, r, 200, "")
		out := []string{}
		for _, v := range r.body["items"].([]any) {
			out = append(out, v.(string))
		}
		return strings.Join(out, " ")
	}
	small := admin.prefix(t, "192.0.2.0/29", nil) // usable .1 to .6
	for ip, status := range map[string]string{"192.0.2.1": "active", "192.0.2.3": "reserved", "192.0.2.4": "deprecated", "192.0.2.6": "active"} {
		expect(t, admin.addr(ip, map[string]any{"status": status}), 201, "")
	}
	if got := list(small, ""); got != "192.0.2.2 192.0.2.5" {
		t.Fatalf("small = %q", got)
	}
	if u := admin.do("GET", "/ipam/prefixes/"+small+"/utilization", nil); u.body["deprecated"] != "1" || u.body["used"] != "3" || u.body["available"] != "2" {
		t.Fatalf("utilization: %s", u.raw)
	}

	// Pages follow each other without a gap or a repeat, and the last one ends.
	wide := admin.prefix(t, "10.30.0.0/24", nil)
	expect(t, admin.addr("10.30.0.3", nil), 201, "")
	seen, cursor, pages := map[string]bool{}, "", 0
	for {
		r := admin.do("GET", "/ipam/prefixes/"+wide+"/available?limit=100"+cursor, nil)
		expect(t, r, 200, "")
		for _, v := range r.body["items"].([]any) {
			if seen[v.(string)] {
				t.Fatalf("%v listed twice", v)
			}
			seen[v.(string)] = true
		}
		pages++
		next, ok := r.body["next_cursor"].(string)
		if !ok {
			break
		}
		cursor = "&cursor=" + next
	}
	if len(seen) != 253 || pages != 3 || seen["10.30.0.3"] || seen["10.30.0.0"] || seen["10.30.0.255"] || !seen["10.30.0.254"] {
		t.Fatalf("%d addresses in %d pages", len(seen), pages)
	}
	// The start of an address, its last part, a recorded one, and one outside the prefix.
	for q, want := range map[string]string{"10.30.0.25": "10.30.0.25 10.30.0.250 10.30.0.251 10.30.0.252 10.30.0.253 10.30.0.254", "77": "10.30.0.77", "10.30.0.3": "10.30.0.30 10.30.0.31 10.30.0.32 10.30.0.33 10.30.0.34 10.30.0.35 10.30.0.36 10.30.0.37 10.30.0.38 10.30.0.39", "10.31": ""} {
		if got := list(wide, "?q="+q); got != want {
			t.Errorf("q=%s: %q, want %q", q, got, want)
		}
	}

	// IPv6 is never enumerated; it takes a complete address only.
	six := admin.prefix(t, "2001:db8::/32", nil)
	expect(t, admin.addr("2001:db8::1", nil), 201, "")
	if got := list(six, "?limit=2"); got != "2001:db8::2 2001:db8::3" {
		t.Errorf("IPv6 = %q", got)
	}
	if got := list(six, "?q=2001:db8:0:0::9"); got != "2001:db8::9" {
		t.Errorf("IPv6 search = %q", got)
	}
	for _, q := range []string{"2001:db8::1", "2001:db9::1"} {
		if got := list(six, "?q="+q); got != "" {
			t.Errorf("IPv6 %s = %q", q, got)
		}
	}
	expect(t, admin.do("GET", "/ipam/prefixes/"+six+"/available?q=2001", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/ipam/prefixes/"+six+"/available?cursor=x", nil), 422, "validation_failed")

	// The end of the address space does not wrap, and a full prefix has none.
	if got := list(admin.prefix(t, "255.255.255.254/31", nil), ""); got != "255.255.255.254 255.255.255.255" {
		t.Errorf("end of space = %q", got)
	}
	one := admin.prefix(t, "10.31.0.1/32", nil)
	expect(t, admin.addr("10.31.0.1", nil), 201, "")
	if got := list(one, ""); got != "" {
		t.Errorf("full = %q", got)
	}
	admin.prefix(t, "10.30.0.0/25", nil)
	expect(t, admin.do("GET", "/ipam/prefixes/"+wide+"/available", nil), 409, "prefix_not_leaf")

	// The recorded list is found by the last part too.
	if r := admin.do("GET", "/ipam/addresses?q=6&prefix_id="+small, nil); len(r.body["items"].([]any)) != 1 {
		t.Errorf("last part: %s", r.raw)
	}
}

// Gate: a BMC address is linked to inventory through the device's bmc interface.
func TestIPAMBindsBMCAddressToInventory(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "IP-A"), e.lab(admin, "IP-B")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(a, serverType, "srv-bmc")
	devB, _ := admin.device(b, serverType, "srv-other")
	ifs := ifaceIDs(t, admin, dev)
	ifsB := ifaceIDs(t, admin, devB)

	site := admin.prefix(t, "192.0.2.0/24", map[string]any{"site_id": a.site, "role": "bmc"})
	r := admin.allocate(site, map[string]any{"interface_id": ifs["idrac"], "description": "iDRAC"})
	expect(t, r, 201, "")
	addrID := str(t, r, "id")
	if r.body["device_name"] != "srv-bmc" || r.body["interface_name"] != "idrac" || r.body["site_id"] != a.site {
		t.Fatalf("binding: %s", r.raw)
	}
	// The device's interface list carries the address.
	for _, it := range items(t, admin.do("GET", "/devices/"+dev+"/interfaces", nil)) {
		as := it["addresses"].([]any)
		if it["name"] == "idrac" {
			if len(as) != 1 || as[0].(map[string]any)["address"] != r.body["address"] || as[0].(map[string]any)["prefix"] != "192.0.2.0/24" {
				t.Fatalf("interface addresses: %v", as)
			}
		} else if len(as) != 0 {
			t.Fatalf("eth0 must have no addresses: %v", as)
		}
	}
	if n := len(items(t, admin.do("GET", "/ipam/addresses?device_id="+dev, nil))); n != 1 {
		t.Fatalf("address filter by device: %d", n)
	}
	// An interface may carry several addresses; one address only one interface.
	r2 := admin.allocate(site, map[string]any{"interface_id": ifs["idrac"]})
	expect(t, r2, 201, "")

	// Another site's interface cannot take an address of this site's prefix.
	expect(t, admin.allocate(site, map[string]any{"interface_id": ifsB["idrac"]}), 409, "address_site_mismatch")
	expect(t, admin.addr("192.0.2.200", map[string]any{"interface_id": ifsB["idrac"]}), 409, "address_site_mismatch")
	expect(t, admin.allocate(site, map[string]any{"interface_id": "00000000-0000-0000-0000-000000000000"}), 422, "validation_failed")

	// While addresses are bound, the interface and device stay.
	expect(t, admin.do("DELETE", "/interfaces/"+ifs["idrac"], nil), 409, "interface_has_addresses")
	v := num(admin.do("GET", "/devices/"+dev, nil), "row_version")
	expect(t, admin.do("POST", "/devices/"+dev+"/archive", map[string]any{"row_version": v, "reason": "eol"}), 409, "device_has_addresses")

	// Unbinding keeps the address and returns it to the prefix's site; then the interface can go.
	ver := num(admin.do("GET", "/ipam/addresses/"+addrID, nil), "row_version")
	u := admin.do("PATCH", "/ipam/addresses/"+addrID, map[string]any{"row_version": ver, "interface_id": nil})
	expect(t, u, 200, "")
	if u.body["interface_id"] != nil || u.body["site_id"] != a.site {
		t.Fatalf("unbind: %s", u.raw)
	}
	// Rebind with a stale version fails.
	expect(t, admin.do("PATCH", "/ipam/addresses/"+addrID, map[string]any{"row_version": ver, "interface_id": ifs["eth0"]}), 409, "stale_version")
	expect(t, admin.do("PATCH", "/ipam/addresses/"+addrID, map[string]any{"row_version": ver + 1, "interface_id": ifs["eth0"]}), 200, "")

	// A global prefix takes the site of the interface it is bound to.
	global := admin.prefix(t, "198.51.100.0/24", nil)
	g := admin.allocate(global, map[string]any{"interface_id": ifs["eth0"]})
	expect(t, g, 201, "")
	if g.body["site_id"] != a.site {
		t.Fatalf("an address of a global prefix bound to a site interface carries that site: %s", g.raw)
	}
	free := admin.allocate(global, nil)
	expect(t, free, 201, "")
	if free.body["site_id"] != nil {
		t.Fatalf("an unbound address of a global prefix stays global: %s", free.raw)
	}
}

func TestIPAMSiteIsolationAndPermissions(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "IS-A"), e.lab(admin, "IS-B")
	serverType, _ := e.types(admin)
	devA, _ := admin.device(a, serverType, "dev-a")
	pa := admin.prefix(t, "10.50.0.0/24", map[string]any{"site_id": a.site})
	pb := admin.prefix(t, "10.51.0.0/24", map[string]any{"site_id": b.site})
	pg := admin.prefix(t, "10.52.0.0/24", nil)
	addrB := str(t, admin.addr("10.51.0.10", nil), "id")
	addrG := str(t, admin.addr("10.52.0.10", nil), "id")
	ifA := ifaceIDs(t, admin, devA)["idrac"]
	boundG := admin.addr("10.52.0.11", map[string]any{"interface_id": ifA}) // global prefix, bound to site A
	expect(t, boundG, 201, "")
	gv := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 100, "name": "global-100"}))
	bv := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 100, "name": "b-100", "site_id": b.site}))

	editor := e.mkUser(admin, "editor.ipam", "inventory_admin", &a.site)
	viewer := e.mkUser(admin, "viewer.ipam", "viewer", &a.site)
	for _, c := range []*client{editor, viewer} {
		list := items(t, c.do("GET", "/ipam/prefixes", nil))
		if len(list) != 1 || list[0]["id"] != pa {
			t.Fatalf("scoped prefix list: %v", list)
		}
		for _, path := range []string{"/ipam/prefixes/" + pb, "/ipam/prefixes/" + pb + "/utilization", "/ipam/prefixes/" + pg, "/ipam/addresses/" + addrB, "/ipam/addresses/" + addrG, "/ipam/vlans/" + bv} {
			expect(t, c.do("GET", path, nil), 404, "not_found")
		}
		al := items(t, c.do("GET", "/ipam/addresses", nil))
		if len(al) != 1 || al[0]["address"] != "10.52.0.11" {
			t.Fatalf("scoped address list must show only what is bound to the site's interfaces: %v", al)
		}
		if n := len(items(t, c.do("GET", "/ipam/addresses?prefix_id="+pb, nil))); n != 0 {
			t.Fatalf("foreign prefix filter leaked %d addresses", n)
		}
		vl := items(t, c.do("GET", "/ipam/vlans", nil))
		if len(vl) != 1 || vl[0]["id"] != gv {
			t.Fatalf("scoped users see global VLANs but not other sites' VLANs: %v", vl)
		}
		if n := len(items(t, c.do("GET", "/ipam/vrfs", nil))); n < 1 {
			t.Fatal("VRFs are reference data readable by every reader")
		}
		// Binding in the device interface list.
		for _, it := range items(t, c.do("GET", "/devices/"+devA+"/interfaces", nil)) {
			if it["name"] == "idrac" && len(it["addresses"].([]any)) != 1 {
				t.Fatalf("site user sees the address bound to their interface: %v", it)
			}
		}
	}
	// Writes.
	expect(t, viewer.do("POST", "/ipam/prefixes", map[string]any{"network": "10.60.0.0/24", "site_id": a.site}), 403, "forbidden")
	expect(t, editor.do("POST", "/ipam/prefixes", map[string]any{"network": "10.60.0.0/24", "site_id": b.site}), 404, "not_found")
	expect(t, editor.do("POST", "/ipam/prefixes", map[string]any{"network": "10.60.0.0/24"}), 404, "not_found") // global
	expect(t, editor.do("PATCH", "/ipam/prefixes/"+pb, map[string]any{"row_version": 1, "status": "reserved"}), 404, "not_found")
	expect(t, editor.do("DELETE", "/ipam/prefixes/"+pb, nil), 404, "not_found")
	expect(t, editor.allocate(pb, nil), 404, "not_found")
	expect(t, editor.allocate(pg, nil), 404, "not_found")
	expect(t, editor.do("PATCH", "/ipam/addresses/"+addrB, map[string]any{"row_version": 1, "status": "reserved"}), 404, "not_found")
	expect(t, editor.do("DELETE", "/ipam/addresses/"+addrB, nil), 404, "not_found")
	expect(t, editor.do("POST", "/ipam/vrfs", map[string]any{"name": "mine"}), 403, "forbidden")
	expect(t, editor.do("POST", "/ipam/vlans", map[string]any{"vid": 7, "name": "global-by-editor"}), 403, "forbidden")
	expect(t, editor.do("DELETE", "/ipam/vlans/"+gv, nil), 403, "forbidden")
	// An address may not be created in another site's prefix through the editor either.
	expect(t, editor.addr("10.51.0.20", nil), 422, "address_no_prefix")
	// Own site works end to end.
	own := editor.allocate(pa, nil)
	expect(t, own, 201, "")
	expect(t, editor.do("DELETE", "/ipam/addresses/"+str(t, own, "id"), nil), 204, "")
	expect(t, editor.do("POST", "/ipam/vlans", map[string]any{"vid": 7, "name": "mine", "site_id": a.site}), 201, "")
	// Denials of readers are audited.
	found := false
	for _, it := range items(t, admin.do("GET", "/audit?limit=200", nil)) {
		if it["result"] == "denied" {
			found = true
		}
	}
	if !found {
		t.Error("no denied event in the audit trail")
	}
}

func expect2(t *testing.T, r resp) string {
	t.Helper()
	expect(t, r, 201, "")
	return str(t, r, "id")
}

func TestIPAMVlansAndMembership(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "VL-A"), e.lab(admin, "VL-B")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(a, serverType, "srv-vlan")
	ifs := ifaceIDs(t, admin, dev)

	for _, vid := range []int{0, 4095, -1} {
		expect(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": vid, "name": "x"}), 422, "validation_failed")
	}
	g10 := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 10, "name": "global"}))
	a10 := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 10, "name": "a-ten", "site_id": a.site}))
	a20 := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 20, "name": "a-twenty", "site_id": a.site}))
	b10 := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 10, "name": "b-ten", "site_id": b.site}))
	expect(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 10, "name": "dup", "site_id": a.site}), 409, "vlan_vid_taken")
	expect(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 10, "name": "dup"}), 409, "vlan_vid_taken")

	put := func(iface string, vlans []map[string]any) resp {
		return admin.do("PUT", "/interfaces/"+iface+"/vlans", map[string]any{"vlans": vlans})
	}
	r := put(ifs["eth0"], []map[string]any{{"vlan_id": a10, "mode": "untagged"}, {"vlan_id": a20, "mode": "tagged"}, {"vlan_id": g10, "mode": "tagged"}})
	expect(t, r, 200, "")
	if len(r.body["vlans"].([]any)) != 3 {
		t.Fatal(r.raw)
	}
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": a10, "mode": "untagged"}, {"vlan_id": a20, "mode": "untagged"}}), 422, "validation_failed")
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": a10, "mode": "tagged"}, {"vlan_id": a10, "mode": "tagged"}}), 422, "validation_failed")
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": a10, "mode": "sideways"}}), 422, "validation_failed")
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": b10, "mode": "tagged"}}), 409, "vlan_site_mismatch")
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": "00000000-0000-0000-0000-000000000001", "mode": "tagged"}}), 422, "vlan_not_found")
	// The failed replacements left the previous membership untouched.
	for _, it := range items(t, admin.do("GET", "/devices/"+dev+"/interfaces", nil)) {
		if it["name"] == "eth0" && len(it["vlans"].([]any)) != 3 {
			t.Fatalf("membership changed by a failed request: %v", it["vlans"])
		}
	}
	expect(t, admin.do("DELETE", "/ipam/vlans/"+a10, nil), 409, "vlan_in_use")
	expect(t, put(ifs["eth0"], nil), 200, "")
	expect(t, admin.do("DELETE", "/ipam/vlans/"+a10, nil), 204, "")

	// Deleting an interface removes its memberships.
	expect(t, put(ifs["eth0"], []map[string]any{{"vlan_id": a20, "mode": "tagged"}}), 200, "")
	expect(t, admin.do("DELETE", "/interfaces/"+ifs["eth0"], nil), 204, "")
	if n := e.sqlCount(`SELECT count(*) FROM interface_vlans`); n != 0 {
		t.Fatalf("%d orphan memberships", n)
	}
	// Direct database check: two untagged on one interface is impossible.
	if _, err := e.admin.Exec(contextBackground(), `INSERT INTO interface_vlans (interface_id, vlan_id, mode) VALUES ($1, $2, 'untagged'), ($1, $3, 'untagged')`, ifs["idrac"], a20, g10); err == nil {
		t.Fatal("the database must allow at most one untagged VLAN per interface")
	}
}

// The database refuses what the handlers would never send (defence in depth).
func TestIPAMDatabaseConstraintsWithoutTheService(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "DBC")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(l, serverType, "srv-dbc")
	iface := ifaceIDs(t, admin, dev)["idrac"]
	p24 := admin.prefix(t, "192.0.2.0/24", nil)
	pSite := admin.prefix(t, "198.51.100.0/24", map[string]any{"site_id": l.site})
	def := defaultVrf(t, admin)
	ctx := contextBackground()

	bad := map[string]string{
		"address outside its prefix":       fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','203.0.113.5')`, def, p24),
		"network address":                  fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','192.0.2.0')`, def, p24),
		"broadcast address":                fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','192.0.2.255')`, def, p24),
		"address with a prefix length":     fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','192.0.2.5/24')`, def, p24),
		"site prefix address without site": fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','198.51.100.5')`, def, pSite),
		"interface without site":           fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address, interface_id) VALUES ('%s','%s','192.0.2.9','%s')`, def, p24, iface),
		"parent that does not contain":     fmt.Sprintf(`INSERT INTO prefixes (vrf_id, network, parent_id) VALUES ('%s','203.0.113.0/24','%s')`, def, p24),
		"prefix with host bits":            fmt.Sprintf(`INSERT INTO prefixes (vrf_id, network) VALUES ('%s','203.0.113.5/24')`, def),
		"prefix status":                    fmt.Sprintf(`INSERT INTO prefixes (vrf_id, network, status) VALUES ('%s','203.0.113.0/24','nonsense')`, def),
		"second default VRF":               `INSERT INTO vrfs (name, is_default) VALUES ('Another', true)`,
		"delete default VRF":               `DELETE FROM vrfs WHERE is_default`,
		"unflag default VRF":               `UPDATE vrfs SET is_default = false WHERE is_default`,
		"vlan out of range":                `INSERT INTO vlans (vid, name) VALUES (4095, 'x')`,
	}
	for name, sql := range bad {
		if _, err := e.admin.Exec(ctx, sql); err == nil {
			t.Errorf("the database accepted: %s", name)
		}
	}
	// And the legitimate form of one of them works, so the failures above are the constraint, not a typo.
	if _, err := e.admin.Exec(ctx, fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address) VALUES ('%s','%s','192.0.2.5')`, def, p24)); err != nil {
		t.Fatalf("valid insert refused: %v", err)
	}
}

// ADR-0014: an address may name its device directly; the database keeps the
// device, its interface and the site in agreement.
func TestIPAMAddressDeviceConstraints(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "ADC")
	other := e.lab(admin, "ADC2")
	serverType, _ := e.types(admin)
	devA, _ := admin.device(l, serverType, "srv-adc-a")
	devB, _ := admin.device(l, serverType, "srv-adc-b")
	devX, _ := admin.device(other, serverType, "srv-adc-x")
	ifaceA := ifaceIDs(t, admin, devA)["idrac"]
	p := admin.prefix(t, "192.0.2.0/24", nil)
	def := defaultVrf(t, admin)
	ctx := contextBackground()
	ins := func(addr, cols, vals string) error {
		_, err := e.admin.Exec(ctx, fmt.Sprintf(`INSERT INTO ip_addresses (vrf_id, prefix_id, address%s) VALUES ('%s','%s','%s'%s)`, cols, def, p, addr, vals))
		return err
	}
	if err := ins("192.0.2.10", ", device_id, site_id", fmt.Sprintf(", '%s', '%s'", devA, l.site)); err != nil {
		t.Fatalf("device-only address refused: %v", err)
	}
	if err := ins("192.0.2.11", ", interface_id, site_id", fmt.Sprintf(", '%s', '%s'", ifaceA, l.site)); err != nil {
		t.Fatalf("interface address refused: %v", err)
	}
	if got := e.sqlCount(fmt.Sprintf(`SELECT count(*) FROM ip_addresses WHERE address = '192.0.2.11' AND device_id = '%s'`, devA)); got != 1 {
		t.Fatalf("interface address did not take the interface's device")
	}
	for name, c := range map[string]struct{ addr, cols, vals, constraint string }{
		"interface of another device": {"192.0.2.12", ", interface_id, device_id, site_id", fmt.Sprintf(", '%s', '%s', '%s'", ifaceA, devB, l.site), "ip_addresses_device_matches_interface"},
		"device of another site":      {"192.0.2.13", ", device_id, site_id", fmt.Sprintf(", '%s', '%s'", devX, l.site), "ip_addresses_device_site"},
		"device without site":         {"192.0.2.14", ", device_id", fmt.Sprintf(", '%s'", devA), "ip_addresses_device_site"},
	} {
		err := ins(c.addr, c.cols, c.vals)
		if _, got := pgViolation(err); got != c.constraint {
			t.Errorf("%s: want %s, got %v", name, c.constraint, err)
		}
	}
	if n := e.sqlCount(fmt.Sprintf(`SELECT count(*) FROM ip_addresses WHERE device_id = '%s'`, devA)); n != 2 {
		t.Fatalf("device A should hold 2 addresses, has %d", n)
	}
}

func TestIPAMMutationsAreAudited(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "IPAUD")
	p := admin.prefix(t, "192.0.2.0/24", map[string]any{"site_id": l.site})
	expect(t, admin.allocate(p, nil), 201, "")
	expect(t, admin.addr("192.0.2.77", nil), 201, "")
	expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 5, "name": "audit"}))
	expect2(t, admin.do("POST", "/ipam/vrfs", map[string]any{"name": "audit-vrf"}))
	got := map[string]bool{}
	for _, it := range items(t, admin.do("GET", "/audit?limit=200", nil)) {
		got[it["action"].(string)] = true
	}
	for _, want := range []string{"prefixes.create", "addresses.allocate", "addresses.create", "vlans.create", "vrfs.create"} {
		if !got[want] {
			t.Errorf("audit trail lacks %s", want)
		}
	}
}

// ---- Regression tests for the independent review of the first M3 commit ----

func TestIPAMSiteWriterCannotTakeOverGlobalObjects(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.lab(admin, "TK-A")
	editor := e.mkUser(admin, "editor.takeover", "inventory_admin", &a.site)
	p24 := admin.prefix(t, "192.0.2.0/24", nil)
	global10 := str(t, admin.addr("192.0.2.10", map[string]any{"status": "reserved"}), "id")
	admin.prefix(t, "192.0.2.64/28", nil) // global child

	// Enclosing a global address or a global child is refused and changes nothing.
	expect(t, editor.do("POST", "/ipam/prefixes", map[string]any{"network": "192.0.2.0/28", "site_id": a.site}), 403, "forbidden")
	expect(t, editor.do("POST", "/ipam/prefixes", map[string]any{"network": "192.0.2.64/27", "site_id": a.site}), 403, "forbidden")
	if n := e.sqlCount(`SELECT count(*) FROM prefixes WHERE site_id IS NOT NULL`); n != 0 {
		t.Fatalf("a refused request created %d prefixes", n)
	}
	r := admin.do("GET", "/ipam/addresses/"+global10, nil)
	if r.body["site_id"] != nil || r.body["prefix_id"] != p24 {
		t.Fatalf("the global address was touched: %s", r.raw)
	}
	// Without foreign objects inside, the site prefix is fine, and the hidden global parent is not revealed.
	ok := editor.do("POST", "/ipam/prefixes", map[string]any{"network": "192.0.2.128/28", "site_id": a.site})
	expect(t, ok, 201, "")
	if ok.body["parent_id"] != nil {
		t.Fatalf("the id of an unreadable parent leaked: %s", ok.raw)
	}
	for _, it := range items(t, editor.do("GET", "/ipam/prefixes", nil)) {
		if it["parent_id"] != nil {
			t.Fatalf("list leaked a parent id: %v", it)
		}
	}
	if got := admin.do("GET", "/ipam/prefixes/"+str(t, ok, "id"), nil); got.body["parent_id"] != p24 {
		t.Fatalf("admin must still see the parent: %s", got.raw)
	}
}

func TestIPAMNoDataDependentAnswersBeforePermission(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "NA-A"), e.lab(admin, "NA-B")
	serverType, _ := e.types(admin)
	devA, _ := admin.device(a, serverType, "dev-na-a")
	devB, _ := admin.device(b, serverType, "dev-na-b")
	admin.prefix(t, "10.70.0.0/24", map[string]any{"site_id": b.site})
	admin.prefix(t, "10.71.0.0/24", nil)
	admin.prefix(t, "10.72.0.0/24", map[string]any{"site_id": a.site})
	ifA := ifaceIDs(t, admin, devA)["idrac"]
	ifB := ifaceIDs(t, admin, devB)["idrac"]

	// A user with no grants learns nothing; a viewer gets an audited 403.
	nobody := e.client()
	u := admin.do("POST", "/users", map[string]string{"username": "nobody.ipam", "display_name": "n", "temporary_password": "FAKE_PASSWORD_tmp_001"})
	expect(t, u, 201, "")
	expect(t, nobody.login("nobody.ipam", "FAKE_PASSWORD_tmp_001"), 200, "")
	expect(t, nobody.do("POST", "/auth/password", map[string]string{"current_password": "FAKE_PASSWORD_tmp_001", "new_password": "FAKE_PASSWORD_new_001"}), 204, "")
	viewer := e.mkUser(admin, "viewer.na", "viewer", &a.site)
	for _, addr := range []string{"10.9.9.9", "10.70.0.5", "10.71.0.5"} {
		expect(t, nobody.addr(addr, nil), 404, "not_found")
		expect(t, viewer.addr(addr, nil), 403, "forbidden")
	}

	// A site editor cannot tell "no prefix" from "a prefix I cannot see".
	editor := e.mkUser(admin, "editor.na", "inventory_admin", &a.site)
	var messages []string
	for _, addr := range []string{"10.9.9.9", "10.70.0.5", "10.71.0.5"} {
		r := editor.addr(addr, nil)
		expect(t, r, 422, "address_no_prefix")
		messages = append(messages, r.raw[:strings.Index(r.raw, "request_id")])
	}
	if messages[0] != messages[1] || messages[1] != messages[2] {
		t.Fatalf("answers differ and leak: %v", messages)
	}
	// Interfaces of other sites answer like missing ones and are not locked or described.
	expect(t, editor.addr("10.72.0.5", map[string]any{"interface_id": ifB}), 422, "validation_failed")
	expect(t, editor.addr("10.72.0.5", map[string]any{"interface_id": "00000000-0000-0000-0000-000000000009"}), 422, "validation_failed")
	expect(t, editor.addr("10.72.0.5", map[string]any{"interface_id": ifA}), 201, "")
}

// An address must never end up bound to a device that is being archived.
func TestIPAMArchiveVersusBindRace(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "RACE")
	serverType, _ := e.types(admin)
	p := admin.prefix(t, "10.80.0.0/24", map[string]any{"site_id": l.site})
	for i := 0; i < 12; i++ {
		dev, v := admin.device(l, serverType, fmt.Sprintf("race-%02d", i))
		iface := ifaceIDs(t, admin, dev)["idrac"]
		var wg sync.WaitGroup
		start := make(chan struct{})
		var archive, bind resp
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-start
			archive = admin.do("POST", "/devices/"+dev+"/archive", map[string]any{"row_version": v, "reason": "race"})
		}()
		go func() {
			defer wg.Done()
			<-start
			bind = admin.allocate(p, map[string]any{"interface_id": iface})
		}()
		close(start)
		wg.Wait()
		if archive.status >= 500 || bind.status >= 500 {
			t.Fatalf("round %d: archive %d %s / bind %d %s", i, archive.status, archive.raw, bind.status, bind.raw)
		}
	}
	if n := e.sqlCount(`SELECT count(*) FROM devices d WHERE d.archived_at IS NOT NULL AND EXISTS (
		SELECT 1 FROM ip_addresses a JOIN interfaces i ON i.id = a.interface_id WHERE i.device_id = d.id)`); n != 0 {
		t.Fatalf("%d archived devices still carry addresses", n)
	}
}

func TestIPAMInterfaceListNeverTruncates(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "BIG")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(l, serverType, "big-switch")
	for i := 1; i <= 25; i++ {
		expect(t, admin.do("POST", "/devices/"+dev+"/interfaces", map[string]any{"name": fmt.Sprintf("xe-0/0/%d", i), "kind": "sfp_plus"}), 201, "")
	}
	ctx := contextBackground()
	if _, err := e.admin.Exec(ctx, `INSERT INTO vlans (site_id, vid, name) SELECT $1, g, 'v' || g FROM generate_series(1, 200) g`, l.site); err != nil {
		t.Fatal(err)
	}
	if _, err := e.admin.Exec(ctx, `INSERT INTO interface_vlans (interface_id, vlan_id, mode)
		SELECT i.id, v.id, 'tagged' FROM interfaces i CROSS JOIN vlans v WHERE i.device_id = $1 AND v.site_id = $2`, dev, l.site); err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, it := range items(t, admin.do("GET", "/devices/"+dev+"/interfaces", nil)) {
		total += len(it["vlans"].([]any))
	}
	if total != 27*200 {
		t.Fatalf("the list returned %d memberships, want %d: it must never cut data silently", total, 27*200)
	}
}

func TestIPAMUnbindingMayNotMakeAnAddressGlobal(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.lab(admin, "UB-A")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(a, serverType, "ub-dev")
	iface := ifaceIDs(t, admin, dev)["eth0"]
	global := admin.prefix(t, "10.90.0.0/24", nil)
	r := admin.allocate(global, map[string]any{"interface_id": iface})
	expect(t, r, 201, "")
	id := str(t, r, "id")
	editor := e.mkUser(admin, "editor.unbind", "inventory_admin", &a.site)
	// The owner sees it (it is on their interface) and gets a clear answer, not a misleading 404.
	expect(t, editor.do("GET", "/ipam/addresses/"+id, nil), 200, "")
	expect(t, editor.do("PATCH", "/ipam/addresses/"+id, map[string]any{"row_version": 1, "interface_id": nil}), 409, "address_would_become_global")
	u := admin.do("PATCH", "/ipam/addresses/"+id, map[string]any{"row_version": 1, "interface_id": nil})
	expect(t, u, 200, "")
	if u.body["site_id"] != nil {
		t.Fatal(u.raw)
	}
}

func TestIPAMCountsOnlyCoverTheCallersScope(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "CN-A"), e.lab(admin, "CN-B")
	serverType, _ := e.types(admin)
	devA, _ := admin.device(a, serverType, "cn-a")
	devB, _ := admin.device(b, serverType, "cn-b")
	admin.prefix(t, "10.91.0.0/24", map[string]any{"site_id": a.site})
	admin.prefix(t, "10.92.0.0/24", map[string]any{"site_id": b.site})
	admin.prefix(t, "10.93.0.0/24", nil)
	g := expect2(t, admin.do("POST", "/ipam/vlans", map[string]any{"vid": 300, "name": "shared"}))
	for _, d := range []string{devA, devB} {
		expect(t, admin.do("PUT", "/interfaces/"+ifaceIDs(t, admin, d)["eth0"]+"/vlans", map[string]any{"vlans": []map[string]any{{"vlan_id": g, "mode": "tagged"}}}), 200, "")
	}
	editor := e.mkUser(admin, "editor.counts", "inventory_admin", &a.site)
	count := func(c *client) (prefixes, ifaces int) {
		for _, v := range items(t, c.do("GET", "/ipam/vrfs", nil)) {
			if v["is_default"] == true {
				prefixes = int(v["prefix_count"].(float64))
			}
		}
		for _, v := range items(t, c.do("GET", "/ipam/vlans", nil)) {
			if v["id"] == g {
				ifaces = int(v["interface_count"].(float64))
			}
		}
		return
	}
	if p, i := count(admin); p != 3 || i != 2 {
		t.Fatalf("admin counts %d prefixes, %d interfaces", p, i)
	}
	if p, i := count(editor); p != 1 || i != 1 {
		t.Fatalf("a site user must only count their own scope, got %d prefixes, %d interfaces", p, i)
	}
}

func TestIPAMParentUtilizationNeverExceedsTheDenominator(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	parent := admin.prefix(t, "198.18.0.0/30", nil)
	admin.prefix(t, "198.18.0.0/31", nil)
	admin.prefix(t, "198.18.0.2/31", nil)
	for _, a := range []string{"198.18.0.0", "198.18.0.1", "198.18.0.2", "198.18.0.3"} {
		expect(t, admin.addr(a, nil), 201, "")
	}
	u := admin.do("GET", "/ipam/prefixes/"+parent+"/utilization", nil)
	expect(t, u, 200, "")
	if u.body["usable"] != "2" || u.body["used"] != "2" || u.body["available"] != "0" {
		t.Fatalf("parent utilization: %s", u.raw)
	}
	if pct, _ := u.body["used_percent"].(float64); pct != 100 {
		t.Fatalf("used_percent = %v, want 100", u.body["used_percent"])
	}
}

func TestIPAMCraftedCursorsAreRejectedNotCrashed(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	admin.prefix(t, "192.0.2.0/24", nil)
	id := "00000000-0000-0000-0000-000000000001"
	for path, key := range map[string]string{
		"/ipam/prefixes":  "10.0.0.5/8",
		"/ipam/addresses": "fe80::1%eth0",
	} {
		cur := base64.RawURLEncoding.EncodeToString([]byte(key + "\x00" + id))
		expect(t, admin.do("GET", path+"?cursor="+url.QueryEscape(cur), nil), 422, "validation_failed")
	}
}

// ADR-0014: an address names its device directly; the interface is optional.
func TestIPAMAddressBoundToDevice(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "DEV-A"), e.lab(admin, "DEV-B")
	serverType, _ := e.types(admin)
	dev, _ := admin.device(a, serverType, "srv-ipmi")
	dev2, _ := admin.device(a, serverType, "srv-ipmi2")
	devB, _ := admin.device(b, serverType, "srv-far")
	ifs2 := ifaceIDs(t, admin, dev2)
	ipmi := admin.prefix(t, "192.0.2.0/24", map[string]any{"site_id": a.site, "role": "ipmi"})
	global := admin.prefix(t, "198.51.100.0/24", nil)

	r := admin.addr("192.0.2.30", map[string]any{"device_id": dev, "description": "iDRAC"})
	expect(t, r, 201, "")
	id := str(t, r, "id")
	if r.body["device_id"] != dev || r.body["device_name"] != "srv-ipmi" || r.body["interface_id"] != nil || r.body["site_id"] != a.site || r.body["prefix_id"] != ipmi {
		t.Fatalf("device binding: %s", r.raw)
	}
	if n := len(items(t, admin.do("GET", "/ipam/addresses?device_id="+dev, nil))); n != 1 {
		t.Fatalf("filter by device: %d", n)
	}
	// A global prefix takes the device's site.
	g := admin.addr("198.51.100.30", map[string]any{"device_id": dev})
	expect(t, g, 201, "")
	if g.body["site_id"] != a.site || g.body["prefix_id"] != global {
		t.Fatalf("global prefix: %s", g.raw)
	}
	// Archiving the device is refused while it holds addresses.
	v := num(admin.do("GET", "/devices/"+dev, nil), "row_version")
	expect(t, admin.do("POST", "/devices/"+dev+"/archive", map[string]any{"row_version": v, "reason": "eol"}), 409, "device_has_addresses")

	// Mismatches.
	expect(t, admin.addr("192.0.2.31", map[string]any{"device_id": dev, "interface_id": ifs2["idrac"]}), 409, "address_device_mismatch")
	expect(t, admin.addr("192.0.2.32", map[string]any{"device_id": devB}), 409, "address_site_mismatch")
	expect(t, admin.addr("192.0.2.33", map[string]any{"device_id": "00000000-0000-0000-0000-000000000000"}), 422, "validation_failed")
	// A device the caller cannot see answers like a missing one.
	admin.prefix(t, "203.0.113.0/24", map[string]any{"site_id": b.site})
	editorB := e.mkUser(admin, "editor.b", "inventory_admin", &b.site)
	expect(t, editorB.addr("203.0.113.40", map[string]any{"device_id": dev}), 422, "validation_failed")

	// Moving to another device drops the old device's interface; unbinding clears both.
	cur := admin.do("GET", "/ipam/addresses/"+id, nil)
	r = admin.do("PATCH", "/ipam/addresses/"+id, map[string]any{"row_version": cur.body["row_version"], "device_id": dev2, "interface_id": ifs2["idrac"]})
	expect(t, r, 200, "")
	if r.body["device_id"] != dev2 || r.body["interface_name"] != "idrac" {
		t.Fatalf("rebind: %s", r.raw)
	}
	r = admin.do("PATCH", "/ipam/addresses/"+id, map[string]any{"row_version": r.body["row_version"], "device_id": dev})
	expect(t, r, 200, "")
	if r.body["device_id"] != dev || r.body["interface_id"] != nil {
		t.Fatalf("device change must drop the other device's interface: %s", r.raw)
	}
	r = admin.do("PATCH", "/ipam/addresses/"+id, map[string]any{"row_version": r.body["row_version"], "device_id": nil})
	expect(t, r, 200, "")
	if r.body["device_id"] != nil || r.body["interface_id"] != nil || r.body["site_id"] != a.site {
		t.Fatalf("unbind: %s", r.raw)
	}
}

// Review of ADR-0014: a device-only address keeps its device's site when a new
// prefix takes it over, and interface_id alone still moves an address to
// another device's interface.
func TestIPAMDeviceAddressReparentAndRebind(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "RPB")
	serverType, _ := e.types(admin)
	devA, _ := admin.device(l, serverType, "srv-rpb-a")
	devB, _ := admin.device(l, serverType, "srv-rpb-b")
	ifsA, ifsB := ifaceIDs(t, admin, devA), ifaceIDs(t, admin, devB)
	admin.prefix(t, "192.0.2.0/24", nil)

	only := admin.addr("192.0.2.30", map[string]any{"device_id": devA})
	expect(t, only, 201, "")
	expect(t, admin.do("POST", "/ipam/prefixes", map[string]any{"network": "192.0.2.0/25"}), 201, "")
	if r := admin.do("GET", "/ipam/addresses/"+str(t, only, "id"), nil); r.body["site_id"] != l.site || r.body["device_id"] != devA || r.body["prefix"] != "192.0.2.0/25" {
		t.Fatalf("reparented device address: %s", r.raw)
	}

	bound := admin.addr("192.0.2.31", map[string]any{"interface_id": ifsA["idrac"]})
	expect(t, bound, 201, "")
	r := admin.do("PATCH", "/ipam/addresses/"+str(t, bound, "id"), map[string]any{"row_version": bound.body["row_version"], "interface_id": ifsB["idrac"]})
	expect(t, r, 200, "")
	if r.body["device_id"] != devB || r.body["interface_id"] != ifsB["idrac"] {
		t.Fatalf("rebind by interface: %s", r.raw)
	}
}

// Review of ADR-0014: the per-server open alert count reads an index, not all alert history.
func TestOpenAlertsByDeviceIndexed(t *testing.T) {
	e := setup(t)
	if n := e.count(`SELECT count(*) FROM pg_indexes WHERE tablename = 'alerts' AND indexdef LIKE '%(device_id)%' AND indexdef LIKE '%resolved%'`); n != 1 {
		t.Fatalf("partial index on alerts(device_id) for open alerts: %d", n)
	}
}
