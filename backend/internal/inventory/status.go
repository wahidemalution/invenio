package inventory

import (
	"regexp"
	"strings"
)

// Device status values (ADR-0017). Only offline is chosen by an operator;
// the others follow installation and hostname.
const (
	StatusPlanned        = "planned"
	StatusThreshold      = "threshold"
	StatusActive         = "active"
	StatusOffline        = "offline"
	StatusDecommissioned = "decommissioned"
)

// Statuses lists every stored status, for filters.
var Statuses = map[string]bool{StatusPlanned: true, StatusThreshold: true, StatusActive: true, StatusOffline: true, StatusDecommissioned: true}

// DeriveStatus is the status a device should have. Offline and decommissioned
// are kept: only an operator or archiving leaves them.
func DeriveStatus(current string, hostname *string, installed bool) string {
	switch {
	case current == StatusOffline || current == StatusDecommissioned:
		return current
	case hostname != nil:
		return StatusActive
	case installed:
		return StatusThreshold
	default:
		return StatusPlanned
	}
}

// OnlineStatus is the status a device returns to when Offline is cleared.
func OnlineStatus(hostname *string, installed bool) string {
	return DeriveStatus(StatusPlanned, hostname, installed)
}

var hostnamePattern = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// NormalizeHostname trims and lowercases. Empty means no hostname. The rule
// matches the database check: a fully qualified name of two or more labels.
func NormalizeHostname(raw *string) (*string, *FieldIssue) {
	if raw == nil {
		return nil, nil
	}
	h := strings.ToLower(strings.TrimSpace(*raw))
	h = strings.TrimSuffix(h, ".")
	if h == "" {
		return nil, nil
	}
	if len(h) > 253 || !hostnamePattern.MatchString(h) {
		return nil, &FieldIssue{Field: "hostname", Code: "validation_failed",
			Message: "Enter a full hostname such as vm-tvi-01.example.net: letters, digits and hyphens, separated by dots."}
	}
	return &h, nil
}
