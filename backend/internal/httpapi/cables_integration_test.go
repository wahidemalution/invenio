//go:build integration

package httpapi

import (
	"context"
	"fmt"
	"sync"
	"testing"
)

func contextBackground() context.Context { return context.Background() }

func ifaceIDs(t *testing.T, c *client, device string) map[string]string {
	t.Helper()
	r := c.do("GET", "/devices/"+device+"/interfaces", nil)
	expect(t, r, 200, "")
	out := map[string]string{}
	for _, it := range items(t, r) {
		out[it["name"].(string)] = it["id"].(string)
	}
	return out
}

func TestInterfacesFromTemplatesAndCRUD(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "IF1")
	serverType, _ := e.types(admin) // templates: idrac (bmc), eth0 (rj45)
	dev, _ := admin.device(l, serverType, "srv-if")

	ifs := ifaceIDs(t, admin, dev)
	if len(ifs) != 2 || ifs["idrac"] == "" || ifs["eth0"] == "" {
		t.Fatalf("templates must be copied on create: %v", ifs)
	}
	r := admin.do("POST", "/devices/"+dev+"/interfaces/apply-template", nil)
	expect(t, r, 200, "")
	if num(r, "created") != 0 {
		t.Fatalf("applying again must add nothing: %s", r.raw)
	}
	for i := 1; i <= 12; i++ {
		expect(t, admin.do("POST", "/devices/"+dev+"/interfaces", map[string]any{"name": fmt.Sprintf("eth%d", i), "kind": "rj45"}), 201, "")
	}
	expect(t, admin.do("POST", "/devices/"+dev+"/interfaces", map[string]any{"name": "ETH1", "kind": "rj45"}), 409, "interface_name_taken")
	expect(t, admin.do("POST", "/devices/"+dev+"/interfaces", map[string]any{"name": "x", "kind": "usb"}), 422, "validation_failed")
	expect(t, admin.do("POST", "/devices/"+dev+"/interfaces", map[string]any{"name": "x", "kind": "rj45", "mac_address": "zz"}), 422, "validation_failed")

	list := items(t, admin.do("GET", "/devices/"+dev+"/interfaces", nil))
	var order []string
	for _, it := range list {
		order = append(order, it["name"].(string))
	}
	if order[0] != "eth0" || order[2] != "eth2" || order[len(order)-2] != "eth12" || order[len(order)-1] != "idrac" {
		t.Fatalf("interfaces must sort naturally (eth2 before eth10): %v", order)
	}

	id := ifs["eth0"]
	r = admin.do("PATCH", "/interfaces/"+id, map[string]any{"row_version": 1, "mac_address": "3C-EC-EF-00-11-22", "speed_mbps": 25000, "description": "uplink"})
	expect(t, r, 200, "")
	if r.body["mac_address"] != "3c:ec:ef:00:11:22" || num(r, "speed_mbps") != 25000 {
		t.Fatalf("patch %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/interfaces/"+id, map[string]any{"row_version": 1, "enabled": false}), 409, "stale_version")
	r = admin.do("PATCH", "/interfaces/"+id, map[string]any{"row_version": 2, "mac_address": nil, "enabled": false})
	if r.body["mac_address"] != nil || r.body["enabled"] != false {
		t.Fatalf("null clears: %s", r.raw)
	}
	expect(t, admin.do("DELETE", "/interfaces/"+id, nil), 204, "")
	expect(t, admin.do("DELETE", "/interfaces/"+id, nil), 404, "not_found")
}

func TestCablesLifecycleRaceAndRules(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "CB1")
	serverType, switchType := e.types(admin)
	srv, _ := admin.device(l, serverType, "srv-c")
	sw, _ := admin.device(l, switchType, "sw-c")
	for i := 1; i <= 5; i++ { // ports 1-4 take part in the race, port 5 stays free
		expect(t, admin.do("POST", "/devices/"+sw+"/interfaces", map[string]any{"name": fmt.Sprintf("Gi1/0/%d", i), "kind": "rj45"}), 201, "")
	}
	s, w := ifaceIDs(t, admin, srv), ifaceIDs(t, admin, sw)

	r := admin.do("POST", "/cables", map[string]any{"a_interface_id": s["eth0"], "b_interface_id": w["Gi1/0/1"], "label": "C-001"})
	expect(t, r, 201, "")
	cid := str(t, r, "id")
	if r.body["status"] != "connected" || r.body["a"].(map[string]any)["device_name"] != "srv-c" || r.body["b"].(map[string]any)["interface_name"] != "Gi1/0/1" {
		t.Fatalf("cable %s", r.raw)
	}
	// The interface now shows its cable and peer.
	for _, it := range items(t, admin.do("GET", "/devices/"+srv+"/interfaces", nil)) {
		if it["name"] == "eth0" {
			c := it["cable"].(map[string]any)
			if c["id"] != cid || c["peer"].(map[string]any)["device_name"] != "sw-c" {
				t.Fatalf("interface cable summary %v", it)
			}
		}
	}

	// Rules.
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["eth0"], "b_interface_id": w["Gi1/0/2"]}), 409, "interface_connected")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": w["Gi1/0/1"]}), 409, "interface_connected")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": s["idrac"]}), 422, "validation_failed")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": w["Gi1/0/2"], "label": "c-001"}), 409, "cable_label_taken")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": w["Gi1/0/2"], "status": "broken"}), 422, "validation_failed")
	expect(t, admin.do("DELETE", "/interfaces/"+s["eth0"], nil), 409, "interface_connected")

	// Cross-site cables are refused.
	other := e.lab(admin, "CB2")
	od, _ := admin.device(other, serverType, "srv-other")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": ifaceIDs(t, admin, od)["idrac"]}), 422, "cable_cross_site")

	// A device with a cable cannot be archived; after disconnecting it can.
	v := num(admin.do("GET", "/devices/"+srv, nil), "row_version")
	expect(t, admin.do("POST", "/devices/"+srv+"/archive", map[string]any{"row_version": v, "reason": "eol"}), 409, "device_has_cables")

	// Concurrent connects to the same interface: exactly one wins.
	var wg sync.WaitGroup
	codes := make([]int, 4)
	start := make(chan struct{})
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			codes[i] = admin.do("POST", "/cables", map[string]any{"a_interface_id": s["idrac"], "b_interface_id": w[fmt.Sprintf("Gi1/0/%d", i+1)]}).status
		}()
	}
	close(start)
	wg.Wait()
	created, conflicts := 0, 0
	for i, c := range codes {
		switch c {
		case 201:
			created++
		case 409:
			conflicts++
		default:
			t.Fatalf("attempt %d answered %d", i, c)
		}
	}
	if created != 1 || conflicts != 3 {
		t.Fatalf("race: %d created, %d conflicts (codes %v)", created, conflicts, codes)
	}
	if n := e.count(`SELECT count(*) FROM cables`); n != 2 {
		t.Fatalf("exactly two cables expected, got %d", n)
	}

	r = admin.do("GET", "/cables?device_id="+srv, nil)
	expect(t, r, 200, "")
	if len(items(t, r)) != 2 {
		t.Fatalf("cables of device: %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/cables/"+cid, map[string]any{"row_version": 9, "status": "planned"}), 409, "stale_version")
	r = admin.do("PATCH", "/cables/"+cid, map[string]any{"row_version": 1, "status": "planned", "label": nil})
	expect(t, r, 200, "")
	if r.body["status"] != "planned" || r.body["label"] != nil {
		t.Fatalf("cable patch %s", r.raw)
	}
	expect(t, admin.do("DELETE", "/cables/"+cid, nil), 204, "")
	expect(t, admin.do("GET", "/cables/"+cid, nil), 404, "not_found")
	expect(t, admin.do("POST", "/cables", map[string]any{"a_interface_id": s["eth0"], "b_interface_id": w["Gi1/0/5"]}), 201, "") // eth0 was freed by the delete
}

func TestCableAndInterfaceSiteIsolation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "CI-A"), e.lab(admin, "CI-B")
	serverType, switchType := e.types(admin)
	da, _ := admin.device(a, serverType, "dev-a")
	sa, _ := admin.device(a, switchType, "sw-a")
	db, _ := admin.device(b, serverType, "dev-b")
	sb, _ := admin.device(b, switchType, "sw-b")
	ia, ib := ifaceIDs(t, admin, db), ifaceIDs(t, admin, sb)
	expect(t, admin.do("POST", "/devices/"+sb+"/interfaces", map[string]any{"name": "p1", "kind": "rj45"}), 201, "")
	ib = ifaceIDs(t, admin, sb)
	r := admin.do("POST", "/cables", map[string]any{"a_interface_id": ia["eth0"], "b_interface_id": ib["p1"], "label": "SECRET-B"})
	expect(t, r, 201, "")
	cableB := str(t, r, "id")
	expect(t, admin.do("POST", "/devices/"+sa+"/interfaces", map[string]any{"name": "p1", "kind": "rj45"}), 201, "")

	u := admin.do("POST", "/users", map[string]string{"username": "editor.ci", "display_name": "E", "temporary_password": "FAKE_PASSWORD_tmp_001"})
	expect(t, u, 201, "")
	expect(t, admin.do("POST", "/users/"+str(t, u, "id")+"/grants", map[string]any{"role_key": "inventory_admin", "site_id": a.site}), 201, "")
	c := e.client()
	expect(t, c.login("editor.ci", "FAKE_PASSWORD_tmp_001"), 200, "")
	expect(t, c.do("POST", "/auth/password", map[string]string{"current_password": "FAKE_PASSWORD_tmp_001", "new_password": "FAKE_PASSWORD_new_001"}), 204, "")

	expect(t, c.do("GET", "/devices/"+db+"/interfaces", nil), 404, "not_found")
	expect(t, c.do("GET", "/cables/"+cableB, nil), 404, "not_found")
	expect(t, c.do("PATCH", "/cables/"+cableB, map[string]any{"row_version": 1, "label": "x"}), 404, "not_found")
	expect(t, c.do("DELETE", "/cables/"+cableB, nil), 404, "not_found")
	expect(t, c.do("PATCH", "/interfaces/"+ia["eth0"], map[string]any{"row_version": 1, "enabled": false}), 404, "not_found")
	expect(t, c.do("DELETE", "/interfaces/"+ia["eth0"], nil), 404, "not_found")
	expect(t, c.do("POST", "/cables", map[string]any{"a_interface_id": ifaceIDs(t, admin, da)["eth0"], "b_interface_id": ib["p1"]}), 404, "not_found")
	if n := len(items(t, c.do("GET", "/cables", nil))); n != 0 {
		t.Fatalf("scoped user sees %d foreign cables", n)
	}
	if r := c.do("GET", "/cables?site_id="+b.site, nil); len(items(t, r)) != 0 || contains(r.raw, "SECRET-B") {
		t.Fatalf("foreign cable leaked: %s", r.raw)
	}
	// Own site works.
	expect(t, c.do("POST", "/cables", map[string]any{"a_interface_id": ifaceIDs(t, admin, da)["eth0"], "b_interface_id": ifaceIDs(t, admin, sa)["p1"]}), 201, "")
}

func contains(s, sub string) bool { return len(sub) > 0 && len(s) >= len(sub) && indexOf(s, sub) >= 0 }

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func (e *env) count(sql string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.admin.QueryRow(contextBackground(), sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// A cable needs exactly two endpoints even if something bypasses the API.
func TestCableCompletenessEnforcedByDatabase(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "DB1")
	serverType, _ := e.types(admin)
	d, _ := admin.device(l, serverType, "srv-db")
	ifs := ifaceIDs(t, admin, d)
	ctx := contextBackground()

	tx, err := e.admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var cid string
	if err := tx.QueryRow(ctx, `INSERT INTO cables (site_id) VALUES ($1) RETURNING id`, l.site).Scan(&cid); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO cable_endpoints (cable_id, side, interface_id, site_id) VALUES ($1, 'a', $2, $3)`, cid, ifs["eth0"], l.site); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err == nil {
		t.Fatal("a cable with one endpoint must not commit")
	}
	if n := e.count(`SELECT count(*) FROM cables`); n != 0 {
		t.Fatalf("failed commit left %d cables", n)
	}
	// The same interface on both ends is impossible (unique interface).
	tx, _ = e.admin.Begin(ctx)
	_ = tx.QueryRow(ctx, `INSERT INTO cables (site_id) VALUES ($1) RETURNING id`, l.site).Scan(&cid)
	_, _ = tx.Exec(ctx, `INSERT INTO cable_endpoints (cable_id, side, interface_id, site_id) VALUES ($1, 'a', $2, $3)`, cid, ifs["eth0"], l.site)
	if _, err := tx.Exec(ctx, `INSERT INTO cable_endpoints (cable_id, side, interface_id, site_id) VALUES ($1, 'b', $2, $3)`, cid, ifs["eth0"], l.site); err == nil {
		t.Fatal("one interface on both ends must violate a unique constraint")
	}
	_ = tx.Rollback(ctx)
}
