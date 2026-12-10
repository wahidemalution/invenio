package inventory

import "testing"

func sp(s string) *string { return &s }

func TestDeviceFieldsNormalize(t *testing.T) {
	tests := []struct {
		name       string
		in         DeviceFields
		wantFields []string
	}{
		{"minimal", DeviceFields{Name: " srv-1 "}, nil},
		{"empty name", DeviceFields{Name: "   "}, []string{"name"}},
		{"blank optionals become nil", DeviceFields{Name: "a", AssetTag: sp("  "), SerialNumber: sp("")}, nil},
		{"verified needs serial", DeviceFields{Name: "a", SerialVerified: true}, []string{"serial_verified"}},
		{"verified with blank serial", DeviceFields{Name: "a", SerialVerified: true, SerialNumber: sp(" ")}, []string{"serial_verified"}},
		{"verified with serial", DeviceFields{Name: "a", SerialVerified: true, SerialNumber: sp("ABC123")}, nil},
		{"decommissioned only via archive", DeviceFields{Name: "a", Lifecycle: "decommissioned"}, []string{"lifecycle"}},
		{"unknown lifecycle", DeviceFields{Name: "a", Lifecycle: "dead"}, []string{"lifecycle"}},
		{"long tag", DeviceFields{Name: "a", AssetTag: sp(string(make([]rune, 65)) + "x")}, []string{"asset_tag"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.name == "long tag" {
				r := make([]rune, 65)
				for i := range r {
					r[i] = 'x'
				}
				tt.in.AssetTag = sp(string(r))
			}
			issues := tt.in.Normalize()
			if len(issues) != len(tt.wantFields) {
				t.Fatalf("issues %+v, want fields %v", issues, tt.wantFields)
			}
			for i, f := range tt.wantFields {
				if issues[i].Field != f {
					t.Fatalf("issue %d field %q, want %q", i, issues[i].Field, f)
				}
			}
		})
	}
	f := DeviceFields{Name: "  x ", AssetTag: sp(" "), SerialNumber: sp("")}
	f.Normalize()
	if f.Name != "x" || f.AssetTag != nil || f.SerialNumber != nil || f.Lifecycle != "planned" {
		t.Fatalf("normalize did not clean: %+v", f)
	}
}

func TestFreeUnits(t *testing.T) {
	tests := []struct {
		name   string
		height int32
		spans  []Span
		want   int32
	}{
		{"empty rack", 42, nil, 42},
		{"2U + 1U", 42, []Span{NewSpan(10, 2), NewSpan(42, 1)}, 39},
		{"two lanes on same U count once", 10, []Span{NewSpan(5, 1), NewSpan(5, 1)}, 9},
		{"overlapping spans", 10, []Span{NewSpan(1, 4), NewSpan(3, 4)}, 4},
		{"span past top is clipped", 10, []Span{NewSpan(9, 5)}, 8},
		{"full", 4, []Span{NewSpan(1, 4)}, 0},
		{"zero height rack", 0, nil, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := FreeUnits(tt.height, tt.spans); got != tt.want {
				t.Fatalf("got %d, want %d", got, tt.want)
			}
		})
	}
}
