package process

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// Review M5 #6: background loops (poller, maintainer) must finish their
// cleanup, such as logging out of BMC sessions, before the pool closes.
func TestBackgroundWaitsForLoops(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var bg Background
	var cleaned atomic.Bool
	bg.Go(func() {
		<-ctx.Done()
		time.Sleep(50 * time.Millisecond) // cleanup after cancel
		cleaned.Store(true)
	})
	cancel()
	if !bg.Wait(2 * time.Second) {
		t.Fatal("Wait timed out")
	}
	if !cleaned.Load() {
		t.Fatal("Wait returned before the loop finished its cleanup")
	}
}

func TestBackgroundWaitIsBounded(t *testing.T) {
	var bg Background
	block := make(chan struct{})
	defer close(block)
	bg.Go(func() { <-block })
	start := time.Now()
	if bg.Wait(50 * time.Millisecond) {
		t.Fatal("Wait reported done for a loop that never returned")
	}
	if time.Since(start) > time.Second {
		t.Fatal("Wait not bounded")
	}
}
