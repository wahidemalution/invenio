//go:build integration

package collector

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/store"
)

func sp2(s string) *string { return &s }

// monitored onboards a mock BMC (test job → ready), enables monitoring and
// creates the four schedules due now, as the API does.
func (h *harness) monitored(s *mock.Server, serial string) uuid.UUID {
	h.t.Helper()
	ep := h.endpoint(s, sp2(serial), "u", "FAKE_PASSWORD_1", s.PinSHA256)
	h.drain()
	if st := h.state(ep); st.Status != "ready" {
		h.t.Fatalf("onboarding: %+v", st)
	}
	_, err := h.admin.Exec(h.ctx, `UPDATE bmc_endpoints SET monitoring_enabled = true WHERE id = $1`, ep)
	must(h.t, err)
	_, err = h.admin.Exec(h.ctx, `INSERT INTO poll_schedules (endpoint_id, grp, site_id, next_due_at)
		SELECT $1, g, $2, now() FROM unnest(ARRAY['state','telemetry','components','events']) g`, ep, h.site)
	must(h.t, err)
	return ep
}

func (h *harness) poller(mod ...func(*PollOptions)) *Poller {
	opt := DefaultPollOptions()
	opt.Owner = "test-poller"
	opt.Transport.AllowLoopbackInTests = true
	opt.Workers = 1
	for _, m := range mod {
		m(&opt)
	}
	p := NewPoller(h.col, h.open, slog.New(slog.NewJSONHandler(h.logs, &slog.HandlerOptions{Level: slog.LevelDebug})), opt)
	h.t.Cleanup(func() { p.Close(context.Background()) })
	return p
}

func (h *harness) pollAll(p *Poller) int {
	h.t.Helper()
	n := 0
	for i := 0; i < 40; i++ {
		did, err := p.RunOnce(h.ctx)
		must(h.t, err)
		if !did {
			return n
		}
		n++
	}
	h.t.Fatal("polls did not settle")
	return n
}

func (h *harness) due(ep uuid.UUID) {
	h.t.Helper()
	_, err := h.admin.Exec(h.ctx, `UPDATE poll_schedules SET next_due_at = now() - interval '1 second' WHERE endpoint_id = $1`, ep)
	must(h.t, err)
}

type snap struct {
	Generation              int64
	ObservedAt, LastSuccess *time.Time
	Completeness            string
	ErrorCode               *string
	Data                    map[string]any
}

func (h *harness) snap(ep uuid.UUID, grp string) *snap {
	h.t.Helper()
	var s snap
	var data []byte
	err := h.admin.QueryRow(h.ctx, `SELECT generation, observed_at, last_success_at, completeness, error_code, data FROM bmc_snapshots WHERE endpoint_id = $1 AND grp = $2`, ep, grp).
		Scan(&s.Generation, &s.ObservedAt, &s.LastSuccess, &s.Completeness, &s.ErrorCode, &data)
	if err != nil {
		return nil
	}
	_ = json.Unmarshal(data, &s.Data)
	return &s
}

func (h *harness) connectivity(ep uuid.UUID) string {
	var c *string
	must(h.t, h.admin.QueryRow(h.ctx, `SELECT connectivity FROM bmc_endpoints WHERE id = $1`, ep).Scan(&c))
	if c == nil {
		return ""
	}
	return *c
}

func TestPollsAllGroupsAndWritesSnapshots(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	p := h.poller()
	if n := h.pollAll(p); n != 4 {
		t.Fatalf("ran %d polls, want 4", n)
	}
	for _, g := range []string{"state", "telemetry", "components", "events"} {
		sn := h.snap(ep, g)
		if sn == nil || sn.Completeness != "complete" || sn.LastSuccess == nil || sn.ObservedAt == nil {
			t.Fatalf("%s: %+v", g, sn)
		}
	}
	if st := h.snap(ep, "state"); st.Data["power"] != "on" || st.Data["health"] != "ok" {
		t.Fatalf("state data %+v", st.Data)
	}
	var leased, failures int
	var soonest time.Time
	must(t, h.admin.QueryRow(h.ctx, `SELECT count(*) FILTER (WHERE lease_owner IS NOT NULL), sum(failures), min(next_due_at) FROM poll_schedules WHERE endpoint_id = $1`, ep).
		Scan(&leased, &failures, &soonest))
	if leased != 0 || failures != 0 || time.Until(soonest) < 20*time.Second {
		t.Fatalf("schedules leased=%d failures=%d next=%v", leased, failures, time.Until(soonest))
	}
	if h.connectivity(ep) != "reachable" {
		t.Fatal(h.connectivity(ep))
	}
}

// Review Focus 1 / T24: a runner whose claim was taken over writes nothing.
func TestFencedWriterDiscarded(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH-0001")
	_, err := h.admin.Exec(h.ctx, `UPDATE poll_schedules SET next_due_at = now() + interval '1 hour' WHERE endpoint_id = $1 AND grp <> 'state'`, ep)
	must(t, err)
	q := store.New(h.col)
	old, err := q.ClaimPollSchedule(h.ctx, store.ClaimPollScheduleParams{Owner: sp2("crashed"), LeaseSeconds: 0.001, SiteCap: 10})
	must(t, err)
	time.Sleep(20 * time.Millisecond)
	p := h.poller()
	h.pollAll(p)
	before := h.snap(ep, "state")
	if before == nil || before.Generation != old.Fence+1 {
		t.Fatalf("reclaimed run: %+v (old fence %d)", before, old.Fence)
	}
	stalePower := "off"
	ok, err := p.write(h.ctx, old, pollResult{observation: stateObs(stalePower)})
	must(t, err)
	if ok {
		t.Fatal("old owner wrote after losing its claim")
	}
	if after := h.snap(ep, "state"); after.Generation != before.Generation || after.Data["power"] != "on" {
		t.Fatalf("snapshot changed: %+v", after)
	}
}

func TestOnePollPerEndpointAndSiteCap(t *testing.T) {
	h := newHarness(t)
	a := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	b := h.monitored(mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"}), "SYNTH-0001")
	q := store.New(h.col)
	claim := func(cap int64) (store.PollSchedule, error) {
		return q.ClaimPollSchedule(h.ctx, store.ClaimPollScheduleParams{Owner: sp2("w"), LeaseSeconds: 60, SiteCap: cap})
	}
	first, err := claim(10)
	must(t, err)
	second, err := claim(10)
	must(t, err)
	if first.EndpointID == second.EndpointID {
		t.Fatalf("two groups of one endpoint in flight: %s %s", first.Grp, second.Grp)
	}
	if (first.EndpointID != a && first.EndpointID != b) || (second.EndpointID != a && second.EndpointID != b) {
		t.Fatal("unexpected endpoints")
	}
	if _, err := claim(2); err == nil {
		t.Fatal("site cap 2 exceeded")
	}
}

// Review Focus 3 / T32: an unreachable BMC keeps the last known host state
// with its own time; nothing is inferred.
func TestUnreachableKeepsLastKnown(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH-0001")
	p := h.poller()
	h.pollAll(p)
	before := h.snap(ep, "state")
	s.SetDown(true)
	h.due(ep)
	h.pollAll(p)
	after := h.snap(ep, "state")
	if after.Completeness != "failed" || after.ErrorCode == nil || *after.ErrorCode != "unreachable" || after.Data["power"] != "on" ||
		!after.ObservedAt.Equal(*before.ObservedAt) || !after.LastSuccess.Equal(*before.LastSuccess) {
		t.Fatalf("before %+v after %+v", before, after)
	}
	if h.connectivity(ep) != "unreachable" {
		t.Fatal(h.connectivity(ep))
	}
	var failures int
	var next time.Time
	must(t, h.admin.QueryRow(h.ctx, `SELECT failures, next_due_at FROM poll_schedules WHERE endpoint_id = $1 AND grp = 'state'`, ep).Scan(&failures, &next))
	if failures != 1 || time.Until(next) < 50*time.Second {
		t.Fatalf("backoff failures=%d next in %v", failures, time.Until(next))
	}
}

func TestAuthFailurePausesEndpoint(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH-0001")
	p := h.poller()
	h.pollAll(p)
	s.SetPassword("FAKE_PASSWORD_rotated")
	attempts := s.LoginAttempts()
	h.due(ep)
	h.pollAll(p)
	h.due(ep)
	h.pollAll(p)
	if n := s.LoginAttempts() - attempts; n != 1 {
		t.Fatalf("%d login attempts after the password changed, want exactly 1", n)
	}
	var paused int
	must(t, h.admin.QueryRow(h.ctx, `SELECT count(*) FROM poll_schedules WHERE endpoint_id = $1 AND paused_until > now() + interval '14 minutes'`, ep).Scan(&paused))
	if paused != 4 || h.connectivity(ep) != "auth_failed" {
		t.Fatalf("paused=%d connectivity=%s", paused, h.connectivity(ep))
	}
	if st := h.snap(ep, "state"); st.Data["power"] != "on" {
		t.Fatalf("host state lost: %+v", st)
	}
}

// T31: host off with the BMC reachable: independent states.
func TestHostOffBMCReachable(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	sys := s.Resource("/redfish/v1/Systems/1")
	sys["PowerState"] = "Off"
	s.Set("/redfish/v1/Systems/1", sys)
	ep := h.monitored(s, "SYNTH-0001")
	h.pollAll(h.poller())
	st := h.snap(ep, "state")
	if st.Completeness != "complete" || st.Data["power"] != "off" || st.Data["health"] != "ok" || h.connectivity(ep) != "reachable" {
		t.Fatalf("%+v %s", st, h.connectivity(ep))
	}
}

func TestSessionReusedAcrossPolls(t *testing.T) {
	h := newHarness(t)
	s := mock.New(t, "dell-idrac9", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	ep := h.monitored(s, "SYNTH9A")
	before := s.Logins()
	p := h.poller()
	h.pollAll(p)
	h.due(ep)
	h.pollAll(p)
	if n := s.Logins() - before; n != 1 {
		t.Fatalf("%d logins for 8 polls, want 1", n)
	}
}

// T25: a slow BMC does not hold up another endpoint.
func TestTimeoutOthersContinue(t *testing.T) {
	h := newHarness(t)
	slow := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	fast := mock.New(t, "generic", mock.Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	a := h.monitored(slow, "SYNTH-0001")
	b := h.monitored(fast, "SYNTH-0001")
	slow.SetDelay(5 * time.Second)
	p := h.poller(func(o *PollOptions) {
		o.Workers = 2
		o.Poll = 20 * time.Millisecond
		o.Transport.RequestTimeout = time.Second
		o.Deadline = 2 * time.Second
	})
	ctx, cancel := context.WithTimeout(h.ctx, 4*time.Second)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); _ = p.Run(ctx) }()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		done := 0
		for _, g := range []string{"state", "telemetry", "components"} {
			if sn := h.snap(b, g); sn != nil && sn.Completeness == "complete" {
				done++
			}
		}
		if done == 3 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	cancel()
	wg.Wait()
	for _, g := range []string{"state", "telemetry", "components"} {
		if sn := h.snap(b, g); sn == nil || sn.Completeness != "complete" {
			t.Fatalf("fast endpoint %s not polled: %+v", g, sn)
		}
	}
	if sn := h.snap(a, "state"); sn != nil && sn.Completeness == "complete" {
		t.Fatalf("slow endpoint should not have completed: %+v", sn)
	}
}

func stateObs(power string) *redfish.Observation {
	return &redfish.Observation{Group: redfish.GroupState, ObservedAt: time.Now().UTC(), Completeness: "complete",
		State: &redfish.HostState{Power: power, Health: "ok"}}
}
