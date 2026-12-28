package process

import (
	"sync"
	"time"
)

// Background tracks long-running loops of a process so shutdown can wait
// for their cleanup (for example BMC session logout) before shared
// resources such as the database pool are closed.
type Background struct{ wg sync.WaitGroup }

// Go runs fn in a goroutine tracked by Wait.
func (b *Background) Go(fn func()) {
	b.wg.Add(1)
	go func() {
		defer b.wg.Done()
		fn()
	}()
}

// Wait blocks until every loop has returned or timeout passes. It reports
// whether all loops returned.
func (b *Background) Wait(timeout time.Duration) bool {
	done := make(chan struct{})
	go func() {
		b.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(timeout):
		return false
	}
}
