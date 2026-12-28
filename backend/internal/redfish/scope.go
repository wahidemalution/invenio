// Package redfish talks to BMCs over Redfish: scope-checked TLS transport,
// sessions, discovery and vendor adapters (plan section 8, ADR-0007).
// Only the collector process uses it.
package redfish

import (
	"errors"
	"net/netip"
	"net/url"
	"path"
	"strings"
)

var (
	ErrOutOfScope       = errors.New("redfish: target outside approved management scope")
	ErrForbiddenAddress = errors.New("redfish: target address class is never allowed")
	ErrBadLink          = errors.New("redfish: resource link refused")
)

// Scope is the egress allowlist: approved management CIDRs and ports.
type Scope interface {
	Allows(ap netip.AddrPort) bool
}

type staticScope struct {
	prefixes []netip.Prefix
	port     uint16
}

// StaticScope allows addresses inside any prefix on one port. Port 0 means
// any port; production scopes always carry the CIDR's port.
func StaticScope(prefixes []netip.Prefix, port uint16) Scope {
	return staticScope{prefixes: append([]netip.Prefix(nil), prefixes...), port: port}
}

func (s staticScope) Allows(ap netip.AddrPort) bool {
	if s.port != 0 && ap.Port() != s.port {
		return false
	}
	for _, p := range s.prefixes {
		if p.Contains(ap.Addr()) {
			return true
		}
	}
	return false
}

var (
	thisNetwork = netip.MustParsePrefix("0.0.0.0/8")
	broadcast   = netip.MustParseAddr("255.255.255.255")
)

// forbidden reports address classes that are refused even when an approved
// CIDR covers them (plan 8.1).
func forbidden(a netip.Addr, allowLoopback bool) bool {
	switch {
	case !a.IsValid(), a.Zone() != "", a.Is4In6():
		return true
	case a.IsLoopback():
		return !allowLoopback
	case a.IsUnspecified(), a.IsLinkLocalUnicast(), a.IsLinkLocalMulticast(),
		a.IsInterfaceLocalMulticast(), a.IsMulticast():
		return true
	case a.Is4() && (thisNetwork.Contains(a) || a == broadcast):
		return true
	}
	return false
}

// ValidateTarget checks an enrolled BMC address before any connection.
func ValidateTarget(ap netip.AddrPort, s Scope) error {
	return validateTarget(ap, s, false)
}

func validateTarget(ap netip.AddrPort, s Scope, allowLoopback bool) error {
	if ap.Port() == 0 || forbidden(ap.Addr(), allowLoopback) {
		return ErrForbiddenAddress
	}
	if s == nil || !s.Allows(ap) {
		return ErrOutOfScope
	}
	return nil
}

// BaseURL is the only origin a client for ap may contact. Always HTTPS.
func BaseURL(ap netip.AddrPort) *url.URL {
	return &url.URL{Scheme: "https", Host: ap.String()}
}

// ResolveLink accepts a resource link from a Redfish payload only if it is a
// path-absolute reference under /redfish/v1 without traversal or encoded
// separators, and resolves it against base. Fragments (#/PowerSupplies/0)
// are dropped; a query is kept for paging links.
func ResolveLink(base *url.URL, ref string) (*url.URL, error) {
	if ref == "" || len(ref) > 2048 || !strings.HasPrefix(ref, "/redfish/v1") || strings.HasPrefix(ref, "//") {
		return nil, ErrBadLink
	}
	for _, c := range ref {
		if c < 0x21 || c == 0x7f || c == '\\' {
			return nil, ErrBadLink
		}
	}
	lower := strings.ToLower(ref)
	for _, enc := range []string{"%2e", "%2f", "%5c", "%00"} {
		if strings.Contains(lower, enc) {
			return nil, ErrBadLink
		}
	}
	u, err := url.Parse(ref)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil || u.Opaque != "" {
		return nil, ErrBadLink
	}
	if u.Path != "/redfish/v1" && !strings.HasPrefix(u.Path, "/redfish/v1/") {
		return nil, ErrBadLink
	}
	if path.Clean(u.Path) != strings.TrimSuffix(u.Path, "/") && path.Clean(u.Path) != u.Path {
		return nil, ErrBadLink
	}
	for _, seg := range strings.Split(u.Path, "/") {
		if seg == "." || seg == ".." {
			return nil, ErrBadLink
		}
	}
	u.Fragment, u.RawFragment = "", ""
	return base.ResolveReference(u), nil
}
