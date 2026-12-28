package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/store"
	"invenio/backend/internal/xlsx"
)

// Fleet power history and energy reports (ADR-0010).

type powerBucketDTO struct {
	Start   time.Time `json:"start"`
	Watts   float64   `json:"watts"`
	Servers int32     `json:"servers"`
}

type powerHistoryDTO struct {
	Range         string           `json:"range"`
	Resolution    string           `json:"resolution"`
	BucketSeconds int              `json:"bucket_seconds"`
	From          time.Time        `json:"from"`
	To            time.Time        `json:"to"`
	Buckets       []powerBucketDTO `json:"buckets"`
	KWh           *float64         `json:"kwh"`
}

// historyWindow is the parsed scope and time window of a fleet history chart.
type historyWindow struct {
	sc         auth.Scope
	site, rack *uuid.UUID
	rng, res   string
	width      time.Duration
	from, to   time.Time
}

func (a *api) parseHistory(w http.ResponseWriter, r *http.Request) (historyWindow, bool) {
	var h historyWindow
	sc, ok := a.monitorScope(w, r)
	if !ok {
		return h, false
	}
	site, ok := a.siteFilter(w, r, "site_id")
	if !ok {
		return h, false
	}
	rack, ok := a.siteFilter(w, r, "rack_id")
	if !ok {
		return h, false
	}
	rng := r.URL.Query().Get("range")
	if rng == "" {
		rng = "24h"
	}
	spec, known := metricRanges[rng]
	if !known {
		invalid(w, r, "range", "Must be 1h, 6h, 24h, 7d or 30d.")
		return h, false
	}
	res, width := "5m", 5*time.Minute
	if spec.span > 24*time.Hour {
		res, width = "1h", time.Hour
	}
	to := time.Now().UTC()
	return historyWindow{sc: sc, site: site, rack: rack, rng: rng, res: res, width: width, from: to.Add(-spec.span), to: to}, true
}

func (h historyWindow) interval() pgtype.Interval {
	return pgtype.Interval{Microseconds: h.width.Microseconds(), Valid: true}
}

func (a *api) getPowerHistory(w http.ResponseWriter, r *http.Request) {
	h, ok := a.parseHistory(w, r)
	if !ok {
		return
	}
	out := powerHistoryDTO{Range: h.rng, Resolution: h.res, BucketSeconds: int(h.width.Seconds()), From: h.from, To: h.to, Buckets: []powerBucketDTO{}}
	// The worker stores closed buckets only, so the last one is never half full.
	rows, err := a.d.Auth.Queries().PowerHistory(r.Context(), store.PowerHistoryParams{Width: h.interval(),
		Resolution: h.res, FromAt: h.from, ToAt: h.to, AllSites: h.sc.All, SiteIds: nonNil(h.sc.Sites), SiteID: h.site, RackID: h.rack})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	var wh float64
	hasEnergy := false
	for _, b := range rows {
		out.Buckets = append(out.Buckets, powerBucketDTO{Start: b.BucketStart, Watts: b.Watts, Servers: b.Servers})
		wh += b.EnergyWh
		hasEnergy = hasEnergy || b.EnergyServers > 0
	}
	if hasEnergy {
		kwh := wh / 1000
		out.KWh = &kwh
	}
	writeJSON(w, http.StatusOK, out)
}

type currentBucketDTO struct {
	Start   time.Time `json:"start"`
	Amps    float64   `json:"amps"`
	Servers int32     `json:"servers"`
}

type currentHistoryDTO struct {
	Range         string             `json:"range"`
	Resolution    string             `json:"resolution"`
	BucketSeconds int                `json:"bucket_seconds"`
	From          time.Time          `json:"from"`
	To            time.Time          `json:"to"`
	Buckets       []currentBucketDTO `json:"buckets"`
}

// getCurrentHistory sums the input current BMCs report; it is never derived
// from watts (ADR-0014).
func (a *api) getCurrentHistory(w http.ResponseWriter, r *http.Request) {
	h, ok := a.parseHistory(w, r)
	if !ok {
		return
	}
	rows, err := a.d.Auth.Queries().CurrentHistory(r.Context(), store.CurrentHistoryParams{Width: h.interval(),
		Resolution: h.res, FromAt: h.from, ToAt: h.to, AllSites: h.sc.All, SiteIds: nonNil(h.sc.Sites), SiteID: h.site, RackID: h.rack})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	out := currentHistoryDTO{Range: h.rng, Resolution: h.res, BucketSeconds: int(h.width.Seconds()), From: h.from, To: h.to, Buckets: []currentBucketDTO{}}
	for _, b := range rows {
		out.Buckets = append(out.Buckets, currentBucketDTO{Start: b.BucketStart, Amps: b.Amps, Servers: b.Servers})
	}
	writeJSON(w, http.StatusOK, out)
}

type energyRowDTO struct {
	PeriodStart string     `json:"period_start"`
	PeriodEnd   string     `json:"period_end"`
	InProgress  bool       `json:"in_progress"`
	ID          *uuid.UUID `json:"id"`
	Name        string     `json:"name"`
	SiteID      uuid.UUID  `json:"site_id"`
	SiteCode    string     `json:"site_code"`
	RoomCode    *string    `json:"room_code"`
	KWh         *float64   `json:"kwh"`
	PeakW       *float64   `json:"peak_w"`
	PeakAt      *time.Time `json:"peak_at"`
	Servers     int32      `json:"servers"`
	ServersRead int32      `json:"servers_read"`
	// Coverage is the read share of the time every server was expected.
	Coverage        float64 `json:"coverage"`
	CoveredSeconds  float64 `json:"covered_seconds"`
	ExpectedSeconds float64 `json:"expected_seconds"`

	start time.Time
	end   time.Time
}

type energyReportDTO struct {
	Group  string         `json:"group"`
	Period string         `json:"period"`
	From   string         `json:"from"`
	To     string         `json:"to"`
	Rows   []energyRowDTO `json:"rows"`
}

const (
	isoDay        = "2006-01-02"
	maxEnergyRows = 10_000
)

// energyPeriods: longest range in days, and how far back the default goes.
var energyPeriods = map[string]struct {
	maxDays int
	back    func(time.Time) time.Time
}{
	"day":   {366, func(t time.Time) time.Time { return t.AddDate(0, 0, -29) }},
	"week":  {3 * 366, func(t time.Time) time.Time { return t.AddDate(0, 0, -7*11) }},
	"month": {10 * 366, func(t time.Time) time.Time { return t.AddDate(0, -11, 0) }},
	"year":  {50 * 366, func(t time.Time) time.Time { return t.AddDate(-4, 0, 0) }},
}

// periodStart matches date_trunc in the query; weeks start on Monday.
func periodStart(period string, d time.Time) time.Time {
	switch period {
	case "week":
		return d.AddDate(0, 0, -(int(d.Weekday())+6)%7)
	case "month":
		return d.AddDate(0, 0, 1-d.Day())
	case "year":
		return d.AddDate(0, 0, 1-d.YearDay())
	}
	return d
}

// periodEnd is the last day of the period that starts at s.
func periodEnd(period string, s time.Time) time.Time {
	switch period {
	case "week":
		return s.AddDate(0, 0, 6)
	case "month":
		return s.AddDate(0, 1, -1)
	case "year":
		return s.AddDate(1, 0, -1)
	}
	return s
}

// reportFormat reports whether the caller wants an Excel file.
func reportFormat(w http.ResponseWriter, r *http.Request) (xl, ok bool) {
	switch r.URL.Query().Get("format") {
	case "", "json":
		return false, true
	case "xlsx":
		return true, true
	}
	invalid(w, r, "format", "Must be json or xlsx.")
	return false, false
}

func sendXLSX(w http.ResponseWriter, name string, body []byte) {
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(body)
}

// reportRange reads period, from and to and widens them to whole periods. back
// replaces how far the default range goes.
func (a *api) reportRange(w http.ResponseWriter, r *http.Request, sc auth.Scope, site *uuid.UUID, period string, back func(time.Time) time.Time) (from, to time.Time, ok bool) {
	v := r.URL.Query()
	spec, known := energyPeriods[period]
	if !known {
		invalid(w, r, "period", "Must be day, week, month or year.")
		return from, to, false
	}
	if back == nil {
		back = spec.back
	}
	latest, err := a.d.Auth.Queries().LatestSiteToday(r.Context(), store.LatestSiteTodayParams{AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
	if err != nil {
		a.internal(w, r, err)
		return from, to, false
	}
	day := func(name string, def time.Time) (time.Time, bool) {
		raw := v.Get(name)
		if raw == "" {
			return def, true
		}
		d, err := time.Parse(isoDay, raw)
		if err != nil {
			invalid(w, r, name, "Must be a date like 2026-12-31.")
			return d, false
		}
		return d, true
	}
	if to, ok = day("to", latest.Time); !ok {
		return from, to, false
	}
	if from, ok = day("from", back(periodStart(period, to))); !ok {
		return from, to, false
	}
	if to.Before(from) {
		invalid(w, r, "to", "Must not be before from.")
		return from, to, false
	}
	// Whole periods only: half a month next to full ones misleads.
	from, to = periodStart(period, from), periodEnd(period, periodStart(period, to))
	if int(to.Sub(from).Hours()/24) >= spec.maxDays+31 {
		invalid(w, r, "from", "The range is too long for this period.")
		return from, to, false
	}
	return from, to, true
}

func (a *api) getEnergyReport(w http.ResponseWriter, r *http.Request) {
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
	v := r.URL.Query()
	group, period := v.Get("group"), v.Get("period")
	if group != "site" && group != "rack" && group != "device" {
		invalid(w, r, "group", "Must be site, rack or device.")
		return
	}
	if group == "site" && rack != nil {
		invalid(w, r, "rack_id", "A report per site cannot be limited to one rack.")
		return
	}
	xl, ok := reportFormat(w, r)
	if !ok {
		return
	}
	var back func(time.Time) time.Time
	if group == "device" && period == "day" {
		// 500 servers must fit in one report by default.
		back = func(t time.Time) time.Time { return t.AddDate(0, 0, -13) }
	}
	from, to, ok := a.reportRange(w, r, sc, site, period, back)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	fromDay, toDay := pgtype.Date{Time: from, Valid: true}, pgtype.Date{Time: to, Valid: true}
	rows, err := q.EnergyReport(r.Context(), store.EnergyReportParams{Period: period, Grp: group, FromDay: fromDay, ToDay: toDay,
		AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site, RackID: rack, MaxRows: maxEnergyRows + 1})
	if err != nil {
		a.internal(w, r, err)
		return
	}
	if len(rows) > maxEnergyRows {
		invalid(w, r, "from", "The report has too many rows. Choose a shorter range or a longer period.")
		return
	}
	type key struct {
		start time.Time
		id    uuid.UUID
	}
	peaks := map[key]store.EnergyReportPeaksRow{}
	if group != "device" {
		ps, err := q.EnergyReportPeaks(r.Context(), store.EnergyReportPeaksParams{Period: period, FromDay: fromDay, ToDay: toDay, Racks: group == "rack",
			AllSites: sc.All, SiteIds: nonNil(sc.Sites), SiteID: site})
		if err != nil {
			a.internal(w, r, err)
			return
		}
		for _, p := range ps {
			peaks[key{p.PeriodStart.Time, p.ID}] = p
		}
	}
	out := energyReportDTO{Group: group, Period: period, From: from.Format(isoDay), To: to.Format(isoDay), Rows: []energyRowDTO{}}
	for _, x := range rows {
		end := periodEnd(period, x.PeriodStart.Time)
		d := energyRowDTO{PeriodStart: x.PeriodStart.Time.Format(isoDay), PeriodEnd: end.Format(isoDay), InProgress: !end.Before(x.SiteToday.Time), Name: x.Name,
			SiteID: x.SiteID, SiteCode: x.SiteCode, Servers: x.Servers, ServersRead: x.ServersRead, CoveredSeconds: x.CoveredSeconds, ExpectedSeconds: x.ExpectedSeconds,
			start: x.PeriodStart.Time, end: end}
		if x.ID != uuid.Nil {
			d.ID = &x.ID
		}
		if x.RoomCode != "" {
			d.RoomCode = &x.RoomCode
		}
		if x.CoveredSeconds > 0 {
			kwh := x.EnergyWh / 1000
			d.KWh = &kwh
		}
		if x.ExpectedSeconds > 0 {
			d.Coverage = min(x.CoveredSeconds/x.ExpectedSeconds, 1)
		}
		if p, ok := peaks[key{x.PeriodStart.Time, x.ID}]; ok {
			d.PeakW, d.PeakAt = &p.PeakW, &p.PeakAt
		} else if group == "device" && x.DevicePeakAt.Unix() > 0 {
			d.PeakW, d.PeakAt = &x.DevicePeakW, &x.DevicePeakAt
		}
		out.Rows = append(out.Rows, d)
	}
	if !xl {
		writeJSON(w, http.StatusOK, out)
		return
	}
	scope, err := a.reportScope(r.Context(), sc, site, rack)
	if err != nil {
		a.internal(w, r, err)
		return
	}
	loc, err := time.LoadLocation(a.d.DisplayTimezone)
	if err != nil {
		loc = time.UTC
	}
	var buf bytes.Buffer
	if err := xlsx.Write(&buf, energySheetName, []int{12, 24, 10, 12, 28, 14, 14, 20, 9, 18, 11, 12}, energySheet(out, scope, time.Now().In(loc))); err != nil {
		a.internal(w, r, err)
		return
	}
	sendXLSX(w, energyFileName(group, period, out.From, out.To), buf.Bytes())
}

// energySheetName is the worksheet of the Excel energy report.
const energySheetName = "Energy"

// energyFileName names the downloaded report; group and period are
// validated codes and the dates are ISO days, so the name needs no quoting.
func energyFileName(group, period, from, to string) string {
	return fmt.Sprintf("energy-%s-%s_%s_%s.xlsx", group, period, from, to)
}

// reportScope names what a file covers, so it can be read without the screen.
func (a *api) reportScope(ctx context.Context, sc auth.Scope, site, rack *uuid.UUID) (string, error) {
	allowed := func(id uuid.UUID) bool { return sc.All || slices.Contains(sc.Sites, id) }
	const none = "Not found"
	if rack != nil {
		rk, err := a.d.Auth.Queries().GetRackSummary(ctx, *rack)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !allowed(rk.SiteID)) {
			return none, nil
		}
		if err != nil {
			return "", err
		}
		s, err := a.d.Auth.Queries().GetSite(ctx, rk.SiteID)
		return "Rack " + rk.Code + " · " + rk.RoomCode + " · " + s.Code, err
	}
	if site != nil {
		s, err := a.d.Auth.Queries().GetSite(ctx, *site)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !allowed(s.ID)) {
			return none, nil
		}
		return "Site " + s.Code + " · " + s.Name, err
	}
	return "All sites accessible to the report creator", nil
}

// energySheet lays the report out for reading; labels are English (ADR-0015).
func energySheet(rep energyReportDTO, scope string, now time.Time) [][]any {
	groups := map[string]string{"site": "Site", "rack": "Rack", "device": "Server"}
	periods := map[string]string{"day": "Daily", "week": "Weekly", "month": "Monthly", "year": "Yearly"}
	rows := [][]any{
		{xlsx.Bold("Server energy report")},
		{"Date range", rep.From + " to " + rep.To},
		{"Data scope", scope},
		{"Period", periods[rep.Period]},
		{"Generated at", now.Format("2006-01-02 15:04 MST")},
		{"Estimated from server BMC readings, not utility meter readings. Switches, storage, PDUs, and cooling are excluded."},
		{},
		{xlsx.Bold("Start"), xlsx.Bold("End"), xlsx.Bold("Site"), xlsx.Bold("Room"), xlsx.Bold(groups[rep.Group]), xlsx.Bold("Energy (kWh)"), xlsx.Bold("Peak (W)"), xlsx.Bold("Peak time"),
			xlsx.Bold("Servers"), xlsx.Bold("Servers reporting"), xlsx.Bold("Coverage"), xlsx.Bold("Status")},
	}
	var total float64
	read := false
	for _, x := range rep.Rows {
		name, at, status, room := x.Name, "", "Completed", ""
		if x.RoomCode != nil {
			room = *x.RoomCode
		}
		if x.ID == nil {
			name = "Outside rack"
		}
		if x.PeakAt != nil {
			at = x.PeakAt.In(now.Location()).Format("2006-01-02 15:04 MST")
		}
		if x.InProgress {
			status = "In progress"
		}
		if x.KWh != nil {
			total, read = total+*x.KWh, true
		}
		rows = append(rows, []any{xlsx.Date(x.start), xlsx.Date(x.end), x.SiteCode, room, name, x.KWh, x.PeakW, at, int(x.Servers), int(x.ServersRead), xlsx.Percent(x.Coverage), status})
	}
	if read {
		rows = append(rows, []any{xlsx.Bold("Total"), nil, nil, nil, nil, total})
	}
	return rows
}
