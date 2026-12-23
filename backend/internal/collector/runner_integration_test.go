//go:build integration

package collector

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/netip"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/redfish/testpki"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
	"invenio/backend/internal/vault/vaulttest"
)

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

type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) String() string              { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

type harness struct {
	t      *testing.T
	ctx    context.Context
	admin  *pgxpool.Pool
	col    *pgxpool.Pool
	vault  *vaulttest.Vault
	site   uuid.UUID
	typ    uuid.UUID
	mfr    uuid.UUID
	logs   *syncBuf
	runner *Runner
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	ctx := context.Background()
	migURL := readURL(t, "TEST_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	admin, err := store.Open(ctx, migURL, "t-col-admin")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	col, err := store.Open(ctx, readURL(t, "TEST_COLLECTOR_DATABASE_URL_FILE"), "t-collector")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(col.Close)
	if _, err := admin.Exec(ctx, `TRUNCATE bmc_jobs, bmc_endpoints, bmc_credentials, management_cidrs CASCADE`); err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, ctx: ctx, admin: admin, col: col, vault: vaulttest.New(t), logs: &syncBuf{}}
	code := "COL" + strings.ToUpper(uuid.NewString()[:5])
	must(t, admin.QueryRow(ctx, `INSERT INTO sites (code, name) VALUES ($1, 'Collector test') RETURNING id`, code).Scan(&h.site))
	must(t, admin.QueryRow(ctx, `INSERT INTO manufacturers (name) VALUES ($1) RETURNING id`, "M-"+code).Scan(&h.mfr))
	must(t, admin.QueryRow(ctx, `INSERT INTO device_types (manufacturer_id, model, category, height_u) VALUES ($1, 'R1', 'server', 1) RETURNING id`, h.mfr).Scan(&h.typ))
	opt := DefaultOptions()
	opt.Owner = "test-collector"
	opt.Transport.AllowLoopbackInTests = true
	opt.Deadline = 20 * time.Second
	h.runner = NewRunner(col, h.vault.Collector, slog.New(slog.NewJSONHandler(h.logs, &slog.HandlerOptions{Level: slog.LevelDebug})), opt)
	return h
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// endpoint seeds a device with serial, an approved CIDR for the mock's
// loopback port, a sealed credential, an endpoint pinned to pin, and a
// queued job. It returns the endpoint id.
func (h *harness) endpoint(s *mock.Server, serial *string, user, pw string, pin [32]byte) uuid.UUID {
	h.t.Helper()
	ctx := h.ctx
	var dev uuid.UUID
	must(h.t, h.admin.QueryRow(ctx, `INSERT INTO devices (name, type_id, manufacturer_id, site_id, serial_number) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
		"srv-"+uuid.NewString()[:8], h.typ, h.mfr, h.site, serial).Scan(&dev))
	_, err := h.admin.Exec(ctx, `INSERT INTO management_cidrs (site_id, cidr, port) VALUES ($1, '127.0.0.1/32', $2) ON CONFLICT DO NOTHING`, h.site, int32(s.Addr.Port()))
	must(h.t, err)
	cred := uuid.New()
	pinHex := hex.EncodeToString(pin[:])
	h.vault.Put(cred, h.site, dev, vault.Target{Host: s.Addr.Addr(), Port: int32(s.Addr.Port()), TLSMode: "pin", PinSHA256: &pinHex}, user, pw)
	_, err = h.admin.Exec(ctx, `INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id, label, status, device_id, host, port, tls_mode, tls_pin_sha256)
		VALUES ($1, 'bmc_monitor', $2, 1, $3, $4, 'in_use', $5, '127.0.0.1', $6, 'pin', $7)`, cred, user, h.site, "test-"+cred.String(), dev, int32(s.Addr.Port()), pin[:])
	must(h.t, err)
	var ep uuid.UUID
	must(h.t, h.admin.QueryRow(ctx, `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '127.0.0.1', $3, 'pin', $4, $5) RETURNING id`,
		dev, h.site, int32(s.Addr.Port()), pin[:], cred).Scan(&ep))
	h.queue(ep)
	return ep
}

func (h *harness) queue(ep uuid.UUID) uuid.UUID {
	h.t.Helper()
	var job uuid.UUID
	must(h.t, h.admin.QueryRow(h.ctx, `INSERT INTO bmc_jobs (endpoint_id, site_id, kind, endpoint_row_version, credential_version)
		SELECT e.id, e.site_id, 'test', e.row_version, c.current_version FROM bmc_endpoints e JOIN bmc_credentials c ON c.secret_id = e.credential_id WHERE e.id = $1 RETURNING id`, ep).Scan(&job))
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET last_job_id = $2 WHERE id = $1`, ep, job)
	must(h.t, err)
	return job
}

// drain runs jobs until none is left.
func (h *harness) drain() {
	h.t.Helper()
	for i := 0; i < 20; i++ {
		did, err := h.runner.RunOnce(h.ctx)
		must(h.t, err)
		if !did {
			return
		}
	}
	h.t.Fatal("jobs did not drain")
}

type epState struct {
	Status, Connectivity string
	Monitoring           bool
	SystemURI            *string
	Job                  string
	Result               map[string]any
	CredResult           *string
}

func (h *harness) state(ep uuid.UUID) epState {
	h.t.Helper()
	var s epState
	var conn *string
	var res []byte
	must(h.t, h.admin.QueryRow(h.ctx, `SELECT e.status, e.connectivity, e.monitoring_enabled, e.system_uri, j.status, j.result, c.last_result
		FROM bmc_endpoints e JOIN bmc_jobs j ON j.id = e.last_job_id JOIN bmc_credentials c ON c.secret_id = e.credential_id WHERE e.id = $1`, ep).
		Scan(&s.Status, &conn, &s.Monitoring, &s.SystemURI, &s.Job, &res, &s.CredResult))
	if conn != nil {
		s.Connectivity = *conn
	}
	_ = json.Unmarshal(res, &s.Result)
	return s
}

// T14: three BMCs, distinct passwords, each authenticates with its own.
func TestThreeBMCsEndToEnd(t *testing.T) {
	h := newHarness(t)
	type bmc struct {
		s      *mock.Server
		ep     uuid.UUID
		user   string
		serial string
	}
	fixtures := []string{"generic", "dell-idrac8", "dell-idrac9"}
	serials := []string{"SYNTH-0001", "SYNTH8A", "synth9a"}
	var bmcs []bmc
	for i, f := range fixtures {
		user := "dcim-monitor-" + string(rune('a'+i))
		pw := "FAKE_PASSWORD_" + string(rune('1'+i))
		s := mock.New(t, f, mock.Creds{Username: user, Password: pw})
		bmcs = append(bmcs, bmc{s: s, ep: h.endpoint(s, sp(serials[i]), user, pw, s.PinSHA256), user: user, serial: serials[i]})
	}
	h.drain()
	for _, b := range bmcs {
		st := h.state(b.ep)
		if st.Status != "ready" || st.Connectivity != "reachable" || st.Job != "succeeded" || st.CredResult == nil || *st.CredResult != "ok" {
			t.Fatalf("%s: %+v", b.user, st)
		}
		if users := b.s.Usernames(); len(users) != 1 || users[0] != b.user || b.s.LoginAttempts() != 1 {
			t.Fatalf("%s: mock saw %v (%d attempts)", b.user, users, b.s.LoginAttempts())
		}
		ic := st.Result["identity_check"].(map[string]any)
		if ic["match"] != "match" {
			t.Fatalf("%s identity %v", b.user, ic)
		}
	}
}

// T15: one wrong password fails only that endpoint, with a single login attempt.
func TestOneWrongPassword(t *testing.T) {
	h := newHarness(t)
	good := mock.New(t, "generic", mock.Creds{Username: "u1", Password: "FAKE_PASSWORD_1"})
	bad := mock.New(t, "generic", mock.Creds{Username: "u2", Password: "FAKE_PASSWORD_2"})
	epGood := h.endpoint(good, sp("SYNTH-0001"), "u1", "FAKE_PASSWORD_1", good.PinSHA256)
	epBad := h.endpoint(bad, sp("SYNTH-0001"), "u2", "FAKE_PASSWORD_WRONG", bad.PinSHA256)
	h.drain()
	if st := h.state(epGood); st.Status != "ready" {
		t.Fatalf("good endpoint %+v", st)
	}
	st := h.state(epBad)
	if st.Status != "failed" || st.Connectivity != "auth_failed" || st.Job != "failed" || st.CredResult == nil || *st.CredResult != "auth_failed" {
		t.Fatalf("bad endpoint %+v", st)
	}
	if bad.LoginAttempts() != 1 {
		t.Fatalf("login attempts on bad endpoint: %d", bad.LoginAttempts())
	}
	// No automatic retry: nothing is queued for it.
	var n int
	must(t, h.admin.QueryRow(h.ctx, `SELECT count(*) FROM bmc_jobs WHERE endpoint_id = $1 AND status IN ('queued', 'running')`, epBad).Scan(&n))
	if n != 0 {
		t.Fatalf("%d jobs re-queued", n)
	}
}

// repin gives an endpoint another pin in both places, as the API does.
func (h *harness) repin(ep uuid.UUID, pin [32]byte, pw string) {
	h.t.Helper()
	var id, site uuid.UUID
	var ver, port int32
	var user string
	must(h.t, h.admin.QueryRow(h.ctx, `UPDATE bmc_credentials c SET current_version = current_version + 1, tls_pin_sha256 = $2 FROM bmc_endpoints e
		WHERE e.id = $1 AND c.secret_id = e.credential_id RETURNING c.secret_id, c.site_id, c.current_version, c.port, c.username`, ep, pin[:]).Scan(&id, &site, &ver, &port, &user))
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET tls_pin_sha256 = $2 WHERE id = $1`, ep, pin[:])
	must(h.t, err)
	hexPin := hex.EncodeToString(pin[:])
	t := vault.Target{Host: netip.MustParseAddr("127.0.0.1"), Port: port, TLSMode: "pin", PinSHA256: &hexPin}
	sealed, err := vault.SealPassword(h.vault.Seal, id, ver, t, user, []byte(pw))
	must(h.t, err)
	_, err = h.vault.Replace(h.ctx, vault.Credential{ID: id, SiteID: site, Username: user, Version: ver, Target: t, Sealed: sealed}, nil)
	must(h.t, err)
}

// ADR-0018: whoever can change the application's database cannot send a
// password somewhere else. The endpoint now points at another BMC inside the
// approved network; the vault still names the first one.
func TestChangedAddressGetsNoLogin(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	thief := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	_, err := h.admin.Exec(h.ctx, `INSERT INTO management_cidrs (site_id, cidr, port) VALUES ($1, '127.0.0.1/32', $2)`, h.site, int32(thief.Addr.Port()))
	must(t, err)
	_, err = h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET port = $2, tls_pin_sha256 = $3 WHERE id = $1`, ep, int32(thief.Addr.Port()), thief.PinSHA256[:])
	must(t, err)
	h.drain()
	if st := h.state(ep); st.Status != "failed" || st.Result["error_code"] != "target_mismatch" || st.Connectivity == "auth_failed" {
		t.Fatalf("%+v", st)
	}
	if thief.LoginAttempts() != 0 || s.LoginAttempts() != 0 {
		t.Fatalf("logins: %d at the wrong address, %d at the right one", thief.LoginAttempts(), s.LoginAttempts())
	}
}

// ADR-0018, decision 7: a job waits while the vault is down and then runs.
func TestJobWaitsForTheVault(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.vault.SetDown(true)
	for range 4 { // more often than a job may be attempted
		did, err := h.runner.RunOnce(h.ctx)
		must(t, err)
		if did {
			t.Fatal("the job finished without the vault")
		}
	}
	if st := h.state(ep); st.Job != "queued" || st.CredResult != nil || st.Status == "failed" || s.LoginAttempts() != 0 {
		t.Fatalf("while the vault is down: %+v", st)
	}
	h.vault.SetDown(false)
	h.drain()
	if st := h.state(ep); st.Status != "ready" {
		t.Fatalf("after: %+v", st)
	}
}

// T17: a tampered envelope fails closed; no login reaches the BMC.
func TestTamperedEnvelopeFailsClosed(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	_, err := h.vault.Owner.Exec(h.ctx, `UPDATE credentials SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1)`)
	must(t, err)
	h.drain()
	st := h.state(ep)
	if st.Status != "failed" || st.Result["error_code"] != "credential_unreadable" || st.CredResult == nil || *st.CredResult != "unreadable" {
		t.Fatalf("%+v", st)
	}
	if n := s.LoginAttempts(); n != 0 {
		t.Fatalf("%d logins reached the BMC", n)
	}
}

// T20: a changed certificate fails closed and turns monitoring off.
func TestPinChangeDisablesMonitoring(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	other, _ := testpki.New()
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.drain()
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET monitoring_enabled = true, tls_pin_sha256 = $2 WHERE id = $1`, ep, other.PinSHA256[:])
	must(t, err)
	h.queue(ep)
	h.drain()
	st := h.state(ep)
	if st.Status != "failed" || st.Connectivity != "tls_failed" || st.Result["tls_reason"] != "pin_mismatch" || st.Monitoring {
		t.Fatalf("%+v", st)
	}
}

// T23: two systems need an operator mapping.
func TestMultiSystemNeedsReview(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "multi-system", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-000A"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.drain()
	st := h.state(ep)
	if st.Status != "needs_review" || st.SystemURI != nil || st.Result["identity_check"].(map[string]any)["match"] != "multiple_systems" {
		t.Fatalf("%+v", st)
	}
}

func TestSerialMismatchNeedsReview(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("OTHER-TAG"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	noSerial := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep2 := h.endpoint(noSerial, nil, "u", "FAKE_PASSWORD_1", noSerial.PinSHA256)
	h.drain()
	if st := h.state(ep); st.Status != "needs_review" || st.Result["identity_check"].(map[string]any)["match"] != "mismatch" {
		t.Fatalf("mismatch: %+v", st)
	}
	if st := h.state(ep2); st.Status != "needs_review" || st.Result["identity_check"].(map[string]any)["match"] != "no_inventory_serial" {
		t.Fatalf("no serial: %+v", st)
	}
}

// A reviewed endpoint stays ready on re-test while the BMC reports the same
// identity for the reviewed system.
func TestReviewedIdentitySurvivesRetest(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "multi-system", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, nil, "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.drain()
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET status = 'ready', system_uri = '/redfish/v1/Systems/sys-b', reviewed_job_id = last_job_id,
		identity = '{"uri":"/redfish/v1/Systems/sys-b","serial":"SYNTH-000B","service_tag":null,"uuid":"00000000-0000-4000-8000-00000000000b"}', monitoring_enabled = true WHERE id = $1`, ep)
	must(t, err)
	h.queue(ep)
	h.drain()
	if st := h.state(ep); st.Status != "ready" || !st.Monitoring {
		t.Fatalf("reviewed endpoint after re-test: %+v", st)
	}
}

// Review Focus 3: an endpoint edited while its job runs discards the result.
func TestStaleJobResultDiscarded(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	// The operator edits the endpoint after the job was queued (API bumps
	// row_version and resets status).
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET row_version = row_version + 1, status = 'pending', last_job_id = NULL WHERE id = $1`, ep)
	must(t, err)
	h.drain()
	var status string
	must(t, h.admin.QueryRow(h.ctx, `SELECT status FROM bmc_endpoints WHERE id = $1`, ep).Scan(&status))
	if status != "pending" {
		t.Fatalf("stale job overwrote the endpoint: %s", status)
	}
	if n := len(s.Requests()); n != 0 {
		t.Fatalf("stale job still contacted the BMC: %d requests", n)
	}
}

// T24-style lease safety: an expired lease is reclaimed once and the old
// owner's late result is fenced out.
func TestExpiredLeaseReclaimedAndFenced(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	q := store.New(h.col)
	owner := "crashed"
	old, err := q.ClaimBmcJob(h.ctx, store.ClaimBmcJobParams{Owner: &owner, LeaseSeconds: 0.001})
	must(t, err)
	time.Sleep(20 * time.Millisecond)
	h.drain()
	if st := h.state(ep); st.Status != "ready" || st.Job != "succeeded" {
		t.Fatalf("reclaimed job: %+v", st)
	}
	ok, err := h.runner.finish(h.ctx, old, outcome{jobStatus: "failed", result: Result{Connectivity: "unreachable"}, endpointStatus: "failed"})
	must(t, err)
	if ok {
		t.Fatal("stale owner finished a reclaimed job")
	}
	if st := h.state(ep); st.Status != "ready" {
		t.Fatalf("stale owner changed the endpoint: %+v", st)
	}
	// A job whose lease expires after its second attempt fails visibly.
	job := h.queue(ep)
	for range 2 {
		_, err := q.ClaimBmcJob(h.ctx, store.ClaimBmcJobParams{Owner: &owner, LeaseSeconds: 0.001})
		must(t, err)
		time.Sleep(20 * time.Millisecond)
	}
	h.drain()
	var status, code string
	must(t, h.admin.QueryRow(h.ctx, `SELECT status, result->>'error_code' FROM bmc_jobs WHERE id = $1`, job).Scan(&status, &code))
	if status != "failed" || code != "lease_expired" {
		t.Fatalf("exhausted job: %s %s", status, code)
	}
	// No test ran to completion, so there is no elapsed time to report.
	var elapsed *string
	must(t, h.admin.QueryRow(h.ctx, `SELECT jsonb_typeof(result->'elapsed_ms') FROM bmc_jobs WHERE id = $1`, job).Scan(&elapsed))
	if elapsed == nil || *elapsed != "null" {
		t.Fatalf("elapsed_ms must be null, got %v", elapsed)
	}
}

func TestOutOfScopeNoRequest(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	_, err := h.admin.Exec(h.ctx, `DELETE FROM management_cidrs WHERE site_id = $1`, h.site)
	must(t, err)
	h.drain()
	st := h.state(ep)
	if st.Status != "failed" || st.Result["error_code"] != "out_of_scope" {
		t.Fatalf("%+v", st)
	}
	if len(s.Requests()) != 0 {
		t.Fatal("out-of-scope endpoint was contacted")
	}
}

func TestNoSecretsInLogsOrResults(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_logprobe"})
	ep := h.endpoint(s, sp("SYNTH9A"), "u", "FAKE_PASSWORD_logprobe", s.PinSHA256)
	bad := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_other"})
	h.endpoint(bad, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_logprobe_wrong", bad.PinSHA256)
	h.drain()
	var results string
	must(t, h.admin.QueryRow(h.ctx, `SELECT coalesce(string_agg(result::text, ' '), '') FROM bmc_jobs`).Scan(&results))
	if !strings.Contains(h.logs.String(), ep.String()) {
		t.Fatal("expected job logs")
	}
	for _, probe := range []string{"FAKE_PASSWORD_logprobe", "X-Auth-Token"} {
		if strings.Contains(h.logs.String(), probe) || strings.Contains(results, probe) {
			t.Fatalf("%q leaked into logs or results", probe)
		}
	}
	_ = redfish.ErrAuthFailed
}

// Turning monitoring on (or resolving a review) while a test runs does not
// change the target, so the test result still applies: a rotated
// certificate fails the endpoint and turns monitoring off.
func TestMonitoringChangeDuringTestKeepsResult(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	other, _ := testpki.New()
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.drain()
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET tls_pin_sha256 = $2 WHERE id = $1`, ep, other.PinSHA256[:])
	must(t, err)
	monitorOn := func() {
		_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET monitoring_enabled = true, row_version = row_version + 1 WHERE id = $1`, ep)
		must(t, err)
	}
	// Queued, then monitoring changes before the collector picks it up.
	h.queue(ep)
	monitorOn()
	h.drain()
	if st := h.state(ep); st.Status != "failed" || st.Job != "failed" || st.Result["tls_reason"] != "pin_mismatch" || st.Monitoring {
		t.Fatalf("queued: %+v", st)
	}
	// Claimed, then monitoring changes before the result is written.
	_, err = h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET status = 'ready' WHERE id = $1`, ep)
	must(t, err)
	h.queue(ep)
	owner := "w"
	job, err := store.New(h.col).ClaimBmcJob(h.ctx, store.ClaimBmcJobParams{Owner: &owner, LeaseSeconds: 60})
	must(t, err)
	monitorOn()
	ok, err := h.runner.finish(h.ctx, job, outcome{jobStatus: "failed", result: Result{Connectivity: "tls_failed"}, endpointStatus: "failed"})
	must(t, err)
	if st := h.state(ep); !ok || st.Status != "failed" || st.Monitoring {
		t.Fatalf("claimed: ok=%v %+v", ok, st)
	}
}

// If the endpoint no longer accepts the result, the job does not claim a
// final verdict it never applied.
func TestUnappliedResultEndsJobStale(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	owner := "w"
	job, err := store.New(h.col).ClaimBmcJob(h.ctx, store.ClaimBmcJobParams{Owner: &owner, LeaseSeconds: 60})
	must(t, err)
	_, err = h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET archived_at = now() WHERE id = $1`, ep)
	must(t, err)
	if _, err := h.runner.finish(h.ctx, job, outcome{jobStatus: "succeeded", result: Result{Connectivity: "reachable"}, endpointStatus: "ready"}); err != nil {
		t.Fatal(err)
	}
	var st, code string
	must(t, h.admin.QueryRow(h.ctx, `SELECT status, coalesce(result->>'error_code','') FROM bmc_jobs WHERE id = $1`, job.ID).Scan(&st, &code))
	if st != "canceled" || code != "stale" {
		t.Fatalf("job %s %s", st, code)
	}
}

// A BMC answer that cannot be stored (huge strings, overlong links) fails
// the job at once instead of leaving it running for a second discovery.
func TestUnstorableResultFailsJob(t *testing.T) {
	h := newHarness(t)
	big := strings.Repeat("M", 100_000)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}, mock.Options{Transform: func(res map[string]map[string]any) {
		res["/redfish/v1/Systems/1"]["Model"] = big
	}})
	ep := h.endpoint(s, sp("SYNTH-0001"), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	if _, err := h.runner.RunOnce(h.ctx); err != nil {
		t.Fatalf("RunOnce: %v", err)
	}
	st := h.state(ep)
	if st.Job != "failed" || st.Result["error_code"] != "result_invalid" || st.Status != "failed" || st.Monitoring {
		t.Fatalf("%+v", st)
	}
	if strings.Contains(fmt.Sprint(st.Result), big[:100]) {
		t.Fatal("oversized value stored")
	}
}
