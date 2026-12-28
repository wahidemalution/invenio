package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/auth"
)

// Live events (ADR-0009 section 10): advisory invalidation only. A client
// that misses events gets "resync" and refetches.

// streamHeartbeat is also how often a stream re-checks its session and
// permissions (a variable so tests can shorten it).
var streamHeartbeat = 20 * time.Second

const (
	streamBuffer     = 64
	maxStreamsPerUsr = 20
	streamWriteLimit = 10 * time.Second
)

type streamEvent struct {
	Type       string     `json:"type"`
	EntityID   *uuid.UUID `json:"entity_id"`
	SiteID     *uuid.UUID `json:"site_id"`
	OccurredAt time.Time  `json:"occurred_at"`
}

type subscriber struct {
	user uuid.UUID
	ch   chan streamEvent
	lost chan struct{} // capacity 1: the buffer overflowed
}

// eventHub fans one PostgreSQL LISTEN connection out to all streams. The
// connection exists only while someone is subscribed.
type eventHub struct {
	pool *pgxpool.Pool
	log  *slog.Logger
	mu   sync.Mutex
	subs map[*subscriber]struct{}
	stop context.CancelFunc
}

func newEventHub(pool *pgxpool.Pool, log *slog.Logger) *eventHub {
	return &eventHub{pool: pool, log: log, subs: map[*subscriber]struct{}{}}
}

func (h *eventHub) subscribe(user uuid.UUID) (*subscriber, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for s := range h.subs {
		if s.user == user {
			n++
		}
	}
	if n >= maxStreamsPerUsr {
		return nil, false
	}
	s := &subscriber{user: user, ch: make(chan streamEvent, streamBuffer), lost: make(chan struct{}, 1)}
	h.subs[s] = struct{}{}
	if h.stop == nil {
		ctx, cancel := context.WithCancel(context.Background())
		h.stop = cancel
		go h.listen(ctx)
	}
	return s, true
}

func (h *eventHub) unsubscribe(s *subscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.subs, s)
	if len(h.subs) == 0 && h.stop != nil {
		h.stop()
		h.stop = nil
	}
}

func (s *subscriber) markLost() {
	select {
	case s.lost <- struct{}{}:
	default:
	}
}

func (h *eventHub) broadcast(ev streamEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		select {
		case s.ch <- ev:
		default:
			s.markLost()
		}
	}
}

func (h *eventHub) resyncAll() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		s.markLost()
	}
}

func (h *eventHub) listen(ctx context.Context) {
	wait := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		if err := h.listenOnce(ctx); err != nil && ctx.Err() == nil {
			h.log.Warn("event listener disconnected", slog.String("error", err.Error()))
		}
		if time.Since(started) > time.Minute {
			wait = time.Second
		}
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
		wait = min(2*wait, 30*time.Second)
	}
}

func (h *eventHub) listenOnce(ctx context.Context) error {
	pc, err := h.pool.Acquire(ctx)
	if err != nil {
		return err
	}
	conn := pc.Hijack() // LISTEN state must not return to the pool
	defer func() {
		cctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = conn.Close(cctx)
	}()
	if _, err := conn.Exec(ctx, "LISTEN dcim_events"); err != nil {
		return err
	}
	h.resyncAll() // anything before this moment may have been missed
	for {
		n, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		var ev streamEvent
		if err := json.Unmarshal([]byte(n.Payload), &ev); err != nil || ev.Type == "" {
			continue
		}
		h.broadcast(ev)
	}
}

func (a *api) streamEvents(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	cookie, err := r.Cookie(SessionCookie)
	if err != nil {
		WriteError(w, r, http.StatusUnauthorized, "unauthenticated", "Log in to continue.", nil)
		return
	}
	_, p := authFrom(r.Context())
	sub, ok := a.hub.subscribe(p.UserID)
	if !ok {
		WriteError(w, r, http.StatusTooManyRequests, "too_many_streams", "Too many open live connections for this user.", nil)
		return
	}
	defer a.hub.unsubscribe(sub)

	rc := http.NewResponseController(w)
	// The server's read timeout would otherwise cancel the request.
	_ = rc.SetReadDeadline(time.Time{})
	send := func(text string) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(streamWriteLimit))
		if _, err := fmt.Fprint(w, text); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if !send("retry: 5000\n\n") {
		return
	}
	var down <-chan struct{}
	if a.d.Shutdown != nil {
		down = a.d.Shutdown.Done()
	}
	tick := time.NewTicker(streamHeartbeat)
	defer tick.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-down:
			return
		case <-sub.lost:
			if !send("data: {\"type\":\"resync\"}\n\n") {
				return
			}
		case ev := <-sub.ch:
			if ev.SiteID != nil && !sc.Contains(*ev.SiteID) {
				continue
			}
			b, err := json.Marshal(ev)
			if err != nil || !send("data: "+string(b)+"\n\n") {
				return
			}
		case <-tick.C:
			sess, cur, err := a.d.Auth.Check(r.Context(), cookie.Value)
			if err != nil || !sess.Complete(cur) || cur.MustChangePassword {
				return
			}
			if sc = cur.ScopeFor(auth.PermMonitoringRead); sc.Empty() {
				return
			}
			if !send(": heartbeat\n\n") {
				return
			}
		}
	}
}
