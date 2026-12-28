//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

func (c *client) doCSV(path, body string) resp {
	c.e.t.Helper()
	req, _ := http.NewRequest("POST", c.e.srv.URL+"/api/v1"+path, bytes.NewReader([]byte(body)))
	req.Header.Set("Content-Type", "text/csv")
	req.Header.Set("Origin", c.origin)
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: c.cookie})
	req.Header.Set(CSRFHeader, c.csrf)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

func str(t *testing.T, r resp, key string) string {
	t.Helper()
	s, ok := r.body[key].(string)
	if !ok {
		t.Fatalf("response has no string %q: %s", key, r.raw)
	}
	return s
}

func num(r resp, key string) int {
	f, _ := r.body[key].(float64)
	return int(f)
}

func items(t *testing.T, r resp) []map[string]any {
	t.Helper()
	raw, ok := r.body["items"].([]any)
	if !ok {
		t.Fatalf("no items in %s", r.raw)
	}
	out := make([]map[string]any, len(raw))
	for i, v := range raw {
		out[i] = v.(map[string]any)
	}
	return out
}

// lab is a site with one room, a 42U rack, a 2U server type and a 1U switch type.
type lab struct {
	site, room, rack, serverType, switchType string
}

func (e *env) lab(admin *client, code string) lab {
	t := e.t
	t.Helper()
	var l lab
	r := admin.do("POST", "/sites", map[string]string{"code": code, "name": "Site " + code})
	expect(t, r, 201, "")
	l.site = str(t, r, "id")
	r = admin.do("POST", "/rooms", map[string]string{"site_id": l.site, "code": "dh1", "name": "Data hall 1"})
	expect(t, r, 201, "")
	l.room = str(t, r, "id")
	r = admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "a01", "name": "Rack A01", "height_u": 42})
	expect(t, r, 201, "")
	l.rack = str(t, r, "id")
	return l
}

func (e *env) types(admin *client) (server, sw string) {
	t := e.t
	r := admin.do("POST", "/device-types", map[string]any{"manufacturer": "ExampleCorp", "model": "RX-2U", "category": "server", "height_u": 2,
		"interface_templates": []map[string]any{{"name": "idrac", "kind": "bmc", "speed_mbps": 1000}, {"name": "eth0", "kind": "rj45", "speed_mbps": 10000}}})
	expect(t, r, 201, "")
	if n := num(r, "template_count"); n != 2 {
		t.Fatalf("template_count %d: %s", n, r.raw)
	}
	server = str(t, r, "id")
	r = admin.do("POST", "/device-types", map[string]any{"manufacturer": "examplecorp", "model": "SW-1U", "category": "switch", "height_u": 1})
	expect(t, r, 201, "")
	return server, str(t, r, "id")
}

func (c *client) device(l lab, typeID, name string) (id string, version int) {
	c.e.t.Helper()
	r := c.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": typeID, "name": name})
	expect(c.e.t, r, 201, "")
	return str(c.e.t, r, "id"), num(r, "row_version")
}

func (c *client) place(deviceID, rackID string, start, version int, extra map[string]any) resp {
	body := map[string]any{"rack_id": rackID, "start_u": start, "row_version": version, "reason": "pemasangan awal"}
	for k, v := range extra {
		body[k] = v
	}
	return c.do("POST", "/devices/"+deviceID+"/placements", body)
}

func TestRackWorkflowOverlapMoveRollback(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	serverType, switchType := e.types(admin)

	// Duplicate and invalid input.
	expect(t, admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "A01", "name": "dup", "height_u": 42}), 409, "rack_code_taken")
	expect(t, admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "A02", "name": "x", "height_u": 0}), 422, "validation_failed")
	expect(t, admin.do("POST", "/device-types", map[string]any{"manufacturer": "ExampleCorp", "model": "rx-2u", "category": "server", "height_u": 2}), 409, "device_type_taken")

	srv, srvV := admin.device(l, serverType, "srv-01")
	sw, swV := admin.device(l, switchType, "sw-01")

	// T04: 2U at U10, 1U switch at U42.
	r := admin.place(srv, l.rack, 10, srvV, nil)
	expect(t, r, 200, "")
	dev := r.body["device"].(map[string]any)
	pl := dev["placement"].(map[string]any)
	if pl["start_u"].(float64) != 10 || pl["height_u"].(float64) != 2 || pl["face"] != "full" || r.body["kind"] != "place" {
		t.Fatalf("placement %s", r.raw)
	}
	expect(t, admin.place(sw, l.rack, 42, swV, nil), 200, "")

	el := admin.do("GET", "/racks/"+l.rack+"/elevation", nil)
	expect(t, el, 200, "")
	if n := len(el.body["placements"].([]any)); n != 2 {
		t.Fatalf("elevation placements %d: %s", n, el.raw)
	}
	if free := num(el, "free_u"); free != 39 {
		t.Fatalf("free_u %d, want 39", free)
	}
	rk := admin.do("GET", "/racks/"+l.rack, nil)
	if num(rk, "used_u") != 3 || num(rk, "device_count") != 2 {
		t.Fatalf("rack summary %s", rk.raw)
	}

	// T05: overlap and bounds.
	other, otherV := admin.device(l, serverType, "srv-02")
	r = admin.place(other, l.rack, 11, otherV, nil)
	expect(t, r, 409, "rack_occupied")
	conflicts := r.body["error"].(map[string]any)["details"].(map[string]any)["conflicts"].([]any)
	if len(conflicts) == 0 || conflicts[0].(map[string]any)["device_name"] != "srv-01" {
		t.Fatalf("conflict details %s", r.raw)
	}
	if r.body["error"].(map[string]any)["request_id"] == "" {
		t.Fatal("error envelope must carry a request id")
	}
	expect(t, admin.place(other, l.rack, 42, otherV, nil), 422, "rack_out_of_bounds")
	expect(t, admin.place(other, l.rack, 20, otherV+7, nil), 409, "stale_version")
	expect(t, admin.place(other, l.rack, 20, otherV, map[string]any{"face": "front"}), 422, "face_not_allowed")

	// Dry run previews without changing anything.
	r = admin.place(other, l.rack, 20, otherV, map[string]any{"dry_run": true})
	expect(t, r, 200, "")
	if r.body["dry_run"] != true || r.body["device"] != nil {
		t.Fatalf("dry run %s", r.raw)
	}
	expect(t, admin.do("GET", "/devices/"+other, nil), 200, "")
	if d := admin.do("GET", "/devices/"+other, nil); d.body["placement"] != nil || num(d, "row_version") != otherV {
		t.Fatalf("dry run changed the device: %s", d.raw)
	}

	// T08: second rack, a blocker, then a move onto it rolls back.
	r = admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "A02", "name": "Rack A02", "height_u": 42})
	expect(t, r, 201, "")
	rack2 := str(t, r, "id")
	expect(t, admin.place(other, rack2, 20, otherV, nil), 200, "")
	cur := admin.do("GET", "/devices/"+srv, nil)
	v := num(cur, "row_version")
	expect(t, admin.place(srv, rack2, 21, v, nil), 409, "rack_occupied") // U21-22 vs other at U20-21
	after := admin.do("GET", "/devices/"+srv, nil)
	apl := after.body["placement"].(map[string]any)
	if apl["rack_id"] != l.rack || apl["start_u"].(float64) != 10 || num(after, "row_version") != v {
		t.Fatalf("failed move must leave the device untouched: %s", after.raw)
	}
	r = admin.place(srv, rack2, 30, v, nil)
	expect(t, r, 200, "")
	if r.body["kind"] != "move" {
		t.Fatalf("expected move, got %s", r.raw)
	}

	hist := admin.do("GET", "/devices/"+srv+"/placement-history", nil)
	expect(t, hist, 200, "")
	if h := items(t, hist); len(h) != 2 || h[0]["kind"] != "move" || h[0]["from_rack_code"] != "A01" || h[0]["to_rack_code"] != "A02" || h[1]["kind"] != "place" {
		t.Fatalf("history %s", hist.raw)
	}
	rh := admin.do("GET", "/racks/"+l.rack+"/placement-history", nil)
	expect(t, rh, 200, "")
	if len(items(t, rh)) < 3 { // two places, one move out
		t.Fatalf("rack history %s", rh.raw)
	}
}

func TestRackShrinkArchiveReservationsAndDeviceArchive(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT2")
	serverType, _ := e.types(admin)
	srv, v := admin.device(l, serverType, "srv-top")
	expect(t, admin.place(srv, l.rack, 40, v, nil), 200, "")

	rk := admin.do("GET", "/racks/"+l.rack, nil)
	rv := num(rk, "row_version")
	// T09
	r := admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": rv, "height_u": 30})
	expect(t, r, 409, "rack_has_occupancy")
	expect(t, admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": rv, "status": "archived"}), 409, "rack_not_empty")
	expect(t, admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": rv + 9, "name": "x"}), 409, "stale_version")
	r = admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": rv, "rated_power_w": 5000, "height_u": 41})
	expect(t, r, 200, "")
	if num(r, "rated_power_w") != 5000 || num(r, "height_u") != 41 {
		t.Fatalf("rack update %s", r.raw)
	}
	// Explicit null clears a nullable field; absence keeps it.
	r = admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": num(r, "row_version"), "name": "Renamed"})
	if num(r, "rated_power_w") != 5000 {
		t.Fatalf("absent field must be kept: %s", r.raw)
	}
	r = admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": num(r, "row_version"), "rated_power_w": nil})
	expect(t, r, 200, "")
	if r.body["rated_power_w"] != nil {
		t.Fatalf("null must clear: %s", r.raw)
	}

	// Reservation blocks a placement and appears in the elevation.
	rs := admin.do("POST", "/racks/"+l.rack+"/reservations", map[string]any{"start_u": 10, "height_u": 4, "face": "full", "reason": "storage tahap 2"})
	expect(t, rs, 201, "")
	other, ov := admin.device(l, serverType, "srv-blocked")
	expect(t, admin.place(other, l.rack, 11, ov, nil), 409, "rack_occupied")
	expect(t, admin.do("POST", "/racks/"+l.rack+"/reservations", map[string]any{"start_u": 40, "height_u": 1, "face": "front", "reason": "x"}), 409, "rack_occupied")
	expect(t, admin.do("POST", "/racks/"+l.rack+"/reservations", map[string]any{"start_u": 1, "height_u": 1, "face": "front", "reason": " "}), 422, "validation_failed")
	el := admin.do("GET", "/racks/"+l.rack+"/elevation", nil)
	if n := len(el.body["reservations"].([]any)); n != 1 || num(el, "free_u") != 41-2-4 {
		t.Fatalf("elevation %s", el.raw)
	}
	rid := str(t, rs, "id")
	expect(t, admin.do("POST", "/racks/"+l.rack+"/reservations/"+rid+"/release", nil), 200, "")
	expect(t, admin.do("POST", "/racks/"+l.rack+"/reservations/"+rid+"/release", nil), 409, "reservation_not_active")
	expect(t, admin.place(other, l.rack, 11, ov, nil), 200, "")

	// Archive needs confirmation for a placed device.
	cur := admin.do("GET", "/devices/"+srv, nil)
	cv := num(cur, "row_version")
	expect(t, admin.do("POST", "/devices/"+srv+"/archive", map[string]any{"row_version": cv, "reason": "eol"}), 409, "placement_release_required")
	r = admin.do("POST", "/devices/"+srv+"/archive", map[string]any{"row_version": cv, "reason": "eol", "confirm_release_placement": true})
	expect(t, r, 200, "")
	if r.body["archived_at"] == nil || r.body["lifecycle"] != "decommissioned" || r.body["placement"] != nil {
		t.Fatalf("archived device %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/devices/"+srv, map[string]any{"row_version": num(r, "row_version"), "name": "zombie"}), 409, "device_archived")
	list := admin.do("GET", "/devices?q=srv-top", nil)
	if len(items(t, list)) != 0 {
		t.Fatalf("archived devices are hidden by default: %s", list.raw)
	}
	if len(items(t, admin.do("GET", "/devices?q=srv-top&include_archived=true", nil))) != 1 {
		t.Fatal("include_archived must show it")
	}
	// srv-blocked (2U at U11) holds U11-U12: the rack may shrink to 12 but not to 11.
	rk = admin.do("GET", "/racks/"+l.rack, nil)
	expect(t, admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": num(rk, "row_version"), "height_u": 11}), 409, "rack_has_occupancy")
	expect(t, admin.do("PATCH", "/racks/"+l.rack, map[string]any{"row_version": num(rk, "row_version"), "height_u": 12}), 200, "")
}

func TestDeviceCRUDValidationAndPagination(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT3")
	serverType, _ := e.types(admin)

	r := admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "a1", "asset_tag": "AT-1", "serial_number": "SN1", "serial_verified": true})
	expect(t, r, 201, "")
	id, ver := str(t, r, "id"), num(r, "row_version")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "A1"}), 409, "device_name_taken")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "b", "asset_tag": "at-1"}), 409, "asset_tag_taken")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "c", "serial_number": "sn1", "serial_verified": true}), 409, "serial_taken")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "d", "serial_verified": true}), 422, "validation_failed")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "e", "lifecycle": "active"}), 422, "invalid_json")
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "f", "unknown": 1}), 422, "invalid_json")
	// Unverified serials may repeat; verified ones may not.
	expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": "g", "serial_number": "SN1"}), 201, "")

	expect(t, admin.do("PATCH", "/devices/"+id, map[string]any{"row_version": ver + 3, "notes": "x"}), 409, "stale_version")
	r = admin.do("PATCH", "/devices/"+id, map[string]any{"row_version": ver, "notes": "rak depan", "asset_tag": nil})
	expect(t, r, 200, "")
	if r.body["asset_tag"] != nil || r.body["notes"] != "rak depan" || num(r, "row_version") != ver+1 {
		t.Fatalf("patch %s", r.raw)
	}

	for i := 0; i < 5; i++ {
		expect(t, admin.do("POST", "/devices", map[string]any{"site_id": l.site, "type_id": serverType, "name": fmt.Sprintf("page-%02d", i)}), 201, "")
	}
	p1 := admin.do("GET", "/devices?limit=3&q=page-", nil)
	expect(t, p1, 200, "")
	if len(items(t, p1)) != 3 || p1.body["next_cursor"] == nil {
		t.Fatalf("page 1 %s", p1.raw)
	}
	p2 := admin.do("GET", "/devices?limit=3&q=page-&cursor="+p1.body["next_cursor"].(string), nil)
	got := items(t, p2)
	if len(got) != 2 || got[0]["name"] != "page-03" || p2.body["next_cursor"] != nil {
		t.Fatalf("page 2 %s", p2.raw)
	}
	if num(p1, "total") != 5 || num(p2, "total") != 5 {
		t.Fatalf("total must count every match, not the page: %s %s", p1.raw, p2.raw)
	}
	n2 := admin.do("GET", "/devices?limit=3&q=page-&page=2", nil)
	if got := items(t, n2); len(got) != 2 || got[0]["name"] != "page-03" || num(n2, "total") != 5 {
		t.Fatalf("numbered page 2 %s", n2.raw)
	}
	if past := admin.do("GET", "/devices?limit=3&q=page-&page=9", nil); len(items(t, past)) != 0 || num(past, "total") != 5 {
		t.Fatalf("page after the last %s", past.raw)
	}
	if one := admin.do("GET", "/devices?q=page-&category=switch", nil); num(one, "total") != 0 {
		t.Fatalf("total ignores a filter %s", one.raw)
	}
	expect(t, admin.do("GET", "/devices?page=0", nil), 422, "validation_failed")
	expect(t, admin.do("GET", "/devices?cursor=garbage", nil), 422, "validation_failed")
	if n := len(items(t, admin.do("GET", "/devices?q=%25", nil))); n != 0 {
		t.Fatalf("LIKE wildcards in q must be literal, got %d rows", n)
	}
	if n := len(items(t, admin.do("GET", "/devices?unplaced=true&category=server", nil))); n < 7 {
		t.Fatalf("unplaced filter returned %d", n)
	}
	expect(t, admin.do("GET", "/devices?category=toaster", nil), 422, "validation_failed")

	// Device type edits.
	dt := admin.do("GET", "/device-types/"+serverType, nil)
	expect(t, dt, 200, "")
	if len(dt.body["interface_templates"].([]any)) != 2 || num(dt, "device_count") < 7 {
		t.Fatalf("type detail %s", dt.raw)
	}
	expect(t, admin.do("PATCH", "/device-types/"+serverType, map[string]any{"row_version": num(dt, "row_version"), "height_u": 4}), 409, "device_type_in_use")
	r = admin.do("PATCH", "/device-types/"+serverType, map[string]any{"row_version": num(dt, "row_version"), "notes": "catatan",
		"interface_templates": []map[string]any{{"name": "mgmt", "kind": "bmc"}}})
	expect(t, r, 200, "")
	if len(r.body["interface_templates"].([]any)) != 1 {
		t.Fatalf("templates replaced: %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/device-types/"+serverType, map[string]any{"row_version": num(r, "row_version"),
		"interface_templates": []map[string]any{{"name": "x", "kind": "bmc"}, {"name": "X", "kind": "rj45"}}}), 422, "validation_failed")
}

// T03: a user scoped to site A sees nothing of site B and cannot write.
func TestInventorySiteIsolation(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a := e.lab(admin, "ISO-A")
	b := e.lab(admin, "ISO-B")
	serverType, _ := e.types(admin)
	devA, vA := admin.device(a, serverType, "dev-a")
	devB, vB := admin.device(b, serverType, "dev-b")
	expect(t, admin.place(devB, b.rack, 5, vB, nil), 200, "")
	_ = vA

	mk := func(username, role, site string) *client {
		u := admin.do("POST", "/users", map[string]string{"username": username, "display_name": username, "temporary_password": "FAKE_PASSWORD_tmp_001"})
		expect(t, u, 201, "")
		expect(t, admin.do("POST", "/users/"+str(t, u, "id")+"/grants", map[string]any{"role_key": role, "site_id": site}), 201, "")
		c := e.client()
		expect(t, c.login(username, "FAKE_PASSWORD_tmp_001"), 200, "")
		expect(t, c.do("POST", "/auth/password", map[string]string{"current_password": "FAKE_PASSWORD_tmp_001", "new_password": "FAKE_PASSWORD_new_001"}), 204, "")
		return c
	}
	viewer := mk("viewer.iso", "viewer", a.site)
	editor := mk("editor.iso", "inventory_admin", a.site)

	for _, c := range []*client{viewer, editor} {
		for _, path := range []string{"/devices/" + devB, "/racks/" + b.rack, "/racks/" + b.rack + "/elevation", "/racks/" + b.rack + "/placement-history",
			"/devices/" + devB + "/placement-history"} {
			expect(t, c.do("GET", path, nil), 404, "not_found")
		}
		if n := len(items(t, c.do("GET", "/devices", nil))); n != 1 {
			t.Fatalf("scoped device list returned %d rows", n)
		}
		if n := len(items(t, c.do("GET", "/racks", nil))); n != 1 {
			t.Fatalf("scoped rack list returned %d rows", n)
		}
		if n := len(items(t, c.do("GET", "/rooms", nil))); n != 1 {
			t.Fatalf("scoped room list returned %d rows", n)
		}
		if n := len(items(t, c.do("GET", "/devices?site_id="+b.site, nil))); n != 0 {
			t.Fatalf("filtering by a foreign site returned %d rows", n)
		}
		expect(t, c.do("GET", "/devices/"+devA, nil), 200, "")
	}

	// Writes: viewer is forbidden (and audited); foreign targets look missing.
	expect(t, viewer.do("POST", "/devices", map[string]any{"site_id": a.site, "type_id": serverType, "name": "nope"}), 403, "forbidden")
	expect(t, editor.do("POST", "/devices", map[string]any{"site_id": b.site, "type_id": serverType, "name": "nope"}), 404, "not_found")
	expect(t, editor.do("POST", "/rooms", map[string]any{"site_id": b.site, "code": "X", "name": "x"}), 404, "not_found")
	expect(t, editor.do("POST", "/racks", map[string]any{"room_id": b.room, "code": "Z1", "name": "z", "height_u": 10}), 404, "not_found")
	expect(t, editor.place(devA, b.rack, 20, vA, nil), 404, "not_found") // visible device, invisible rack
	expect(t, editor.place(devB, a.rack, 20, vB+1, nil), 404, "not_found")
	expect(t, editor.do("PATCH", "/racks/"+b.rack, map[string]any{"row_version": 1, "name": "hax"}), 404, "not_found")
	expect(t, editor.do("POST", "/racks/"+b.rack+"/reservations", map[string]any{"start_u": 1, "height_u": 1, "face": "full", "reason": "x"}), 404, "not_found")
	expect(t, editor.place(devA, a.rack, 20, vA, nil), 200, "") // own site works

	// Device types are global writes (ADR-0005): a site-scoped editor cannot edit the shared catalogue.
	expect(t, editor.do("POST", "/device-types", map[string]any{"manufacturer": "Z", "model": "Z", "category": "other", "height_u": 1}), 403, "forbidden")
	expect(t, viewer.do("GET", "/device-types", nil), 200, "")
	expect(t, viewer.do("PATCH", "/sites/"+a.site, map[string]any{"row_version": 1, "name": "x"}), 403, "forbidden")
	expect(t, editor.do("PATCH", "/sites/"+b.site, map[string]any{"row_version": 1, "name": "x"}), 404, "not_found")

	// Import: a row for a foreign site is reported like a missing site.
	csv := "site_code,name,manufacturer,model\nISO-B,from-editor,ExampleCorp,RX-2U\nISO-A,ok-row,ExampleCorp,RX-2U\n"
	r := editor.doCSV("/imports/inventory", csv)
	expect(t, r, 201, "")
	rows := r.body["rows"].([]any)
	if rows[0].(map[string]any)["action"] != "invalid" || rows[1].(map[string]any)["action"] != "create" {
		t.Fatalf("scoped import preview %s", r.raw)
	}
	if iss := rows[0].(map[string]any)["issues"].([]any)[0].(map[string]any)["code"]; iss != "unknown_site" {
		t.Fatalf("foreign site row code %v", iss)
	}
	// Another user cannot read or commit someone else's import.
	expect(t, viewer.do("GET", "/imports/"+str(t, r, "id"), nil), 404, "not_found")
	expect(t, viewer.doCSV("/imports/inventory", csv), 403, "forbidden")

	// Denied attempts are audited.
	au := admin.do("GET", "/audit?limit=200", nil)
	denied := 0
	for _, it := range items(t, au) {
		if it["action"] == "authz.denied" && (it["actor_username"] == "viewer.iso" || it["actor_username"] == "editor.iso") {
			denied++
		}
	}
	if denied < 3 {
		t.Fatalf("denied events %d, want at least 3", denied)
	}
}

// T13 and T18: import twice is idempotent; bad rows are reported per row.
func TestInventoryImportPreviewCommitIdempotent(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	_ = e.lab(admin, "IMP1")
	e.types(admin)

	hdr := "site_code,name,manufacturer,model,asset_tag,serial_number,serial_verified,lifecycle,owner_label,room_code,rack_code,start_u,face\n"
	csv := hdr +
		"IMP1,web-01,ExampleCorp,RX-2U,AT-100,SN-100,true,planned,Tim Web,DH1,A01,10,\n" +
		"IMP1,web-02,ExampleCorp,RX-2U,AT-101,,,planned,,DH1,A01,11,\n" + // overlaps web-01 (U10-11)
		"IMP1,sw-01,examplecorp,sw-1u,AT-102,,,,,DH1,A01,42,\n" +
		"IMP1,ghost,NoSuchCorp,Model-X,,,,,,,,,\n" +
		"IMP1,web-01b,ExampleCorp,RX-2U,AT-100,,,,,,,,\n" + // same asset tag as row 1 in this file
		"NOPE,x,ExampleCorp,RX-2U,,,,,,,,,\n"
	r := admin.doCSV("/imports/inventory", csv)
	expect(t, r, 201, "")
	sum := r.body["summary"].(map[string]any)
	if sum["total"].(float64) != 6 || sum["create"].(float64) != 2 || sum["invalid"].(float64) != 4 {
		t.Fatalf("summary %s", r.raw)
	}
	byRow := map[int]map[string]any{}
	for _, v := range r.body["rows"].([]any) {
		m := v.(map[string]any)
		byRow[int(m["row"].(float64))] = m
	}
	wantCode := map[int]string{2: "rack_occupied", 4: "unknown_device_type", 5: "duplicate_in_file", 6: "unknown_site"}
	for row, code := range wantCode {
		iss := byRow[row]["issues"].([]any)
		if byRow[row]["action"] != "invalid" || len(iss) == 0 || iss[0].(map[string]any)["code"] != code {
			t.Fatalf("row %d: %v", row, byRow[row])
		}
	}
	// Preview changes nothing.
	if n := len(items(t, admin.do("GET", "/devices", nil))); n != 0 {
		t.Fatalf("preview created %d devices", n)
	}

	id := str(t, r, "id")
	expect(t, admin.do("POST", "/imports/"+id+"/commit", map[string]any{"idempotency_key": "short"}), 422, "validation_failed")
	c1 := admin.do("POST", "/imports/"+id+"/commit", map[string]any{"idempotency_key": "import-key-0001"})
	expect(t, c1, 200, "")
	if c1.body["status"] != "committed" {
		t.Fatalf("commit %s", c1.raw)
	}
	for _, v := range c1.body["rows"].([]any) {
		m := v.(map[string]any)
		if (m["row"].(float64) == 1 || m["row"].(float64) == 3) && (m["outcome"] != "created" || m["applied"] != true) {
			t.Fatalf("valid row not created: %v", m)
		}
		if m["row"].(float64) == 4 && m["outcome"] != "skipped" {
			t.Fatalf("invalid row must be skipped: %v", m)
		}
	}
	devs := items(t, admin.do("GET", "/devices", nil))
	if len(devs) != 2 {
		t.Fatalf("devices after commit: %d", len(devs))
	}
	// Same key again returns the stored result; a different key is a conflict.
	again := admin.do("POST", "/imports/"+id+"/commit", map[string]any{"idempotency_key": "import-key-0001"})
	expect(t, again, 200, "")
	if len(items(t, admin.do("GET", "/devices", nil))) != 2 {
		t.Fatal("replaying the commit must not create more devices")
	}
	expect(t, admin.do("POST", "/imports/"+id+"/commit", map[string]any{"idempotency_key": "import-key-0002"}), 409, "import_already_committed")
	expect(t, admin.do("GET", "/imports/"+id, nil), 200, "")

	// T13: the same file again offers no creates; the placed devices are unchanged, no duplicates.
	redo := admin.doCSV("/imports/inventory", hdr+
		"IMP1,web-01,ExampleCorp,RX-2U,AT-100,SN-100,true,planned,Tim Web,DH1,A01,10,\n"+
		"IMP1,sw-01,ExampleCorp,SW-1U,AT-102,,,,,DH1,A01,42,\n")
	expect(t, redo, 201, "")
	for _, v := range redo.body["rows"].([]any) {
		if v.(map[string]any)["action"] != "unchanged" {
			t.Fatalf("re-import must be unchanged: %s", redo.raw)
		}
	}

	// An update: blank cells keep values, filled cells change them; import never moves a placed device.
	upd := admin.doCSV("/imports/inventory", hdr+
		"IMP1,web-01,ExampleCorp,RX-2U,AT-100,,,,Tim Ops,,,,\n"+
		"IMP1,sw-01,ExampleCorp,SW-1U,AT-102,,,,,DH1,A01,30,\n"+
		"IMP1,web-09,ExampleCorp,RX-2U,,,,active,,,,,\n")
	expect(t, upd, 201, "")
	rows := upd.body["rows"].([]any)
	r0, r1 := rows[0].(map[string]any), rows[1].(map[string]any)
	if r2 := rows[2].(map[string]any); r2["action"] != "invalid" || r2["issues"].([]any)[0].(map[string]any)["field"] != "lifecycle" {
		t.Fatalf("row 3: import must not set a status (ADR-0017): %v", r2)
	}
	if r0["action"] != "update" || fmt.Sprint(r0["changed_fields"]) != "[owner_label]" {
		t.Fatalf("row 1 %v", r0)
	}
	if r1["action"] != "invalid" || r1["issues"].([]any)[0].(map[string]any)["code"] != "already_placed" {
		t.Fatalf("row 2 must refuse to move a placed device: %v", r1)
	}
	expect(t, admin.do("POST", "/imports/"+str(t, upd, "id")+"/commit", map[string]any{"idempotency_key": "import-key-0003", "rows": []int{1}}), 200, "")
	got := items(t, admin.do("GET", "/devices?q=web-01", nil))
	if len(got) != 1 || got[0]["lifecycle"] != "threshold" || got[0]["serial_number"] != "SN-100" || got[0]["owner_label"] != "Tim Ops" {
		t.Fatalf("update must keep blank-cell values: %v", got)
	}
	if pl := got[0]["placement"].(map[string]any); pl["start_u"].(float64) != 10 {
		t.Fatalf("placement must not move: %v", pl)
	}

	// Structural problems reject the whole file with no secret echo.
	expect(t, admin.doCSV("/imports/inventory", "name,secret_column\nx,y\n"), 422, "validation_failed")
	expect(t, admin.doCSV("/imports/inventory", "site_code,name\nIMP1,x\n"), 422, "validation_failed")
	expect(t, admin.doCSV("/imports/inventory", hdr), 422, "validation_failed")
	big := hdr + strings.Repeat("IMP1,bulk,ExampleCorp,RX-2U,,,,,,,,,\n", 501)
	expect(t, admin.doCSV("/imports/inventory", big), 422, "validation_failed")
	if r := admin.do("POST", "/imports/inventory", map[string]string{"a": "b"}); r.status != 415 {
		t.Fatalf("JSON body to the CSV endpoint: %d", r.status)
	}
}

func TestInventoryMutationsAreAudited(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "AUD1")
	serverType, _ := e.types(admin)
	d, v := admin.device(l, serverType, "audited")
	expect(t, admin.place(d, l.rack, 5, v, nil), 200, "")
	got := map[string]bool{}
	for _, it := range items(t, admin.do("GET", "/audit?limit=200", nil)) {
		got[it["action"].(string)] = true
	}
	for _, want := range []string{"sites.create", "rooms.create", "racks.create", "device_types.create", "devices.create", "devices.place"} {
		if !got[want] {
			t.Errorf("audit trail lacks %s", want)
		}
	}
}

// The ampere a rack may draw is entered by hand; it is never derived from
// watts and the database refuses nonsense (ADR-0014 amendment).
func TestRackCurrentLimit(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "AMP1")
	r := admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "a02", "name": "Rack A02", "height_u": 42, "rated_current_a": 16.5})
	expect(t, r, 201, "")
	if r.body["rated_current_a"] != 16.5 {
		t.Fatalf("create: %s", r.raw)
	}
	id := str(t, r, "id")
	r = admin.do("GET", "/racks/"+l.rack, nil)
	if r.body["rated_current_a"] != nil {
		t.Fatalf("unset limit must be null, not 0: %s", r.raw)
	}
	for _, bad := range []any{0, -1, 1001} {
		expect(t, admin.do("POST", "/racks", map[string]any{"room_id": l.room, "code": "a09", "name": "x", "height_u": 42, "rated_current_a": bad}), 422, "validation_failed")
	}
	rk := admin.do("GET", "/racks/"+id, nil)
	r = admin.do("PATCH", "/racks/"+id, map[string]any{"row_version": num(rk, "row_version"), "rated_current_a": 32})
	expect(t, r, 200, "")
	if r.body["rated_current_a"] != 32.0 {
		t.Fatalf("update: %s", r.raw)
	}
	r = admin.do("PATCH", "/racks/"+id, map[string]any{"row_version": num(r, "row_version"), "name": "Rack A02 baru"})
	if r.body["rated_current_a"] != 32.0 {
		t.Fatalf("absent field must be kept: %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/racks/"+id, map[string]any{"row_version": num(r, "row_version"), "rated_current_a": 0}), 422, "validation_failed")
	r = admin.do("PATCH", "/racks/"+id, map[string]any{"row_version": num(r, "row_version"), "rated_current_a": nil})
	expect(t, r, 200, "")
	if r.body["rated_current_a"] != nil {
		t.Fatalf("null must clear: %s", r.raw)
	}
	r = admin.do("GET", "/racks?site_id="+l.site, nil)
	if !strings.Contains(r.raw, `"rated_current_a":null`) {
		t.Fatalf("list must carry the limit: %s", r.raw)
	}
	if _, err := e.admin.Exec(context.Background(), `UPDATE racks SET rated_current_a = 0 WHERE id = $1`, id); err == nil {
		t.Fatal("the database must refuse a limit of 0 A")
	}
}
