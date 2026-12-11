// Package collector runs BMC onboarding jobs (ADR-0007): it claims a test
// job, decrypts that endpoint's own credential, talks Redfish to exactly the
// enrolled address and records the result. Results of jobs that became
// stale (endpoint edited, credential replaced, lease lost) are discarded.
package collector

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/bmc"
	"invenio/backend/internal/redfish"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

type Options struct {
	Owner     string
	Lease     time.Duration
	Deadline  time.Duration // whole job, including discovery
	Poll      time.Duration
	Workers   int
	Transport redfish.TransportOptions
}

func DefaultOptions() Options {
	return Options{Owner: "collector", Lease: 60 * time.Second, Deadline: 45 * time.Second, Poll: 2 * time.Second, Workers: 4,
		Transport: redfish.DefaultTransportOptions()}
}

type Runner struct {
	pool *pgxpool.Pool
	keys secrets.KeyWrapper
	log  *slog.Logger
	opt  Options
}

func NewRunner(pool *pgxpool.Pool, keys secrets.KeyWrapper, log *slog.Logger, opt Options) *Runner {
	return &Runner{pool: pool, keys: keys, log: log, opt: opt}
}

// Result is stored in bmc_jobs.result and served as BmcTestResult.
type Result struct {
	Connectivity  string             `json:"connectivity"`
	TLSReason     *string            `json:"tls_reason"`
	ErrorCode     *string            `json:"error_code"`
	ElapsedMS     int64              `json:"elapsed_ms"`
	Discovery     *redfish.Discovery `json:"discovery"`
	IdentityCheck *bmc.IdentityCheck `json:"identity_check"`
}

type outcome struct {
	jobStatus      string // succeeded, failed or canceled
	result         Result
	endpointStatus string // empty: leave the endpoint alone
	identity       []byte
	systemURI      *string
	credResult     *string
}

func sp(s string) *string { return &s }

// Run processes jobs until ctx ends, with Workers concurrent runners.
func (r *Runner) Run(ctx context.Context) error {
	done := make(chan struct{}, r.opt.Workers)
	for range r.opt.Workers {
		go func() {
			defer func() { done <- struct{}{} }()
			for ctx.Err() == nil {
				did, err := r.RunOnce(ctx)
				if err != nil && ctx.Err() == nil {
					r.log.Warn("bmc job loop error", slog.String("error_class", errClass(err)))
				}
				if !did || err != nil {
					select {
					case <-ctx.Done():
					case <-time.After(r.opt.Poll):
					}
				}
			}
		}()
	}
	for range r.opt.Workers {
		<-done
	}
	return nil
}

func errClass(err error) string {
	var te *redfish.TLSError
	switch {
	case errors.As(err, &te):
		return "tls_" + te.Reason
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	default:
		return "internal"
	}
}

// RunOnce claims and runs at most one job. It reports whether a job ran.
func (r *Runner) RunOnce(ctx context.Context) (bool, error) {
	q := store.New(r.pool)
	if gone, err := q.FailExhaustedBmcJobs(ctx); err != nil {
		return false, err
	} else {
		for _, g := range gone {
			r.log.Warn("bmc job lease expired after last attempt", slog.String("job_id", g.ID.String()), slog.String("endpoint_id", g.EndpointID.String()))
		}
	}
	owner := r.opt.Owner
	job, err := q.ClaimBmcJob(ctx, store.ClaimBmcJobParams{Owner: &owner, LeaseSeconds: r.opt.Lease.Seconds()})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	log := r.log.With(slog.String("job_id", job.ID.String()), slog.String("endpoint_id", job.EndpointID.String()), slog.Int("attempt", int(job.Attempts)))
	out := r.execute(ctx, q, job, log)
	ok, err := r.finish(ctx, job, out)
	if pe := (*pgconn.PgError)(nil); errors.As(err, &pe) && (strings.HasPrefix(pe.Code, "22") || strings.HasPrefix(pe.Code, "23")) {
		// The BMC's answer could not be stored (oversized or malformed
		// values). Fail now; leaving the job running would make a second
		// worker repeat the discovery after the lease.
		log.Warn("bmc job result rejected by the database", slog.String("constraint", pe.ConstraintName))
		out = resultInvalid(out)
		ok, err = r.finish(ctx, job, out)
	}
	if err != nil {
		return true, err
	}
	if !ok {
		log.Info("bmc job result discarded: lease lost or job canceled")
		return true, nil
	}
	attrs := []any{slog.String("status", out.jobStatus), slog.String("connectivity", out.result.Connectivity), slog.Int64("elapsed_ms", out.result.ElapsedMS)}
	if out.result.ErrorCode != nil {
		attrs = append(attrs, slog.String("error_code", *out.result.ErrorCode))
	}
	log.Info("bmc test finished", attrs...)
	return true, nil
}

func failed(conn, code string) outcome {
	return outcome{jobStatus: "failed", endpointStatus: "failed", result: Result{Connectivity: conn, ErrorCode: sp(code)}}
}

// resultInvalid keeps only what is known to fit: the BMC was reached but
// its answer was unusable.
func resultInvalid(prev outcome) outcome {
	return outcome{jobStatus: "failed", endpointStatus: "failed",
		result: Result{Connectivity: prev.result.Connectivity, ElapsedMS: prev.result.ElapsedMS, ErrorCode: sp("result_invalid")}}
}

func stale() outcome {
	return outcome{jobStatus: "canceled", result: Result{Connectivity: "unknown", ErrorCode: sp("stale")}}
}

// cidrScope allows a target inside any of the site's approved CIDR/port pairs.
type cidrScope []store.CollectorSiteCidrsRow

func (s cidrScope) Allows(ap netip.AddrPort) bool {
	for _, c := range s {
		if c.Cidr.Contains(ap.Addr()) && (c.Port == 0 || int32(ap.Port()) == c.Port) {
			return true
		}
	}
	return false
}

func (r *Runner) execute(ctx context.Context, q *store.Queries, job store.BmcJob, log *slog.Logger) outcome {
	start := time.Now()
	out := r.test(ctx, q, job, log)
	out.result.ElapsedMS = time.Since(start).Milliseconds()
	return out
}

func (r *Runner) test(ctx context.Context, q *store.Queries, job store.BmcJob, log *slog.Logger) outcome {
	e, err := q.CollectorEndpoint(ctx, job.EndpointID)
	if errors.Is(err, pgx.ErrNoRows) {
		return stale()
	}
	if err != nil {
		return failed("unknown", "internal_error")
	}
	// Stale before any traffic: the operator changed the endpoint or the
	// credential after this job was queued.
	// Every change of host, TLS or credential cancels the active job and
	// queues a new one, so last_job_id is the target fence. Monitoring and
	// review changes bump row_version but leave the target alone.
	if e.LastJobID == nil || *e.LastJobID != job.ID {
		return stale()
	}
	cred, err := q.CollectorCredential(ctx, e.CredentialID)
	if err != nil {
		return failed("unknown", "internal_error")
	}
	if cred.CurrentVersion != job.CredentialVersion {
		return stale()
	}
	cidrs, err := q.CollectorSiteCidrs(ctx, e.SiteID)
	if err != nil {
		return failed("unknown", "internal_error")
	}
	ap := netip.AddrPortFrom(e.Host, uint16(e.Port))
	scope := cidrScope(cidrs)
	if err := r.validate(ap, scope); err != nil {
		if errors.Is(err, redfish.ErrForbiddenAddress) {
			return failed("unknown", "forbidden_address")
		}
		return failed("unknown", "out_of_scope")
	}
	env, err := q.CollectorEnvelope(ctx, store.CollectorEnvelopeParams{ID: cred.SecretID, Version: cred.CurrentVersion})
	unreadable := func() outcome {
		o := failed("unknown", "credential_unreadable")
		o.credResult = sp("unreadable")
		return o
	}
	if err != nil {
		log.Warn("bmc credential envelope missing")
		return unreadable()
	}
	password, err := secrets.Open(r.keys, &secrets.Envelope{ID: env.ID, Version: env.Version, Purpose: secrets.Purpose(env.Purpose), Alg: env.Alg,
		KeyID: env.KeyID, WrappedDEK: env.WrappedDek, Nonce: env.Nonce, Ciphertext: env.Ciphertext})
	if err != nil {
		log.Warn("bmc credential could not be decrypted")
		return unreadable()
	}
	defer clear(password)

	trust := redfish.TrustConfig{Mode: e.TlsMode}
	switch e.TlsMode {
	case redfish.TrustCA:
		if e.TlsCaPem != nil {
			trust.CAPEM = []byte(*e.TlsCaPem)
		}
		if e.TlsServerName != nil {
			trust.ServerName = *e.TlsServerName
		}
	case redfish.TrustPin:
		copy(trust.PinSHA256[:], e.TlsPinSha256)
	}
	hc, err := redfish.NewTransport(redfish.Target{Addr: ap, TLS: trust}, scope, r.opt.Transport)
	if err != nil {
		return failed("unknown", "invalid_tls")
	}
	base := redfish.BaseURL(ap)
	jctx, cancel := context.WithTimeout(ctx, r.opt.Deadline)
	defer cancel()
	sessions := redfish.NewSessions()
	key := redfish.SessionKey{EndpointID: e.ID, Purpose: "bmc_monitor", CredVersion: cred.CurrentVersion}
	pw := make([]byte, len(password))
	copy(pw, password)
	client := sessions.Client(key, hc, base, redfish.Credential{Username: cred.Username, Password: pw, Version: cred.CurrentVersion})
	d, derr := redfish.Discover(jctx, client)
	closeCtx, cc := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	sessions.Close(closeCtx, key)
	cc()
	hc.CloseIdleConnections()
	if derr != nil {
		return classify(derr)
	}
	return judge(e, d)
}

func (r *Runner) validate(ap netip.AddrPort, s redfish.Scope) error {
	if r.opt.Transport.AllowLoopbackInTests && testing.Testing() && ap.Addr().IsLoopback() {
		// Mock servers in tests; the transport honours this only inside a
		// test binary.
		if s.Allows(ap) {
			return nil
		}
		return redfish.ErrOutOfScope
	}
	return redfish.ValidateTarget(ap, s)
}

func classify(err error) outcome {
	switch c := redfish.Classify(err); {
	case errors.Is(c, redfish.ErrAuthFailed):
		o := failed("auth_failed", "auth_failed")
		o.credResult = sp("auth_failed")
		return o
	case errors.Is(c, redfish.ErrPermissionDenied):
		o := failed("reachable", "permission_denied")
		o.credResult = sp("permission_denied")
		return o
	default:
		var te *redfish.TLSError
		switch {
		case errors.As(c, &te):
			o := failed("tls_failed", "tls_failed")
			o.result.TLSReason = sp(te.Reason)
			return o
		case errors.Is(c, redfish.ErrUnreachable):
			return failed("unreachable", "unreachable")
		case errors.Is(c, redfish.ErrOutOfScope):
			return failed("unknown", "out_of_scope")
		case errors.Is(c, redfish.ErrForbiddenAddress):
			return failed("unknown", "forbidden_address")
		case errors.Is(c, redfish.ErrRedirect):
			return failed("reachable", "redirect_refused")
		case errors.Is(c, redfish.ErrBodyTooLarge):
			return failed("reachable", "response_too_large")
		default:
			return failed("reachable", "protocol_error")
		}
	}
}

func sameIdentity(a, b bmc.System) bool {
	eq := func(x, y *string) bool { return (x == nil && y == nil) || (x != nil && y != nil && *x == *y) }
	return a.URI == b.URI && eq(a.Serial, b.Serial) && eq(a.ServiceTag, b.ServiceTag) && eq(a.UUID, b.UUID)
}

// judge applies the identity rule (ADR-0007): one system whose serial or
// service tag matches inventory is ready; anything else needs an operator,
// unless an operator already mapped this endpoint to a system that still
// reports the same identity.
func judge(e store.CollectorEndpointRow, d *redfish.Discovery) outcome {
	systems := make([]bmc.System, 0, len(d.Systems))
	raw := make([][]byte, 0, len(d.Systems))
	for _, s := range d.Systems {
		systems = append(systems, bmc.System{URI: s.URI, Serial: s.Serial, ServiceTag: s.ServiceTag, UUID: s.UUID})
		b, _ := json.Marshal(bmc.System{URI: s.URI, Serial: s.Serial, ServiceTag: s.ServiceTag, UUID: s.UUID})
		raw = append(raw, b)
	}
	ic := bmc.CheckIdentity(e.DeviceSerial, systems)
	o := outcome{jobStatus: "succeeded", credResult: sp("ok"), result: Result{Connectivity: "reachable", Discovery: d, IdentityCheck: &ic}, endpointStatus: "needs_review"}
	if e.ReviewedJobID != nil && e.SystemUri != nil && len(e.Identity) > 0 {
		var reviewed bmc.System
		if json.Unmarshal(e.Identity, &reviewed) == nil {
			for i, s := range systems {
				if s.URI == *e.SystemUri && sameIdentity(s, reviewed) {
					o.endpointStatus, o.systemURI, o.identity = "ready", &systems[i].URI, raw[i]
					return o
				}
			}
		}
		return o
	}
	if ic.Match == bmc.MatchOK {
		o.endpointStatus, o.systemURI, o.identity = "ready", &systems[0].URI, raw[0]
	}
	return o
}

// finish records the outcome if this runner still holds the job (fence).
func (r *Runner) finish(ctx context.Context, job store.BmcJob, out outcome) (bool, error) {
	res, err := json.Marshal(out.result)
	if err != nil {
		return false, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	q := store.New(tx)
	if _, err := q.FinishBmcJob(ctx, store.FinishBmcJobParams{Status: out.jobStatus, Result: res, ID: job.ID, Fence: job.Fence}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if out.endpointStatus != "" {
		var caps []byte
		if out.result.Discovery != nil {
			if caps, err = json.Marshal(out.result.Discovery.Capabilities); err != nil {
				return false, err
			}
		}
		conn := out.result.Connectivity
		jobID := job.ID
		n, err := q.ApplyBmcTestResult(ctx, store.ApplyBmcTestResultParams{Status: out.endpointStatus, Connectivity: &conn, Identity: out.identity,
			Capabilities: caps, SystemUri: out.systemURI, ID: job.EndpointID, JobID: &jobID})
		if err != nil {
			return false, err
		}
		if n == 0 {
			// The endpoint moved on (edited or archived): the job must not
			// report a verdict that was never applied.
			_ = tx.Rollback(ctx)
			return r.finish(ctx, job, stale())
		}
	}
	if out.credResult != nil {
		e, err := q.CollectorEndpoint(ctx, job.EndpointID)
		if err == nil {
			if err := q.RecordCredentialResult(ctx, store.RecordCredentialResultParams{Result: out.credResult, SecretID: e.CredentialID, Version: job.CredentialVersion}); err != nil {
				return false, err
			}
		}
	}
	return true, tx.Commit(ctx)
}
