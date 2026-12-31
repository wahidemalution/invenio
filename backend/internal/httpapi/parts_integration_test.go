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

// partType creates a type and returns its id.
func (c *client) partType(kind, manufacturer, model string, more map[string]any) string {
	c.e.t.Helper()
	body := map[string]any{"kind": kind, "manufacturer": manufacturer, "model": model}
	for k, v := range more {
		body[k] = v
	}
	r := c.do("POST", "/part-types", body)
	expect(c.e.t, r, 201, "")
	return r.body["id"].(string)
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

	mem := admin.partType("memory", "Samsung", "M393", map[string]any{"capacity_gb": 32, "speed_mts": 2666})
	mem64 := admin.partType("memory", "samsung", "M386", map[string]any{"capacity_gb": 64})
	disk := admin.partType("disk", "Samsung", "PM883", nil)
	psu := admin.partType("psu", "Dell", "EPP", map[string]any{"power_w": 750})

	// Eight modules at once, two shown here.
	r := admin.parts(map[string]any{"type_id": mem,
		"status": "installed", "device_id": dev, "warranty_until": "2020-01-31",
		"items": []map[string]any{{"serial_number": " MEM-1 ", "slot": "DIMM_A1"}, {"serial_number": "MEM-2", "slot": "DIMM_A2"}}})
	expect(t, r, 201, "")
	first := partAt(t, r, 0)
	if first["serial_number"] != "MEM-1" || first["slot"] != "DIMM_A1" || first["site_id"] != l.site || first["device_name"] != "srv-1" || first["warranty_until"] != "2020-01-31" ||
		first["kind"] != "memory" || first["manufacturer"] != "Samsung" || first["model"] != "M393" || first["capacity_gb"] != float64(32) {
		t.Fatalf("part %v", first)
	}

	// A serial is refused once per kind and manufacturer, and the answer says where it is.
	r = admin.parts(map[string]any{"type_id": mem64, "status": "spare", "site_id": l.site}, "mem-1")
	expect(t, r, 409, "part_serial_taken")
	d := r.body["error"].(map[string]any)["details"].(map[string]any)
	if d["device_name"] != "srv-1" || d["slot"] != "DIMM_A1" {
		t.Fatalf("details %v", d)
	}
	expect(t, admin.parts(map[string]any{"type_id": disk, "status": "spare", "site_id": l.site}, "MEM-1"), 201, "")
	expect(t, admin.parts(map[string]any{"type_id": psu, "status": "spare", "site_id": l.site}, "P-1", "p-1"), 422, "")
	// Two parts without a serial are two parts; nothing is invented for them.
	r = admin.parts(map[string]any{"type_id": psu, "status": "spare", "site_id": l.site, "items": []map[string]any{{}, {}}})
	expect(t, r, 201, "")
	if partAt(t, r, 0)["serial_number"] != nil {
		t.Fatalf("invented serial: %s", r.raw)
	}

	// A slot holds one part of a kind, and nothing of a refused batch stays.
	before := e.count(`SELECT count(*) FROM parts`)
	r = admin.parts(map[string]any{"type_id": mem, "status": "installed", "device_id": dev,
		"items": []map[string]any{{"serial_number": "MEM-8", "slot": "DIMM_B1"}, {"serial_number": "MEM-9", "slot": "dimm_a1"}}})
	expect(t, r, 409, "part_slot_taken")
	if n := e.count(`SELECT count(*) FROM parts`); n != before {
		t.Fatalf("%d parts after a refused batch, want %d", n, before)
	}

	for name, body := range map[string]map[string]any{
		"unknown type":           {"type_id": dev, "status": "spare", "site_id": l.site},
		"unknown vendor":         {"type_id": disk, "vendor_id": dev, "status": "spare", "site_id": l.site},
		"installed, no device":   {"type_id": disk, "status": "installed"},
		"spare, no site":         {"type_id": disk, "status": "spare"},
		"spare on a device":      {"type_id": disk, "status": "spare", "site_id": l.site, "device_id": dev},
		"warranty is not a date": {"type_id": disk, "status": "spare", "site_id": l.site, "warranty_until": "soon"},
	} {
		if r := admin.parts(body, "X-1"); r.status != 422 {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}
	expect(t, admin.parts(map[string]any{"type_id": disk, "status": "spare", "site_id": l.site}), 422, "")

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
	disk, unit := admin.partType("disk", "Samsung", "PM883", map[string]any{"capacity_gb": 960}), admin.partType("psu", "Dell", "EPP", nil)
	r := admin.parts(map[string]any{"type_id": disk, "status": "installed", "device_id": dev, "items": []map[string]any{{"serial_number": "OLD", "slot": "Bay 0"}}})
	expect(t, r, 201, "")
	old := partAt(t, r, 0)["id"].(string)
	r = admin.parts(map[string]any{"type_id": disk, "status": "spare", "site_id": l.site}, "SPARE")
	spare := partAt(t, r, 0)["id"].(string)
	r = admin.parts(map[string]any{"type_id": unit, "status": "spare", "site_id": l.site}, "PSU")
	psu := partAt(t, r, 0)["id"].(string)

	expect(t, admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 1, "old_status": "repair", "reason": "failed", "part_id": psu, "part_row_version": 1}), 422, "")
	r = admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 1, "old_status": "repair", "reason": "failed", "part_id": spare, "part_row_version": 1})
	expect(t, r, 200, "")
	in, out := r.body["installed"].(map[string]any), r.body["removed"].(map[string]any)
	if in["id"] != spare || in["slot"] != "Bay 0" || in["device_id"] != dev || out["status"] != "repair" || out["device_id"] != nil {
		t.Fatalf("replace %s", r.raw)
	}

	// With a part that is not recorded yet. A refused one leaves the old part in place.
	bad := map[string]any{"row_version": 2, "old_status": "retired", "reason": "worn", "new_part": map[string]any{"type_id": disk, "serial_number": "OLD"}}
	expect(t, admin.do("POST", "/parts/"+spare+"/replace", bad), 409, "part_serial_taken")
	bad["new_part"] = map[string]any{"type_id": unit, "serial_number": "NEW"}
	expect(t, admin.do("POST", "/parts/"+spare+"/replace", bad), 422, "")
	bad["new_part"] = map[string]any{"type_id": disk, "serial_number": "NEW"}
	r = admin.do("POST", "/parts/"+spare+"/replace", bad)
	expect(t, r, 200, "")
	in = r.body["installed"].(map[string]any)
	if in["serial_number"] != "NEW" || in["kind"] != "disk" || in["slot"] != "Bay 0" || in["capacity_gb"] != float64(960) {
		t.Fatalf("replace with a new part %s", r.raw)
	}
	expect(t, admin.do("POST", "/parts/"+old+"/replace", map[string]any{"row_version": 2, "old_status": "spare", "reason": "x", "new_part": map[string]any{"type_id": disk}}), 409, "part_not_installed")
}

func TestPartsListPermissionsAndDevice(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	a, b := e.lab(admin, "JKT1"), e.lab(admin, "BGR1")
	server, _ := e.types(admin)
	dev, ver := admin.device(a, server, "srv-1")
	disk, unit := admin.partType("disk", "Samsung", "PM883", nil), admin.partType("psu", "Dell", "EPP", nil)
	r := admin.parts(map[string]any{"type_id": disk, "status": "installed", "device_id": dev, "warranty_until": "2020-01-01"}, "DISK-A")
	expect(t, r, 201, "")
	id := partAt(t, r, 0)["id"].(string)
	expect(t, admin.parts(map[string]any{"type_id": unit, "status": "spare", "site_id": b.site, "items": []map[string]any{{}}}), 201, "")

	for q, want := range map[string]int{"": 2, "?kind=disk": 1, "?status=spare": 1, "?site_id=" + a.site: 1, "?device_id=" + dev: 1, "?q=disk-a": 1,
		"?q=srv-1": 1, "?q=pm8": 1, "?q=samsung": 1, "?type_id=" + disk: 1, "?q=%25": 0, "?warranty=expired": 1, "?warranty=soon": 0, "?warranty=none": 1, "?no_serial=true": 1, "?limit=1&page=2": 2} {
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
	expect(t, other.parts(map[string]any{"type_id": disk, "status": "installed", "device_id": dev}, "Z"), 422, "")
	r = other.parts(map[string]any{"type_id": disk, "status": "spare", "site_id": b.site}, "DISK-A")
	expect(t, r, 409, "part_serial_taken")
	if d, _ := r.body["error"].(map[string]any)["details"].(map[string]any); d["device_name"] != nil {
		t.Fatalf("leaks the place: %v", d)
	}
	viewer := e.mkUser(admin, "viewer", "viewer", nil)
	expect(t, viewer.do("GET", "/parts/"+id, nil), 200, "")
	expect(t, viewer.parts(map[string]any{"type_id": disk, "status": "spare", "site_id": b.site}, "V"), 403, "")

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

func TestPartTypes(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	id := admin.partType("disk", "Samsung", "PM883", map[string]any{"part_number": "MZ7", "capacity_gb": 960, "media": "ssd"})
	// The same model in another capacity is another type.
	big := admin.partType("disk", "samsung", "PM883", map[string]any{"part_number": "MZ7", "capacity_gb": 1920, "media": "ssd"})
	expect(t, admin.do("POST", "/part-types", map[string]any{"kind": "disk", "manufacturer": "SAMSUNG", "model": "pm883", "part_number": "mz7", "capacity_gb": 960}), 409, "part_type_taken")
	for name, body := range map[string]map[string]any{
		"unknown kind":      {"kind": "toaster", "manufacturer": "A", "model": "B"},
		"no manufacturer":   {"kind": "disk", "manufacturer": " ", "model": "B"},
		"no model":          {"kind": "disk", "manufacturer": "A"},
		"capacity on a psu": {"kind": "psu", "manufacturer": "A", "model": "B", "capacity_gb": 5},
		"media on memory":   {"kind": "memory", "manufacturer": "A", "model": "B", "media": "ssd"},
	} {
		if r := admin.do("POST", "/part-types", body); r.status != 422 {
			t.Errorf("%s: %d %s", name, r.status, r.raw)
		}
	}

	r := admin.parts(map[string]any{"type_id": id, "status": "spare", "site_id": l.site}, "S-1")
	expect(t, r, 201, "")
	part := partAt(t, r, 0)["id"].(string)
	// A correction of the type shows on its parts.
	r = admin.do("PATCH", "/part-types/"+id, map[string]any{"row_version": 1, "model": "PM883a"})
	expect(t, r, 200, "")
	if r.body["part_count"] != float64(1) || r.body["part_number"] != "MZ7" || r.body["capacity_gb"] != float64(960) {
		t.Fatalf("edited type %s", r.raw)
	}
	if r = admin.do("GET", "/parts/"+part, nil); r.body["model"] != "PM883a" {
		t.Fatalf("part %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/part-types/"+id, map[string]any{"row_version": 1, "model": "x"}), 409, "stale_version")
	// A wrongly chosen type can be corrected on the part, within the kind.
	expect(t, admin.do("PATCH", "/parts/"+part, map[string]any{"row_version": 1, "type_id": big}), 200, "")
	psu := admin.partType("psu", "Dell", "EPP", nil)
	expect(t, admin.do("PATCH", "/parts/"+part, map[string]any{"row_version": 2, "type_id": psu}), 422, "")

	expect(t, admin.do("DELETE", "/part-types/"+big, nil), 409, "part_type_in_use")
	expect(t, admin.do("DELETE", "/part-types/"+id, nil), 204, "")
	expect(t, admin.do("DELETE", "/part-types/"+id, nil), 404, "")
	if r = admin.do("GET", "/part-types", nil); len(r.body["items"].([]any)) != 2 {
		t.Fatalf("list %s", r.raw)
	}

	siteAdmin := e.mkUser(admin, "site", "inventory_admin", &l.site)
	expect(t, siteAdmin.do("GET", "/part-types", nil), 200, "")
	expect(t, siteAdmin.do("POST", "/part-types", map[string]any{"kind": "disk", "manufacturer": "A", "model": "B"}), 403, "")
	expect(t, siteAdmin.do("DELETE", "/part-types/"+psu, nil), 403, "")
	expect(t, siteAdmin.parts(map[string]any{"type_id": big, "status": "spare", "site_id": l.site}, "S-2"), 201, "")
}

func TestVendors(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	r := admin.do("POST", "/vendors", map[string]any{"name": " Example Supplier ", "email": "sales@example.net", "phone": " "})
	expect(t, r, 201, "")
	id := r.body["id"].(string)
	if r.body["name"] != "Example Supplier" || r.body["phone"] != nil {
		t.Fatalf("vendor %s", r.raw)
	}
	expect(t, admin.do("POST", "/vendors", map[string]any{"name": "example supplier"}), 409, "vendor_taken")
	expect(t, admin.do("POST", "/vendors", map[string]any{"name": ""}), 422, "")
	expect(t, admin.do("POST", "/vendors", map[string]any{"name": "B", "email": "not an address"}), 422, "")

	disk := admin.partType("disk", "Samsung", "PM883", nil)
	r = admin.parts(map[string]any{"type_id": disk, "vendor_id": id, "status": "spare", "site_id": l.site}, "S-1")
	expect(t, r, 201, "")
	part := partAt(t, r, 0)
	if part["vendor"] != "Example Supplier" || part["vendor_id"] != id {
		t.Fatalf("part %v", part)
	}
	if r = admin.do("GET", "/parts?vendor_id="+id, nil); num(r, "total") != 1 {
		t.Fatalf("filter %s", r.raw)
	}
	r = admin.do("PATCH", "/vendors/"+id, map[string]any{"row_version": 1, "name": "Example Trading", "email": nil})
	expect(t, r, 200, "")
	if r.body["name"] != "Example Trading" || r.body["email"] != nil || r.body["part_count"] != float64(1) {
		t.Fatalf("edited %s", r.raw)
	}
	expect(t, admin.do("PATCH", "/vendors/"+id, map[string]any{"row_version": 1, "name": "x"}), 409, "stale_version")
	expect(t, admin.do("DELETE", "/vendors/"+id, nil), 409, "vendor_in_use")
	expect(t, admin.do("PATCH", "/parts/"+part["id"].(string), map[string]any{"row_version": 1, "vendor_id": nil}), 200, "")
	expect(t, admin.do("DELETE", "/vendors/"+id, nil), 204, "")
	siteAdmin := e.mkUser(admin, "site", "inventory_admin", &l.site)
	expect(t, siteAdmin.do("POST", "/vendors", map[string]any{"name": "C"}), 403, "")
	expect(t, siteAdmin.do("GET", "/vendors", nil), 200, "")
}

func TestCreateSeveralDevices(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "JKT1")
	server, _ := e.types(admin)
	admin.device(l, server, "srv-9")
	add := func(c *client, items ...map[string]any) resp {
		return c.do("POST", "/devices/bulk", map[string]any{"site_id": l.site, "type_id": server, "owner_label": "Ops", "serial_verified": true, "items": items})
	}
	r := add(admin, map[string]any{"name": "srv-1", "serial_number": " SN1 "}, map[string]any{"name": "srv-2"})
	expect(t, r, 201, "")
	first, second := partAt(t, r, 0), partAt(t, r, 1)
	if first["name"] != "srv-1" || first["serial_number"] != "SN1" || first["serial_verified"] != true || first["owner_label"] != "Ops" || first["lifecycle"] != "planned" {
		t.Fatalf("first %v", first)
	}
	if second["serial_number"] != nil || second["serial_verified"] != false {
		t.Fatalf("a row without a serial number: %v", second)
	}

	before := e.count(`SELECT count(*) FROM devices`)
	for name, x := range map[string]struct {
		status, row int
		code        string
		second      map[string]any
	}{
		"name exists":          {409, 2, "device_name_taken", map[string]any{"name": "srv-9"}},
		"serial exists":        {409, 2, "serial_taken", map[string]any{"name": "srv-4", "serial_number": "SN1"}},
		"serial entered twice": {422, 2, "", map[string]any{"name": "srv-4", "serial_number": "sn3"}},
		"no name":              {422, 2, "", map[string]any{"name": " "}},
	} {
		r := add(admin, map[string]any{"name": "srv-3", "serial_number": "SN3"}, x.second)
		expect(t, r, x.status, x.code)
		d, _ := r.body["error"].(map[string]any)["details"].(map[string]any)
		if d["row"] != float64(x.row) {
			t.Errorf("%s: details %v", name, d)
		}
	}
	expect(t, add(admin), 422, "")
	if n := e.count(`SELECT count(*) FROM devices`); n != before {
		t.Fatalf("%d devices after refused batches, want %d", n, before)
	}
	expect(t, add(e.mkUser(admin, "viewer", "viewer", nil), map[string]any{"name": "srv-5"}), 403, "")
}
