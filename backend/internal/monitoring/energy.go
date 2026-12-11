package monitoring

import (
	"sort"
	"time"
)

// Point is one stored sample. OK is false for an invalid reading, which
// is never interpolated across.
type Point struct {
	At    time.Time
	Value *float64
	OK    bool
}

// EnergyGapFactor: adjacent samples further apart than this many poll
// intervals are a gap, not a segment (ADR-0008).
const EnergyGapFactor = 2.5

// EnergyWh integrates watts over [from, to) with the trapezoid rule
// between adjacent valid points no more than maxGap apart. Segments are
// clipped at the window edges (linear interpolation) and nothing is
// extrapolated. covered is the time actually integrated.
func EnergyWh(points []Point, maxGap time.Duration, from, to time.Time) (wh float64, covered time.Duration) {
	pts := append([]Point(nil), points...)
	sort.Slice(pts, func(i, j int) bool { return pts[i].At.Before(pts[j].At) })
	var ws float64
	for i := 1; i < len(pts); i++ {
		a, b := pts[i-1], pts[i]
		if !a.OK || !b.OK || a.Value == nil || b.Value == nil {
			continue
		}
		span := b.At.Sub(a.At)
		if span <= 0 || span > maxGap {
			continue
		}
		s, e := maxTime(a.At, from), minTime(b.At, to)
		if !e.After(s) {
			continue
		}
		at := func(t time.Time) float64 {
			return *a.Value + (*b.Value-*a.Value)*float64(t.Sub(a.At))/float64(span)
		}
		d := e.Sub(s)
		ws += (at(s) + at(e)) / 2 * d.Seconds()
		covered += d
	}
	return ws / 3600, covered
}

// Summary of the valid points inside one bucket; empty buckets have null
// statistics, never 0.
type Summary struct {
	Count         int
	Min, Max, Avg *float64
}

func Summarize(points []Point, from, to time.Time) Summary {
	var s Summary
	var sum float64
	for _, p := range points {
		if !p.OK || p.Value == nil || p.At.Before(from) || !p.At.Before(to) {
			continue
		}
		v := *p.Value
		if s.Count == 0 {
			s.Min, s.Max = ptrF(v), ptrF(v)
		}
		if v < *s.Min {
			*s.Min = v
		}
		if v > *s.Max {
			*s.Max = v
		}
		sum += v
		s.Count++
	}
	if s.Count > 0 {
		s.Avg = ptrF(sum / float64(s.Count))
	}
	return s
}

func ptrF(v float64) *float64 { return &v }

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
