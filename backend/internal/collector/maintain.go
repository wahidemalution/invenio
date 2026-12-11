package collector

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/monitoring"
	"invenio/backend/internal/store"
)

// MaintainOptions tune the worker's metric maintenance (ADR-0008).
type MaintainOptions struct {
	Owner         string
	RawRetention  int // days of raw samples
	FiveMinDays   int
	HourDays      int
	Every         time.Duration
	FullSweep     time.Duration // how often rollups look back over all raw data
	RecentWindow  time.Duration // normal look-back for unrolled buckets
	Grace         time.Duration // a bucket is closed this long after its end (energy gap + poll deadline)
	MaxBuckets    int
	SampleSpacing time.Duration // telemetry interval, for the energy gap rule
	Now           func() time.Time
}

func DefaultMaintainOptions() MaintainOptions {
	return MaintainOptions{Owner: "worker", RawRetention: 14, FiveMinDays: 90, HourDays: 365, Every: time.Minute,
		FullSweep: time.Hour, RecentWindow: 48 * time.Hour, Grace: 4 * time.Minute, MaxBuckets: 5000,
		SampleSpacing: monitoring.Interval("telemetry"), Now: time.Now}
}

// Maintainer keeps partitions ahead, rolls raw samples up into 5m and 1h
// buckets, and applies retention. Every step is idempotent.
type Maintainer struct {
	pool      *pgxpool.Pool
	log       *slog.Logger
	opt       MaintainOptions
	lastFull  time.Time
	startedAt time.Time
}

func NewMaintainer(pool *pgxpool.Pool, log *slog.Logger, opt MaintainOptions) *Maintainer {
	if opt.Now == nil {
		opt.Now = time.Now
	}
	return &Maintainer{pool: pool, log: log, opt: opt, startedAt: opt.Now()}
}

func (m *Maintainer) Run(ctx context.Context) error {
	t := time.NewTicker(m.opt.Every)
	defer t.Stop()
	for {
		if err := m.RunOnce(ctx); err != nil && ctx.Err() == nil {
			m.log.Warn("metric maintenance failed", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}

func (m *Maintainer) RunOnce(ctx context.Context) error {
	q := store.New(m.pool)
	now := m.opt.Now().UTC()
	if err := q.UpsertHeartbeat(ctx, store.UpsertHeartbeatParams{Owner: m.opt.Owner, Role: "worker", StartedAt: m.startedAt}); err != nil {
		return err
	}
	if err := q.EnsurePartitions(ctx, 3); err != nil {
		return err
	}
	since := now.Add(-m.opt.RecentWindow)
	if now.Sub(m.lastFull) >= m.opt.FullSweep {
		since = time.Time{}
	}
	for _, res := range []struct {
		name  string
		width time.Duration
	}{{"5m", 5 * time.Minute}, {"1h", time.Hour}} {
		if err := m.rollup(ctx, q, res.name, res.width, since, now); err != nil {
			return err
		}
	}
	if since.IsZero() {
		m.lastFull = now
	}
	dropped, err := q.DropOldPartitions(ctx, pgtype.Date{Time: now.AddDate(0, 0, -m.opt.RawRetention), Valid: true})
	if err != nil {
		return err
	}
	for _, r := range []struct {
		res  string
		days int
	}{{"5m", m.opt.FiveMinDays}, {"1h", m.opt.HourDays}} {
		if _, err := q.DeleteRollupsBefore(ctx, store.DeleteRollupsBeforeParams{Resolution: r.res, BucketStart: now.AddDate(0, 0, -r.days)}); err != nil {
			return err
		}
	}
	if dropped > 0 {
		m.log.Info("raw metric partitions dropped", slog.Int("count", int(dropped)))
	}
	return nil
}

func (m *Maintainer) rollup(ctx context.Context, q *store.Queries, res string, width time.Duration, since, now time.Time) error {
	pending, err := q.PendingRollups(ctx, store.PendingRollupsParams{Width: pgtype.Interval{Microseconds: width.Microseconds(), Valid: true},
		Since: since, ClosedBefore: now.Add(-m.opt.Grace), Resolution: res, MaxRows: int32(m.opt.MaxBuckets)})
	if err != nil {
		return err
	}
	maxGap := time.Duration(monitoring.EnergyGapFactor * float64(m.opt.SampleSpacing))
	for _, b := range pending {
		start, end := b.BucketStart.UTC(), b.BucketStart.UTC().Add(width)
		rows, err := q.SeriesSamples(ctx, store.SeriesSamplesParams{EndpointID: b.EndpointID, MetricKey: b.MetricKey, Scope: b.Scope,
			FromAt: start.Add(-maxGap), ToAt: end.Add(maxGap)})
		if err != nil {
			return err
		}
		pts := make([]monitoring.Point, len(rows))
		for i, r := range rows {
			pts[i] = monitoring.Point{At: r.SampleAt, Value: r.Value, OK: r.Quality == "ok"}
		}
		sum := monitoring.Summarize(pts, start, end)
		wh, covered := monitoring.EnergyWh(pts, maxGap, start, end)
		var energy *float64
		if b.MetricKey == "power_consumed_w" && covered > 0 {
			energy = &wh
		}
		if err := q.UpsertRollup(ctx, store.UpsertRollupParams{EndpointID: b.EndpointID, SiteID: b.SiteID, MetricKey: b.MetricKey, Scope: b.Scope,
			Resolution: res, BucketStart: start, Count: int32(sum.Count), Min: sum.Min, Max: sum.Max, Avg: sum.Avg,
			CoveredSeconds: covered.Seconds(), EnergyWh: energy}); err != nil {
			return err
		}
	}
	return nil
}
