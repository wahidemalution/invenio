package monitoring

import (
	"testing"
	"time"
)

func TestFreshness(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	at := func(ago time.Duration) *time.Time { v := now.Add(-ago); return &v }
	cases := []struct {
		name  string
		last  *time.Time
		group string
		want  string
	}{
		{"never", nil, "state", NeverObserved},
		{"recent state", at(89 * time.Second), "state", Fresh},
		{"deadline is 3x interval plus 30s", at(120 * time.Second), "state", Fresh},
		{"past deadline", at(121 * time.Second), "state", Stale},
		{"components five minutes", at(15 * time.Minute), "components", Fresh},
		{"components stale", at(16 * time.Minute), "components", Stale},
		{"unknown group is stale", at(time.Second), "firmware", Stale},
	}
	for _, c := range cases {
		if got := Freshness(c.last, c.group, now); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

func TestNextDueJitterAndBackoff(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	for _, r := range []float64{0, 0.5, 0.999} {
		d := NextDue(now, "telemetry", 0, func() float64 { return r }).Sub(now)
		if d < 54*time.Second || d > 66*time.Second {
			t.Errorf("jitter r=%v gave %v", r, d)
		}
	}
	mid := func() float64 { return 0.5 }
	if d := NextDue(now, "telemetry", 3, mid).Sub(now); d != 8*time.Minute {
		t.Errorf("3 failures: %v, want 8m", d)
	}
	if d := NextDue(now, "state", 10, mid).Sub(now); d != 10*time.Minute {
		t.Errorf("cap: %v, want 10m", d)
	}
	if d := NextDue(now, "components", 0, mid).Sub(now); d != 5*time.Minute {
		t.Errorf("components: %v", d)
	}
}
