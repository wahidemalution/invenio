//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

const testOrigin = "https://dcim.test"

func readURL(t *testing.T, env string) string {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Skip(env + " not set")
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(b))
}

// syncBuffer collects log output for the no-plaintext check.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

type env struct {
	t     *testing.T
	srv   *httptest.Server
	svc   *auth.Service
	admin *pgxpool.Pool // migrator: owner, used for setup and inspection only
	api   *pgxpool.Pool
	logs  *syncBuffer
	// bmcPrivPEM is the collector's key for envelopes the API sealed.
	bmcPrivPEM []byte
	now        time.Time
	mu         sync.Mutex
}

func (e *env) clock() time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.now
}

func (e *env) advance(d time.Duration) {
	e.mu.Lock()
	e.now = e.now.Add(d)
	e.mu.Unlock()
}

func setup(t *testing.T) *env {
	t.Helper()
	ctx := context.Background()
	migURL := readURL(t, "TEST_DATABASE_URL_FILE")
	apiURL := readURL(t, "TEST_API_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	admin, err := store.Open(ctx, migURL, "dcim-test-admin")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	if _, err := admin.Exec(ctx, `TRUNCATE audit_events, sessions, mfa_recovery_codes, mfa_totp,
		secret_envelopes, user_role_grants, users, sites, manufacturers CASCADE`); err != nil {
		t.Fatal(err)
	}
	// Prefixes, addresses and VLANs went with sites; only the default VRF survives a reset.
	if _, err := admin.Exec(ctx, `DELETE FROM vrfs WHERE NOT is_default`); err != nil {
		t.Fatal(err)
	}
	api, err := store.Open(ctx, apiURL, "dcim-test-api")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(api.Close)

	kek := make([]byte, 32)
	_, _ = rand.Read(kek)
	mfa, err := secrets.NewAESWrapper(kek)
	if err != nil {
		t.Fatal(err)
	}
	privPEM, pubPEM, err := secrets.GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	pub, err := secrets.ParseX25519PublicPEM(pubPEM)
	if err != nil {
		t.Fatal(err)
	}
	bmcSeal, err := secrets.NewHPKEWrapper(pub, nil)
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, admin: admin, api: api, logs: &syncBuffer{}, now: time.Now().UTC().Truncate(time.Second), bmcPrivPEM: privPEM}
	e.svc = auth.NewService(api, auth.NewHasher(auth.TestArgon2, 2), mfa, auth.DefaultConfig())
	e.svc.SetClock(e.clock)
	h := NewRouter(Deps{
		Log:            slog.New(slog.NewJSONHandler(e.logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
		Auth:           e.svc,
		Pool:           api,
		AllowedOrigins: []string{testOrigin},
		BMCSealer:      bmcSeal,
	})
	e.srv = httptest.NewServer(h)
	t.Cleanup(e.srv.Close)
	return e
}

// client is a browser-like session: it keeps the session cookie and CSRF
// token and sends the allowed Origin.
type client struct {
	e      *env
	cookie string
	csrf   string
	origin string
}

func (e *env) client() *client { return &client{e: e, origin: testOrigin} }

type resp struct {
	status int
	body   map[string]any
	raw    string
}

func (c *client) do(method, path string, body any) resp {
	c.e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.e.srv.URL+"/api/v1"+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.origin != "" {
		req.Header.Set("Origin", c.origin)
	}
	if c.cookie != "" {
		req.AddCookie(&http.Cookie{Name: SessionCookie, Value: c.cookie})
	}
	if c.csrf != "" {
		req.Header.Set(CSRFHeader, c.csrf)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	for _, ck := range res.Cookies() {
		if ck.Name == SessionCookie {
			if !ck.Secure || !ck.HttpOnly || ck.Path != "/" || ck.Domain != "" {
				c.e.t.Errorf("session cookie attributes weak: %+v", ck)
			}
			c.cookie = ck.Value
			if ck.MaxAge < 0 {
				c.cookie = ""
			}
		}
	}
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, raw: string(raw)}
	_ = json.Unmarshal(raw, &out.body)
	if tok, ok := out.body["csrf_token"].(string); ok {
		c.csrf = tok
	}
	return out
}

func code(r resp) string {
	if e, ok := r.body["error"].(map[string]any); ok {
		s, _ := e["code"].(string)
		return s
	}
	return ""
}

func expect(t *testing.T, r resp, status int, errCode string) {
	t.Helper()
	if r.status != status || (errCode != "" && code(r) != errCode) {
		t.Fatalf("got %d %q, want %d %q: %s", r.status, code(r), status, errCode, r.raw)
	}
}

func (c *client) login(user, pw string) resp {
	return c.do("POST", "/auth/login", map[string]string{"username": user, "password": pw})
}

const (
	adminTemp = "FAKE_PASSWORD_admin_1"
	adminPW   = "FAKE_PASSWORD_admin_2"
)

// bootstrap creates the admin, completes the forced password change and
// grants inventory_admin so the admin can create sites.
func (e *env) bootstrap() *client {
	t := e.t
	t.Helper()
	ctx := context.Background()
	id, err := e.svc.BootstrapAdmin(ctx, "Admin", "Admin Satu", adminTemp)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.BootstrapAdmin(ctx, "second", "Second", adminTemp); err != auth.ErrConflict {
		t.Fatalf("second bootstrap: %v, want ErrConflict", err)
	}
	c := e.client()
	r := c.login("ADMIN", adminTemp)
	expect(t, r, 200, "")
	if r.body["must_change_password"] != true {
		t.Fatalf("bootstrap admin must change password: %s", r.raw)
	}
	expect(t, c.do("GET", "/sites", nil), 403, "password_change_required")
	expect(t, c.do("POST", "/auth/password", map[string]string{"current_password": adminTemp, "new_password": adminTemp}), 422, "validation_failed")
	expect(t, c.do("POST", "/auth/password", map[string]string{"current_password": adminTemp, "new_password": adminPW}), 204, "")
	expect(t, c.do("GET", "/users", nil), 200, "")
	if _, err := e.admin.Exec(ctx, `INSERT INTO user_role_grants (user_id, role_id, granted_by)
		SELECT $1, id, $1 FROM roles WHERE key = 'inventory_admin'`, id); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestLoginCSRFAndOrigin(t *testing.T) {
	e := setup(t)
	c := e.bootstrap()

	// Unauthenticated.
	anon := e.client()
	expect(t, anon.do("GET", "/auth/me", nil), 401, "unauthenticated")

	// Missing CSRF token on a mutation.
	noCSRF := *c
	noCSRF.csrf = ""
	expect(t, noCSRF.do("POST", "/sites", map[string]string{"code": "X1", "name": "X"}), 403, "csrf_invalid")
	wrong := *c
	wrong.csrf = "not-the-token"
	expect(t, wrong.do("POST", "/sites", map[string]string{"code": "X1", "name": "X"}), 403, "csrf_invalid")

	// Cross-origin and missing Origin.
	evil := *c
	evil.origin = "https://evil.example"
	expect(t, evil.do("POST", "/sites", map[string]string{"code": "X1", "name": "X"}), 403, "origin_rejected")
	none := *c
	none.origin = ""
	expect(t, none.do("POST", "/auth/logout", nil), 403, "origin_rejected")

	// Valid mutation.
	expect(t, c.do("POST", "/sites", map[string]string{"code": "jkt-1", "name": "Jakarta 1"}), 201, "")

	// Logout revokes the session server-side; replaying the old cookie fails.
	old := c.cookie
	expect(t, c.do("POST", "/auth/logout", nil), 204, "")
	replay := e.client()
	replay.cookie = old
	expect(t, replay.do("GET", "/auth/me", nil), 401, "unauthenticated")
}

func TestLoginFailuresAreGenericAndLockOut(t *testing.T) {
	e := setup(t)
	e.bootstrap()
	c := e.client()

	unknown := c.login("nobody", "FAKE_PASSWORD_xxxxx")
	wrongPW := c.login("admin", "FAKE_PASSWORD_xxxxx")
	expect(t, unknown, 401, "invalid_credentials")
	expect(t, wrongPW, 401, "invalid_credentials")
	if unknown.body["error"].(map[string]any)["message"] != wrongPW.body["error"].(map[string]any)["message"] {
		t.Error("unknown user and wrong password give different messages")
	}

	for i := 0; i < 4; i++ {
		expect(t, c.login("admin", "FAKE_PASSWORD_wrong"), 401, "invalid_credentials")
	}
	// Locked: even the right password fails, with the same message.
	expect(t, c.login("admin", adminPW), 401, "invalid_credentials")
	e.advance(2 * time.Minute)
	expect(t, c.login("admin", adminPW), 200, "")

	var n int
	if err := e.admin.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_events WHERE action = 'auth.login' AND result = 'failure' AND details->>'reason' = 'locked'`).Scan(&n); err != nil || n != 1 {
		t.Errorf("locked login audit count = %d (err %v), want 1", n, err)
	}
}

func TestLoginRateLimitPerIP(t *testing.T) {
	e := setup(t)
	c := e.client()
	got429 := false
	for i := 0; i < 12; i++ {
		if r := c.login("nobody", "FAKE_PASSWORD_xxxxx"); r.status == 429 {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatal("no rate limit after 12 attempts in one minute")
	}
}

func totpNow(secretB32 string, at time.Time) string {
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secretB32)
	if err != nil {
		panic(err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(at.Unix()/30))
	m := hmac.New(sha1.New, key)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", v%1_000_000)
}

func TestMFAEnrollVerifyAndRecovery(t *testing.T) {
	e := setup(t)
	c := e.bootstrap()

	r := c.do("POST", "/auth/mfa/totp/setup", nil)
	expect(t, r, 200, "")
	secret := r.body["secret"].(string)
	other := e.client()
	expect(t, other.login("admin", adminPW), 200, "")
	if !strings.HasPrefix(r.body["otpauth_uri"].(string), "otpauth://totp/") {
		t.Fatalf("uri: %s", r.raw)
	}
	expect(t, c.do("POST", "/auth/mfa/totp/confirm", map[string]string{"code": "000000"}), 401, "invalid_code")
	r = c.do("POST", "/auth/mfa/totp/confirm", map[string]string{"code": totpNow(secret, e.clock())})
	expect(t, r, 200, "")
	codes := r.body["recovery_codes"].([]any)
	if len(codes) != 10 {
		t.Fatalf("got %d recovery codes", len(codes))
	}
	// A session opened with the password alone does not survive enrolment.
	expect(t, other.do("GET", "/auth/me", nil), 401, "unauthenticated")
	expect(t, c.do("POST", "/auth/logout", nil), 204, "")

	// Login now stops at the MFA step.
	r = c.login("admin", adminPW)
	expect(t, r, 200, "")
	if r.body["mfa_required"] != true {
		t.Fatal("mfa not required after enrolment")
	}
	expect(t, c.do("GET", "/sites", nil), 403, "mfa_required")
	me := c.do("GET", "/auth/me", nil)
	if perms := me.body["permissions"].([]any); len(perms) != 0 {
		t.Errorf("permissions exposed before MFA: %v", perms)
	}
	// The code used at enrolment cannot be replayed in the same step.
	expect(t, c.do("POST", "/auth/mfa/verify", map[string]string{"code": totpNow(secret, e.clock())}), 401, "invalid_code")
	e.advance(30 * time.Second)
	expect(t, c.do("POST", "/auth/mfa/verify", map[string]string{"code": totpNow(secret, e.clock())}), 200, "")
	expect(t, c.do("GET", "/sites", nil), 200, "")

	// Recovery code works once.
	rc := codes[0].(string)
	c2 := e.client()
	expect(t, c2.login("admin", adminPW), 200, "")
	expect(t, c2.do("POST", "/auth/mfa/verify", map[string]string{"code": rc}), 200, "")
	c3 := e.client()
	expect(t, c3.login("admin", adminPW), 200, "")
	expect(t, c3.do("POST", "/auth/mfa/verify", map[string]string{"code": rc}), 401, "invalid_code")

	// Too many wrong codes end the half-authenticated session.
	for i := 0; i < 4; i++ {
		expect(t, c3.do("POST", "/auth/mfa/verify", map[string]string{"code": "111111"}), 401, "invalid_code")
	}
	expect(t, c3.do("POST", "/auth/mfa/verify", map[string]string{"code": "111111"}), 429, "rate_limited")
	expect(t, c3.do("GET", "/auth/me", nil), 401, "unauthenticated")

	// T16: no plaintext password, TOTP seed, recovery code or session token
	// in the database or in logs.
	needles := []string{adminPW, adminTemp, secret, rc, c.cookie}
	var dump strings.Builder
	for _, tbl := range []string{"users", "sessions", "secret_envelopes", "mfa_totp", "mfa_recovery_codes", "audit_events"} {
		rows, err := e.admin.Query(context.Background(), "SELECT row_to_json(t)::text FROM "+tbl+" t")
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var s string
			_ = rows.Scan(&s)
			dump.WriteString(s)
		}
		rows.Close()
	}
	for _, n := range needles {
		if n == "" {
			continue
		}
		if strings.Contains(dump.String(), n) {
			t.Errorf("plaintext secret found in database")
		}
		if strings.Contains(e.logs.String(), n) {
			t.Errorf("plaintext secret found in logs")
		}
	}
}

func TestSiteIsolationAndDeniedAudit(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()

	a := admin.do("POST", "/sites", map[string]string{"code": "SITE-A", "name": "Site A"})
	expect(t, a, 201, "")
	b := admin.do("POST", "/sites", map[string]string{"code": "SITE-B", "name": "Site B"})
	expect(t, b, 201, "")
	expect(t, admin.do("POST", "/sites", map[string]string{"code": "SITE-A", "name": "Dup"}), 409, "site_code_taken")
	siteA, siteB := a.body["id"].(string), b.body["id"].(string)

	u := admin.do("POST", "/users", map[string]string{"username": "viewer.a", "display_name": "Viewer A", "temporary_password": "FAKE_PASSWORD_view_1"})
	expect(t, u, 201, "")
	uid := u.body["id"].(string)
	expect(t, admin.do("POST", "/users/"+uid+"/grants", map[string]any{"role_key": "viewer", "site_id": siteA}), 201, "")
	expect(t, admin.do("POST", "/users/"+uid+"/grants", map[string]any{"role_key": "viewer", "site_id": siteA}), 409, "grant_exists")
	expect(t, admin.do("POST", "/users/"+uid+"/grants", map[string]any{"role_key": "root", "site_id": nil}), 422, "validation_failed")

	v := e.client()
	expect(t, v.login("viewer.a", "FAKE_PASSWORD_view_1"), 200, "")
	expect(t, v.do("POST", "/auth/password", map[string]string{"current_password": "FAKE_PASSWORD_view_1", "new_password": "FAKE_PASSWORD_view_2"}), 204, "")

	list := v.do("GET", "/sites", nil)
	expect(t, list, 200, "")
	items := list.body["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != siteA {
		t.Fatalf("viewer sees %s", list.raw)
	}
	expect(t, v.do("GET", "/sites/"+siteA, nil), 200, "")
	expect(t, v.do("GET", "/sites/"+siteB, nil), 404, "not_found")
	expect(t, v.do("POST", "/sites", map[string]string{"code": "SITE-C", "name": "C"}), 403, "forbidden")
	expect(t, v.do("GET", "/users", nil), 403, "forbidden")
	expect(t, v.do("GET", "/audit", nil), 403, "forbidden")

	audit := admin.do("GET", "/audit?limit=200", nil)
	expect(t, audit, 200, "")
	denied := 0
	for _, it := range audit.body["items"].([]any) {
		m := it.(map[string]any)
		if m["action"] == "authz.denied" && m["actor_username"] == "viewer.a" {
			denied++
		}
	}
	if denied != 3 {
		t.Errorf("authz.denied events for viewer = %d, want 3", denied)
	}

	// Disabling the user ends their session immediately.
	expect(t, admin.do("POST", "/users/"+uid+"/disable", nil), 200, "")
	expect(t, v.do("GET", "/sites", nil), 401, "unauthenticated")
	expect(t, v.login("viewer.a", "FAKE_PASSWORD_view_2"), 401, "invalid_credentials")
}

func TestSessionIdleAndAbsoluteExpiry(t *testing.T) {
	e := setup(t)
	c := e.bootstrap()
	e.advance(29 * time.Minute)
	expect(t, c.do("GET", "/auth/me", nil), 200, "") // extends idle window
	e.advance(29 * time.Minute)
	expect(t, c.do("GET", "/auth/me", nil), 200, "")
	e.advance(31 * time.Minute)
	expect(t, c.do("GET", "/auth/me", nil), 401, "unauthenticated")

	c2 := e.client()
	expect(t, c2.login("admin", adminPW), 200, "")
	for i := 0; i < 26; i++ { // 26 * 28 min > 12 h
		e.advance(28 * time.Minute)
		if r := c2.do("GET", "/auth/me", nil); r.status == 401 {
			return
		}
	}
	t.Fatal("session outlived the absolute timeout")
}

func TestAuditIsAppendOnlyForRuntimeRole(t *testing.T) {
	e := setup(t)
	e.bootstrap()
	ctx := context.Background()
	if _, err := e.api.Exec(ctx, `UPDATE audit_events SET result = 'success'`); err == nil {
		t.Error("API role can UPDATE audit_events")
	}
	if _, err := e.api.Exec(ctx, `DELETE FROM audit_events`); err == nil {
		t.Error("API role can DELETE audit_events")
	}
	if _, err := e.api.Exec(ctx, `DELETE FROM users`); err == nil {
		t.Error("API role can DELETE users")
	}
}

// Signing in again does not give a password thief a fresh set of guesses.
func TestMFAGuessesAreLimitedPerUser(t *testing.T) {
	e := setup(t)
	c := e.bootstrap()
	secret := c.do("POST", "/auth/mfa/totp/setup", nil).body["secret"].(string)
	expect(t, c.do("POST", "/auth/mfa/totp/confirm", map[string]string{"code": totpNow(secret, e.clock())}), 200, "")
	wrong := 0
	for range 4 {
		thief := e.client()
		expect(t, thief.login("admin", adminPW), 200, "")
		for range 4 { // below the limit of one session
			if strings.Contains(thief.do("POST", "/auth/mfa/verify", map[string]string{"code": "111111"}).raw, "invalid_code") {
				wrong++
			}
		}
	}
	if wrong != 10 {
		t.Errorf("%d guesses were answered, want 10", wrong)
	}
}
