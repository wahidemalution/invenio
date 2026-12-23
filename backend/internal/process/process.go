// Package process contains the lifecycle shared by the api, worker and
// collector roles: signal handling, graceful shutdown, a small health server
// and a heartbeat loop.
package process

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"sync/atomic"
	"time"
)

// Serve runs srv until ctx is cancelled, then shuts it down within grace. A
// server with a TLS configuration, which brings its certificate, speaks TLS only.
func Serve(ctx context.Context, log *slog.Logger, srv *http.Server, grace time.Duration) error {
	ln, err := net.Listen("tcp", srv.Addr)
	if err != nil {
		return err
	}
	errCh := make(chan error, 1)
	go func() {
		log.Info("listening", slog.String("addr", ln.Addr().String()))
		if srv.TLSConfig != nil {
			errCh <- srv.ServeTLS(ln, "", "")
			return
		}
		errCh <- srv.Serve(ln)
	}()
	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	log.Info("shutting down", slog.Duration("grace", grace))
	return srv.Shutdown(shutdownCtx)
}

// NewServer returns an http.Server with conservative timeouts. SSE routes
// added in M6 will need their own write deadline handling.
func NewServer(addr string, h http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
}

// Health tracks liveness for background roles. A role is live while its main
// loop keeps beating; it does not depend on any BMC being reachable.
type Health struct {
	lastBeat atomic.Int64
	maxAge   time.Duration
	now      func() time.Time
}

func NewHealth(maxAge time.Duration) *Health {
	h := &Health{maxAge: maxAge, now: time.Now}
	h.Beat()
	return h
}

func (h *Health) Beat() { h.lastBeat.Store(h.now().UnixNano()) }

func (h *Health) Live() bool {
	return h.now().Sub(time.Unix(0, h.lastBeat.Load())) <= h.maxAge
}

func (h *Health) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health/live", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if !h.Live() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"status":"stalled"}`))
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	return mux
}

// Heartbeat calls fn every interval until ctx is cancelled, marking health
// after each successful call.
func Heartbeat(ctx context.Context, interval time.Duration, h *Health, fn func(context.Context) error) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		if err := fn(ctx); err == nil {
			h.Beat()
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
