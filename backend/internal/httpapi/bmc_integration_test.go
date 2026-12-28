//go:build integration

package httpapi

import (
	"context"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
)

// A 32-byte pin of a synthetic certificate; any non-zero value is valid input.
var testPin = strings.Repeat("ab", 32)

type bmcLab struct {
	lab
	server string
}

func (e *env) bmcLab(admin *client, code string) bmcLab {
	l := e.lab(admin, code)
	srv, _ := e.types(admin)
	expect(e.t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "192.0.2.0/24", "description": "Lab BMC network"}), 201, "")
	return bmcLab{lab: l, server: srv}
}

func enrolBody(host, user, pw string) map[string]any {
	return map[string]any{"host": host, "tls": map[string]any{"mode": "pin", "pin_sha256": testPin},
		"credential": map[string]any{"username": user, "password": pw}}
}

func (c *client) enrol(t *testing.T, deviceID, host, user, pw string) resp {
	t.Helper()
	return c.do("POST", "/devices/"+deviceID+"/bmc", enrolBody(host, user, pw))
}

// T14 (API half): three BMCs, three distinct credentials, one envelope each.
func TestEnrolThreeBMCsDistinctCredentials(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC1")
	var eps []string
	for i := 1; i <= 3; i++ {
		dev, _ := admin.device(l.lab, l.server, fmt.Sprintf("srv-%02d", i))
		r := admin.enrol(t, dev, fmt.Sprintf("192.0.2.%d", 10+i), fmt.Sprintf("dcim-monitor-%d", i), fmt.Sprintf("FAKE_PASSWORD_%d", i))
		expect(t, r, 201, "")
		if r.body["status"] != "pending" || r.body["monitoring_enabled"] != false {
			t.Fatalf("new endpoint %s", r.raw)
		}
		cred := r.body["credential"].(map[string]any)
		job := r.body["last_job"].(map[string]any)
		if cred["username"] != fmt.Sprintf("dcim-monitor-%d", i) || cred["version"].(float64) != 1 || job["status"] != "queued" {
			t.Fatalf("credential/job %s", r.raw)
		}
		if _, ok := cred["password"]; ok {
			t.Fatal("password field returned")
		}
		eps = append(eps, str(t, r, "id"))
	}
	if n := e.sqlCount(`SELECT count(DISTINCT credential_id) FROM bmc_endpoints`); n != 3 {
		t.Fatalf("distinct credentials %d", n)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'in_use'`); n != 3 || e.sqlCount(`SELECT count(*) FROM secret_envelopes WHERE purpose <> 'mfa_totp'`) != 0 {
		t.Fatalf("%d credentials in the vault, or a password in the main database", n)
	}
	if n := e.sqlCount(`SELECT count(*) FROM bmc_jobs WHERE status = 'queued'`); n != 3 {
		t.Fatalf("queued jobs %d", n)
	}
	// Same host twice and a second endpoint for a device are conflicts.
	dev4, _ := admin.device(l.lab, l.server, "srv-04")
	expect(t, admin.enrol(t, dev4, "192.0.2.11", "u", "FAKE_PASSWORD_9"), 409, "host_port_in_use")
	r := admin.do("GET", "/bmc/endpoints/"+eps[0], nil)
	expect(t, r, 200, "")
	expect(t, admin.enrol(t, str(t, r, "device_id"), "192.0.2.50", "u", "FAKE_PASSWORD_9"), 409, "endpoint_exists")
	page := admin.do("GET", "/bmc/endpoints", nil)
	expect(t, page, 200, "")
	if len(items(t, page)) != 3 {
		t.Fatalf("list %s", page.raw)
	}
}

func TestEndpointListPagesAndFilters(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMCP")
	for i, n := range []string{"srv-b", "SRV-a", "srv_c"} {
		dev, _ := admin.device(l.lab, l.server, n)
		expect(t, admin.enrol(t, dev, fmt.Sprintf("192.0.2.%d", 11+i), "u", "FAKE_PASSWORD_1"), 201, "")
	}
	e.exec(`UPDATE bmc_endpoints SET connectivity = 'reachable' WHERE host = '192.0.2.11'`)
	e.exec(`UPDATE bmc_endpoints SET connectivity = 'unreachable' WHERE host = '192.0.2.12'`)
	list := func(query string, total, registered int, names ...string) {
		t.Helper()
		r := admin.do("GET", "/bmc/endpoints?"+query, nil)
		expect(t, r, 200, "")
		var got []string
		for _, it := range items(t, r) {
			got = append(got, it["device_name"].(string))
		}
		if strings.Join(got, ",") != strings.Join(names, ",") || int(num(r, "total")) != total || int(num(r, "registered")) != registered {
			t.Fatalf("%s: got %v, body %s", query, got, r.raw)
		}
	}
	list("limit=2&page=1", 3, 3, "SRV-a", "srv-b")
	list("limit=2&page=2", 3, 3, "srv_c")
	list("limit=2&page=9", 3, 3)
	list("q=srv_", 1, 3, "srv_c")
	list("q=192.0.2.12:443", 1, 3, "SRV-a")
	list("connectivity=reachable", 1, 3, "srv-b")
	list("connectivity=not_checked", 1, 3, "srv_c")
	list("connectivity=reachable&q=srv-a", 0, 3)
	list("limit=1&page=1&q=srv-", 2, 3, "SRV-a")
	list("site_id="+l.site, 3, 3, "SRV-a", "srv-b", "srv_c")
	expect(t, admin.do("GET", "/bmc/endpoints?page=0", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/bmc/endpoints?connectivity=lost", nil), 422, "validation_failed")

	// Another site's viewer learns nothing, not even the counts.
	other := e.lab(admin, "BMCQ")
	viewer := e.mkUser(admin, "viewer.other", "viewer", &other.site)
	r := viewer.do("GET", "/bmc/endpoints?q=srv", nil)
	expect(t, r, 200, "")
	if len(items(t, r)) != 0 || num(r, "total") != 0 || num(r, "registered") != 0 {
		t.Fatalf("other site sees %s", r.raw)
	}
}

// T16: after enrolment no plaintext password appears in any table, response or log.
func TestNoPlaintextAfterEnrol(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC2")
	dev, _ := admin.device(l.lab, l.server, "srv-plain")
	const pw = "FAKE_PASSWORD_plaintext_probe"
	r := admin.enrol(t, dev, "192.0.2.21", "dcim-monitor", pw)
	expect(t, r, 201, "")
	ep := str(t, r, "id")
	r2 := admin.do("PUT", "/bmc/endpoints/"+ep+"/credential", map[string]any{"row_version": num(r, "row_version"), "username": "dcim-monitor", "password": pw + "_v2"})
	expect(t, r2, 200, "")
	responses := r.raw + r2.raw + admin.do("GET", "/devices/"+dev+"/bmc", nil).raw + admin.do("GET", "/audit", nil).raw

	ctx := context.Background()
	rows, err := e.admin.Query(ctx, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		tables = append(tables, n)
	}
	rows.Close()
	probes := []string{pw, hex.EncodeToString([]byte(pw))}
	for _, tb := range tables {
		var dump string
		if err := e.admin.QueryRow(ctx, fmt.Sprintf(`SELECT coalesce(string_agg(t::text, E'\n'), '') FROM %q t`, tb)).Scan(&dump); err != nil {
			t.Fatalf("%s: %v", tb, err)
		}
		for _, p := range probes {
			if strings.Contains(dump, p) {
				t.Errorf("plaintext found in table %s", tb)
			}
		}
	}
	for _, p := range probes {
		if strings.Contains(responses, p) {
			t.Error("plaintext found in an API response")
		}
		if strings.Contains(e.logs.String(), p) {
			t.Error("plaintext found in logs")
		}
	}
}

func TestBMCScopeAndInputValidation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "BMC3")
	srv, _ := e.types(admin)
	dev, _ := admin.device(l, srv, "srv-scope")
	// No approved CIDR yet.
	expect(t, admin.enrol(t, dev, "192.0.2.31", "u", "FAKE_PASSWORD_1"), 422, "out_of_scope")
	for _, bad := range []map[string]any{
		{"site_id": l.site, "cidr": "0.0.0.0/0"},
		{"site_id": l.site, "cidr": "10.0.0.0/7"},
		{"site_id": l.site, "cidr": "2001::/16"},
	} {
		expect(t, admin.do("POST", "/bmc/management-cidrs", bad), 422, "cidr_too_broad")
	}
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "192.0.2.5/24"}), 422, "validation_failed")
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "127.0.0.0/8"}), 422, "forbidden_address")
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "169.254.0.0/16"}), 422, "forbidden_address")
	r := admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "192.0.2.0/24"})
	expect(t, r, 201, "")
	cidr := str(t, r, "id")
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": l.site, "cidr": "192.0.2.0/24"}), 409, "cidr_exists")

	// Wrong port, outside the CIDR, bad host forms.
	body := enrolBody("192.0.2.31", "u", "FAKE_PASSWORD_1")
	body["port"] = 8443
	expect(t, admin.do("POST", "/devices/"+dev+"/bmc", body), 422, "out_of_scope")
	expect(t, admin.enrol(t, dev, "198.51.100.7", "u", "FAKE_PASSWORD_1"), 422, "out_of_scope")
	for _, h := range []string{"::ffff:192.0.2.31", "192.0.2.31/32", "bmc.example", "fe80::1%eth0", ""} {
		expect(t, admin.enrol(t, dev, h, "u", "FAKE_PASSWORD_1"), 422, "validation_failed")
	}
	// TLS input.
	for _, tls := range []map[string]any{
		{"mode": "pin", "pin_sha256": "abc"},
		{"mode": "pin", "pin_sha256": strings.Repeat("0", 64)},
		{"mode": "ca", "ca_pem": "not a certificate"},
		{"mode": "ca"},
		{"mode": "pin", "pin_sha256": testPin, "server_name": "bmc.example"},
		{"mode": "tofu"},
	} {
		b := enrolBody("192.0.2.31", "u", "FAKE_PASSWORD_1")
		b["tls"] = tls
		expect(t, admin.do("POST", "/devices/"+dev+"/bmc", b), 422, "invalid_tls")
	}
	// Pins in colon form are accepted.
	b := enrolBody("192.0.2.31", "u", "FAKE_PASSWORD_1")
	colon := strings.ToUpper(strings.Join(strings.SplitAfterN(strings.Repeat("ab:", 32), ":", 33), ""))
	b["tls"] = map[string]any{"mode": "pin", "pin_sha256": strings.TrimSuffix(colon, ":")}
	r = admin.do("POST", "/devices/"+dev+"/bmc", b)
	expect(t, r, 201, "")
	if r.body["tls"].(map[string]any)["pin_sha256"] != testPin {
		t.Fatalf("pin not normalised: %s", r.raw)
	}
	// Credentials are required.
	dev2, _ := admin.device(l, srv, "srv-scope-2")
	expect(t, admin.enrol(t, dev2, "192.0.2.32", "u", ""), 422, "credential_required")
	expect(t, admin.enrol(t, dev2, "192.0.2.32", "", "FAKE_PASSWORD_1"), 422, "credential_required")
	// Removing the CIDR leaves the endpoint but new enrolments are refused.
	expect(t, admin.do("DELETE", "/bmc/management-cidrs/"+cidr, nil), 204, "")
	expect(t, admin.enrol(t, dev2, "192.0.2.32", "u", "FAKE_PASSWORD_2"), 422, "out_of_scope")
}

func TestSiteIsolationBMC(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.bmcLab(admin, "SITEA")
	b := e.lab(admin, "SITEB")
	devA, _ := admin.device(a.lab, a.server, "srv-a")
	r := admin.enrol(t, devA, "192.0.2.41", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep, job := str(t, r, "id"), r.body["last_job"].(map[string]any)["id"].(string)

	other := e.mkUser(admin, "sec.b", "security_admin", &b.site)
	expect(t, other.do("GET", "/bmc/endpoints/"+ep, nil), 404, "not_found")
	expect(t, other.do("GET", "/devices/"+devA+"/bmc", nil), 404, "not_found")
	expect(t, other.do("GET", "/bmc/jobs/"+job, nil), 404, "not_found")
	expect(t, other.do("POST", "/bmc/endpoints/"+ep+"/test", nil), 404, "not_found")
	expect(t, other.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": 1, "enabled": false}), 404, "not_found")
	expect(t, other.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": a.site, "cidr": "198.51.100.0/24"}), 404, "not_found")
	if got := items(t, other.do("GET", "/bmc/endpoints", nil)); len(got) != 0 {
		t.Fatalf("other site lists %d endpoints", len(got))
	}
	r = other.do("GET", "/bmc/management-cidrs", nil)
	expect(t, r, 200, "")
	if len(items(t, r)) != 0 {
		t.Fatalf("other site sees CIDRs: %s", r.raw)
	}

	// Inventory rights alone can read but not enrol or test (credentials.manage).
	inv := e.mkUser(admin, "inv.a", "inventory_admin", &a.site)
	expect(t, inv.do("GET", "/bmc/endpoints/"+ep, nil), 200, "")
	expect(t, inv.do("POST", "/bmc/endpoints/"+ep+"/test", nil), 403, "forbidden")
	devA2, _ := inv.device(a.lab, a.server, "srv-a2")
	expect(t, inv.enrol(t, devA2, "192.0.2.42", "u", "FAKE_PASSWORD_2"), 403, "forbidden")
	expect(t, inv.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": a.site, "cidr": "198.51.100.0/24"}), 403, "forbidden")
}

// markReady simulates a finished collector test that confirmed identity.
func (e *env) markReady(ep string) {
	e.t.Helper()
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_jobs SET status = 'succeeded', finished_at = now() WHERE endpoint_id = $1 AND status IN ('queued', 'running')`, ep); err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_endpoints SET status = 'ready', connectivity = 'reachable', system_uri = '/redfish/v1/Systems/1' WHERE id = $1`, ep); err != nil {
		e.t.Fatal(err)
	}
}

func TestEditResetsEndpointAndMonitoringRules(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC5")
	dev, _ := admin.device(l.lab, l.server, "srv-edit")
	r := admin.enrol(t, dev, "192.0.2.51", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep, firstJob := str(t, r, "id"), r.body["last_job"].(map[string]any)["id"].(string)

	expect(t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(r, "row_version"), "enabled": true}), 409, "not_ready")
	e.markReady(ep)
	r = admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(r, "row_version"), "enabled": true})
	expect(t, r, 200, "")
	if r.body["monitoring_enabled"] != true {
		t.Fatalf("monitoring %s", r.raw)
	}
	expect(t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": 1, "enabled": false}), 409, "stale_version")

	// Changing the address resets everything and queues a new test.
	// The stored password never follows to another address, port or TLS trust:
	// whoever changes them must know it (security review M8, ADR-0018).
	for _, change := range []map[string]any{{"host": "192.0.2.52"}, {"port": 8443}, {"tls": map[string]any{"mode": "pin", "pin_sha256": strings.Repeat("cd", 32)}}} {
		change["row_version"] = num(r, "row_version")
		expect(t, admin.do("PATCH", "/bmc/endpoints/"+ep, change), 422, "credential_required")
	}
	r = admin.do("PATCH", "/bmc/endpoints/"+ep, map[string]any{"row_version": num(r, "row_version"), "host": "192.0.2.52",
		"credential": map[string]any{"username": "u2", "password": "FAKE_PASSWORD_2"}})
	expect(t, r, 200, "")
	if n := e.sqlCount(`SELECT count(*) FROM bmc_credentials c JOIN bmc_endpoints b ON b.credential_id = c.secret_id WHERE b.id = $1 AND c.username = 'u2' AND c.current_version = 2`, ep); n != 1 {
		t.Fatal("the credential was not replaced with the address")
	}
	if r.body["status"] != "pending" || r.body["monitoring_enabled"] != false || r.body["host"] != "192.0.2.52" {
		t.Fatalf("after edit %s", r.raw)
	}
	newJob := r.body["last_job"].(map[string]any)
	if newJob["id"] == firstJob || newJob["status"] != "queued" {
		t.Fatalf("job after edit %v", newJob)
	}
	// A test running during the edit is cancelled so its result is discarded.
	e.markReady(ep)
	if _, err := e.admin.Exec(context.Background(), `INSERT INTO bmc_jobs (endpoint_id, site_id, kind, status, lease_owner, lease_expires_at, endpoint_row_version, credential_version)
		SELECT id, site_id, 'test', 'running', 'collector-x', now() + interval '1 minute', row_version, 1 FROM bmc_endpoints WHERE id = $1`, ep); err != nil {
		t.Fatal(err)
	}
	cur := admin.do("GET", "/bmc/endpoints/"+ep, nil)
	r = admin.do("PATCH", "/bmc/endpoints/"+ep, map[string]any{"row_version": num(cur, "row_version"), "tls": map[string]any{"mode": "pin", "pin_sha256": strings.Repeat("cd", 32)},
		"credential": map[string]any{"username": "u2", "password": "FAKE_PASSWORD_2"}})
	expect(t, r, 200, "")
	if n := e.sqlCount(`SELECT count(*) FROM bmc_jobs WHERE endpoint_id = $1 AND lease_owner = 'collector-x' AND status = 'canceled'`, ep); n != 1 {
		t.Fatalf("running job not cancelled: %d", n)
	}
	if n := e.sqlCount(`SELECT count(*) FROM bmc_jobs WHERE endpoint_id = $1 AND status = 'queued'`, ep); n != 1 {
		t.Fatalf("queued jobs after edit: %d", n)
	}
	expect(t, admin.do("PATCH", "/bmc/endpoints/"+ep, map[string]any{"row_version": num(r, "row_version"), "host": "198.51.100.1",
		"credential": map[string]any{"username": "u", "password": "FAKE_PASSWORD_1"}}), 422, "out_of_scope")
}

func TestTestJobCoalescedAndCredentialReplace(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC6")
	dev, _ := admin.device(l.lab, l.server, "srv-job")
	r := admin.enrol(t, dev, "192.0.2.61", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep, first := str(t, r, "id"), r.body["last_job"].(map[string]any)["id"].(string)
	j := admin.do("POST", "/bmc/endpoints/"+ep+"/test", nil)
	expect(t, j, 200, "")
	if str(t, j, "id") != first {
		t.Fatalf("not coalesced: %s", j.raw)
	}
	g := admin.do("GET", "/bmc/jobs/"+first, nil)
	expect(t, g, 200, "")
	if g.body["status"] != "queued" || g.body["result"] != nil {
		t.Fatalf("job %s", g.raw)
	}
	e.markReady(ep)
	j = admin.do("POST", "/bmc/endpoints/"+ep+"/test", nil)
	expect(t, j, 202, "")
	if str(t, j, "id") == first {
		t.Fatal("new test reused a finished job")
	}

	cur := admin.do("GET", "/bmc/endpoints/"+ep, nil)
	r = admin.do("PUT", "/bmc/endpoints/"+ep+"/credential", map[string]any{"row_version": num(cur, "row_version"), "username": "dcim-monitor", "password": "FAKE_PASSWORD_2"})
	expect(t, r, 200, "")
	cred := r.body["credential"].(map[string]any)
	if cred["version"].(float64) != 2 || cred["username"] != "dcim-monitor" || r.body["status"] != "pending" {
		t.Fatalf("after replace %s", r.raw)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'in_use' AND version = 2 AND username = 'dcim-monitor'`); n != 1 {
		t.Fatalf("the vault does not have the new version")
	}
	if n := e.sqlCount(`SELECT count(*) FROM bmc_jobs WHERE endpoint_id = $1 AND status = 'queued' AND credential_version = 2`, ep); n != 1 {
		t.Fatalf("no job for the new credential")
	}
}

func TestReviewFlowAndStaleReview(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC7")
	dev, _ := admin.device(l.lab, l.server, "srv-review")
	r := admin.enrol(t, dev, "192.0.2.71", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep, job := str(t, r, "id"), r.body["last_job"].(map[string]any)["id"].(string)
	expect(t, admin.do("POST", "/bmc/endpoints/"+ep+"/review", map[string]any{"job_id": job, "system_uri": "/redfish/v1/Systems/sys-a", "serial_action": "adopt_discovered"}), 409, "review_stale")

	result := `{"connectivity":"reachable","elapsed_ms":40,"discovery":{"adapter":"generic","adapter_revision":1,"redfish_version":"1.6.0","vendor":null,"firmware":null,
		"systems":[{"uri":"/redfish/v1/Systems/sys-a","manufacturer":null,"model":null,"serial":"SYNTH-000A","service_tag":null,"uuid":null,"power_state":"On"},
		{"uri":"/redfish/v1/Systems/sys-b","manufacturer":null,"model":null,"serial":"SYNTH-000B","service_tag":null,"uuid":null,"power_state":"On"}],
		"capabilities":{"host":"supported"},"partial":[]},
		"identity_check":{"inventory_serial":null,"discovered_serial":"SYNTH-000A","discovered_service_tag":null,"match":"multiple_systems"}}`
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_jobs SET status = 'succeeded', result = $2, finished_at = now() WHERE id = $1`, job, result); err != nil {
		t.Fatal(err)
	}
	if _, err := e.admin.Exec(context.Background(), `UPDATE bmc_endpoints SET status = 'needs_review', connectivity = 'reachable' WHERE id = $1`, ep); err != nil {
		t.Fatal(err)
	}
	expect(t, admin.do("PUT", "/bmc/endpoints/"+ep+"/monitoring", map[string]any{"row_version": num(r, "row_version"), "enabled": true}), 409, "not_ready")
	expect(t, admin.do("POST", "/bmc/endpoints/"+ep+"/review", map[string]any{"job_id": job, "system_uri": "/redfish/v1/Systems/other", "serial_action": "adopt_discovered"}), 422, "invalid_system")
	expect(t, admin.do("POST", "/bmc/endpoints/"+ep+"/review", map[string]any{"job_id": job, "system_uri": "/redfish/v1/Systems/sys-b", "serial_action": "confirm_inventory"}), 422, "inventory_serial_missing")
	r = admin.do("POST", "/bmc/endpoints/"+ep+"/review", map[string]any{"job_id": job, "system_uri": "/redfish/v1/Systems/sys-b", "serial_action": "adopt_discovered"})
	expect(t, r, 200, "")
	if r.body["status"] != "ready" || r.body["system_uri"] != "/redfish/v1/Systems/sys-b" {
		t.Fatalf("after review %s", r.raw)
	}
	d := admin.do("GET", "/devices/"+dev, nil)
	if d.body["serial_number"] != "SYNTH-000B" || d.body["serial_verified"] != true {
		t.Fatalf("device serial not adopted: %s", d.raw)
	}
	// A later test makes the old review stale.
	j := admin.do("POST", "/bmc/endpoints/"+ep+"/test", nil)
	expect(t, j, 202, "")
	expect(t, admin.do("POST", "/bmc/endpoints/"+ep+"/review", map[string]any{"job_id": job, "system_uri": "/redfish/v1/Systems/sys-b", "serial_action": "confirm_inventory"}), 409, "review_stale")
}

func TestArchiveEndpointAndDevice(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC8")
	dev, ver := admin.device(l.lab, l.server, "srv-archive")
	r := admin.enrol(t, dev, "192.0.2.81", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep := str(t, r, "id")
	expect(t, admin.do("POST", "/devices/"+dev+"/archive", map[string]any{"row_version": ver, "reason": "retired"}), 409, "device_has_bmc")
	expect(t, admin.do("DELETE", fmt.Sprintf("/bmc/endpoints/%s?row_version=%d", ep, 99), nil), 409, "stale_version")
	expect(t, admin.do("DELETE", fmt.Sprintf("/bmc/endpoints/%s?row_version=%d", ep, num(r, "row_version")), nil), 204, "")
	// Its password was never released, so it can be chosen again (ADR-0018).
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE status = 'available' AND device_id IS NULL`); n != 1 {
		t.Fatal("the unused credential is not available")
	}
	if n := e.sqlCount(`SELECT count(*) FROM bmc_jobs WHERE endpoint_id = $1 AND status IN ('queued', 'running')`, ep); n != 0 {
		t.Fatal("jobs still active")
	}
	expect(t, admin.do("GET", "/devices/"+dev+"/bmc", nil), 404, "bmc_not_configured")
	// The address is free again.
	dev2, _ := admin.device(l.lab, l.server, "srv-archive-2")
	expect(t, admin.enrol(t, dev2, "192.0.2.81", "u", "FAKE_PASSWORD_2"), 201, "")
}

func TestBMCMutationsAreAudited(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "BMC9")
	dev, _ := admin.device(l.lab, l.server, "srv-audit")
	r := admin.enrol(t, dev, "192.0.2.91", "u", "FAKE_PASSWORD_1")
	expect(t, r, 201, "")
	ep := str(t, r, "id")
	expect(t, admin.do("POST", "/bmc/endpoints/"+ep+"/test", nil), 200, "")
	for _, action := range []string{"bmc.cidr.created", "bmc.endpoint.created"} {
		if n := e.sqlCount(`SELECT count(*) FROM audit_events WHERE action = $1`, action); n != 1 {
			t.Errorf("audit %s: %d", action, n)
		}
	}
}
