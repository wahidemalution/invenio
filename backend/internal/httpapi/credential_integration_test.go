//go:build integration

package httpapi

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/netip"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"invenio/backend/internal/vault"
)

func credBody(site, label, host, pw string) map[string]any {
	b := enrolBody(host, "dcim-monitor", pw)
	b["site_id"] = site
	b["credential"].(map[string]any)["label"] = label
	return b
}

// ADR-0018, decision 4: create by label, choose it for a device, one device
// only, undo while unused, retired after use.
func TestCredentialLifecycle(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CRD1")
	const pw = "FAKE_PASSWORD_vaultprobe"
	r := admin.do("POST", "/bmc/credentials", credBody(l.site, "DL-RW121", "192.0.2.11", pw))
	expect(t, r, 201, "")
	id := str(t, r, "id")
	if r.body["status"] != "available" || r.body["device_id"] != nil || r.body["host"] != "192.0.2.11" || r.body["label"] != "DL-RW121" {
		t.Fatalf("created %s", r.raw)
	}
	expect(t, admin.do("POST", "/bmc/credentials", credBody(l.site, "dl-rw121", "192.0.2.12", pw)), 409, "label_taken")
	noLabel := credBody(l.site, "x", "192.0.2.12", pw)
	delete(noLabel["credential"].(map[string]any), "label")
	expect(t, admin.do("POST", "/bmc/credentials", noLabel), 422, "validation_failed")
	expect(t, admin.do("POST", "/bmc/credentials", credBody(l.site, "OUT", "198.51.100.1", pw)), 422, "out_of_scope")
	if n := e.vault.Count(`SELECT count(*) FROM credentials`); n != 1 {
		t.Fatalf("a refused credential reached the vault: %d", n)
	}

	// Choosing it while adding a device registers the BMC with its address.
	dev := admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": l.server, "name": "srv-1", "serial_number": "SYNTH-1", "bmc_credential_id": id})
	expect(t, dev, 201, "")
	ep := admin.do("GET", "/devices/"+str(t, dev, "id")+"/bmc", nil)
	expect(t, ep, 200, "")
	if ep.body["host"] != "192.0.2.11" || ep.body["last_job"].(map[string]any)["status"] != "queued" || ep.body["credential"].(map[string]any)["label"] != "DL-RW121" {
		t.Fatalf("endpoint %s", ep.raw)
	}
	got := admin.do("GET", "/bmc/credentials/"+id, nil)
	if got.body["status"] != "in_use" || got.body["device_name"] != "srv-1" || got.body["device_serial"] != "SYNTH-1" {
		t.Fatalf("in use %s", got.raw)
	}

	// Nobody else gets it, and a refused device is not created.
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": l.server, "name": "srv-2", "bmc_credential_id": id}), 409, "credential_in_use")
	if n := e.sqlCount(`SELECT count(*) FROM devices WHERE name = 'srv-2'`); n != 0 {
		t.Fatal("the device was created without its credential")
	}
	dev2, _ := admin.device(l.lab, l.server, "srv-2")
	expect(t, admin.do("POST", "/devices/"+dev2+"/bmc", map[string]any{"credential_id": id}), 409, "credential_in_use")
	expect(t, admin.do("POST", "/devices/"+dev2+"/bmc", map[string]any{"credential_id": id, "host": "192.0.2.50"}), 422, "validation_failed")
	expect(t, admin.do("POST", "/bmc/credentials/"+id+"/retire", map[string]any{"row_version": num(got, "row_version")}), 409, "credential_in_use")
	body := credBody(l.site, "x", "192.0.2.13", pw)
	delete(body, "site_id")
	body["row_version"] = num(got, "row_version")
	expect(t, admin.do("PUT", "/bmc/credentials/"+id+"/secret", body), 409, "credential_in_use")

	// Not used yet: removing the BMC makes it available again.
	expect(t, admin.do("DELETE", "/bmc/endpoints/"+str(t, ep, "id")+"?row_version=1", nil), 204, "")
	got = admin.do("GET", "/bmc/credentials/"+id, nil)
	if got.body["status"] != "available" || got.body["device_id"] != nil {
		t.Fatalf("undone %s", got.raw)
	}
	expect(t, admin.do("PUT", "/bmc/credentials/"+id+"/secret", body), 409, "stale_version")
	body["row_version"] = num(got, "row_version")
	r = admin.do("PUT", "/bmc/credentials/"+id+"/secret", body)
	expect(t, r, 200, "")
	if r.body["version"].(float64) != 2 || r.body["host"] != "192.0.2.13" {
		t.Fatalf("replaced %s", r.raw)
	}
	r = admin.do("PATCH", "/bmc/credentials/"+id, map[string]any{"row_version": num(r, "row_version"), "label": "DL-RW122"})
	expect(t, r, 200, "")

	// Used once, it never moves to another device and is erased.
	r = admin.do("POST", "/devices/"+dev2+"/bmc", map[string]any{"credential_id": id})
	expect(t, r, 201, "")
	rel, err := e.vault.Collector.Release(context.Background(), uuid.MustParse(id), 2, vault.PurposeTest)
	if err != nil || string(rel.Password) != pw {
		t.Fatalf("release: %v", err)
	}
	expect(t, admin.do("DELETE", "/bmc/endpoints/"+str(t, r, "id")+"?row_version=1", nil), 204, "")
	got = admin.do("GET", "/bmc/credentials/"+id, nil)
	if got.body["status"] != "retired" || got.body["device_name"] != "srv-2" {
		t.Fatalf("after use %s", got.raw)
	}
	if n := e.vault.Count(`SELECT count(*) FROM credentials WHERE ciphertext IS NOT NULL OR wrapped_dek IS NOT NULL`); n != 0 {
		t.Fatal("the vault kept the password of a retired credential")
	}
	dev3, _ := admin.device(l.lab, l.server, "srv-3")
	expect(t, admin.do("POST", "/devices/"+dev3+"/bmc", map[string]any{"credential_id": id}), 409, "credential_not_available")

	log := admin.do("GET", "/bmc/credentials/"+id+"/access", nil)
	expect(t, log, 200, "")
	if !strings.Contains(log.raw, `"released"`) || !strings.Contains(log.raw, `"collector"`) {
		t.Fatalf("access log %s", log.raw)
	}
	for _, s := range []string{r.raw, got.raw, log.raw, e.logs.String(), admin.do("GET", "/audit", nil).raw} {
		if strings.Contains(s, pw) {
			t.Fatal("the password leaked")
		}
	}
}

func TestTwoDevicesRaceForOneCredential(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CRD2")
	r := admin.do("POST", "/bmc/credentials", credBody(l.site, "RACE", "192.0.2.21", "FAKE_PASSWORD_1"))
	expect(t, r, 201, "")
	id := str(t, r, "id")
	var devs []string
	for _, n := range []string{"a", "b", "c", "d", "e", "f"} {
		d, _ := admin.device(l.lab, l.server, "race-"+n)
		devs = append(devs, d)
	}
	var wg sync.WaitGroup
	codes := make([]int, len(devs))
	for i, d := range devs {
		c := *admin
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = c.do("POST", "/devices/"+d+"/bmc", map[string]any{"credential_id": id}).status
		}()
	}
	wg.Wait()
	won := 0
	for _, c := range codes {
		if c == 201 {
			won++
		} else if c != 409 {
			t.Errorf("status %d", c)
		}
	}
	if won != 1 || e.sqlCount(`SELECT count(*) FROM bmc_endpoints`) != 1 {
		t.Fatalf("%d devices got the credential: %v", won, codes)
	}
}

func TestCredentialPermissions(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.bmcLab(admin, "CRDA"), e.lab(admin, "CRDB")
	r := admin.do("POST", "/bmc/credentials", credBody(a.site, "SITE-A", "192.0.2.31", "FAKE_PASSWORD_1"))
	expect(t, r, 201, "")
	id := str(t, r, "id")
	other := e.mkUser(admin, "sec.b", "security_admin", &b.site)
	inv := e.mkUser(admin, "inv.a", "inventory_admin", &a.site)
	for _, x := range [][2]string{{"GET", ""}, {"GET", "/access"}} {
		expect(t, other.do(x[0], "/bmc/credentials/"+id+x[1], nil), 404, "not_found")
		expect(t, inv.do(x[0], "/bmc/credentials/"+id+x[1], nil), 403, "forbidden")
	}
	expect(t, inv.do("GET", "/bmc/credentials", nil), 403, "forbidden")
	expect(t, inv.do("GET", "/bmc/vault", nil), 403, "forbidden")
	expect(t, inv.do("POST", "/bmc/credentials", credBody(a.site, "X", "192.0.2.32", "FAKE_PASSWORD_1")), 403, "forbidden")
	expect(t, inv.do("POST", "/devices", map[string]any{"site_id": a.site, "type_id": a.server, "name": "srv-x", "bmc_credential_id": id}), 403, "forbidden")
	if n := len(items(t, other.do("GET", "/bmc/credentials", nil))); n != 0 {
		t.Fatalf("the other site lists %d credentials", n)
	}
	// A credential belongs to one site.
	devB, _ := admin.device(b, a.server, "srv-b")
	expect(t, admin.do("POST", "/devices/"+devB+"/bmc", map[string]any{"credential_id": id}), 409, "credential_not_available")
}

func TestCredentialListPagesAndFilters(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CRD5")
	for i, n := range []string{"b-1", "A-1", "c_1"} {
		expect(t, admin.do("POST", "/bmc/credentials", credBody(l.site, n, "192.0.2."+string(rune('1'+i)), "FAKE_PASSWORD_1")), 201, "")
	}
	r := admin.do("GET", "/bmc/credentials?limit=2", nil)
	expect(t, r, 200, "")
	rows := items(t, r)
	if len(rows) != 2 || rows[0]["label"] != "A-1" || rows[1]["label"] != "b-1" || r.body["counts"].(map[string]any)["available"].(float64) != 3 {
		t.Fatalf("page 1 %s", r.raw)
	}
	rows = items(t, admin.do("GET", "/bmc/credentials?limit=2&cursor="+str(t, r, "next_cursor"), nil))
	if len(rows) != 1 || rows[0]["label"] != "c_1" {
		t.Fatalf("page 2 %v", rows)
	}
	if rows = items(t, admin.do("GET", "/bmc/credentials?q=_1&status=available", nil)); len(rows) != 1 {
		t.Fatalf("search takes _ literally: %v", rows)
	}
	// Numbered pages: the total follows every filter, the counts do not.
	r = admin.do("GET", "/bmc/credentials?limit=2&page=2", nil)
	if rows = items(t, r); len(rows) != 1 || rows[0]["label"] != "c_1" || r.body["total"].(float64) != 3 || r.body["next_cursor"] != nil {
		t.Fatalf("numbered page 2 %s", r.raw)
	}
	r = admin.do("GET", "/bmc/credentials?limit=2&page=1&q=-1", nil)
	if rows = items(t, r); len(rows) != 2 || r.body["total"].(float64) != 2 {
		t.Fatalf("total of a search %s", r.raw)
	}
	if r = admin.do("GET", "/bmc/credentials?limit=2&page=9", nil); r.status != 200 || len(items(t, r)) != 0 || r.body["total"].(float64) != 3 {
		t.Fatalf("page after the last %s", r.raw)
	}
	for _, bad := range []string{"0", "-1", "x", "100001"} {
		expect(t, admin.do("GET", "/bmc/credentials?page="+bad, nil), 422, "validation_failed")
	}
	expect(t, admin.do("GET", "/bmc/credentials?status=lost", nil), 422, "validation_failed")
}

// Decision 3: the site follows the address, never beyond the caller's sites.
func TestCredentialSiteFollowsItsAddress(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.bmcLab(admin, "NETA"), e.lab(admin, "NETB")
	// Both sites approve the same network.
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "192.0.2.0/24"}), 201, "")
	store := func(c *client, label, host string) resp {
		body := credBody("", label, host, "FAKE_PASSWORD_1")
		delete(body, "site_id")
		return c.do("POST", "/bmc/credentials", body)
	}
	expect(t, store(admin, "BOTH", "192.0.2.61"), 409, "address_in_two_sites")
	expect(t, store(admin, "NONE", "198.51.100.9"), 422, "no_approved_network")
	expect(t, store(admin, "LOOP", "127.0.0.1"), 422, "forbidden_address")
	expect(t, admin.do("POST", "/bmc/management-cidrs", map[string]any{"site_id": b.site, "cidr": "192.0.2.64/26"}), 201, "")
	r := store(admin, "NARROW", "192.0.2.70")
	expect(t, r, 201, "")
	if str(t, r, "site_id") != b.site {
		t.Fatalf("the narrowest network decides: %s", r.raw)
	}
	// Someone who manages site A only never lands in B, nor learns of it.
	onlyA := e.mkUser(admin, "sec.neta", "security_admin", &a.site)
	r = store(onlyA, "MINE", "192.0.2.71")
	expect(t, r, 201, "")
	if str(t, r, "site_id") != a.site {
		t.Fatalf("site outside the caller's scope: %s", r.raw)
	}
	inv := e.mkUser(admin, "inv.neta", "inventory_admin", &a.site)
	expect(t, store(inv, "NO", "192.0.2.72"), 403, "forbidden")
}

// Decision 7: nothing is stored anywhere while the vault is down.
func TestVaultDownChangesNothing(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CRD6")
	dev, _ := admin.device(l.lab, l.server, "srv-down")
	r := admin.do("GET", "/bmc/vault", nil)
	expect(t, r, 200, "")
	if r.body["available"] != true {
		t.Fatalf("vault %s", r.raw)
	}
	e.vault.SetDown(true)
	expect(t, admin.enrol(t, dev, "192.0.2.41", "u", "FAKE_PASSWORD_1"), 503, "vault_unavailable")
	expect(t, admin.do("POST", "/bmc/credentials", credBody(l.site, "DOWN", "192.0.2.42", "FAKE_PASSWORD_1")), 503, "vault_unavailable")
	if n := e.sqlCount(`SELECT (SELECT count(*) FROM bmc_credentials) + (SELECT count(*) FROM bmc_endpoints) + (SELECT count(*) FROM bmc_jobs)`); n != 0 {
		t.Fatalf("%d rows were kept", n)
	}
	if r := admin.do("GET", "/bmc/vault", nil); r.body["available"] != false {
		t.Fatalf("vault %s", r.raw)
	}
	e.vault.SetDown(false)
	expect(t, admin.enrol(t, dev, "192.0.2.41", "u", "FAKE_PASSWORD_1"), 201, "")
}

// The comparison reports what differs in two checks in a row, whichever side
// was changed.
func TestVaultWatcherFindsDifferences(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.bmcLab(admin, "CRD7")
	dev, _ := admin.device(l.lab, l.server, "srv-w")
	expect(t, admin.enrol(t, dev, "192.0.2.51", "u", "FAKE_PASSWORD_1"), 201, "")
	ctx := context.Background()
	w := &VaultWatcher{Pool: e.api, Vault: e.vault.Client, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	check := func(name string, want int) {
		t.Helper()
		for range 2 {
			if err := w.Check(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if n := e.sqlCount(`SELECT differences FROM vault_status`); n != want {
			t.Errorf("%s: %d differences, want %d", name, n, want)
		}
	}
	main := func(sql string) {
		t.Helper()
		if _, err := e.admin.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	check("same", 0)
	main(`UPDATE bmc_endpoints SET host = '192.0.2.66'`)
	if err := w.Check(ctx); err != nil || e.sqlCount(`SELECT differences FROM vault_status`) != 0 {
		t.Errorf("one check alone must not count (%v)", err)
	}
	check("endpoint moved", 1)
	main(`UPDATE bmc_credentials SET host = '192.0.2.66'`)
	check("both moved, the vault did not", 1)
	main(`UPDATE bmc_endpoints SET host = '192.0.2.51'`)
	main(`UPDATE bmc_credentials SET host = '192.0.2.51'`)
	check("repaired", 0)
	main(`UPDATE bmc_credentials SET current_version = 2`)
	check("version", 1)
	main(`UPDATE bmc_credentials SET current_version = 1`)
	id := uuid.New()
	e.vault.Put(id, uuid.MustParse(l.site), uuid.New(), vault.Target{Host: mustAddr("192.0.2.77"), Port: 443, TLSMode: "pin", PinSHA256: ptrTo(testPin)}, "u", "FAKE_PASSWORD_1")
	check("unknown here", 1)
	if err := e.vault.ForceRetire(ctx, id); err != nil {
		t.Fatal(err)
	}
	check("retired by the operator", 0)
	e.vault.SetDown(true)
	if err := w.Check(ctx); !errors.Is(err, vault.ErrUnavailable) {
		t.Fatalf("down: %v", err)
	}
	if n := e.sqlCount(`SELECT count(*) FROM vault_status WHERE checked_at > last_ok_at`); n != 1 {
		t.Fatal("the outage was not recorded")
	}
}

func ptrTo[T any](v T) *T { return &v }

func mustAddr(s string) netip.Addr { return netip.MustParseAddr(s) }
