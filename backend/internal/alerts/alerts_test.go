package alerts

import (
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 12, 8, 0, 0, 0, time.UTC)

func cond(state State, at time.Time) Condition {
	return Condition{State: state, ObservedAt: at, Severity: "critical", Title: "x"}
}

func TestOpenOnBad(t *testing.T) {
	if d := Decide(nil, cond(Bad, t0)); d.Action != Open {
		t.Fatalf("got %v", d.Action)
	}
	for _, s := range []State{Healthy, Unknown} {
		if d := Decide(nil, cond(s, t0)); d.Action != None {
			t.Fatalf("%v without active alert: %v", s, d.Action)
		}
	}
}

func TestTouchKeepsAckStatus(t *testing.T) {
	a := &Active{Status: "acknowledged", Severity: "critical"}
	d := Decide(a, cond(Bad, t0))
	if d.Action != Touch || d.HealthyStreak != 0 {
		t.Fatalf("%+v", d)
	}
}

// T41: missing or stale data never resolves; two fresh healthy
// observations, each newer than the last counted, do.
func TestResolveNeedsTwoFreshHealthy(t *testing.T) {
	a := &Active{Status: "open", Severity: "critical"}
	if d := Decide(a, cond(Unknown, t0)); d.Action != None {
		t.Fatalf("unknown: %+v", d)
	}
	d := Decide(a, cond(Healthy, t0))
	if d.Action != Count || d.HealthyStreak != 1 {
		t.Fatalf("first healthy: %+v", d)
	}
	a.HealthyStreak, a.LastObservedAt = d.HealthyStreak, &t0
	if d := Decide(a, cond(Healthy, t0)); d.Action != None {
		t.Fatalf("same observation counted twice: %+v", d)
	}
	if d := Decide(a, cond(Unknown, t0.Add(time.Minute))); d.Action != None {
		t.Fatalf("unknown after healthy: %+v", d)
	}
	d = Decide(a, cond(Healthy, t0.Add(time.Minute)))
	if d.Action != Resolve || d.HealthyStreak != 2 {
		t.Fatalf("second healthy: %+v", d)
	}
}

func TestBadResetsStreak(t *testing.T) {
	a := &Active{Status: "open", Severity: "warning", HealthyStreak: 1, LastObservedAt: &t0}
	d := Decide(a, cond(Bad, t0.Add(time.Minute)))
	if d.Action != Touch || d.HealthyStreak != 0 {
		t.Fatalf("%+v", d)
	}
}
