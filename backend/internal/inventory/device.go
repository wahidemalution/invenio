package inventory

import (
	"strings"
	"unicode/utf8"
)

// FieldIssue is one validation problem, safe to show to the user.
type FieldIssue struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

var lifecycles = map[string]bool{"planned": true, "active": true, "maintenance": true, "decommissioned": true}

// DeviceFields are the editable attributes of a device, shared by the API and
// the CSV import so both apply the same rules.
type DeviceFields struct {
	Name           string
	AssetTag       *string
	SerialNumber   *string
	SerialVerified bool
	Lifecycle      string
	OwnerLabel     *string
	MountingNote   *string
	Notes          *string
}

func trimPtr(p *string) *string {
	if p == nil {
		return nil
	}
	s := strings.TrimSpace(*p)
	if s == "" {
		return nil
	}
	return &s
}

func tooLong(p *string, max int) bool { return p != nil && utf8.RuneCountInString(*p) > max }

// Normalize trims and validates in place. Empty optional strings become nil
// so "" never reaches a unique index. A serial is never invented: verified
// without a serial is rejected.
func (f *DeviceFields) Normalize() []FieldIssue {
	var out []FieldIssue
	add := func(field, code, msg string) { out = append(out, FieldIssue{Field: field, Code: code, Message: msg}) }

	f.Name = strings.TrimSpace(f.Name)
	f.AssetTag, f.SerialNumber = trimPtr(f.AssetTag), trimPtr(f.SerialNumber)
	f.OwnerLabel, f.MountingNote, f.Notes = trimPtr(f.OwnerLabel), trimPtr(f.MountingNote), trimPtr(f.Notes)
	if f.Lifecycle == "" {
		f.Lifecycle = "planned"
	}
	if n := utf8.RuneCountInString(f.Name); n < 1 || n > 200 {
		add("name", "validation_failed", "Name must be 1 to 200 characters.")
	}
	if tooLong(f.AssetTag, 64) {
		add("asset_tag", "validation_failed", "Asset tag must be at most 64 characters.")
	}
	if tooLong(f.SerialNumber, 128) {
		add("serial_number", "validation_failed", "Serial number must be at most 128 characters.")
	}
	if tooLong(f.OwnerLabel, 200) {
		add("owner_label", "validation_failed", "Owner label must be at most 200 characters.")
	}
	if tooLong(f.MountingNote, 500) {
		add("mounting_note", "validation_failed", "Mounting note must be at most 500 characters.")
	}
	if tooLong(f.Notes, 2000) {
		add("notes", "validation_failed", "Notes must be at most 2000 characters.")
	}
	if !lifecycles[f.Lifecycle] || f.Lifecycle == "decommissioned" {
		add("lifecycle", "validation_failed", "Lifecycle must be planned, active or maintenance. Use archive to decommission.")
	}
	if f.SerialVerified && f.SerialNumber == nil {
		add("serial_verified", "validation_failed", "A serial cannot be verified without a serial number.")
	}
	return out
}

// FreeUnits counts units with nothing on either lane. spans are the inclusive
// U ranges of every placement and active reservation, whatever their lane.
func FreeUnits(rackHeight int32, spans []Span) int32 {
	if rackHeight <= 0 {
		return 0
	}
	taken := make([]bool, rackHeight+1)
	for _, s := range spans {
		for u := max(s.Start, 1); u <= min(s.End, rackHeight); u++ {
			taken[u] = true
		}
	}
	var free int32
	for u := int32(1); u <= rackHeight; u++ {
		if !taken[u] {
			free++
		}
	}
	return free
}
