// Package mock serves synthetic Redfish trees over TLS for tests and for the
// mockbmc binary. Each mock BMC has its own credential, issues X-Auth-Token
// sessions and counts logins, so tests can prove per-BMC credentials and the
// absence of retry storms. It never proxies or contacts anything.
package mock

import (
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"invenio/backend/internal/redfish/testpki"
)

//go:embed fixtures/*.json
var fixtureFS embed.FS

const sessionsPath = "/redfish/v1/SessionService/Sessions"

type Creds struct{ Username, Password string }

type Options struct {
	// Forbidden paths answer 403 to authenticated requests.
	Forbidden []string
	// Transform edits the resource map before serving (tests only).
	Transform func(resources map[string]map[string]any)
	// Unreachable paths drop the connection without an answer, like a BMC
	// that stops responding in the middle of a poll.
	Unreachable []string
	// Quiet keeps no request log; a long load test would fill the memory.
	Quiet bool
}

// Fixtures lists the embedded fixture names.
func Fixtures() []string {
	entries, _ := fixtureFS.ReadDir("fixtures")
	var names []string
	for _, e := range entries {
		if n, ok := strings.CutSuffix(e.Name(), ".json"); ok {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	return names
}

type Handler struct {
	creds     Creds
	forbidden map[string]bool
	dropped   map[string]bool
	quiet     bool

	mu        sync.Mutex
	resources map[string][]byte
	sessions  map[string]string // token -> session path
	nextID    int
	down      bool
	delay     time.Duration
	logins    int
	attempts  int
	usernames []string
	requests  []string
}

func NewHandler(fixture string, creds Creds, o Options) (*Handler, error) {
	raw, err := fixtureFS.ReadFile("fixtures/" + fixture + ".json")
	if err != nil {
		return nil, fmt.Errorf("mock: unknown fixture %q", fixture)
	}
	var doc struct {
		Resources map[string]map[string]any `json:"resources"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("mock: fixture %s: %w", fixture, err)
	}
	if o.Transform != nil {
		o.Transform(doc.Resources)
	}
	h := &Handler{quiet: o.Quiet, creds: creds, forbidden: map[string]bool{}, dropped: map[string]bool{}, resources: map[string][]byte{}, sessions: map[string]string{}}
	for _, p := range o.Forbidden {
		h.forbidden[p] = true
	}
	for _, p := range o.Unreachable {
		h.dropped[p] = true
	}
	for p, r := range doc.Resources {
		b, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		h.resources[p] = b
	}
	return h, nil
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimSuffix(r.URL.Path, "/")
	h.mu.Lock()
	if !h.quiet {
		h.requests = append(h.requests, r.Method+" "+p)
	}
	down, delay := h.down || h.dropped[p], h.delay
	h.mu.Unlock()
	if down {
		// Drop the connection without an HTTP answer, like a BMC that
		// stopped responding.
		if hj, ok := w.(http.Hijacker); ok {
			if c, _, err := hj.Hijack(); err == nil {
				_ = c.Close()
				return
			}
		}
		panic(http.ErrAbortHandler)
	}
	if delay > 0 {
		select {
		case <-time.After(delay):
		case <-r.Context().Done():
			return
		}
	}
	w.Header().Set("OData-Version", "4.0")

	switch {
	case r.Method == http.MethodPost && p == sessionsPath:
		h.login(w, r)
		return
	case r.Method == http.MethodGet && p == "/redfish/v1":
		h.write(w, p)
		return
	case r.Method != http.MethodGet && r.Method != http.MethodDelete:
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	tok := r.Header.Get("X-Auth-Token")
	h.mu.Lock()
	sess, ok := h.sessions[tok]
	h.mu.Unlock()
	if tok == "" || !ok {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	if r.Method == http.MethodDelete {
		if p != sess {
			http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
			return
		}
		h.mu.Lock()
		delete(h.sessions, tok)
		h.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if h.forbidden[p] {
		http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
		return
	}
	h.write(w, p)
}

func (h *Handler) write(w http.ResponseWriter, p string) {
	h.mu.Lock()
	b, ok := h.resources[p]
	h.mu.Unlock()
	if !ok {
		http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(b)
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var body struct{ UserName, Password string }
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		http.Error(w, `{"error":"bad request"}`, http.StatusBadRequest)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.attempts++
	userOK := subtle.ConstantTimeCompare([]byte(body.UserName), []byte(h.creds.Username)) == 1
	passOK := subtle.ConstantTimeCompare([]byte(body.Password), []byte(h.creds.Password)) == 1
	if !userOK || !passOK {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	h.logins++
	h.nextID++
	if !h.quiet {
		h.usernames = append(h.usernames, body.UserName)
	}
	tb := make([]byte, 16)
	_, _ = rand.Read(tb)
	tok := hex.EncodeToString(tb)
	loc := fmt.Sprintf("%s/%d", sessionsPath, h.nextID)
	h.sessions[tok] = loc
	w.Header().Set("X-Auth-Token", tok)
	w.Header().Set("Location", loc)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_, _ = fmt.Fprintf(w, `{"@odata.id":%q,"Id":"%d","UserName":%q}`, loc, h.nextID, body.UserName)
}

// Logins counts successful logins; LoginAttempts counts every POST.
func (h *Handler) Logins() int        { h.mu.Lock(); defer h.mu.Unlock(); return h.logins }
func (h *Handler) LoginAttempts() int { h.mu.Lock(); defer h.mu.Unlock(); return h.attempts }

func (h *Handler) Usernames() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.usernames...)
}

func (h *Handler) Requests() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.requests...)
}

// Set replaces (or adds) one resource while the mock runs (tests only).
func (h *Handler) Set(path string, res map[string]any) {
	b, err := json.Marshal(res)
	if err != nil {
		panic(err)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.resources[path] = b
}

// Resource returns a copy of one resource for editing with Set.
func (h *Handler) Resource(path string) map[string]any {
	h.mu.Lock()
	b := h.resources[path]
	h.mu.Unlock()
	var v map[string]any
	if b != nil {
		_ = json.Unmarshal(b, &v)
	}
	return v
}

// Delete removes a resource; later GETs answer 404.
func (h *Handler) Delete(path string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.resources, path)
}

// SetDown makes every request fail at the connection level.
func (h *Handler) SetDown(down bool) { h.mu.Lock(); defer h.mu.Unlock(); h.down = down }

// SetDelay delays every answer, for timeout tests.
func (h *Handler) SetDelay(d time.Duration) { h.mu.Lock(); defer h.mu.Unlock(); h.delay = d }

// SetPassword changes the accepted password and drops existing sessions,
// as an administrator rotating the BMC account would.
func (h *Handler) SetPassword(pw string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.creds.Password = pw
	h.sessions = map[string]string{}
}

// ExpireSessions invalidates every token, as a BMC reset or timeout would.
func (h *Handler) ExpireSessions() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.sessions = map[string]string{}
}

// Server is a TLS mock BMC on 127.0.0.1 with its own CA.
type Server struct {
	*Handler
	URL       string
	Addr      netip.AddrPort
	CAPEM     []byte
	PinSHA256 [32]byte
	srv       *httptest.Server
}

func (s *Server) Close() { s.srv.Close() }

// New starts a mock BMC for a test and closes it at cleanup.
func New(t testing.TB, fixture string, creds Creds, opts ...Options) *Server {
	t.Helper()
	var o Options
	if len(opts) > 0 {
		o = opts[0]
	}
	h, err := NewHandler(fixture, creds, o)
	if err != nil {
		t.Fatal(err)
	}
	p, err := testpki.New(netip.MustParseAddr("127.0.0.1"))
	if err != nil {
		t.Fatal(err)
	}
	return start(t, h, p)
}

// NewWithPKI starts a mock BMC that presents the given certificate.
func NewWithPKI(t testing.TB, fixture string, creds Creds, p *testpki.PKI, opts ...Options) *Server {
	t.Helper()
	var o Options
	if len(opts) > 0 {
		o = opts[0]
	}
	h, err := NewHandler(fixture, creds, o)
	if err != nil {
		t.Fatal(err)
	}
	return start(t, h, p)
}

func start(t testing.TB, h *Handler, p *testpki.PKI) *Server {
	srv := httptest.NewUnstartedServer(h)
	srv.TLS = tlsConfig(p)
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return &Server{Handler: h, URL: srv.URL, Addr: netip.MustParseAddrPort(srv.Listener.Addr().String()), CAPEM: p.CAPEM, PinSHA256: p.PinSHA256, srv: srv}
}
