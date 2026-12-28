package inventory

// Lane names. A "full" placement occupies both physical lanes.
const (
	FaceFront = "front"
	FaceRear  = "rear"
	FaceFull  = "full"
)

// Lanes returns the physical lanes a face occupies.
func Lanes(face string) []string {
	if face == FaceFull {
		return []string{FaceFront, FaceRear}
	}
	return []string{face}
}

// Span is the inclusive U range [Start, End] that start_u and height_u cover.
// start_u=10, height_u=2 is U10 and U11, stored as the range [10,12).
type Span struct{ Start, End int32 }

func NewSpan(startU, heightU int32) Span { return Span{Start: startU, End: startU + heightU - 1} }

// CheckBounds validates the span against the rack height.
func CheckBounds(rackHeight, startU, heightU int32) *Error {
	switch {
	case startU < 1:
		return newErr(KindInvalid, "rack_out_of_bounds", "Start U must be 1 or higher.",
			map[string]any{"start_u": startU, "height_u": heightU, "rack_height_u": rackHeight})
	case heightU < 1:
		return newErr(KindInvalid, "rack_out_of_bounds", "Height must be at least 1 U.",
			map[string]any{"start_u": startU, "height_u": heightU, "rack_height_u": rackHeight})
	case startU+heightU-1 > rackHeight:
		return newErr(KindInvalid, "rack_out_of_bounds", "The requested rack units are outside the rack.",
			map[string]any{"start_u": startU, "height_u": heightU, "rack_height_u": rackHeight})
	}
	return nil
}

// ResolveDeviceFace applies the depth policy (plan section 5.1). Full-depth
// devices always take both lanes. Half-depth devices may take one lane only
// when the site allows it; otherwise they are treated as full-depth.
func ResolveDeviceFace(depth string, siteAllowsHalf bool, requested string) (string, *Error) {
	switch requested {
	case "", FaceFull:
		return FaceFull, nil
	case FaceFront, FaceRear:
	default:
		return "", newErr(KindInvalid, "validation_failed", "Face must be front, rear or full.", map[string]any{"field": "face"})
	}
	if depth != "half" {
		return "", newErr(KindInvalid, "face_not_allowed", "A full-depth device occupies both front and rear.", map[string]any{"field": "face"})
	}
	if !siteAllowsHalf {
		return "", newErr(KindInvalid, "face_not_allowed", "This site does not allow half-depth placement; use full.", map[string]any{"field": "face"})
	}
	return requested, nil
}
