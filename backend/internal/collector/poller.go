package collector

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/netip"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/monitoring"
	"invenio/backend/internal/redfish"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

// PollOptions tune the monitoring poller (ADR-0008).
type PollOptions struct {
	Owner     string
	Workers   int
	SiteCap   int
	Lease     time.Duration
	Deadline  time.Duration // whole group collection
	Poll      time.Duration // idle wait between claims
	Transport redfish.TransportOptions
	Rand      func() float64
}

func DefaultPollOptions() PollOptions {
	return PollOptions{Owner: "collector", Workers: 20, SiteCap: 10, Lease: 90 * time.Second, Deadline: 60 * time.Second,
		Poll: time.Second, Transport: redfish.DefaultTransportOptions(), Rand: rand.Float64}
}

// Poller claims due (endpoint, group) schedules and records observations.
// One HTTP client and Redfish session is kept per endpoint across polls.
type Poller struct {
	pool *pgxpool.Pool
	keys secrets.KeyWrapper
	log  *slog.Logger
	opt  PollOptions

	mu       sync.Mutex
	conns    map[uuid.UUID]*pollConn
	inflight map[uuid.UUID]bool
}

type pollConn struct {
	sig      string
	hc       *http.Client
	sessions *redfish.Sessions
	key      redfish.SessionKey
	client   *redfish.Client
	used     time.Time
}

func NewPoller(pool *pgxpool.Pool, keys secrets.KeyWrapper, log *slog.Logger, opt PollOptions) *Poller {
	if opt.Rand == nil {
		opt.Rand = rand.Float64
	}
	return &Poller{pool: pool, keys: keys, log: log, opt: opt, conns: map[uuid.UUID]*pollConn{}, inflight: map[uuid.UUID]bool{}}
}

// Run polls until ctx ends, with Workers concurrent runs, and keeps the
// collector heartbeat.
func (p *Poller) Run(ctx context.Context) error {
	defer p.Close(context.WithoutCancel(ctx))
	started := time.Now()
	beat := func() {
		if err := store.New(p.pool).UpsertHeartbeat(ctx, store.UpsertHeartbeatParams{Owner: p.opt.Owner, Role: "collector", StartedAt: started}); err != nil && ctx.Err() == nil {
			p.log.Warn("collector heartbeat failed")
		}
	}
	beat()
	ensure := func() {
		if err := store.New(p.pool).EnsurePartitions(ctx, 1); err != nil && ctx.Err() == nil {
			p.log.Warn("metric partitions could not be ensured")
		}
	}
	ensure()
	lastEnsure := time.Now()
	var wg sync.WaitGroup
	for range max(p.opt.Workers, 1) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ctx.Err() == nil {
				did, err := p.RunOnce(ctx)
				if err != nil && ctx.Err() == nil {
					p.log.Warn("poll failed", slog.String("error", err.Error()))
				}
				if !did {
					select {
					case <-ctx.Done():
					case <-time.After(p.opt.Poll):
					}
				}
			}
		}()
	}
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			wg.Wait()
			return nil
		case <-t.C:
			beat()
			p.evictIdle(ctx, 10*time.Minute)
			if time.Since(lastEnsure) > time.Hour {
				ensure()
				lastEnsure = time.Now()
			}
		}
	}
}

// Close logs out of every cached session.
func (p *Poller) Close(ctx context.Context) {
	p.mu.Lock()
	conns := p.conns
	p.conns = map[uuid.UUID]*pollConn{}
	p.mu.Unlock()
	for _, c := range conns {
		c.close(ctx)
	}
}

func (c *pollConn) close(ctx context.Context) {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	c.sessions.Close(cctx, c.key)
	c.hc.CloseIdleConnections()
}

func (p *Poller) evictIdle(ctx context.Context, idle time.Duration) {
	p.mu.Lock()
	var old []*pollConn
	for id, c := range p.conns {
		if time.Since(c.used) > idle && !p.inflight[id] {
			old = append(old, c)
			delete(p.conns, id)
		}
	}
	p.mu.Unlock()
	for _, c := range old {
		c.close(ctx)
	}
}

func (p *Poller) dropConn(ctx context.Context, id uuid.UUID) {
	p.mu.Lock()
	c := p.conns[id]
	delete(p.conns, id)
	p.mu.Unlock()
	if c != nil {
		c.close(ctx)
	}
}

// pollResult is what one run produced: an observation, or a classified
// failure before or during collection.
type pollResult struct {
	observation  *redfish.Observation
	connectivity string // "" leaves the endpoint's connectivity unchanged
	errorCode    string
	authFailed   bool
	sig          string // target signature the observation was read from
}

// RunOnce claims and runs one due schedule. It reports whether a schedule
// was claimed.
func (p *Poller) RunOnce(ctx context.Context) (bool, error) {
	q := store.New(p.pool)
	s, err := q.ClaimPollSchedule(ctx, store.ClaimPollScheduleParams{Owner: &p.opt.Owner, LeaseSeconds: p.opt.Lease.Seconds(), SiteCap: int64(p.opt.SiteCap)})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	p.mu.Lock()
	busy := p.inflight[s.EndpointID]
	if !busy {
		p.inflight[s.EndpointID] = true
	}
	p.mu.Unlock()
	if busy {
		// Another group of this endpoint is running here (a claim race the
		// query cannot fully exclude); give this one back.
		time.Sleep(50 * time.Millisecond)
		return true, q.ReleasePollSchedule(ctx, store.ReleasePollScheduleParams{EndpointID: s.EndpointID, Grp: s.Grp, Fence: s.Fence})
	}
	defer func() {
		p.mu.Lock()
		delete(p.inflight, s.EndpointID)
		p.mu.Unlock()
	}()
	log := p.log.With(slog.String("endpoint_id", s.EndpointID.String()), slog.String("group", s.Grp))
	res := p.collect(ctx, q, s, log)
	if res.authFailed {
		p.dropConn(ctx, s.EndpointID)
	}
	ok, err := p.write(ctx, s, res)
	if err != nil {
		return true, err
	}
	if !ok {
		log.Info("poll result discarded: claim lost or endpoint changed")
	}
	return true, nil
}

func (p *Poller) collect(ctx context.Context, q *store.Queries, s store.PollSchedule, log *slog.Logger) pollResult {
	e, err := q.CollectorEndpoint(ctx, s.EndpointID)
	if err != nil {
		return pollResult{errorCode: "endpoint_gone"}
	}
	cred, err := q.CollectorCredential(ctx, e.CredentialID)
	if err != nil {
		return pollResult{errorCode: "internal_error"}
	}
	sig := targetSig(e, cred)
	cidrs, err := q.CollectorSiteCidrs(ctx, e.SiteID)
	if err != nil {
		return pollResult{errorCode: "internal_error", sig: sig}
	}
	ap := netip.AddrPortFrom(e.Host, uint16(e.Port))
	scope := cidrScope(cidrs)
	if err := validateTarget(p.opt.Transport, ap, scope); err != nil {
		code := "out_of_scope"
		if errors.Is(err, redfish.ErrForbiddenAddress) {
			code = "forbidden_address"
		}
		return pollResult{errorCode: code, sig: sig}
	}
	if e.SystemUri == nil || *e.SystemUri == "" {
		return pollResult{errorCode: "no_system", sig: sig}
	}
	c, res := p.conn(ctx, q, e, cred, ap, scope, sig, log)
	if c == nil {
		return res
	}
	gctx, cancel := context.WithTimeout(ctx, p.opt.Deadline)
	defer cancel()
	obs, err := redfish.Collect(gctx, c.client, *e.SystemUri, redfish.Group(s.Grp))
	if err != nil {
		out := classifyPoll(err)
		out.sig = sig
		return out
	}
	return pollResult{observation: obs, connectivity: "reachable", sig: sig}
}

// conn returns the cached client for the endpoint, or builds one (opening
// the credential) when none exists or the target changed.
func (p *Poller) conn(ctx context.Context, q *store.Queries, e store.CollectorEndpointRow, cred store.BmcCredential, ap netip.AddrPort,
	scope redfish.Scope, sig string, log *slog.Logger) (*pollConn, pollResult) {
	p.mu.Lock()
	c := p.conns[e.ID]
	p.mu.Unlock()
	if c != nil && c.sig == sig {
		c.used = time.Now()
		return c, pollResult{}
	}
	if c != nil {
		p.dropConn(ctx, e.ID)
	}
	env, err := q.CollectorEnvelope(ctx, store.CollectorEnvelopeParams{ID: cred.SecretID, Version: cred.CurrentVersion})
	if err != nil {
		log.Warn("bmc credential envelope missing")
		return nil, pollResult{errorCode: "credential_unreadable", sig: sig}
	}
	password, err := secrets.Open(p.keys, &secrets.Envelope{ID: env.ID, Version: env.Version, Purpose: secrets.Purpose(env.Purpose), Alg: env.Alg,
		KeyID: env.KeyID, WrappedDEK: env.WrappedDek, Nonce: env.Nonce, Ciphertext: env.Ciphertext})
	if err != nil {
		log.Warn("bmc credential could not be decrypted")
		return nil, pollResult{errorCode: "credential_unreadable", sig: sig}
	}
	hc, err := redfish.NewTransport(redfish.Target{Addr: ap, TLS: trustOf(e)}, scope, p.opt.Transport)
	if err != nil {
		clear(password)
		return nil, pollResult{errorCode: "invalid_tls", sig: sig}
	}
	sessions := redfish.NewSessions()
	key := redfish.SessionKey{EndpointID: e.ID, Purpose: "bmc_monitor", CredVersion: cred.CurrentVersion}
	// The session owns the password and clears it on Close.
	client := sessions.Client(key, hc, redfish.BaseURL(ap), redfish.Credential{Username: cred.Username, Password: password, Version: cred.CurrentVersion})
	c = &pollConn{sig: sig, hc: hc, sessions: sessions, key: key, client: client, used: time.Now()}
	p.mu.Lock()
	p.conns[e.ID] = c
	p.mu.Unlock()
	return c, pollResult{}
}

func trustOf(e store.CollectorEndpointRow) redfish.TrustConfig {
	t := redfish.TrustConfig{Mode: e.TlsMode}
	switch e.TlsMode {
	case redfish.TrustCA:
		if e.TlsCaPem != nil {
			t.CAPEM = []byte(*e.TlsCaPem)
		}
		if e.TlsServerName != nil {
			t.ServerName = *e.TlsServerName
		}
	case redfish.TrustPin:
		copy(t.PinSHA256[:], e.TlsPinSha256)
	}
	return t
}

// targetSig identifies everything a session depends on; any change starts
// a new session and discards results read from the old target.
func targetSig(e store.CollectorEndpointRow, c store.BmcCredential) string {
	h := sha256.New()
	ca, sn := "", ""
	if e.TlsCaPem != nil {
		ca = *e.TlsCaPem
	}
	if e.TlsServerName != nil {
		sn = *e.TlsServerName
	}
	fmt.Fprintf(h, "%s|%d|%s|%x|%s|%s|%s|%d|%s", e.Host, e.Port, e.TlsMode, e.TlsPinSha256, ca, sn, c.SecretID, c.CurrentVersion, c.Username)
	return hex.EncodeToString(h.Sum(nil))
}

func validateTarget(opt redfish.TransportOptions, ap netip.AddrPort, s redfish.Scope) error {
	if opt.AllowLoopbackInTests && testing.Testing() && ap.Addr().IsLoopback() {
		if s.Allows(ap) {
			return nil
		}
		return redfish.ErrOutOfScope
	}
	return redfish.ValidateTarget(ap, s)
}

func classifyPoll(err error) pollResult {
	var te *redfish.TLSError
	switch c := redfish.Classify(err); {
	case errors.Is(c, redfish.ErrAuthFailed):
		return pollResult{connectivity: "auth_failed", errorCode: "auth_failed", authFailed: true}
	case errors.As(c, &te):
		return pollResult{connectivity: "tls_failed", errorCode: "tls_failed"}
	case errors.Is(c, redfish.ErrUnreachable), errors.Is(err, context.DeadlineExceeded):
		return pollResult{connectivity: "unreachable", errorCode: "unreachable"}
	case errors.Is(c, redfish.ErrOutOfScope):
		return pollResult{errorCode: "out_of_scope"}
	case errors.Is(c, redfish.ErrForbiddenAddress):
		return pollResult{errorCode: "forbidden_address"}
	}
	return pollResult{connectivity: "unknown", errorCode: "protocol_error"}
}

// write records the run in one transaction, only while this runner holds
// the claim (fence) and the endpoint still has the target the result was
// read from.
func (p *Poller) write(ctx context.Context, s store.PollSchedule, res pollResult) (bool, error) {
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	q := store.New(tx)
	failed := res.observation == nil || res.observation.Completeness == "failed"
	failures := int32(0)
	if failed {
		failures = s.Failures + 1
	}
	next := monitoring.NextDue(time.Now(), s.Grp, int(failures), p.opt.Rand)
	if _, err := q.FinishPollSchedule(ctx, store.FinishPollScheduleParams{NextDueAt: next, Failures: failures, EndpointID: s.EndpointID,
		Grp: s.Grp, Fence: s.Fence, Owner: &p.opt.Owner}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	e, err := q.CollectorEndpoint(ctx, s.EndpointID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, tx.Commit(ctx)
	}
	if err != nil {
		return false, err
	}
	if res.sig != "" {
		cred, err := q.CollectorCredential(ctx, e.CredentialID)
		if err != nil {
			return false, err
		}
		if targetSig(e, cred) != res.sig || e.Status != "ready" || !e.MonitoringEnabled {
			// Edited, re-credentialled or switched off while polling:
			// the schedule moves on, the observation is dropped.
			return false, tx.Commit(ctx)
		}
	}
	if res.authFailed {
		if err := q.PausePollEndpoint(ctx, store.PausePollEndpointParams{EndpointID: s.EndpointID, Until: ptr(time.Now().Add(monitoring.AuthPause))}); err != nil {
			return false, err
		}
	}
	if res.connectivity != "" {
		if err := q.SetEndpointConnectivity(ctx, store.SetEndpointConnectivityParams{ID: s.EndpointID, Connectivity: &res.connectivity}); err != nil {
			return false, err
		}
	}
	if failed {
		code := res.errorCode
		if code == "" && res.observation != nil && len(res.observation.Errors) > 0 {
			code = res.observation.Errors[0].Code
		}
		if code == "" {
			code = "failed"
		}
		if err := q.RecordSnapshotFailure(ctx, store.RecordSnapshotFailureParams{EndpointID: s.EndpointID, Grp: s.Grp, Generation: s.Fence, ErrorCode: &code}); err != nil {
			return false, err
		}
		return true, tx.Commit(ctx)
	}
	obs := res.observation
	if err := p.persist(ctx, q, s, e, obs); err != nil {
		return false, err
	}
	data, err := json.Marshal(snapshotData(obs))
	if err != nil {
		return false, err
	}
	observed := obs.ObservedAt
	if err := q.UpsertSnapshotSuccess(ctx, store.UpsertSnapshotSuccessParams{EndpointID: s.EndpointID, Grp: s.Grp, Generation: s.Fence,
		ObservedAt: &observed, Completeness: obs.Completeness, Data: data}); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// persist writes what a group observed beyond its snapshot (components,
// samples, events, transitions).
func (p *Poller) persist(ctx context.Context, q *store.Queries, s store.PollSchedule, e store.CollectorEndpointRow, obs *redfish.Observation) error {
	switch obs.Group {
	case redfish.GroupComponents:
		return p.persistComponents(ctx, q, e, obs)
	case redfish.GroupEvents:
		return p.persistEvents(ctx, q, e, obs)
	case redfish.GroupState:
		return p.persistTransition(ctx, q, e, obs)
	case redfish.GroupTelemetry:
		return p.persistSamples(ctx, q, s, e, obs)
	}
	return nil
}

// persistSamples stores each reading the BMC gave; a missing reading has
// no row (never 0), an unusable one is stored as invalid with no value.
func (p *Poller) persistSamples(ctx context.Context, q *store.Queries, s store.PollSchedule, e store.CollectorEndpointRow, obs *redfish.Observation) error {
	at := obs.ObservedAt.UTC()
	for _, sm := range obs.Samples {
		if err := q.InsertSample(ctx, store.InsertSampleParams{EndpointID: e.ID, SiteID: e.SiteID, MetricKey: sm.Key, Scope: sm.Scope,
			Role: sm.Role, Value: sm.Value, Unit: sm.Unit, Quality: sm.Quality, SourcePath: sm.Source, SampleAt: at, Generation: s.Fence}); err != nil {
			return err
		}
	}
	return nil
}

func (p *Poller) persistComponents(ctx context.Context, q *store.Queries, e store.CollectorEndpointRow, obs *redfish.Observation) error {
	rows, err := q.ActiveComponents(ctx, e.ID)
	if err != nil {
		return err
	}
	prev := make([]monitoring.StoredComponent, len(rows))
	for i, r := range rows {
		prev[i] = monitoring.StoredComponent{ID: r.ID, Category: r.Category, SlotKey: r.SlotKey, URI: r.ResourceUri, Serial: r.Serial,
			PartNumber: r.PartNumber, Model: r.Model, CapacityMiB: r.CapacityMib, Health: r.Health, StateRaw: r.StateRaw,
			Presence: r.Presence, MissingCount: int(r.MissingCount), SuspectedMissing: r.SuspectedMissing}
	}
	at := obs.ObservedAt
	for _, op := range monitoring.Reconcile(prev, obs.Components, obs.CompleteCategories, monitoring.MissingThreshold).Ops {
		r := op.Row
		switch op.Action {
		case "retire":
			if err := q.RetireComponent(ctx, store.RetireComponentParams{ID: r.ID, RetiredAt: &at}); err != nil {
				return err
			}
		case "insert":
			id, err := q.InsertComponent(ctx, store.InsertComponentParams{EndpointID: e.ID, DeviceID: e.DeviceID, SiteID: e.SiteID,
				Category: r.Category, SlotKey: r.SlotKey, ResourceUri: r.URI, Serial: r.Serial, PartNumber: r.PartNumber, Model: r.Model,
				CapacityMib: r.CapacityMiB, Health: r.Health, StateRaw: r.StateRaw, Presence: r.Presence, ObservedAt: at})
			if err != nil {
				return err
			}
			r.ID = id
		case "update":
			if err := q.UpdateComponent(ctx, store.UpdateComponentParams{ID: r.ID, ResourceUri: r.URI, Serial: r.Serial, PartNumber: r.PartNumber,
				Model: r.Model, CapacityMib: r.CapacityMiB, Health: r.Health, StateRaw: r.StateRaw, Presence: r.Presence,
				MissingCount: int32(r.MissingCount), SuspectedMissing: r.SuspectedMissing, Seen: op.Seen, ObservedAt: at}); err != nil {
				return err
			}
		}
		if op.Change == "" {
			continue
		}
		before, err := jsonOrNil(op.Before)
		if err != nil {
			return err
		}
		after, err := jsonOrNil(op.After)
		if err != nil {
			return err
		}
		if err := q.InsertComponentChange(ctx, store.InsertComponentChangeParams{ComponentID: r.ID, EndpointID: e.ID, SiteID: e.SiteID,
			Kind: op.Change, Before: before, After: after, ObservedAt: at}); err != nil {
			return err
		}
	}
	return nil
}

func jsonOrNil(m map[string]any) ([]byte, error) {
	if m == nil {
		return nil, nil
	}
	return json.Marshal(m)
}

func (p *Poller) persistEvents(ctx context.Context, q *store.Queries, e store.CollectorEndpointRow, obs *redfish.Observation) error {
	now := time.Now().UTC()
	for i, ev := range obs.Events {
		if i >= monitoring.MaxEventsPerRun {
			break
		}
		fp := monitoring.Fingerprint(ev)
		if _, err := q.InsertHardwareEvent(ctx, store.InsertHardwareEventParams{EndpointID: e.ID, DeviceID: e.DeviceID, SiteID: e.SiteID,
			LogUri: ev.LogURI, EntryID: ev.EntryID, Fingerprint: fp[:], Severity: ev.Severity, SeverityRaw: ev.SeverityRaw,
			MessageID: ev.MessageID, Message: ev.Message, OccurredAt: ev.Created, ReceivedAt: now}); err != nil {
			return err
		}
	}
	return nil
}

// persistTransition records a host power change only between two known
// states: the last successful state observation must still be fresh and
// the new run complete. Nothing is inferred across a gap.
func (p *Poller) persistTransition(ctx context.Context, q *store.Queries, e store.CollectorEndpointRow, obs *redfish.Observation) error {
	if obs.Completeness != "complete" || obs.State == nil || !knownPower(obs.State.Power) {
		return nil
	}
	prev, err := q.GetSnapshot(ctx, store.GetSnapshotParams{EndpointID: e.ID, Grp: string(redfish.GroupState)})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if prev.ObservedAt == nil || monitoring.Freshness(prev.ObservedAt, string(redfish.GroupState), obs.ObservedAt) != monitoring.Fresh {
		return nil
	}
	var d struct {
		Power string `json:"power"`
	}
	if json.Unmarshal(prev.Data, &d) != nil || !knownPower(d.Power) || d.Power == obs.State.Power || obs.ObservedAt.Before(*prev.ObservedAt) {
		return nil
	}
	return q.InsertPowerTransition(ctx, store.InsertPowerTransitionParams{EndpointID: e.ID, DeviceID: e.DeviceID, SiteID: e.SiteID,
		FromState: d.Power, ToState: obs.State.Power, FromObservedAt: *prev.ObservedAt, ToObservedAt: obs.ObservedAt})
}

func knownPower(s string) bool {
	switch s {
	case "on", "off", "powering_on", "powering_off":
		return true
	}
	return false
}

// snapshotData is the bounded summary kept per group.
func snapshotData(o *redfish.Observation) map[string]any {
	d := map[string]any{}
	if len(o.Errors) > 0 {
		d["errors"] = o.Errors
	}
	switch o.Group {
	case redfish.GroupState:
		if o.State != nil {
			d["power"], d["power_raw"], d["health"], d["health_raw"] = o.State.Power, o.State.PowerRaw, o.State.Health, o.State.HealthRaw
		}
	case redfish.GroupTelemetry:
		d["samples"] = len(o.Samples)
	case redfish.GroupComponents:
		d["components"] = len(o.Components)
		d["complete_categories"] = o.CompleteCategories
	case redfish.GroupEvents:
		d["events"] = len(o.Events)
	}
	return d
}

func ptr[T any](v T) *T { return &v }
