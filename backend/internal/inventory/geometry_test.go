package inventory

import "testing"

func TestCheckBounds(t *testing.T) {
	tests := []struct {
		name                string
		rack, start, height int32
		wantErr             bool
	}{
		{"top unit", 42, 42, 1, false},
		{"2U at 10", 42, 10, 2, false},
		{"exact fit", 42, 41, 2, false},
		{"one over", 42, 42, 2, true},
		{"start zero", 42, 0, 1, true},
		{"negative start", 42, -3, 1, true},
		{"zero height", 42, 5, 0, true},
		{"taller than rack", 10, 1, 11, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := CheckBounds(tt.rack, tt.start, tt.height)
			if (err != nil) != tt.wantErr {
				t.Fatalf("CheckBounds(%d,%d,%d) = %v, wantErr %v", tt.rack, tt.start, tt.height, err, tt.wantErr)
			}
			if err != nil && (err.Code != "rack_out_of_bounds" || err.Kind != KindInvalid) {
				t.Fatalf("wrong error %+v", err)
			}
		})
	}
}

func TestSpanHalfOpen(t *testing.T) {
	s := NewSpan(10, 2)
	if s.Start != 10 || s.End != 11 {
		t.Fatalf("U10 + 2U must be U10..U11, got %+v", s)
	}
}

func TestResolveDeviceFace(t *testing.T) {
	tests := []struct {
		name      string
		depth     string
		allowHalf bool
		requested string
		want      string
		wantCode  string
	}{
		{"default is full", "full", false, "", FaceFull, ""},
		{"full requested", "half", true, "full", FaceFull, ""},
		{"full-depth cannot take one lane", "full", true, "front", "", "face_not_allowed"},
		{"half-depth, policy off", "half", false, "rear", "", "face_not_allowed"},
		{"half-depth, policy on, front", "half", true, "front", FaceFront, ""},
		{"half-depth, policy on, rear", "half", true, "rear", FaceRear, ""},
		{"unknown face", "half", true, "side", "", "validation_failed"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ResolveDeviceFace(tt.depth, tt.allowHalf, tt.requested)
			if tt.wantCode != "" {
				if err == nil || err.Code != tt.wantCode {
					t.Fatalf("want error %q, got %v", tt.wantCode, err)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("got %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

func TestLanes(t *testing.T) {
	if l := Lanes(FaceFull); len(l) != 2 || l[0] != FaceFront || l[1] != FaceRear {
		t.Fatalf("full must cover both lanes, got %v", l)
	}
	if l := Lanes(FaceRear); len(l) != 1 || l[0] != FaceRear {
		t.Fatalf("rear lane, got %v", l)
	}
}
