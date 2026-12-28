package inventory

import "testing"

func ptr(s string) *string { return &s }

func TestDeriveStatus(t *testing.T) {
	cases := []struct {
		name, current string
		hostname      *string
		installed     bool
		want          string
	}{
		{"new device", StatusPlanned, nil, false, StatusPlanned},
		{"installed without hostname", StatusPlanned, nil, true, StatusThreshold},
		{"hostname assigned", StatusThreshold, ptr("vm-tvi-01.example.net"), true, StatusActive},
		{"hostname cleared in rack", StatusActive, nil, true, StatusThreshold},
		{"released from rack", StatusThreshold, nil, false, StatusPlanned},
		{"0U with hostname", StatusPlanned, ptr("pdu-01.example.net"), false, StatusActive},
		{"offline stays offline", StatusOffline, ptr("vm-tvi-01.example.net"), true, StatusOffline},
		{"archived stays archived", StatusDecommissioned, nil, false, StatusDecommissioned},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := DeriveStatus(c.current, c.hostname, c.installed); got != c.want {
				t.Fatalf("DeriveStatus = %q, want %q", got, c.want)
			}
		})
	}
	if got := OnlineStatus(nil, true); got != StatusThreshold {
		t.Fatalf("OnlineStatus = %q", got)
	}
}

func TestNormalizeHostname(t *testing.T) {
	cases := []struct {
		in, want string
		bad      bool
	}{
		{"  VM-TVI-01.RumahWeb.net ", "vm-tvi-01.rumahweb.net", false},
		{"vm-tvi-01.rumahweb.net.", "vm-tvi-01.rumahweb.net", false},
		{"", "", false},
		{"   ", "", false},
		{"localhost", "", true},
		{"-bad.example.net", "", true},
		{"bad-.example.net", "", true},
		{"under_score.example.net", "", true},
		{"two..dots.net", "", true},
		{"space in.example.net", "", true},
	}
	for _, c := range cases {
		got, issue := NormalizeHostname(&c.in)
		if c.bad {
			if issue == nil {
				t.Errorf("%q: want an issue", c.in)
			}
			continue
		}
		if issue != nil {
			t.Errorf("%q: unexpected issue %v", c.in, issue.Message)
			continue
		}
		if (got == nil) != (c.want == "") || (got != nil && *got != c.want) {
			t.Errorf("%q: got %v, want %q", c.in, got, c.want)
		}
	}
	long := ""
	for i := 0; i < 64; i++ {
		long += "a"
	}
	if _, issue := NormalizeHostname(ptr(long + ".example.net")); issue == nil {
		t.Error("a 64-character label must be refused")
	}
}
