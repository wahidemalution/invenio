//go:build integration

package vault

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

type rig struct {
	t     *testing.T
	ctx   context.Context
	owner *pgxpool.Pool
	pool  *pgxpool.Pool
	keys  *Keys
	seal  secrets.KeyWrapper
	s     *Service
	site  uuid.UUID
}

func openURL(t *testing.T, env string) *pgxpool.Pool {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Skip(env + " not set")
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := store.Open(context.Background(), strings.TrimSpace(string(b)), "t-vault")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func newKey(t *testing.T) *secrets.HPKEWrapper {
	t.Helper()
	pem, _, err := secrets.GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	k, _ := secrets.ParseX25519PrivatePEM(pem)
	w, err := secrets.NewHPKEWrapper(k.PublicKey(), k)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func newRig(t *testing.T, lim Limits) *rig {
	t.Helper()
	ctx := context.Background()
	owner := openURL(t, "TEST_VAULT_OWNER_URL_FILE")
	if _, err := Migrate(ctx, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `TRUNCATE credentials, access_log, backup_runs`); err != nil {
		t.Fatal(err)
	}
	pool := openURL(t, "TEST_VAULT_APP_URL_FILE")
	k := newKey(t)
	keys := NewKeys(k)
	return &rig{t: t, ctx: ctx, owner: owner, pool: pool, keys: keys, seal: k, s: NewService(pool, keys, lim), site: uuid.New()}
}

func pinTarget(ip string) Target {
	pin := strings.Repeat("ab", 32)
	return Target{Host: netip.MustParseAddr(ip), Port: 443, TLSMode: "pin", PinSHA256: &pin}
}

func (r *rig) cred(ip string, version int32, id uuid.UUID, pw string) Credential {
	r.t.Helper()
	c := Credential{ID: id, Label: "DL-" + ip, SiteID: r.site, Username: "monitor", Version: version, Target: pinTarget(ip)}
	var err error
	if c.Sealed, err = SealPassword(r.seal, id, version, c.Target, c.Username, []byte(pw)); err != nil {
		r.t.Fatal(err)
	}
	return c
}

func (r *rig) create(ip string) uuid.UUID {
	r.t.Helper()
	id := uuid.New()
	if _, err := r.s.Create(r.ctx, r.cred(ip, 1, id, "FAKE_PASSWORD_"+ip), nil); err != nil {
		r.t.Fatal(err)
	}
	return id
}

func want(t *testing.T, err, target error) {
	t.Helper()
	if !errors.Is(err, target) {
		t.Fatalf("got %v, want %v", err, target)
	}
}

func ok[T any](v T, err error) func(t *testing.T) T {
	return func(t *testing.T) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func TestReleaseOnlyWhenInUse(t *testing.T) {
	r := newRig(t, DefaultLimits())
	id, dev := r.create("192.0.2.11"), uuid.New()
	_, err := r.s.Release(r.ctx, id, 1, PurposeTest)
	want(t, err, ErrNotActive)
	ok(r.s.Bind(r.ctx, id, dev, nil))(t)
	got := ok(r.s.Release(r.ctx, id, 1, PurposeTest))(t)
	if string(got.Password) != "FAKE_PASSWORD_192.0.2.11" || got.Username != "monitor" || !got.Target.Equal(pinTarget("192.0.2.11")) {
		t.Fatalf("released %+v", got)
	}
	_, err = r.s.Release(r.ctx, id, 2, PurposeTest)
	want(t, err, ErrVersion)
	_, err = r.s.Release(r.ctx, uuid.New(), 1, PurposeTest)
	want(t, err, ErrNotFound)
	_, err = r.s.Release(r.ctx, id, 1, "curiosity")
	want(t, err, ErrInvalid)

	log := ok(r.s.Access(r.ctx, id, 0, 10))(t)
	var seen []string
	for _, e := range log {
		seen = append(seen, e.Caller+" "+e.Action+" "+e.Result)
	}
	if s := strings.Join(seen, "; "); s != "collector release version_conflict; collector release released; api bind ok; collector release credential_not_active; api create ok" {
		t.Fatalf("log: %s", s)
	}
	if n := ok(r.s.Status(r.ctx))(t).RefusedLastHour; n != 3 {
		t.Fatalf("refused %d", n)
	}
}

func TestOneCredentialOneDevice(t *testing.T) {
	r := newRig(t, DefaultLimits())
	id := r.create("192.0.2.12")
	// Many devices ask for the same credential at the same moment.
	var wg sync.WaitGroup
	var mu sync.Mutex
	won := 0
	for range 12 {
		wg.Go(func() {
			_, err := r.s.Bind(r.ctx, id, uuid.New(), nil)
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				won++
			} else if !errors.Is(err, ErrInUse) {
				t.Errorf("loser got %v", err)
			}
		})
	}
	wg.Wait()
	if won != 1 {
		t.Fatalf("%d devices got the credential", won)
	}
	dev := *ok(r.s.Get(r.ctx, id))(t).DeviceID
	ok(r.s.Bind(r.ctx, id, dev, nil))(t) // the same device may ask again
	_, err := r.s.Bind(r.ctx, r.create("192.0.2.13"), dev, nil)
	want(t, err, ErrDeviceTaken)

	// Never released: a wrong choice can be undone.
	_, err = r.s.Detach(r.ctx, id, uuid.New(), nil)
	want(t, err, ErrInUse)
	if m := ok(r.s.Detach(r.ctx, id, dev, nil))(t); m.Status != StatusAvailable || m.DeviceID != nil {
		t.Fatalf("after detach %+v", m)
	}
	// Released once: it is retired and erased, and stays so.
	ok(r.s.Bind(r.ctx, id, dev, nil))(t)
	ok(r.s.Release(r.ctx, id, 1, PurposePoll))(t)
	if _, err := r.pool.Exec(r.ctx, `UPDATE credentials SET device_id = $2 WHERE id = $1`, id, uuid.New()); err == nil {
		t.Fatal("the database let a used credential move")
	}
	if m := ok(r.s.Detach(r.ctx, id, dev, nil))(t); m.Status != StatusRetired {
		t.Fatalf("after detach %+v", m)
	}
	ok(r.s.Detach(r.ctx, id, dev, nil))(t)
	for _, err := range []error{
		func() error { _, e := r.s.Bind(r.ctx, id, uuid.New(), nil); return e }(),
		func() error { _, e := r.s.Release(r.ctx, id, 1, PurposePoll); return e }(),
		func() error { _, e := r.s.Rename(r.ctx, id, "x", nil); return e }(),
		func() error {
			_, e := r.s.Replace(r.ctx, r.cred("192.0.2.12", 2, id, "FAKE_PASSWORD_2"), nil)
			return e
		}(),
	} {
		want(t, err, ErrRetired)
	}
	var left int
	if err := r.owner.QueryRow(r.ctx, `SELECT count(*) FROM credentials WHERE id = $1 AND (ciphertext IS NOT NULL OR wrapped_dek IS NOT NULL)`, id).Scan(&left); err != nil || left != 0 {
		t.Fatalf("ciphertext left: %d %v", left, err)
	}
}

func TestChangedRowDoesNotOpen(t *testing.T) {
	r := newRig(t, DefaultLimits())
	other := ok(r.s.Get(r.ctx, r.create("192.0.2.99")))(t).ID
	for i, change := range []string{
		`UPDATE credentials SET host = '192.0.2.200' WHERE id = $1`,
		`UPDATE credentials SET port = 444 WHERE id = $1`,
		`UPDATE credentials SET username = 'root' WHERE id = $1`,
		`UPDATE credentials SET tls_pin_sha256 = repeat('cd', 32) WHERE id = $1`,
		`UPDATE credentials SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1) WHERE id = $1`,
		`UPDATE credentials c SET alg = o.alg, key_id = o.key_id, wrapped_dek = o.wrapped_dek, nonce = o.nonce, ciphertext = o.ciphertext
			FROM credentials o WHERE c.id = $1 AND o.id = '` + other.String() + `'`,
	} {
		id := r.create(fmt.Sprintf("192.0.2.%d", 20+i))
		ok(r.s.Bind(r.ctx, id, uuid.New(), nil))(t)
		if _, err := r.owner.Exec(r.ctx, change, id); err != nil {
			t.Fatal(err)
		}
		_, err := r.s.Release(r.ctx, id, 1, PurposePoll)
		if !errors.Is(err, ErrUnreadable) {
			t.Errorf("%s: %v", change, err)
		}
	}
	// A version changed in the row.
	id := r.create("192.0.2.40")
	ok(r.s.Bind(r.ctx, id, uuid.New(), nil))(t)
	if _, err := r.owner.Exec(r.ctx, `UPDATE credentials SET version = 7 WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	_, err := r.s.Release(r.ctx, id, 7, PurposePoll)
	want(t, err, ErrUnreadable)
}

func TestReleaseLimits(t *testing.T) {
	r := newRig(t, Limits{PerCredential: 2, TotalFactor: 1, TotalMin: 3})
	a, b := r.create("192.0.2.31"), r.create("192.0.2.32")
	for _, id := range []uuid.UUID{a, b} {
		ok(r.s.Bind(r.ctx, id, uuid.New(), nil))(t)
	}
	ok(r.s.Release(r.ctx, a, 1, PurposePoll))(t)
	ok(r.s.Release(r.ctx, a, 1, PurposePoll))(t)
	_, err := r.s.Release(r.ctx, a, 1, PurposePoll)
	want(t, err, ErrLimited)
	ok(r.s.Release(r.ctx, b, 1, PurposePoll))(t)
	_, err = r.s.Release(r.ctx, b, 1, PurposePoll) // third in total was allowed, this is the fourth
	want(t, err, ErrLimited)
	if n := ok(r.s.Status(r.ctx))(t).RefusedLastHour; n != 2 {
		t.Fatalf("refused %d", n)
	}
	if _, err := r.owner.Exec(r.ctx, `UPDATE access_log SET at = at - interval '2 hours'`); err != nil {
		t.Fatal(err)
	}
	ok(r.s.Release(r.ctx, a, 1, PurposePoll))(t)
}

// If the log cannot be written nothing is released, and the vault's own
// database role cannot rewrite the log.
func TestLogIsAppendOnlyAndRequired(t *testing.T) {
	r := newRig(t, DefaultLimits())
	id := r.create("192.0.2.41")
	ok(r.s.Bind(r.ctx, id, uuid.New(), nil))(t)
	for _, sql := range []string{`UPDATE access_log SET result = 'ok'`, `DELETE FROM access_log`, `TRUNCATE access_log`, `DELETE FROM credentials`} {
		if _, err := r.pool.Exec(r.ctx, sql); err == nil {
			t.Errorf("the vault role may run %s", sql)
		}
	}
	if _, err := r.owner.Exec(r.ctx, `REVOKE INSERT ON access_log FROM vault_app`); err != nil {
		t.Fatal(err)
	}
	got, err := r.s.Release(r.ctx, id, 1, PurposePoll)
	if _, e := r.owner.Exec(r.ctx, `GRANT INSERT ON access_log TO vault_app`); e != nil {
		t.Fatal(e)
	}
	if err == nil || got != nil {
		t.Fatal("released without a log entry")
	}
}

func TestReplaceVersions(t *testing.T) {
	r := newRig(t, DefaultLimits())
	id := r.create("192.0.2.51")
	dev := uuid.New()
	ok(r.s.Bind(r.ctx, id, dev, nil))(t)
	ok(r.s.Release(r.ctx, id, 1, PurposePoll))(t)
	_, err := r.s.Replace(r.ctx, r.cred("192.0.2.52", 3, id, "FAKE_PASSWORD_3"), nil)
	want(t, err, ErrVersion)
	_, err = r.s.Replace(r.ctx, r.cred("192.0.2.52", 1, id, "FAKE_PASSWORD_1b"), nil)
	want(t, err, ErrVersion)
	ok(r.s.Replace(r.ctx, r.cred("192.0.2.52", 2, id, "FAKE_PASSWORD_2"), nil))(t)
	ok(r.s.Replace(r.ctx, r.cred("192.0.2.52", 2, id, "FAKE_PASSWORD_2b"), nil))(t) // the answer was lost, sent again
	got := ok(r.s.Release(r.ctx, id, 2, PurposePoll))(t)
	if string(got.Password) != "FAKE_PASSWORD_2b" || got.Target.Host.String() != "192.0.2.52" {
		t.Fatalf("released %+v", got)
	}
	_, err = r.s.Replace(r.ctx, r.cred("192.0.2.52", 2, id, "FAKE_PASSWORD_2c"), nil)
	want(t, err, ErrVersion)
	// A credential sealed for one address cannot be stored for another.
	c := r.cred("192.0.2.53", 3, id, "FAKE_PASSWORD_4")
	c.Target.Host = netip.MustParseAddr("192.0.2.54")
	_, err = r.s.Replace(r.ctx, c, nil)
	want(t, err, ErrUnreadable)
}

func TestStagedCredentials(t *testing.T) {
	r := newRig(t, DefaultLimits())
	a, b, c := r.cred("192.0.2.61", 1, uuid.New(), "FAKE_PASSWORD_1"), r.cred("192.0.2.62", 1, uuid.New(), "FAKE_PASSWORD_2"), r.cred("192.0.2.63", 1, uuid.New(), "FAKE_PASSWORD_3")
	if err := r.s.Stage(r.ctx, []Credential{a, b, c}); err != nil {
		t.Fatal(err)
	}
	_, err := r.s.Release(r.ctx, a.ID, 1, PurposeTest)
	want(t, err, ErrNotActive)
	_, err = r.s.Bind(r.ctx, a.ID, uuid.New(), nil)
	want(t, err, ErrNotActive)
	dev := uuid.New()
	// All or none.
	want(t, r.s.Activate(r.ctx, []Activation{{a.ID, "a", dev}, {b.ID, "b", dev}}, nil), ErrDeviceTaken)
	if err := r.s.Activate(r.ctx, []Activation{{a.ID, "a", dev}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := r.s.Discard(r.ctx, []uuid.UUID{a.ID, b.ID}); err != nil {
		t.Fatal(err)
	}
	if m := ok(r.s.Get(r.ctx, a.ID))(t); m.Status != StatusInUse {
		t.Fatalf("discard touched a credential in use: %+v", m)
	}
	want(t, r.s.Activate(r.ctx, []Activation{{b.ID, "b", uuid.New()}}, nil), ErrNotFound)
	if _, err := r.owner.Exec(r.ctx, `UPDATE credentials SET expires_at = now() - interval '1 second' WHERE id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	want(t, r.s.Activate(r.ctx, []Activation{{c.ID, "c", uuid.New()}}, nil), ErrNotActive)
}

func TestKeyRotation(t *testing.T) {
	r := newRig(t, DefaultLimits())
	id, spare := r.create("192.0.2.71"), r.create("192.0.2.72")
	ok(r.s.Bind(r.ctx, id, uuid.New(), nil))(t)
	next := newKey(t)
	both := NewKeys(next, r.keys.current)
	ok(NewService(r.pool, both, DefaultLimits()).Release(r.ctx, id, 1, PurposePoll))(t)
	if rep := ok(Check(r.ctx, r.pool, both))(t); rep != (Report{Opened: 2, PreviousKey: 2}) {
		t.Fatalf("before %+v", rep)
	}
	if n := ok(Rewrap(r.ctx, r.pool, both))(t); n != 2 {
		t.Fatalf("moved %d", n)
	}
	if n := ok(Rewrap(r.ctx, r.pool, both))(t); n != 0 {
		t.Fatalf("moved again %d", n)
	}
	only := NewKeys(next)
	if rep := ok(Check(r.ctx, r.pool, only))(t); rep != (Report{Opened: 2}) {
		t.Fatalf("after %+v", rep)
	}
	got := ok(NewService(r.pool, only, DefaultLimits()).Release(r.ctx, id, 1, PurposePoll))(t)
	if string(got.Password) != "FAKE_PASSWORD_192.0.2.71" {
		t.Fatal("wrong password after rotation")
	}
	if rep := ok(Check(r.ctx, r.pool, r.keys))(t); rep.Failed != 2 {
		t.Fatalf("the old key still opens something: %+v", rep)
	}
	_ = spare
}

// The whole API surface, driven with every request the API client can make,
// never answers with the password; nor does the log or the database.
func TestNoPlaintextFromTheAPISide(t *testing.T) {
	r := newRig(t, DefaultLimits())
	const pw = "FAKE_PASSWORD_probe_vault"
	var logs bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	h := APIHandler(r.s, log)
	srv := httptest.NewServer(h)
	defer srv.Close()
	c := NewTestClient(srv.URL, srv.Client())
	id, dev := uuid.New(), uuid.New()
	ok(c.Create(r.ctx, r.cred("192.0.2.81", 1, id, pw), nil))(t)
	ok(c.Bind(r.ctx, id, dev, nil))(t)
	ok(c.Replace(r.ctx, r.cred("192.0.2.81", 2, id, pw), nil))(t)
	ok(r.s.Release(r.ctx, id, 2, PurposePoll))(t)

	var out strings.Builder
	for _, p := range []string{"/v1/credentials", "/v1/credentials/" + id.String(), "/v1/credentials/" + id.String() + "/access?limit=50", "/v1/status"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != 200 {
			t.Fatalf("%s: %d", p, rec.Code)
		}
		out.WriteString(rec.Body.String())
	}
	for _, m := range []string{"GET", "POST"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(m, "/v1/credentials/"+id.String()+"/release", strings.NewReader(`{"version":2,"purpose":"poll"}`)))
		if rec.Code != 404 {
			t.Fatalf("release on the API listener: %d %s", rec.Code, rec.Body)
		}
	}
	var dump string
	if err := r.owner.QueryRow(r.ctx, `SELECT (SELECT string_agg(c::text, ' ') FROM credentials c) || (SELECT string_agg(a::text, ' ') FROM access_log a)`).Scan(&dump); err != nil {
		t.Fatal(err)
	}
	for _, probe := range []string{pw, hex.EncodeToString([]byte(pw)), "RkFLRV9QQVNTV09SRF9wcm9iZV92YXVsd"} {
		if strings.Contains(out.String()+logs.String()+dump, probe) {
			t.Errorf("%s found outside the vault's memory", probe)
		}
	}
}
