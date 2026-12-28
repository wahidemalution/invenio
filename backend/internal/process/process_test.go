package process

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestHealthStallsWithoutBeat(t *testing.T) {
	now := time.Unix(1000, 0)
	h := &Health{maxAge: 30 * time.Second, now: func() time.Time { return now }}
	h.Beat()
	if !h.Live() {
		t.Fatal("fresh beat should be live")
	}
	now = now.Add(31 * time.Second)
	if h.Live() {
		t.Fatal("stale beat should not be live")
	}
	rec := httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health/live", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestHeartbeatOnlyMarksOnSuccess(t *testing.T) {
	now := time.Unix(1000, 0)
	h := &Health{maxAge: time.Second, now: func() time.Time { return now }}
	h.Beat()
	now = now.Add(5 * time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	var calls atomic.Int32
	Heartbeat(ctx, time.Millisecond, h, func(context.Context) error {
		if calls.Add(1) >= 3 {
			cancel()
		}
		return errors.New("db down")
	})
	if h.Live() {
		t.Fatal("failed heartbeats must not mark live")
	}
}

func TestServeShutsDownOnCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	srv := NewServer("127.0.0.1:0", http.NotFoundHandler())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, discardLogger(), srv, time.Second) }()
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("serve returned %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("server did not shut down")
	}
}
