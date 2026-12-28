package httpapi

import (
	"errors"
	"math"
	"net/http"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/monitoring"
	"invenio/backend/internal/store"
)

// Charts, power aggregates and overview counts (ADR-0009 sections 8, 9).

type bucketDTO struct {
	Start          time.Time `json:"start"`
	Count          int       `json:"count"`
	Min            *float64  `json:"min"`
	Max            *float64  `json:"max"`
	Avg            *float64  `json:"avg"`
	CoveredSeconds float64   `json:"covered_seconds"`
}

type energyDTO struct {
	KWh             *float64 `json:"kwh"`
	CoveredSeconds  float64  `json:"covered_seconds"`
	ExpectedSeconds float64  `json:"expected_seconds"`
	Coverage        float64  `json:"coverage"`
}

type seriesInfoDTO struct {
	Key   string  `json:"key"`
	Scope string  `json:"scope"`
	Role  *string `json:"role"`
	Unit  string  `json:"unit"`
}

type metricSeriesDTO struct {
	Key           *string         `json:"key"`
	Scope         string          `json:"scope"`
	Range         string          `json:"range"`
	Resolution    string          `json:"resolution"`
	BucketSeconds int             `json:"bucket_seconds"`
	From          time.Time       `json:"from"`
	To            time.Time       `json:"to"`
	Unit          *string         `json:"unit"`
	Buckets       []bucketDTO     `json:"buckets"`
	Energy        *energyDTO      `json:"energy"`
	Series        []seriesInfoDTO `json:"series"`
}

var metricUnits = map[string]string{"power_consumed_w": "W", "current_a": "A", "temperature_c": "Cel", "fan_rpm": "RPM", "fan_percent": "%"}

var metricRanges = map[string]struct {
	span       time.Duration
	resolution string
	bucket     time.Duration
}{
	"1h":  {time.Hour, "raw", 0},
	"6h":  {6 * time.Hour, "raw", 0},
	"24h": {24 * time.Hour, "5m", 5 * time.Minute},
	"7d":  {7 * 24 * time.Hour, "1h", time.Hour},
	"30d": {30 * 24 * time.Hour, "1h", time.Hour},
}

func (a *api) getDeviceMetrics(w http.ResponseWriter, r *http.Request) {
	dev, ok := a.loadMonitoredDevice(w, r)
	if !ok {
		return
	}
	v := r.URL.Query()
	key, scope, rng := v.Get("key"), v.Get("scope"), v.Get("range")
	if rng == "" {
		rng = "24h"
	}
	spec, ok := metricRanges[rng]
	if !ok {
		invalid(w, r, "range", "Must be 1h, 6h, 24h, 7d or 30d.")
		return
	}
	unit, known := metricUnits[key]
	if key != "" && !known {
		invalid(w, r, "key", "Must be power_consumed_w, current_a, temperature_c, fan_rpm or fan_percent.")
		return
	}
	if len(scope) > 256 {
		invalid(w, r, "scope", "Must be at most 256 bytes.")
		return
	}
	step := monitoring.Interval("telemetry")
	to := time.Now().UTC()
	out := metricSeriesDTO{Scope: scope, Range: rng, Resolution: spec.resolution, BucketSeconds: int(max(spec.bucket, step).Seconds()),
		From: to.Add(-spec.span), To: to, Buckets: []bucketDTO{}, Series: []seriesInfoDTO{}}
	if key != "" {
		out.Key, out.Unit = &key, &unit
	}
	q := a.d.Auth.Queries()
	e, err := q.GetBmcEndpointByDevice(r.Context(), dev.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if err != nil {
		a.internal(w, r, err)
		return
	}
	series, err := q.DeviceSeries(r.Context(), e.ID)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	for _, s := range series {
		out.Series = append(out.Series, seriesInfoDTO{Key: s.MetricKey, Scope: s.Scope, Role: s.Role, Unit: s.Unit})
	}
	if key == "" {
		writeJSON(w, http.StatusOK, out)
		return
	}

	var wh, covered float64
	if rng == "30d" {
		// Raw samples are gone after 14 days: use the hourly rollups.
		rows, err := q.SeriesRollups(r.Context(), store.SeriesRollupsParams{EndpointID: e.ID, MetricKey: key, Scope: scope, FromAt: out.From, ToAt: out.To})
		if err != nil {
			a.internal(w, r, err)
			return
		}
		for _, b := range rows {
			if b.EnergyWh != nil {
				wh += *b.EnergyWh
				covered += b.CoveredSeconds
			}
			if b.Count > 0 {
				out.Buckets = append(out.Buckets, bucketDTO{Start: b.BucketStart, Count: int(b.Count), Min: b.Min, Max: b.Max, Avg: b.Avg, CoveredSeconds: b.CoveredSeconds})
			}
		}
	} else {
		gap := time.Duration(monitoring.EnergyGapFactor * float64(step))
		first := out.From
		if spec.bucket > 0 {
			first = first.Truncate(spec.bucket)
		}
		// One gap earlier, so a segment crossing the start is integrated.
		rows, err := q.SeriesRaw(r.Context(), store.SeriesRawParams{EndpointID: e.ID, MetricKey: key, Scope: scope, FromAt: first.Add(-gap), ToAt: out.To})
		if err != nil {
			a.internal(w, r, err)
			return
		}
		pts := make([]monitoring.Point, len(rows))
		for i, s := range rows {
			pts[i] = monitoring.Point{At: s.SampleAt, Value: s.Value, OK: s.Quality == "ok"}
		}
		out.Buckets = bucketize(pts, out.From, first, out.To, spec.bucket, gap)
		e, c := monitoring.EnergyWh(pts, gap, out.From, out.To)
		wh, covered = e, c.Seconds()
	}
	if key == "power_consumed_w" {
		expected := spec.span.Seconds()
		out.Energy = &energyDTO{CoveredSeconds: covered, ExpectedSeconds: expected, Coverage: min(covered/expected, 1)}
		if covered > 0 {
			kwh := wh / 1000
			out.Energy.KWh = &kwh
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// bucketize returns raw points (bucket 0) or fixed buckets. Invalid and
// missing readings produce no bucket, so the chart shows a gap. pts are in
// time order.
func bucketize(pts []monitoring.Point, from, first, to time.Time, size, gap time.Duration) []bucketDTO {
	out := []bucketDTO{}
	if size == 0 {
		for _, p := range pts {
			if p.OK && p.Value != nil && !p.At.Before(from) {
				out = append(out, bucketDTO{Start: p.At, Count: 1, Min: p.Value, Max: p.Value, Avg: p.Value})
			}
		}
		return out
	}
	lo := 0
	for s := first; s.Before(to); s = s.Add(size) {
		end := s.Add(size)
		for lo < len(pts) && pts[lo].At.Before(s.Add(-gap)) {
			lo++
		}
		hi := lo
		for hi < len(pts) && !pts[hi].At.After(end.Add(gap)) {
			hi++
		}
		sum := monitoring.Summarize(pts[lo:hi], s, end)
		if sum.Count == 0 {
			continue
		}
		_, covered := monitoring.EnergyWh(pts[lo:hi], gap, s, end)
		out = append(out, bucketDTO{Start: s, Count: sum.Count, Min: sum.Min, Max: sum.Max, Avg: sum.Avg, CoveredSeconds: covered.Seconds()})
	}
	return out
}

// ---- Power aggregates (T36) -------------------------------------------------

type powerGroupDTO struct {
	ID        *uuid.UUID `json:"id"`
	Name      string     `json:"name"`
	Watts     *float64   `json:"watts"`
	Fresh     int        `json:"fresh"`
	Monitored int        `json:"monitored"`
	Total     int        `json:"total"`
	// Amps is the measured input current of AmpsFresh servers (ADR-0011).
	Amps *float64 `json:"amps"`
	// AmpsA and AmpsB split Amps by supply; null when a counted server cannot be split (ADR-0021).
	AmpsA     *float64 `json:"amps_a"`
	AmpsB     *float64 `json:"amps_b"`
	AmpsFresh int      `json:"amps_fresh"`
	// OpenAlerts counts unresolved alerts of the servers in the group (ADR-0014).
	OpenAlerts int `json:"open_alerts"`
	unsplit    bool
}

type devicePowerDTO struct {
	DeviceID   uuid.UUID `json:"device_id"`
	Name       string    `json:"name"`
	Watts      *float64  `json:"watts"`
	Amps       *float64  `json:"amps"`
	AmpsA      *float64  `json:"amps_a"`
	AmpsB      *float64  `json:"amps_b"`
	OpenAlerts int       `json:"open_alerts"`
}

type rackPowerDTO struct {
	powerGroupDTO
	SiteID uuid.UUID `json:"site_id"`
	// RatedCurrentA is the hand-entered limit, never derived from watts.
	RatedCurrentA *float64 `json:"rated_current_a"`
}

type powerSummaryDTO struct {
	Total powerGroupDTO    `json:"total"`
	Sites []*powerGroupDTO `json:"sites"`
	Racks []*rackPowerDTO  `json:"racks"`
	// Devices is filled only for a request about one rack.
	Devices []devicePowerDTO `json:"devices"`
}

// add counts one server. Only a fresh reading adds watts; everything else
// only lowers coverage.
func (g *powerGroupDTO) add(row store.DevicePowerRowsRow, now time.Time) {
	g.Total++
	g.OpenAlerts += int(row.OpenAlerts)
	if !row.Monitored {
		return
	}
	g.Monitored++
	if w := freshValue(row.Value, row.SampleAt, now); w != nil {
		g.Fresh++
		g.Watts = plus(g.Watts, *w)
	}
	if a := freshValue(row.Amps, row.AmpsAt, now); a != nil {
		g.AmpsFresh++
		g.Amps = plus(g.Amps, *a)
		g.split(row, *a, now)
	}
}

// split adds one counted server to the A and B sums. The rounding allowance
// covers the server total, which is stored with three decimals.
func (g *powerGroupDTO) split(row store.DevicePowerRowsRow, total float64, now time.Time) {
	a, b := supplyAmps(row, now)
	sum := 0.0
	for _, v := range []*float64{a, b} {
		if v != nil {
			sum += *v
		}
	}
	if g.unsplit || math.Abs(sum-total) > 0.01 {
		g.unsplit, g.AmpsA, g.AmpsB = true, nil, nil
		return
	}
	if a != nil {
		g.AmpsA = plus(g.AmpsA, *a)
	}
	if b != nil {
		g.AmpsB = plus(g.AmpsB, *b)
	}
}

// supplyAmps returns the fresh readings of PSU 1 (A) and PSU 2 (B).
func supplyAmps(row store.DevicePowerRowsRow, now time.Time) (a, b *float64) {
	for i, name := range row.SupplyNames {
		v := freshValue(&row.SupplyAmps[i], row.SuppliesAt, now)
		if v == nil {
			continue
		}
		switch supplyFeed(name) {
		case "A":
			a = plus(a, *v)
		case "B":
			b = plus(b, *v)
		}
	}
	return a, b
}

var firstNumber = regexp.MustCompile(`\d+`)

// supplyFeed maps a supply to its feed by the first number in its name: PSU 1
// is A and PSU 2 is B, a cabling convention the BMC cannot confirm (ADR-0021).
func supplyFeed(name string) string {
	switch firstNumber.FindString(name) {
	case "1":
		return "A"
	case "2":
		return "B"
	}
	return ""
}

func freshValue(v *float64, at, now time.Time) *float64 {
	if v == nil || monitoring.Freshness(&at, "telemetry", now) != monitoring.Fresh {
		return nil
	}
	return v
}

func plus(sum *float64, v float64) *float64 {
	if sum != nil {
		v += *sum
	}
	return &v
}

func (a *api) powerSummary(r *http.Request, sc auth.Scope, site, rack *uuid.UUID) (powerSummaryDTO, error) {
	out := powerSummaryDTO{Sites: []*powerGroupDTO{}, Racks: []*rackPowerDTO{}}
	rows, err := a.d.Auth.Queries().DevicePowerRows(r.Context(), store.DevicePowerRowsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site, RackID: rack})
	if err != nil {
		return out, err
	}
	now := time.Now()
	if rack != nil {
		out.Devices = make([]devicePowerDTO, 0, len(rows))
		for _, row := range rows {
			d := devicePowerDTO{DeviceID: row.DeviceID, Name: row.DeviceName, OpenAlerts: int(row.OpenAlerts)}
			if row.Monitored {
				d.Watts, d.Amps = freshValue(row.Value, row.SampleAt, now), freshValue(row.Amps, row.AmpsAt, now)
				d.AmpsA, d.AmpsB = supplyAmps(row, now)
			}
			out.Devices = append(out.Devices, d)
		}
	}
	sites, racks := map[uuid.UUID]*powerGroupDTO{}, map[uuid.UUID]*rackPowerDTO{}
	for _, row := range rows {
		out.Total.add(row, now)
		s := sites[row.SiteID]
		if s == nil {
			id := row.SiteID
			s = &powerGroupDTO{ID: &id, Name: row.SiteName}
			sites[id] = s
			out.Sites = append(out.Sites, s)
		}
		s.add(row, now)
		if row.RackID == uuid.Nil {
			continue
		}
		k := racks[row.RackID]
		if k == nil {
			id := row.RackID
			k = &rackPowerDTO{powerGroupDTO: powerGroupDTO{ID: &id, Name: row.RackName}, SiteID: row.SiteID, RatedCurrentA: row.RackRatedCurrentA}
			racks[id] = k
			out.Racks = append(out.Racks, k)
		}
		k.add(row, now)
	}
	return out, nil
}

func (a *api) getMonitoringPower(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	rack, ok := a.siteFilter(w, r, "rack_id")
	if !ok {
		return
	}
	out, err := a.powerSummary(r, sc, site, rack)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

type alertCountsDTO struct {
	Critical     int32 `json:"critical"`
	Warning      int32 `json:"warning"`
	Acknowledged int32 `json:"acknowledged"`
	Suppressed   int32 `json:"suppressed"`
	// EvaluatedAt is when the evaluator last finished; null: never.
	EvaluatedAt *time.Time `json:"evaluated_at"`
	// EvaluationLate: the list may be out of date (the evaluator runs every 30 s).
	EvaluationLate bool `json:"evaluation_late"`
}

type healthCountsDTO struct {
	OK       int `json:"ok"`
	Warning  int `json:"warning"`
	Critical int `json:"critical"`
	Unknown  int `json:"unknown"`
	Stale    int `json:"stale"`
}

type overviewDTO struct {
	Alerts alertCountsDTO  `json:"alerts"`
	Power  powerGroupDTO   `json:"power"`
	Health healthCountsDTO `json:"health"`
}

func (a *api) getOverview(w http.ResponseWriter, r *http.Request) {
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	ac, err := q.AlertCounts(r.Context(), store.AlertCountsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	evaluated, err := q.AlertEvaluatedAt(r.Context())
	if err != nil {
		a.internal(w, r, err)
		return
	}
	pw, err := a.powerSummary(r, sc, site, nil)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	hs, err := q.OverviewHealthRows(r.Context(), store.OverviewHealthRowsParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := overviewDTO{Alerts: alertCountsDTO{Critical: ac.Critical, Warning: ac.Warning, Acknowledged: ac.Acknowledged, Suppressed: ac.Suppressed}, Power: pw.Total}
	if evaluated.Unix() > 0 {
		out.Alerts.EvaluatedAt = &evaluated
	}
	now := time.Now()
	out.Alerts.EvaluationLate = now.Sub(evaluated) > 2*time.Minute
	for _, h := range hs {
		switch {
		case monitoring.Freshness(h.LastSuccessAt, "state", now) != monitoring.Fresh:
			out.Health.Stale++
		case h.Health == "ok":
			out.Health.OK++
		case h.Health == "warning":
			out.Health.Warning++
		case h.Health == "critical":
			out.Health.Critical++
		default:
			out.Health.Unknown++
		}
	}
	writeJSON(w, http.StatusOK, out)
}
