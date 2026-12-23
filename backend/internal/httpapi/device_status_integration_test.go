//go:build integration

package httpapi

import (
	"fmt"
	"testing"
)

// ADR-0017: status follows installation and hostname; Offline is manual;
// release drops the hostname; site changes wait until nothing ties the device.
func TestDeviceStatusHostnameAndHistory(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	l := e.lab(admin, "TVI")
	serverType, _ := e.types(admin)

	id, ver := admin.device(l, serverType, "srv-01")
	get := func() map[string]any {
		r := admin.do("GET", "/devices/"+id, nil)
		expect(t, r, 200, "")
		return r.body
	}
	if d := get(); d["lifecycle"] != "planned" || d["hostname"] != nil {
		t.Fatalf("new device: %v", d)
	}
	// No hostname before installation.
	expect(t, admin.do("POST", "/devices/"+id+"/hostname", map[string]any{"row_version": ver, "hostname": "vm-tvi-01.example.net"}), 409, "device_not_installed")

	r := admin.place(id, l.rack, 10, ver, nil)
	expect(t, r, 200, "")
	d := r.body["device"].(map[string]any)
	if d["lifecycle"] != "threshold" {
		t.Fatalf("installed device must be threshold: %v", d)
	}
	ver = int(d["row_version"].(float64))

	expect(t, admin.do("POST", "/devices/"+id+"/hostname", map[string]any{"row_version": ver, "hostname": "not a host"}), 422, "validation_failed")
	expect(t, admin.do("POST", "/devices/"+id+"/hostname", map[string]any{"row_version": ver + 5, "hostname": "vm-tvi-01.example.net"}), 409, "stale_version")
	r = admin.do("POST", "/devices/"+id+"/hostname", map[string]any{"row_version": ver, "hostname": " VM-TVI-01.Example.net ", "reason": "provisioned"})
	expect(t, r, 200, "")
	if r.body["hostname"] != "vm-tvi-01.example.net" || r.body["lifecycle"] != "active" {
		t.Fatalf("hostname must make the device active: %s", r.raw)
	}
	ver = num(r, "row_version")

	// Unique among live devices.
	other, otherV := admin.device(l, serverType, "srv-02")
	expect(t, admin.place(other, l.rack, 20, otherV, nil), 200, "")
	otherV = num(admin.do("GET", "/devices/"+other, nil), "row_version")
	expect(t, admin.do("POST", "/devices/"+other+"/hostname", map[string]any{"row_version": otherV, "hostname": "vm-tvi-01.example.net"}), 409, "hostname_taken")

	r = admin.do("POST", "/devices/"+id+"/hostname", map[string]any{"row_version": ver, "hostname": "vm-tvi-02.example.net"})
	expect(t, r, 200, "")
	ver = num(r, "row_version")

	// Offline is manual and survives a hostname change; back online returns the derived status.
	expect(t, admin.do("POST", "/devices/"+id+"/status", map[string]any{"row_version": ver, "offline": true}), 422, "validation_failed")
	r = admin.do("POST", "/devices/"+id+"/status", map[string]any{"row_version": ver, "offline": true, "reason": "PSU replacement"})
	expect(t, r, 200, "")
	if r.body["lifecycle"] != "offline" {
		t.Fatalf("offline: %s", r.raw)
	}
	r = admin.do("POST", "/devices/"+id+"/status", map[string]any{"row_version": num(r, "row_version"), "offline": false, "reason": "PSU replaced"})
	expect(t, r, 200, "")
	if r.body["lifecycle"] != "active" {
		t.Fatalf("back online with a hostname must be active: %s", r.raw)
	}
	ver = num(r, "row_version")

	// The site is fixed while the device is installed.
	dci := admin.do("POST", "/sites", map[string]string{"code": "DCI", "name": "Site DCI"})
	expect(t, dci, 201, "")
	dciID := str(t, dci, "id")
	r = admin.do("POST", "/devices/"+id+"/site", map[string]any{"row_version": ver, "site_id": dciID, "reason": "plan changed"})
	expect(t, r, 409, "device_site_locked")
	if b := fmt.Sprint(r.body["error"].(map[string]any)["details"].(map[string]any)["blockers"]); b != "[rack placement]" {
		t.Fatalf("blockers %s", b)
	}

	// Release drops the hostname and returns the device to planned.
	r = admin.do("POST", "/devices/"+id+"/release-placement", map[string]any{"row_version": ver, "reason": "moved to stock"})
	expect(t, r, 200, "")
	if r.body["hostname"] != nil || r.body["lifecycle"] != "planned" {
		t.Fatalf("release: %s", r.raw)
	}
	ver = num(r, "row_version")

	r = admin.do("POST", "/devices/"+id+"/site", map[string]any{"row_version": ver, "site_id": dciID, "reason": "plan changed"})
	expect(t, r, 200, "")
	if r.body["site_code"] != "DCI" {
		t.Fatalf("site change: %s", r.raw)
	}
	ifs := items(t, admin.do("GET", "/devices/"+id+"/interfaces", nil))
	if len(ifs) != 2 {
		t.Fatalf("interfaces must move with the device: %v", ifs)
	}
	expect(t, admin.do("POST", "/devices/"+id+"/site", map[string]any{"row_version": num(r, "row_version"), "site_id": dciID, "reason": "again"}), 422, "validation_failed")

	h := items(t, admin.do("GET", "/devices/"+id+"/history", nil))
	var got []string
	for _, x := range h {
		got = append(got, fmt.Sprintf("%v:%v>%v(%v)", x["field"], x["from_value"], x["to_value"], x["cause"]))
	}
	want := []string{
		"site:TVI>DCI(site)",
		"status:active>planned(release)",
		"hostname:vm-tvi-02.example.net><nil>(release)",
		"status:offline>active(status)",
		"status:active>offline(status)",
		"hostname:vm-tvi-01.example.net>vm-tvi-02.example.net(hostname)",
		"status:threshold>active(hostname)",
		"hostname:<nil>>vm-tvi-01.example.net(hostname)",
		"status:planned>threshold(install)",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("history\n got %v\nwant %v", got, want)
	}
	if h[0]["actor_name"] != "admin" || h[0]["reason"] != "plan changed" {
		t.Fatalf("history entry %v", h[0])
	}
	expect(t, admin.do("GET", "/devices?lifecycle=maintenance", nil), 422, "validation_failed")
	if n := len(items(t, admin.do("GET", "/devices?lifecycle=threshold", nil))); n != 1 {
		t.Fatalf("threshold filter: %d", n)
	}
}
