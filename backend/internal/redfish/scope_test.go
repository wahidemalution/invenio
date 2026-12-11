package redfish

import (
	"errors"
	"net/netip"
	"net/url"
	"testing"
)

func TestValidateTarget(t *testing.T) {
	// Deliberately over-broad prefixes: forbidden classes must be refused
	// even when an operator approved a CIDR that covers them.
	scope := StaticScope([]netip.Prefix{
		netip.MustParsePrefix("192.0.2.0/24"),
		netip.MustParsePrefix("0.0.0.0/0"),
		netip.MustParsePrefix("::/0"),
	}, 443)
	narrow := StaticScope([]netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}, 443)
	cases := []struct {
		name  string
		ap    string
		scope Scope
		want  error
	}{
		{"in scope", "192.0.2.11:443", narrow, nil},
		{"outside cidr", "198.51.100.1:443", narrow, ErrOutOfScope},
		{"wrong port", "192.0.2.11:8443", narrow, ErrOutOfScope},
		{"loopback v4", "127.0.0.1:443", scope, ErrForbiddenAddress},
		{"loopback v6", "[::1]:443", scope, ErrForbiddenAddress},
		{"metadata", "169.254.169.254:443", scope, ErrForbiddenAddress},
		{"link-local v6", "[fe80::1]:443", scope, ErrForbiddenAddress},
		{"multicast", "224.0.0.1:443", scope, ErrForbiddenAddress},
		{"unspecified", "0.0.0.0:443", scope, ErrForbiddenAddress},
		{"this network", "0.1.2.3:443", scope, ErrForbiddenAddress},
		{"broadcast", "255.255.255.255:443", scope, ErrForbiddenAddress},
		{"v4-mapped", "[::ffff:192.0.2.11]:443", scope, ErrForbiddenAddress},
		{"port zero", "192.0.2.11:0", scope, ErrForbiddenAddress},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := ValidateTarget(netip.MustParseAddrPort(c.ap), c.scope)
			if !errors.Is(err, c.want) && !(c.want == nil && err == nil) {
				t.Fatalf("ValidateTarget(%s) = %v, want %v", c.ap, err, c.want)
			}
		})
	}
}

func TestLinkValidation(t *testing.T) {
	base, _ := url.Parse("https://192.0.2.11:443")
	ok := map[string]string{
		"/redfish/v1/Systems/1":                         "https://192.0.2.11:443/redfish/v1/Systems/1",
		"/redfish/v1/Systems/System.Embedded.1":         "https://192.0.2.11:443/redfish/v1/Systems/System.Embedded.1",
		"/redfish/v1/Chassis/1/Power#/PowerSupplies/0":  "https://192.0.2.11:443/redfish/v1/Chassis/1/Power",
		"/redfish/v1/Systems/1/LogServices/SEL/Entries?$skip=50": "https://192.0.2.11:443/redfish/v1/Systems/1/LogServices/SEL/Entries?$skip=50",
		"/redfish/v1":                                   "https://192.0.2.11:443/redfish/v1",
	}
	for ref, want := range ok {
		u, err := ResolveLink(base, ref)
		if err != nil || u.String() != want {
			t.Errorf("ResolveLink(%q) = %v, %v; want %s", ref, u, err, want)
		}
	}
	bad := []string{
		"https://192.0.2.11/redfish/v1/Systems/1", // absolute, even same host
		"https://198.51.100.9/redfish/v1/Systems/1",
		"//evil.example/redfish/v1",
		"/redfish/v1/../../etc/passwd",
		"/redfish/v1/Systems/./1",
		"/redfish/v1/%2e%2e/x",
		"/redfish/v1/Systems%2f..%2f..%2fx",
		"/redfish/v1\\..\\x",
		"/other/v1",
		"/redfish/v10/Systems",
		"Systems/1",
		"https://user:pass@192.0.2.11/redfish/v1",
		"",
		"/redfish/v1/Systems/1\x00",
	}
	for _, ref := range bad {
		if u, err := ResolveLink(base, ref); !errors.Is(err, ErrBadLink) {
			t.Errorf("ResolveLink(%q) = %v, %v; want ErrBadLink", ref, u, err)
		}
	}
}
