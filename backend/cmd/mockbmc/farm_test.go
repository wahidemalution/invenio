package main

import (
	"net/netip"
	"testing"
)

func TestFarmDevicesAreDistinct(t *testing.T) {
	f, err := newFarm(9, netip.MustParseAddr("198.18.0.0"), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.byAddr) != 9 {
		t.Fatalf("%d addresses for 9 devices", len(f.byAddr))
	}
	if d := f.devices[4]; d.Host != "198.18.0.2" || d.Port != 443 || d.Serial != "LT00048A" {
		t.Errorf("device 4 = %+v", d)
	}
	sys := f.handlers[0].Resource("/redfish/v1/Systems/System.Embedded.1")
	if sys["SKU"] != f.devices[0].Serial {
		t.Errorf("service tag = %v, want %s", sys["SKU"], f.devices[0].Serial)
	}
}
