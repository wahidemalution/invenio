// Package ipam holds the pure network arithmetic used by the IPAM handlers.
// Nothing here touches the database; the database still enforces every rule
// (ADR-0006), these helpers only produce the numbers and parse input.
package ipam

import (
	"errors"
	"math/big"
	"net/netip"
	"strings"
)

var (
	ErrNotPrefix   = errors.New("not a CIDR prefix")
	ErrHostBits    = errors.New("host bits are set")
	ErrNotAddress  = errors.New("not an IP address")
	ErrMappedIPv4  = errors.New("IPv4-mapped IPv6 is not accepted")
	ErrZone        = errors.New("zones are not accepted")
	ErrPrefixRange = errors.New("prefix length out of range")
)

// ParsePrefix accepts only canonical network prefixes: "192.0.2.0/24", never
// "192.0.2.5/24" and never IPv4-mapped IPv6 or zoned addresses.
func ParsePrefix(s string) (netip.Prefix, error) {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "/") {
		return netip.Prefix{}, ErrNotPrefix
	}
	p, err := netip.ParsePrefix(s)
	if err != nil {
		return netip.Prefix{}, ErrNotPrefix
	}
	if p.Addr().Zone() != "" {
		return netip.Prefix{}, ErrZone
	}
	if p.Addr().Is4In6() {
		return netip.Prefix{}, ErrMappedIPv4
	}
	if p.Bits() < 1 {
		return netip.Prefix{}, ErrPrefixRange
	}
	if p.Masked() != p {
		return netip.Prefix{}, ErrHostBits
	}
	return p, nil
}

// ParseAddress accepts a single host address without a prefix length.
func ParseAddress(s string) (netip.Addr, error) {
	s = strings.TrimSpace(s)
	if strings.Contains(s, "/") {
		return netip.Addr{}, ErrNotAddress
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Addr{}, ErrNotAddress
	}
	if a.Zone() != "" {
		return netip.Addr{}, ErrZone
	}
	if a.Is4In6() {
		return netip.Addr{}, ErrMappedIPv4
	}
	return a, nil
}

// Size is the number of addresses in the prefix, exactly (2^128 does not fit
// a float or a uint64).
func Size(p netip.Prefix) *big.Int {
	host := p.Addr().BitLen() - p.Bits()
	return new(big.Int).Lsh(big.NewInt(1), uint(host))
}

// Excluded is how many addresses of the prefix can never be assigned:
// network and broadcast for IPv4 up to /30, the subnet-router anycast address
// for IPv6 up to /126. /31, /32, /127 and /128 have no exclusions.
func Excluded(p netip.Prefix) int64 {
	if p.Addr().Is4() {
		if p.Bits() <= 30 {
			return 2
		}
		return 0
	}
	if p.Bits() <= 126 {
		return 1
	}
	return 0
}

// Usable is Size minus Excluded.
func Usable(p netip.Prefix) *big.Int {
	return new(big.Int).Sub(Size(p), big.NewInt(Excluded(p)))
}

// Last returns the highest address of the prefix.
func Last(p netip.Prefix) netip.Addr {
	b := p.Masked().Addr().AsSlice()
	bits := p.Bits()
	for i := range b {
		for bit := 0; bit < 8; bit++ {
			if i*8+bit >= bits {
				b[i] |= 1 << (7 - bit)
			}
		}
	}
	a, _ := netip.AddrFromSlice(b)
	return a
}

// UsableRange returns the first and last assignable address.
func UsableRange(p netip.Prefix) (first, last netip.Addr) {
	first, last = p.Masked().Addr(), Last(p)
	if Excluded(p) == 2 {
		return first.Next(), last.Prev()
	}
	if Excluded(p) == 1 {
		return first.Next(), last
	}
	return first, last
}

// Contains reports whether the address is inside the prefix and assignable.
func Assignable(p netip.Prefix, a netip.Addr) bool {
	if !p.Contains(a) {
		return false
	}
	first, last := UsableRange(p)
	return a.Compare(first) >= 0 && a.Compare(last) <= 0
}

// Percent returns used/total*100 rounded to two decimals, or false when total is zero.
func Percent(used, total *big.Int) (float64, bool) {
	if total.Sign() == 0 {
		return 0, false
	}
	r := new(big.Rat).SetFrac(new(big.Int).Mul(used, big.NewInt(10000)), total)
	f, _ := r.Float64()
	// f is hundredths of a percent; round half up to an integer first.
	return float64(int64(f+0.5)) / 100, true
}
