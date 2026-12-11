package monitoring

import (
	"math"
	"testing"
	"time"
)

func f(v float64) *float64 { return &v }

var t0 = mustTime("2026-12-01T00:00:00Z")

func series(n int, step time.Duration, w float64) []Point {
	out := make([]Point, n)
	for i := range out {
		out[i] = Point{At: t0.Add(time.Duration(i) * step), Value: f(w), OK: true}
	}
	return out
}

// T34: 300 W for 24 h is 7.2 kWh.
func TestEnergyConstant300W24h(t *testing.T) {
	pts := series(24*60+1, time.Minute, 300)
	wh, covered := EnergyWh(pts, 150*time.Second, t0, t0.Add(24*time.Hour))
	if math.Abs(wh-7200) > 0.001 || covered != 24*time.Hour {
		t.Fatalf("wh=%v covered=%v", wh, covered)
	}
}

// T35: a gap longer than 2.5 intervals is not integrated and not covered.
func TestEnergyGapNotIntegrated(t *testing.T) {
	pts := append(series(11, time.Minute, 300), series(1, 0, 300)...) // 0..10 min
	pts[11].At = t0.Add(20 * time.Minute)                             // 10 min gap
	pts = append(pts, Point{At: t0.Add(21 * time.Minute), Value: f(300), OK: true})
	wh, covered := EnergyWh(pts, 150*time.Second, t0, t0.Add(time.Hour))
	if covered != 11*time.Minute || math.Abs(wh-300*11.0/60) > 1e-9 {
		t.Fatalf("wh=%v covered=%v", wh, covered)
	}
}

func TestEnergyInvalidSkipped(t *testing.T) {
	pts := series(3, time.Minute, 120)
	pts[1] = Point{At: pts[1].At, OK: false}
	wh, covered := EnergyWh(pts, 150*time.Second, t0, t0.Add(time.Hour))
	if wh != 0 || covered != 0 {
		t.Fatalf("invalid middle point bridged: wh=%v covered=%v", wh, covered)
	}
}

func TestEnergySplitAtBucketEdges(t *testing.T) {
	// 0 W at 00:04, 600 W at 00:06: linear; the 00:05 edge splits it.
	pts := []Point{{At: t0.Add(4 * time.Minute), Value: f(0), OK: true}, {At: t0.Add(6 * time.Minute), Value: f(600), OK: true}}
	a, ca := EnergyWh(pts, 150*time.Second, t0, t0.Add(5*time.Minute))
	b, cb := EnergyWh(pts, 150*time.Second, t0.Add(5*time.Minute), t0.Add(10*time.Minute))
	// first half averages 150 W for 60 s, second half 450 W for 60 s
	if ca != time.Minute || cb != time.Minute || math.Abs(a-2.5) > 1e-9 || math.Abs(b-7.5) > 1e-9 {
		t.Fatalf("a=%v/%v b=%v/%v", a, ca, b, cb)
	}
}

func TestSummarize(t *testing.T) {
	pts := []Point{{At: t0, Value: f(10), OK: true}, {At: t0.Add(time.Minute), Value: f(30), OK: true},
		{At: t0.Add(2 * time.Minute), OK: false}, {At: t0.Add(5 * time.Minute), Value: f(99), OK: true}}
	s := Summarize(pts, t0, t0.Add(5*time.Minute))
	if s.Count != 2 || *s.Min != 10 || *s.Max != 30 || *s.Avg != 20 {
		t.Fatalf("%+v", s)
	}
	if e := Summarize(nil, t0, t0.Add(time.Minute)); e.Count != 0 || e.Min != nil || e.Avg != nil {
		t.Fatalf("empty bucket must be null, not 0: %+v", e)
	}
}
