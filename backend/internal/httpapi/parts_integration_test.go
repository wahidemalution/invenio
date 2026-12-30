//go:build integration

package httpapi

import (
	"testing"
)

func (c *client) parts(body map[string]any, serials ...string) resp {
	items := []map[string]any{}
	for _, s := range serials {
		items = append(items, map[string]any{"serial_number": s})
	}
	if _, ok := body["items"]; !ok {
		body["items"] = items
	}
	return c.do("POST", "/parts", body)
}

// partAt returns the i-th entry of a list answer.
func partAt(t *testing.T, r resp, i int) map[string]any {
	t.Helper()
	items, _ := r.body["items"].([]any)
	if i >= len(items) {
		t.Fatalf("no item %d in %s", i, r.raw)
	}
	return items[i].(map[string]any)
}

func TestPartsRecordInstallAndHistory(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	server, _ := e.types(admin)
	dev, _ := admin.device(l, server, "srv-1")

	// Eight modules at once, two shown here.
	r := admin.parts(map[string]any{"kind": "memory", "manufacturer": "Samsung", "model": "M393", "capacity_gb": 32, "speed_mts": 2666,
		"status": "installed", "device_id": dev, "warranty_until": "2020-01-31",
		"items": []map[string]any{{"serial_number": " MEM-1 ", "slot": "DIMM_A1"}, {"serial_number": "MEM-2", "slot": "DIMM_A2"}}})
	expect(t, r, 201, "")
	first := partAt(t, r, 0)
	if first["serial_number"] != "MEM-1" || first["slot"] != "DIMM_A1" || first["site_id"] != l.site || first["device_name"] != "srv-1" || first["warranty_until"] != "2020-01-31" {
		t.Fatalf("part %v", first)
	}

	// A serial is refused once per kind and manufacturer, and the answer says where it is.
	r = admin.parts(map[string]any{"kind": "memory", "manufacturer": "samsung", "status": "spare", "site_id": l.site}, "mem-1")
	expect(t, r, 409, "part_serial_taken")
	d := r.body["error"].(map[string]any)["details"].(map[string]any)
	if d["device_name"] != "srv-1" || d["slot"] != "DIMM_A1" {
		t.Fatalf("details %v", d)
	}
	expect(t, admin.parts(map[string]any{"kind": "disk", "manufacturer": "Samsung", "status": "spare", "site_id": l.site}, "MEM-1"), 201, "")
	expect(t, admin.parts(map[string]any{"kind": "psu", "status": "spare", "site_id": l.site}, "P-1", "p-1"), 422, "")
	// Two parts without a serial are two parts; nothing is invented for them.
	r = admin.parts(map[string]any{"kind": "psu", "power_w": 750, "status": "spare", "site_id": l.site, "items": []map[string]any{{}, {}}})
	expect(t, r, 201, "")
	if partAt(t, r, 0)["serial_number"] != nil {
		t.Fatalf("invented serial: %s", r.raw)
	}

	// A slot holds one part of a kind, and nothing of a refused batch stays.
	before := e.count(`SELECT count(*) FROM parts`)
	r = admin.parts(map[string]any{"kind": "memory", "status": "installed", "device_id": dev,
		"items": []map[string]any{{"serial_number": "MEM-8", "slot": "DIMM_B1"}, {"serial_number": "MEM-9", "slot": "dimm_a1"}}})
	expect(t, r, 409, "part_slot_taken")
	if n := e.count(`SELECT count(*) FROM parts`); n != before {
		t.Fatalf("%d parts after a refused batch, want %d", n, before)
	}

	for name, body := range map[string]map[string]any{
		"unknown kind":           {"kind": "toaster", "status": "spare", "site_id": l.site},
		"capacity on a psu":      {"kind": "psu", "capacity_gb": 5, "status": "spare", "site_id": l.site},
		"installed, no device":   {"kind": "disk", "status": "installed"},
		"spare, no site":         {"kind": "disk", "status": "spare"},
		"spare on a device":      {"kind": "disk", "status": "spare", "site_id": l.site, "device_id": dev},
		"warranty is not a date": {"kind": "disk", "status": "spare", "site_id": l.site, "warranty_until": "soon"},
	} {
		if r := admin.parts(body, "X-1"); r.status != 422 {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}
	expect(t, admin.parts(map[string]any{"kind": "disk", "status": "spare", "site_id": l.site}), 422, "")

	// Remove to the spares, then install in another slot.
	id := first["id"].(string)
	mv := map[string]any{"row_version": 1, "status": "spare", "site_id": l.site, "reason": "swap"}
	r = admin.do("POST", "/parts/"+id+"/move", mv)
	expect(t, r, 200, "")
	if r.body["device_id"] != nil || r.body["slot"] != nil || r.body["status"] != "spare" {
		t.Fatalf("removed part %s", r.raw)
	}
	expect(t, admin.do("POST", "/parts/"+id+"/move", mv), 409, "stale_version")
	mv["row_version"] = 2
	expect(t, admin.do("POST", "/parts/"+id+"/move", mv), 422, "")
	expect(t, admin.do("POST", "/parts/"+id+"/move", map[string]any{"row_version": 2, "status": "installed", "device_id": dev, "slot": "DIMM_A2", "reason": "x"}), 409, "part_slot_taken")
	expect(t, admin.do("POST", "/parts/"+id+"/move", map[string]any{"row_version": 2, "status": "installed", "device_id": dev, "slot": "DIMM_B2", "reason": "back"}), 200, "")

	r = admin.do("GET", "/parts/"+id+"/history", nil)
	expect(t, r, 200, "")
	newest, oldest := partAt(t, r, 0), partAt(t, r, 2)
	if newest["to_device_name"] != "srv-1" || newest["to_slot"] != "DIMM_B2" || newest["reason"] != "back" || newest["actor_username"] == nil {
		t.Fatalf("newest %v", newest)
	}
	if oldest["from_status"] != nil || oldest["to_status"] != "installed" {
		t.Fatalf("oldest %v", oldest)
	}

	// Details can be corrected; the place cannot be changed this way.
	r = admin.do("PATCH", "/parts/"+id, map[string]any{"row_version": 3, "serial_number": "MEM-1B", "warranty_until": nil})
	expect(t, r, 200, "")
	if r.body["serial_number"] != "MEM-1B" || r.body["warranty_until"] != nil || r.body["model"] != "M393" || r.body["slot"] != "DIMM_B2" {
		t.Fatalf("edited %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/parts/"+id, map[string]any{"row_version": 4, "serial_number": "MEM-2"}), 409, "part_serial_taken")
}

func TestPartsReplace(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	server, _ := e.types(admin)
	dev, _ := admin.device(l, server, "srv-1")
	r := admin.parts(map[string]any{"kind": "disk", "status": "installed", "device_id": dev, "items": []map[string]any{{"serial_number": "OLD", "slot": "Bay 0"}}})
	expect(t, r, 201, "")
	old := partAt(t, r, 0)["id"].(string)
	r = admin.parts(map[string]any{"kind": "disk", "status": "spare", "site_id": l.site}, "SPARE")
	spare := partAt(t, r, 0)["id"].(string)
	r = admin.parts(map[string]any{"kind": "psu", "status": "spare", "site_id": l.site}, "PSU")
	psu := partAt(t, r, 0)["id"].(string)

	expect(t, admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 1, "old_status": "repair", "reason": "failed", "part_id": psu, "part_row_version": 1}), 422, "")
	r = admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 1, "old_status": "repair", "reason": "failed", "part_id": spare, "part_row_version": 1})
	expect(t, r, 200, "")
	in, out := r.body["installed"].(map[string]any), r.body["removed"].(map[string]any)
	if in["id"] != spare || in["slot"] != "Bay 0" || in["device_id"] != dev || out["status"] != "repair" || out["device_id"] != nil {
		t.Fatalf("replace %s", r.raw)
	}

	// With a part that is not recorded yet. A refused one leaves the old part in place.
	bad := map[string]any{"row_version": 2, "old_status": "retired", "reason": "worn", "new_part": map[string]any{"serial_number": "OLD"}}
	expect(t, admin.do("POST", "/parts/"+spare+"/replace", bad), 409, "part_serial_taken")
	bad["new_part"] = map[string]any{"serial_number": "NEW", "model": "PM883", "capacity_gb": 960, "media": "ssd"}
	r = admin.do("POST", "/parts/"+spare+"/replace", bad)
	expect(t, r, 200, "")
	in = r.body["installed"].(map[string]any)
	if in["serial_number"] != "NEW" || in["kind"] != "disk" || in["slot"] != "Bay 0" || in["capacity_gb"] != float64(960) {
		t.Fatalf("replace with a new part %s", r.raw)
	}
	expect(t, admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 2, "old_status": "spare", "reason": "x", "new_part": map[string]any{}}), 409, "part_not_installed")
}

func TestPartsListPermissionsAndDevice(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "JKT1"), e.lab(admin, "BGR1")
	server, _ := e.types(admin)
	dev, ver := admin.device(a, server, "srv-1")
	r := admin.parts(map[string]any{"kind": "disk", "model": "PM883", "status": "installed", "device_id": dev, "warranty_until": "2020-01-01"}, "DISK-A")
	expect(t, r, 201, "")
	id := partAt(t, r, 0)["id"].(string)
	expect(t, admin.parts(map[string]any{"kind": "psu", "status": "spare", "site_id": b.site, "items": []map[string]any{{}}}), 201, "")

	for q, want := range map[string]int{"": 2, "?kind=disk": 1, "?status=spare": 1, "?site_id=" + a.site: 1, "?device_id=" + dev: 1, "?q=disk-a": 1,
		"?q=srv-1": 1, "?q=pm8": 1, "?q=%25": 0, "?warranty=expired": 1, "?warranty=soon": 0, "?warranty=none": 1, "?no_serial=true": 1, "?limit=1&page=2": 2} {
		r := admin.do("GET", "/parts"+q, nil)
		expect(t, r, 200, "")
		if num(r, "total") != want {
			t.Errorf("%q: total %d, want %d", q, num(r, "total"), want)
		}
	}
	expect(t, admin.do("GET", "/parts?kind=toaster", nil), 422, "")

	// Someone of the other site sees neither the part nor where it is.
	other := e.mkUser(admin, "other", "inventory_admin", &b.site)
	if r := other.do("GET", "/parts", nil); num(r, "total") != 1 {
		t.Fatalf("scope: %s", r.raw)
	}
	expect(t, other.do("GET", "/parts/"+id, nil), 404, "")
	expect(t, other.do("GET", "/parts/"+id+"/history", nil), 404, "")
	expect(t, other.do("POST", "/parts/"+id+"/move", map[string]any{"row_version": 1, "status": "spare", "site_id": b.site, "reason": "x"}), 404, "")
	expect(t, other.parts(map[string]any{"kind": "disk", "status": "installed", "device_id": dev}, "Z"), 422, "")
	r = other.parts(map[string]any{"kind": "disk", "status": "spare", "site_id": b.site}, "DISK-A")
	expect(t, r, 409, "part_serial_taken")
	if d, _ := r.body["error"].(map[string]any)["details"].(map[string]any); d["device_name"] != nil {
		t.Fatalf("leaks the place: %v", d)
	}
	viewer := e.mkUser(admin, "viewer", "viewer", nil)
	expect(t, viewer.do("GET", "/parts/"+id, nil), 200, "")
	expect(t, viewer.parts(map[string]any{"kind": "disk", "status": "spare", "site_id": b.site}, "V"), 403, "")

	// The part follows its device to another site, and keeps it from being archived.
	expect(t, admin.do("POST", "/devices/"+dev+"/site", map[string]any{"row_version": ver, "site_id": b.site, "reason": "move"}), 200, "")
	r = admin.do("GET", "/parts/"+id, nil)
	if r.body["site_id"] != b.site {
		t.Fatalf("site %s", r.raw)
	}
	arch := map[string]any{"row_version": num(admin.do("GET", "/devices/"+dev, nil), "row_version"), "reason": "old"}
	expect(t, admin.do("POST", "/devices/"+dev+"/archive", arch), 409, "device_has_parts")
	expect(t, admin.do("POST", "/parts/"+id+"/move", map[string]any{"row_version": 1, "status": "retired", "site_id": b.site, "reason": "worn"}), 200, "")
	expect(t, admin.do("POST", "/devices/"+dev+"/archive", arch), 200, "")
	expect(t, admin.do("POST", "/parts/"+id+"/move", map[string]any{"row_version": 2, "status": "installed", "device_id": dev, "reason": "x"}), 409, "device_archived")
}
