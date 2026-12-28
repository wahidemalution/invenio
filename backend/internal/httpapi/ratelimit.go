package httpapi

import (
	"sync"
	"time"
)

// limiter is a fixed-window counter keyed by string. It is in-process only,
// which is enough for the single API instance in the MVP. Entries expire with
// their window so memory stays bounded by active keys.
type limiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	entries map[string]*window
	now     func() time.Time
	maxKeys int
}

type window struct {
	start time.Time
	count int
}

func newLimiter(limit int, per time.Duration) *limiter {
	return &limiter{limit: limit, window: per, entries: map[string]*window{}, now: time.Now, maxKeys: 100_000}
}

// Allow records one event for key and reports whether it is within limit.
func (l *limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.entries) >= l.maxKeys {
		l.sweep(now)
	}
	e, ok := l.entries[key]
	if !ok || now.Sub(e.start) >= l.window {
		if len(l.entries) >= l.maxKeys {
			return false // fail closed under key flooding
		}
		l.entries[key] = &window{start: now, count: 1}
		return true
	}
	e.count++
	return e.count <= l.limit
}

// Reset clears key, e.g. after a successful login.
func (l *limiter) Reset(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

func (l *limiter) sweep(now time.Time) {
	for k, e := range l.entries {
		if now.Sub(e.start) >= l.window {
			delete(l.entries, k)
		}
	}
}
