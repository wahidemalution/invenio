package ipam

import (
	"errors"
	"math/big"
	"net/netip"
	"testing"
)

func TestParsePrefix(t *testing.T) {
	tests := []struct {
		in   string
		want error
	}{
		{"192.0.2.0/24", nil},
		{" 2001:db8::/32 ", nil},
		{"192.0.2.5/24", ErrHostBits},
		{"2001:db8::1/64", ErrHostBits},
		{"192.0.2.0", ErrNotPrefix},
		{"nonsense/24", ErrNotPrefix},
		{"192.0.2.0/33", ErrNotPrefix},
		{"::ffff:192.0.2.0/120", ErrMappedIPv4},
		{"fe80::%eth0/64", ErrNotPrefix},
		{"0.0.0.0/0", ErrPrefixRange},
		{"192.0.2.7/32", nil},
		{"2001:db8::1/128", nil},
	}
	for _, tt := range tests {
		_, err := ParsePrefix(tt.in)
		if !errors.Is(err, tt.want) && !(tt.want == nil && err == nil) {
			t.Errorf("ParsePrefix(%q) = %v, want %v", tt.in, err, tt.want)
		}
	}
}

func TestParseAddress(t *testing.T) {
	for in, want := range map[string]error{
		"192.0.2.10": nil, "2001:db8::10": nil, "192.0.2.10/24": ErrNotAddress, "x": ErrNotAddress,
		"::ffff:192.0.2.10": ErrMappedIPv4, "fe80::1%eth0": ErrZone, "": ErrNotAddress,
	} {
		_, err := ParseAddress(in)
		if !errors.Is(err, want) && !(want == nil && err == nil) {
			t.Errorf("ParseAddress(%q) = %v, want %v", in, err, want)
		}
	}
}

func TestSizeUsableAndRange(t *testing.T) {
	tests := []struct {
		p           string
		size, usabl string
		first, last string
	}{
		{"192.0.2.0/24", "256", "254", "192.0.2.1", "192.0.2.254"},
		{"192.0.2.0/30", "4", "2", "192.0.2.1", "192.0.2.2"},
		{"192.0.2.0/31", "2", "2", "192.0.2.0", "192.0.2.1"},
		{"192.0.2.7/32", "1", "1", "192.0.2.7", "192.0.2.7"},
		{"10.0.0.0/8", "16777216", "16777214", "10.0.0.1", "10.255.255.254"},
		{"2001:db8::/64", "18446744073709551616", "18446744073709551615", "2001:db8::1", "2001:db8::ffff:ffff:ffff:ffff"},
		{"2001:db8::/127", "2", "2", "2001:db8::", "2001:db8::1"},
		{"2001:db8::5/128", "1", "1", "2001:db8::5", "2001:db8::5"},
		{"2001:db8::/32", "79228162514264337593543950336", "79228162514264337593543950335", "2001:db8::1", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"},
	}
	for _, tt := range tests {
		p := netip.MustParsePrefix(tt.p)
		if got := Size(p).String(); got != tt.size {
			t.Errorf("Size(%s) = %s, want %s", tt.p, got, tt.size)
		}
		if got := Usable(p).String(); got != tt.usabl {
			t.Errorf("Usable(%s) = %s, want %s", tt.p, got, tt.usabl)
		}
		f, l := UsableRange(p)
		if f.String() != tt.first || l.String() != tt.last {
			t.Errorf("UsableRange(%s) = %s..%s, want %s..%s", tt.p, f, l, tt.first, tt.last)
		}
	}
}

func TestAssignable(t *testing.T) {
	p := netip.MustParsePrefix("192.0.2.0/24")
	for a, want := range map[string]bool{"192.0.2.0": false, "192.0.2.1": true, "192.0.2.254": true, "192.0.2.255": false, "192.0.3.1": false} {
		if got := Assignable(p, netip.MustParseAddr(a)); got != want {
			t.Errorf("Assignable(%s) = %v, want %v", a, got, want)
		}
	}
	p6 := netip.MustParsePrefix("2001:db8::/64")
	if Assignable(p6, netip.MustParseAddr("2001:db8::")) || !Assignable(p6, netip.MustParseAddr("2001:db8::1")) {
		t.Error("IPv6 anycast address must be excluded and ::1 usable")
	}
}

func TestPercent(t *testing.T) {
	if _, ok := Percent(big.NewInt(1), big.NewInt(0)); ok {
		t.Error("zero total must give no percentage")
	}
	for _, tt := range []struct {
		used, total int64
		want        float64
	}{{0, 254, 0}, {127, 254, 50}, {1, 3, 33.33}, {2, 3, 66.67}, {254, 254, 100}} {
		got, ok := Percent(big.NewInt(tt.used), big.NewInt(tt.total))
		if !ok || got != tt.want {
			t.Errorf("Percent(%d,%d) = %v, want %v", tt.used, tt.total, got, tt.want)
		}
	}
}
