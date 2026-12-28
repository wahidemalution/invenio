package httpapi

import "testing"

func TestSupplyFeed(t *testing.T) {
	for name, want := range map[string]string{
		"PS1 Current 1": "A", "PS2 Current 2": "B", "PSU.Slot.2": "B", "Power Supply Bay 1": "A",
		"PS3 Current 3": "", "PS12": "", "PS0": "", "Main": "", "": "",
	} {
		if got := supplyFeed(name); got != want {
			t.Errorf("%q: got %q, want %q", name, got, want)
		}
	}
}
