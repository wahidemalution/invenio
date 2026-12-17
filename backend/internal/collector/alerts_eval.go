package collector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/alerts"
	"invenio/backend/internal/monitoring"
	"invenio/backend/internal/store"
)

// AlertOptions configures the worker's alert evaluation (ADR-0009).
type AlertOptions struct {
	Every time.Duration
	Now   func() time.Time
	// RawRetentionDays is the configured life of raw samples; 0 turns the
	// retention_stalled rule off.
	RawRetentionDays int
}

func DefaultAlertOptions() AlertOptions {
	return AlertOptions{Every: 30 * time.Second, Now: time.Now, RawRetentionDays: 14}
}

// AlertEvaluator turns the stored monitoring state into alerts. Each run
// is idempotent and holds a transaction-scoped advisory lock, so only one
// worker evaluates at a time.
type AlertEvaluator struct {
	pool *pgxpool.Pool
	log  *slog.Logger
	opt  AlertOptions
}

func NewAlertEvaluator(pool *pgxpool.Pool, log *slog.Logger, opt AlertOptions) *AlertEvaluator {
	if opt.Now == nil {
		opt.Now = time.Now
	}
	if opt.Every <= 0 {
		opt.Every = 30 * time.Second
	}
	return &AlertEvaluator{pool: pool, log: log, opt: opt}
}

func (e *AlertEvaluator) Run(ctx context.Context) error {
	t := time.NewTicker(e.opt.Every)
	defer t.Stop()
	for {
		if err := e.RunOnce(ctx); err != nil && ctx.Err() == nil {
			e.log.Warn("alert evaluation failed", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}

func (e *AlertEvaluator) RunOnce(ctx context.Context) error {
	return pgx.BeginFunc(ctx, e.pool, func(tx pgx.Tx) error {
		q := store.New(tx)
		locked, err := q.TryAlertLock(ctx)
		if err != nil || !locked {
			return err
		}
		conds, err := e.conditions(ctx, q)
		if err != nil {
			return err
		}
		if err := e.closeUnmonitored(ctx, q); err != nil {
			return err
		}
		if err := e.apply(ctx, tx, conds); err != nil {
			return err
		}
		if err := e.suppress(ctx, q); err != nil {
			return err
		}
		// After suppression: alerts under maintenance are not sent.
		if err := e.enqueue(ctx, q); err != nil {
			return err
		}
		return q.RecordAlertEvaluation(ctx)
	})
}

// builtinAlertSettings mirror the column defaults of alert_settings, used
// when the default row is missing.
var builtinAlertSettings = store.AlertSetting{InletWarnC: 35, InletCritC: 40, InletHysteresisC: 2,
	UnreachableAttempts: 3, CollectorOfflineS: 60, PollLagS: 120}

const maxTitle = 300 // alerts.title CHECK

func clip(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// closeUnmonitored ends alerts of BMCs an operator stopped monitoring or
// removed: no observation will ever resolve them.
func (e *AlertEvaluator) closeUnmonitored(ctx context.Context, q *store.Queries) error {
	reason := "BMC monitoring stopped"
	ids, err := q.ResolveUnmonitoredAlerts(ctx, reason)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := q.InsertAlertHistory(ctx, store.InsertAlertHistoryParams{AlertID: id, Kind: "resolved", Note: &reason}); err != nil {
			return err
		}
	}
	return nil
}

func keyOf(rule string, ep *uuid.UUID, scope string) string {
	if ep == nil {
		return rule + "||" + scope
	}
	return rule + "|" + ep.String() + "|" + scope
}

// merge keeps one condition per key: bad over healthy over unknown (two
// component rows can share a slot after a replacement).
func merge(m map[string]alerts.Condition, order *[]string, c alerts.Condition) {
	k := keyOf(c.Key.Rule, c.Key.EndpointID, c.Key.Scope)
	old, ok := m[k]
	if !ok {
		*order = append(*order, k)
		m[k] = c
		return
	}
	rank := func(s alerts.State) int {
		switch s {
		case alerts.Bad:
			return 2
		case alerts.Healthy:
			return 1
		}
		return 0
	}
	if rank(c.State) > rank(old.State) {
		m[k] = c
	}
}

func (e *AlertEvaluator) conditions(ctx context.Context, q *store.Queries) ([]alerts.Condition, error) {
	now := e.opt.Now().UTC()
	rows, err := q.AlertSettings(ctx)
	if err != nil {
		return nil, err
	}
	set, bySite := builtinAlertSettings, map[uuid.UUID]store.AlertSetting{}
	for _, r := range rows {
		if r.SiteID == nil {
			set = r
		} else {
			bySite[*r.SiteID] = r
		}
	}
	// Collector rules are global and use the default row only.
	setFor := func(site uuid.UUID) store.AlertSetting {
		if s, ok := bySite[site]; ok {
			return s
		}
		return set
	}
	m := map[string]alerts.Condition{}
	var order []string
	add := func(c alerts.Condition) { merge(m, &order, c) }

	// Global: collector heartbeat and poll lag.
	ci, err := q.AlertCollectorInputs(ctx)
	if err != nil {
		return nil, err
	}
	collectorDown := ci.Monitored > 0 && now.Sub(ci.LastCollectorSeen) > time.Duration(set.CollectorOfflineS)*time.Second
	c := alerts.Condition{Key: alerts.Key{Rule: "collector_offline"}, Severity: "critical", Title: "Collector offline",
		ObservedAt: now, Evidence: map[string]any{"monitored_endpoints": ci.Monitored}}
	if collectorDown {
		c.State = alerts.Bad
		if !ci.LastCollectorSeen.Equal(time.Unix(0, 0)) {
			c.Evidence["last_seen_at"] = ci.LastCollectorSeen
		}
	} else {
		c.State = alerts.Healthy
	}
	add(c)
	lag := now.Sub(ci.OldestDue)
	c = alerts.Condition{Key: alerts.Key{Rule: "poll_lag"}, Severity: "warning", Title: "Polling delayed", ObservedAt: now,
		Evidence: map[string]any{"lag_seconds": int(lag.Seconds())}}
	switch {
	case collectorDown:
		c.State = alerts.Unknown // the parent alert covers it
	case lag > time.Duration(set.PollLagS)*time.Second:
		c.State = alerts.Bad
	default:
		c.State = alerts.Healthy
	}
	add(c)

	if err := e.platformConditions(ctx, q, add, now); err != nil {
		return nil, err
	}

	eps, err := q.AlertEndpointInputs(ctx)
	if err != nil {
		return nil, err
	}
	for _, r := range eps {
		ep, site, dev := ptr(r.EndpointID), ptr(r.SiteID), ptr(r.DeviceID)
		base := func(rule, sev, title string) alerts.Condition {
			return alerts.Condition{Key: alerts.Key{Rule: rule, EndpointID: ep}, Severity: sev, Title: title,
				SiteID: site, DeviceID: dev, Evidence: map[string]any{"device": r.DeviceName}}
		}
		fresh := monitoring.Freshness(r.LastSuccessAt, "state", now) == monitoring.Fresh
		healthyAt := func(c alerts.Condition) alerts.Condition {
			if fresh && r.ErrorCode == nil {
				c.State, c.ObservedAt = alerts.Healthy, *r.LastSuccessAt
			}
			return c
		}
		conn := ""
		if r.Connectivity != nil {
			conn = *r.Connectivity
		}
		attempt := now
		if r.LastAttemptAt != nil {
			attempt = *r.LastAttemptAt
		}
		for _, x := range []struct{ rule, conn, title string }{
			{"bmc_auth_failed", "auth_failed", "BMC credentials rejected"},
			{"bmc_tls_failed", "tls_failed", "BMC certificate mismatch"},
		} {
			c := base(x.rule, "critical", x.title+": "+r.DeviceName)
			if conn == x.conn {
				c.State, c.ObservedAt = alerts.Bad, attempt
			} else {
				c = healthyAt(c)
			}
			add(c)
		}
		c := base("bmc_unreachable", "critical", "BMC unreachable: "+r.DeviceName)
		c.Evidence["consecutive_failures"] = r.Failures
		switch {
		case collectorDown:
		case r.ErrorCode != nil && *r.ErrorCode == "unreachable" && r.Failures >= setFor(r.SiteID).UnreachableAttempts:
			c.State, c.ObservedAt = alerts.Bad, attempt
		default:
			c = healthyAt(c)
		}
		add(c)
		c = base("data_stale", "warning", "Stale data: "+r.DeviceName)
		if r.LastSuccessAt != nil {
			c.Evidence["last_success_at"] = *r.LastSuccessAt
		}
		paused := r.PausedUntil != nil && r.PausedUntil.After(now)
		switch {
		case collectorDown, paused, conn == "unreachable", conn == "auth_failed", conn == "tls_failed":
			// Unknown: a parent or the endpoint's own alert names the cause.
		case fresh:
			c.State, c.ObservedAt = alerts.Healthy, *r.LastSuccessAt
		case r.LastSuccessAt != nil && monitoring.Freshness(r.LastAttemptAt, "state", now) == monitoring.Fresh:
			c.State, c.ObservedAt = alerts.Bad, attempt
			// Without a recent attempt nothing polled this device yet (the
			// collector just recovered, or monitoring was just enabled).
		}
		add(c)
	}

	comps, err := q.AlertComponentInputs(ctx)
	if err != nil {
		return nil, err
	}
	for _, r := range comps {
		ep, site, dev := ptr(r.EndpointID), ptr(r.SiteID), ptr(r.DeviceID)
		fresh := monitoring.Freshness(r.GroupSuccessAt, "components", now) == monitoring.Fresh
		scope := r.Category + ":" + r.SlotKey
		ev := map[string]any{"device": r.DeviceName, "category": r.Category, "slot": r.SlotKey, "uri": r.ResourceUri,
			"health": r.Health, "presence": r.Presence, "last_seen_at": r.LastSeenAt}
		if r.Serial != nil {
			ev["serial"] = *r.Serial
		}
		if r.StateRaw != nil {
			ev["state_raw"] = *r.StateRaw
		}
		if r.GroupSuccessAt != nil {
			ev["observed_at"] = *r.GroupSuccessAt
		}
		mk := func(rule, sev, title string) alerts.Condition {
			return alerts.Condition{Key: alerts.Key{Rule: rule, EndpointID: ep, Scope: scope}, Severity: sev,
				Title: title + ": " + r.DeviceName + " " + r.SlotKey, SiteID: site, DeviceID: dev, Evidence: ev}
		}
		var at time.Time
		if r.GroupSuccessAt != nil {
			at = *r.GroupSuccessAt
		}
		retired := r.RetiredAt != nil
		crit := mk("component_critical", "critical", "Critical component")
		warn := mk("component_warning", "warning", "Component warning")
		miss := mk("component_missing", "warning", "Component suspected missing")
		if fresh {
			crit.ObservedAt, warn.ObservedAt, miss.ObservedAt = at, at, at
			switch {
			case retired:
				crit.State, warn.State, miss.State = alerts.Healthy, alerts.Healthy, alerts.Healthy
			case r.Presence != "present":
				// Its last health says nothing about a part that is not there.
			case r.Health == "critical":
				crit.State, warn.State = alerts.Bad, alerts.Healthy // escalated: the critical alert carries it
			case r.Health == "warning":
				crit.State, warn.State = alerts.Healthy, alerts.Bad
			case r.Health == "ok":
				crit.State, warn.State = alerts.Healthy, alerts.Healthy
			}
			if !retired {
				switch {
				case r.RemovalAccepted:
				case r.SuspectedMissing:
					miss.State = alerts.Bad
				case r.Presence == "present":
					miss.State = alerts.Healthy
				}
			}
		} else if r.SuspectedMissing && !r.RemovalAccepted && !retired {
			// Suspected missing is itself the result of complete runs.
			miss.State, miss.ObservedAt = alerts.Bad, r.LastSeenAt
		}
		add(crit)
		add(warn)
		add(miss)
	}

	inlet, err := q.AlertInletSamples(ctx)
	if err != nil {
		return nil, err
	}
	for i := 0; i < len(inlet); {
		j := i
		for j < len(inlet) && inlet[j].EndpointID == inlet[i].EndpointID && inlet[j].Scope == inlet[i].Scope {
			j++
		}
		e.inletCondition(add, inlet[i:j], setFor(inlet[i].SiteID), now)
		i = j
	}

	out := make([]alerts.Condition, 0, len(order))
	for _, k := range order {
		out = append(out, m[k])
	}
	return out, nil
}

// inletCondition: rows are one sensor's samples, newest first.
func (e *AlertEvaluator) inletCondition(add func(alerts.Condition), rows []store.AlertInletSamplesRow, set store.AlertSetting, now time.Time) {
	r0 := rows[0]
	var vals []float64
	var times []time.Time
	for _, r := range rows {
		if r.Quality != "ok" || r.Value == nil || monitoring.Freshness(&r.SampleAt, "telemetry", now) != monitoring.Fresh {
			break // consecutive fresh valid samples only
		}
		vals, times = append(vals, *r.Value), append(times, r.SampleAt)
		if len(vals) == 3 {
			break
		}
	}
	c := alerts.Condition{Key: alerts.Key{Rule: "inlet_temperature", EndpointID: ptr(r0.EndpointID), Scope: r0.Scope},
		SiteID: ptr(r0.SiteID), DeviceID: ptr(r0.DeviceID), Severity: "warning",
		Title: fmt.Sprintf("High inlet temperature: %s", r0.DeviceName),
		Evidence: map[string]any{"device": r0.DeviceName, "sensor": r0.Scope, "source": r0.SourcePath, "values_c": vals,
			"warn_c": set.InletWarnC, "crit_c": set.InletCritC}}
	if len(vals) == 0 {
		add(c)
		return
	}
	c.ObservedAt = times[0]
	above := func(th float64) bool {
		if len(vals) < 3 {
			return false
		}
		for _, v := range vals {
			if v < th {
				return false
			}
		}
		return true
	}
	switch {
	case above(set.InletCritC):
		c.State, c.Severity = alerts.Bad, "critical"
	case above(set.InletWarnC):
		c.State = alerts.Bad
	case vals[0] < set.InletWarnC-set.InletHysteresisC:
		c.State = alerts.Healthy
	}
	add(c)
}

func (e *AlertEvaluator) apply(ctx context.Context, tx pgx.Tx, conds []alerts.Condition) error {
	active, err := store.New(tx).ActiveAlerts(ctx)
	if err != nil {
		return err
	}
	byKey := map[string]store.Alert{}
	for _, a := range active {
		byKey[keyOf(a.Rule, a.EndpointID, a.Scope)] = a
	}
	for _, c := range conds {
		row, has := byKey[keyOf(c.Key.Rule, c.Key.EndpointID, c.Key.Scope)]
		var act *alerts.Active
		if has {
			act = &alerts.Active{Status: row.Status, Severity: row.Severity, HealthyStreak: int(row.HealthyStreak), LastObservedAt: row.LastObservedAt}
		}
		d := alerts.Decide(act, c)
		if d.Action == alerts.None {
			continue
		}
		c.Title = clip(c.Title, maxTitle)
		// A savepoint per alert: one the database rejects must not stop the rest.
		err := pgx.BeginFunc(ctx, tx, func(sp pgx.Tx) error { return write(ctx, store.New(sp), row, c, d) })
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			e.log.Warn("alert not stored", slog.String("rule", c.Key.Rule), slog.String("error", err.Error()))
		}
	}
	return nil
}

// write stores one decision with its history.
func write(ctx context.Context, q *store.Queries, row store.Alert, c alerts.Condition, d alerts.Decision) error {
	var observed *time.Time
	if !c.ObservedAt.IsZero() {
		observed = ptr(c.ObservedAt.UTC())
	}
	switch d.Action {
	case alerts.Open:
		ev, err := json.Marshal(c.Evidence)
		if err != nil {
			return err
		}
		id, err := q.InsertAlert(ctx, store.InsertAlertParams{Rule: c.Key.Rule, SiteID: c.SiteID, EndpointID: c.Key.EndpointID,
			DeviceID: c.DeviceID, Scope: c.Key.Scope, Severity: c.Severity, Title: c.Title, Evidence: ev, LastObservedAt: observed})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := q.InsertAlertHistory(ctx, store.InsertAlertHistoryParams{AlertID: id, Kind: "opened"}); err != nil {
			return err
		}
	case alerts.Touch:
		ev, err := json.Marshal(c.Evidence)
		if err != nil {
			return err
		}
		reopen := row.Status == "acknowledged" && row.Severity == "warning" && c.Severity == "critical"
		n, err := q.TouchAlert(ctx, store.TouchAlertParams{ID: row.ID, LastObservedAt: observed, Severity: c.Severity, Title: c.Title, Evidence: ev, Reopen: reopen})
		if err != nil {
			return err
		}
		if n == 1 && c.Severity != row.Severity {
			note := row.Severity + " -> " + c.Severity
			if err := q.InsertAlertHistory(ctx, store.InsertAlertHistoryParams{AlertID: row.ID, Kind: "severity_changed", Note: &note}); err != nil {
				return err
			}
		}
	case alerts.Count:
		if err := q.CountAlertHealthy(ctx, store.CountAlertHealthyParams{ID: row.ID, HealthyStreak: int32(d.HealthyStreak), LastObservedAt: observed}); err != nil {
			return err
		}
	case alerts.Resolve:
		n, err := q.ResolveAlertAuto(ctx, store.ResolveAlertAutoParams{ID: row.ID, HealthyStreak: int32(d.HealthyStreak), LastObservedAt: observed})
		if err != nil {
			return err
		}
		if n == 1 {
			if err := q.InsertAlertHistory(ctx, store.InsertAlertHistoryParams{AlertID: row.ID, Kind: "resolved"}); err != nil {
				return err
			}
		}
	}
	return nil
}

// suppress marks active alerts covered by a maintenance window now and
// clears the mark when no window covers them. Global alerts are never
// suppressed.
func (e *AlertEvaluator) suppress(ctx context.Context, q *store.Queries) error {
	wins, err := q.ActiveMaintenance(ctx)
	if err != nil {
		return err
	}
	active, err := q.ActiveAlerts(ctx)
	if err != nil {
		return err
	}
	for _, a := range active {
		var win *uuid.UUID
		if a.SiteID != nil {
			for _, w := range wins {
				if w.SiteID != *a.SiteID {
					continue
				}
				if w.DeviceIds == nil || (a.DeviceID != nil && containsID(w.DeviceIds, *a.DeviceID)) {
					win = ptr(w.ID)
					break
				}
			}
		}
		if (win == nil) == (a.SuppressedBy == nil) && (win == nil || *win == *a.SuppressedBy) {
			continue
		}
		if err := q.SetAlertSuppression(ctx, store.SetAlertSuppressionParams{ID: a.ID, WindowID: win}); err != nil {
			return err
		}
		kind := "suppressed"
		if win == nil {
			kind = "unsuppressed"
		}
		if err := q.InsertAlertHistory(ctx, store.InsertAlertHistoryParams{AlertID: a.ID, Kind: kind}); err != nil {
			return err
		}
	}
	return nil
}

func containsID(ids []uuid.UUID, id uuid.UUID) bool {
	for _, x := range ids {
		if x == id {
			return true
		}
	}
	return false
}
