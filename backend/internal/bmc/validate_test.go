package bmc

import (
	"errors"
	"net/netip"
	"strings"
	"testing"

	"invenio/backend/internal/redfish/testpki"
)

func TestParseHost(t *testing.T) {
	for _, ok := range []string{"192.0.2.11", "2001:db8::11", " 192.0.2.12 "} {
		if _, err := ParseHost(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "::ffff:192.0.2.11", "192.0.2.11/32", "bmc.example", "fe80::1%eth0", "192.0.2.256"} {
		if _, err := ParseHost(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParsePin(t *testing.T) {
	want := strings.Repeat("ab", 32)
	for _, in := range []string{want, strings.ToUpper(want), strings.TrimSuffix(strings.Repeat("AB:", 32), ":"), strings.TrimSpace(strings.Repeat("ab ", 32))} {
		p, err := ParsePin(in)
		if err != nil || HexPin(p) != want {
			t.Errorf("%q -> %x %v", in, p, err)
		}
	}
	for _, bad := range []string{"", "abc", strings.Repeat("0", 64), strings.Repeat("zz", 32), strings.Repeat("ab", 33)} {
		if _, err := ParsePin(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestParseCAPEM(t *testing.T) {
	p, err := testpki.New(netip.MustParseAddr("192.0.2.11"))
	if err != nil {
		t.Fatal(err)
	}
	sum, err := ParseCAPEM(string(p.CAPEM))
	if err != nil || len(sum) != 64 {
		t.Fatalf("valid CA: %q %v", sum, err)
	}
	for _, bad := range []string{"", "not pem", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n", strings.Repeat("a", 70000)} {
		if _, err := ParseCAPEM(bad); err == nil {
			t.Errorf("bad CA accepted: %.20q", bad)
		}
	}
}

func TestValidateCIDR(t *testing.T) {
	cases := map[string]error{
		"192.0.2.0/24":    nil,
		"10.0.0.0/8":      nil,
		"2001:db8:1::/48": nil,
		"192.0.2.5/24":    ErrNotCanonical,
		"10.0.0.0/7":      ErrTooBroad,
		"0.0.0.0/0":       ErrTooBroad,
		"2001:db8::/31":   ErrTooBroad,
		"127.0.0.0/8":     ErrForbidden,
		"169.254.0.0/16":  ErrForbidden,
		"224.0.0.0/8":     ErrForbidden,
		"fe80::/64":       ErrForbidden,
		"::ffff:0:0/96":   ErrForbidden,
		"nonsense":        ErrNotCanonical,
	}
	for in, want := range cases {
		_, err := ValidateCIDR(in)
		if !errors.Is(err, want) && !(want == nil && err == nil) {
			t.Errorf("%s: got %v want %v", in, err, want)
		}
	}
}

func s(v string) *string { return &v }

func TestCheckIdentity(t *testing.T) {
	one := []System{{URI: "/redfish/v1/Systems/1", Serial: s("SYNTH-0009"), ServiceTag: s("SYNTH9A")}}
	cases := []struct {
		name      string
		inventory *string
		systems   []System
		want      string
	}{
		{"service tag match", s("synth9a "), one, MatchOK},
		{"serial match", s("SYNTH-0009"), one, MatchOK},
		{"mismatch", s("OTHER"), one, MatchMismatch},
		{"no inventory serial", nil, one, MatchNoInventorySerial},
		{"two systems", s("SYNTH9A"), append(one, System{URI: "/redfish/v1/Systems/2"}), MatchMultipleSystems},
		{"no discovered identity", s("SYNTH9A"), []System{{URI: "/redfish/v1/Systems/1"}}, MatchMismatch},
	}
	for _, c := range cases {
		got := CheckIdentity(c.inventory, c.systems)
		if got.Match != c.want {
			t.Errorf("%s: %s, want %s", c.name, got.Match, c.want)
		}
	}
	if got := CheckIdentity(s("x"), one); got.DiscoveredServiceTag == nil || *got.DiscoveredServiceTag != "SYNTH9A" {
		t.Errorf("discovered tag not reported: %+v", got)
	}
}

func TestAdoptedSerialPrefersServiceTag(t *testing.T) {
	if got := AdoptedSerial(System{Serial: s("SYNTH-0009"), ServiceTag: s("SYNTH9A")}); got == nil || *got != "SYNTH9A" {
		t.Fatalf("got %v", got)
	}
	if got := AdoptedSerial(System{Serial: s("SYNTH-000B")}); got == nil || *got != "SYNTH-000B" {
		t.Fatalf("got %v", got)
	}
	if AdoptedSerial(System{}) != nil {
		t.Fatal("invented a serial")
	}
}
