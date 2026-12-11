// Package monitoring holds the pure rules of the monitoring engine
// (ADR-0008): intervals, freshness, backoff, component reconciliation,
// event fingerprints and energy maths. It does no I/O.
package monitoring

import "time"

const (
	Fresh         = "fresh"
	Stale         = "stale"
	NeverObserved = "never_observed"

	// FreshnessGrace is added to 3 × interval before data counts as stale.
	FreshnessGrace = 30 * time.Second
	// MaxBackoff caps the delay after repeated failures.
	MaxBackoff = 10 * time.Minute
	// AuthPause is how long an endpoint rests after its credential failed.
	AuthPause = 15 * time.Minute
)

var intervals = map[string]time.Duration{
	"state":      30 * time.Second,
	"telemetry":  60 * time.Second,
	"components": 5 * time.Minute,
	"events":     60 * time.Second,
}

// Interval returns the poll interval of a group, or 0 for an unknown one.
func Interval(group string) time.Duration { return intervals[group] }

// Freshness classifies data last read successfully at last.
func Freshness(last *time.Time, group string, now time.Time) string {
	if last == nil {
		return NeverObserved
	}
	iv := Interval(group)
	if iv == 0 {
		return Stale
	}
	if now.Sub(*last) <= 3*iv+FreshnessGrace {
		return Fresh
	}
	return Stale
}

// NextDue schedules the next run: interval ±10 % jitter after a success;
// interval × 2^failures (max 10 min, same jitter) after failures. Missed
// ticks are never made up. rnd returns a value in [0, 1).
func NextDue(now time.Time, group string, failures int, rnd func() float64) time.Time {
	d := Interval(group)
	for i := 0; i < failures && d < MaxBackoff; i++ {
		d *= 2
	}
	if d > MaxBackoff {
		d = MaxBackoff
	}
	jitter := time.Duration((rnd()*0.2 - 0.1) * float64(d))
	if failures > 0 && d == MaxBackoff && jitter > 0 {
		jitter = -jitter
	}
	return now.Add(d + jitter)
}
