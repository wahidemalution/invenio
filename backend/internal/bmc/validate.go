// Package bmc holds the BMC onboarding rules shared by the API and the
// collector: input validation and the identity rule (ADR-0007). It performs
// no I/O.
package bmc

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"net/netip"
	"strings"
)

var (
	ErrNotCanonical = errors.New("bmc: not a canonical network")
	ErrTooBroad     = errors.New("bmc: network too broad")
	ErrForbidden    = errors.New("bmc: address class never allowed")
	ErrBadHost      = errors.New("bmc: host must be an IP address")
	ErrBadPin       = errors.New("bmc: pin must be 64 hex digits and not zero")
	ErrBadCA        = errors.New("bmc: CA bundle has no valid certificate")
)

const maxCAPEM = 65536

// ParseHost accepts an IPv4 or IPv6 literal without zone, prefix or
// IPv4-mapped form.
func ParseHost(s string) (netip.Addr, error) {
	a, err := netip.ParseAddr(strings.TrimSpace(s))
	if err != nil || a.Zone() != "" || a.Is4In6() {
		return netip.Addr{}, ErrBadHost
	}
	return a, nil
}

// ParsePin normalises an SPKI SHA-256 pin given as hex, optionally with
// colons or spaces.
func ParsePin(s string) ([32]byte, error) {
	var out [32]byte
	clean := strings.NewReplacer(":", "", " ", "").Replace(strings.TrimSpace(s))
	b, err := hex.DecodeString(clean)
	if err != nil || len(b) != 32 {
		return out, ErrBadPin
	}
	copy(out[:], b)
	if out == ([32]byte{}) {
		return out, ErrBadPin
	}
	return out, nil
}

func HexPin(p [32]byte) string { return hex.EncodeToString(p[:]) }

// ParseCAPEM checks that the bundle holds at least one parseable
// certificate and returns the SHA-256 of the first one, for display.
func ParseCAPEM(s string) (string, error) {
	if len(s) == 0 || len(s) > maxCAPEM {
		return "", ErrBadCA
	}
	rest := []byte(s)
	var first string
	for {
		var blk *pem.Block
		blk, rest = pem.Decode(rest)
		if blk == nil {
			break
		}
		if blk.Type != "CERTIFICATE" {
			continue
		}
		if _, err := x509.ParseCertificate(blk.Bytes); err != nil {
			return "", ErrBadCA
		}
		if first == "" {
			sum := sha256.Sum256(blk.Bytes)
			first = hex.EncodeToString(sum[:])
		}
	}
	if first == "" {
		return "", ErrBadCA
	}
	return first, nil
}

// ValidateCIDR accepts a canonical network no broader than /8 (IPv4) or /32
// (IPv6) whose network address is not of a forbidden class.
func ValidateCIDR(s string) (netip.Prefix, error) {
	p, err := netip.ParsePrefix(strings.TrimSpace(s))
	if err != nil || p.Masked() != p || p.Addr().Zone() != "" {
		return netip.Prefix{}, ErrNotCanonical
	}
	a := p.Addr()
	if a.Is4In6() || a.IsLoopback() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() || a.IsMulticast() ||
		a.IsInterfaceLocalMulticast() || (a.IsUnspecified() && p.Bits() > 0) {
		return netip.Prefix{}, ErrForbidden
	}
	if (a.Is4() && p.Bits() < 8) || (a.Is6() && p.Bits() < 32) {
		return netip.Prefix{}, ErrTooBroad
	}
	return p, nil
}

// Identity check outcomes (ADR-0007 rule 6).
const (
	MatchOK                = "match"
	MatchMismatch          = "mismatch"
	MatchNoInventorySerial = "no_inventory_serial"
	MatchMultipleSystems   = "multiple_systems"
)

// System is the identity part of a discovered ComputerSystem.
type System struct {
	URI        string  `json:"uri"`
	Serial     *string `json:"serial"`
	ServiceTag *string `json:"service_tag"`
	UUID       *string `json:"uuid"`
}

type IdentityCheck struct {
	InventorySerial      *string `json:"inventory_serial"`
	DiscoveredSerial     *string `json:"discovered_serial"`
	DiscoveredServiceTag *string `json:"discovered_service_tag"`
	Match                string  `json:"match"`
}

func norm(p *string) string {
	if p == nil {
		return ""
	}
	return strings.ToUpper(strings.TrimSpace(*p))
}

// CheckIdentity compares the inventory serial with the discovered service
// tag or serial. It never resolves anything automatically except an exact
// match on a single system.
func CheckIdentity(inventorySerial *string, systems []System) IdentityCheck {
	ic := IdentityCheck{InventorySerial: inventorySerial}
	if len(systems) > 0 {
		ic.DiscoveredSerial, ic.DiscoveredServiceTag = systems[0].Serial, systems[0].ServiceTag
	}
	switch inv := norm(inventorySerial); {
	case len(systems) != 1:
		ic.Match = MatchMultipleSystems
	case inv == "":
		ic.Match = MatchNoInventorySerial
	case inv == norm(systems[0].ServiceTag) || inv == norm(systems[0].Serial):
		ic.Match = MatchOK
	default:
		ic.Match = MatchMismatch
	}
	return ic
}

// AdoptedSerial is the value copied into the inventory when an operator
// adopts the discovered identity: the service tag if known, else the serial.
func AdoptedSerial(s System) *string {
	if v := strings.TrimSpace(norm(s.ServiceTag)); v != "" {
		t := strings.TrimSpace(*s.ServiceTag)
		return &t
	}
	if norm(s.Serial) != "" {
		t := strings.TrimSpace(*s.Serial)
		return &t
	}
	return nil
}
