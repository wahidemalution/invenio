package httpapi

import (
	"bytes"
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"invenio/backend/internal/store"
	"invenio/backend/internal/xlsx"
)

// Ampere report from the permanent daily record (ADR-0022).

type ampsDTO struct {
	A     *float64 `json:"a"`
	B     *float64 `json:"b"`
	Total float64  `json:"total"`
}

type currentRowDTO struct {
	PeriodStart string    `json:"period_start"`
	PeriodEnd   string    `json:"period_end"`
	InProgress  bool      `json:"in_progress"`
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	SiteID      uuid.UUID `json:"site_id"`
	SiteCode    string    `json:"site_code"`
	RoomCode    string    `json:"room_code"`
	// LimitA is today's hand-entered limit of the rack; null for a server.
	LimitA    *float64  `json:"limit_a"`
	Average   ampsDTO   `json:"average"`
	Highest   ampsDTO   `json:"highest"`
	HighestAt time.Time `json:"highest_at"`
	Servers   int32     `json:"servers"`
	// ServersTotal is null when the energy ledger does not know the rack that long ago.
	ServersTotal *int32  `json:"servers_total"`
	HoursRead    float64 `json:"hours_read"`

	start time.Time
}

type currentReportDTO struct {
	Group  string          `json:"group"`
	Period string          `json:"period"`
	From   string          `json:"from"`
	To     string          `json:"to"`
	Rows   []currentRowDTO `json:"rows"`
}

func (a *api) getCurrentReport(w http.ResponseWriter, r *http.Request) {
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
	group, period, value := v.Get("group"), v.Get("period"), v.Get("value")
	if group != "rack" && group != "device" {
		invalid(w, r, "group", "Must be rack or device.")
		return
	}
	if group == "device" && rack == nil {
		invalid(w, r, "rack_id", "Choose a rack for a report per server.")
		return
	}
	if value != "" && value != "highest" && value != "average" {
		invalid(w, r, "value", "Must be highest or average.")
		return
	}
	xl, ok := reportFormat(w, r)
	if !ok {
		return
	}
	from, to, ok := a.reportRange(w, r, sc, site, period, nil)
	if !ok {
		return
	}
	q := a.d.Auth.Queries()
	fromDay, toDay := pgtype.Date{Time: from, Valid: true}, pgtype.Date{Time: to, Valid: true}
	rows, err := q.CurrentReport(r.Context(), store.CurrentReportParams{Period: period, ByDevice: group == "device", FromDay: fromDay, ToDay: toDay,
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
		rack  uuid.UUID
	}
	servers := map[key]int32{}
	if group == "rack" {
		ns, err := q.RackServersPerPeriod(r.Context(), store.RackServersPerPeriodParams{Period: period, FromDay: fromDay, ToDay: toDay, AllSites: sc.All, SiteIds: nonNil(sc.Sites), RackID: rack})
		if err != nil {
			a.internal(w, r, err)
			return
		}
		for _, n := range ns {
			servers[key{n.PeriodStart.Time, n.RackID}] = n.Servers
		}
	}
	out := currentReportDTO{Group: group, Period: period, From: from.Format(isoDay), To: to.Format(isoDay), Rows: []currentRowDTO{}}
	for _, x := range rows {
		end := periodEnd(period, x.PeriodStart.Time)
		d := currentRowDTO{PeriodStart: x.PeriodStart.Time.Format(isoDay), PeriodEnd: end.Format(isoDay), InProgress: !end.Before(x.SiteToday.Time),
			ID: x.ID, Name: x.Name, SiteID: x.SiteID, SiteCode: x.SiteCode, RoomCode: x.RoomCode,
			Average: ampsDTO{known(x.AvgA), known(x.AvgB), x.AvgTotal}, Highest: ampsDTO{known(x.HighA), known(x.HighB), x.HighTotal}, HighestAt: x.HighAt,
			Servers: x.Servers, HoursRead: float64(x.Buckets) / 12, start: x.PeriodStart.Time}
		if group == "rack" {
			d.LimitA = x.LimitA
			if n, ok := servers[key{x.PeriodStart.Time, x.ID}]; ok {
				n = max(n, x.Servers)
				d.ServersTotal = &n
			}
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
	average := value == "average"
	loc, err := time.LoadLocation(a.d.DisplayTimezone)
	if err != nil {
		loc = time.UTC
	}
	var buf bytes.Buffer
	if err := xlsx.WriteSheet(&buf, currentSheet(out, average, scope, time.Now().In(loc))); err != nil {
		a.internal(w, r, err)
		return
	}
	sendXLSX(w, currentFileName(out, average), buf.Bytes())
}

// known turns the query's mark for an unknown value (-1) into null.
func known(v float64) *float64 {
	if v < 0 {
		return nil
	}
	return &v
}

func currentFileName(rep currentReportDTO, average bool) string {
	kind := "highest"
	if average {
		kind = "average"
	}
	return fmt.Sprintf("current-%s-%s-%s_%s_%s.xlsx", rep.Group, rep.Period, kind, rep.From, rep.To)
}

// currentSheet lays the report out as the owner's own sheet: dates down, one
// block of A, B and A+B per rack across, coloured by the share of the limit.
func currentSheet(rep currentReportDTO, average bool, scope string, now time.Time) xlsx.Sheet {
	periods := map[string]string{"day": "Daily", "week": "Weekly", "month": "Monthly", "year": "Yearly"}
	kind, noun := "Highest 5 minutes of each period", "Rack"
	if average {
		kind = "Average of each period"
	}
	if rep.Group == "device" {
		noun = "Server"
	}
	type cellKey struct {
		start time.Time
		id    uuid.UUID
	}
	var cols []currentRowDTO
	var starts []time.Time
	cells, seen, days := map[cellKey]ampsDTO{}, map[uuid.UUID]bool{}, map[time.Time]bool{}
	for _, x := range rep.Rows {
		if !seen[x.ID] {
			seen[x.ID] = true
			cols = append(cols, x)
		}
		if !days[x.start] {
			days[x.start] = true
			starts = append(starts, x.start)
		}
		v := x.Highest
		if average {
			v = x.Average
		}
		cells[cellKey{x.start, x.ID}] = v
	}
	slices.SortFunc(cols, func(a, b currentRowDTO) int {
		return cmp.Or(cmp.Compare(a.SiteCode, b.SiteCode), compareNatural(a.Name, b.Name), cmp.Compare(a.RoomCode, b.RoomCode), cmp.Compare(a.ID.String(), b.ID.String()))
	})
	slices.SortFunc(starts, time.Time.Compare)

	s := xlsx.Sheet{Name: "Current", Widths: []int{14}, Rows: [][]any{
		{xlsx.Bold("Server current report (ampere)")},
		{"Date range", rep.From + " to " + rep.To},
		{"Data scope", scope},
		{"Period", periods[rep.Period]},
		{"Values", kind},
		{"Generated at", now.Format("2006-01-02 15:04 MST")},
		{"Measured by server BMCs. PSU 1 counts as A, PSU 2 as B. Switches and servers that report no current are not included. An empty cell means no reading."},
		{},
	}}
	sites, names, limits, heads := []any{xlsx.Head("Site")}, []any{xlsx.Head(noun)}, []any{xlsx.Head("Limit (A)")}, []any{xlsx.Head("Start date")}
	siteRow := len(s.Rows)
	siteFrom := 1
	for i, c := range cols {
		at := 1 + 3*i
		s.Widths = append(s.Widths, 9, 9, 9)
		if i > 0 && cols[i-1].SiteCode != c.SiteCode {
			s.Merges = append(s.Merges, xlsx.Range(siteRow, siteFrom, siteRow, at-1))
			siteFrom = at
		}
		sites = append(sites, xlsx.Head(c.SiteCode), xlsx.Head(""), xlsx.Head(""))
		names = append(names, xlsx.Head(c.Name), xlsx.Head(""), xlsx.Head(""))
		s.Merges = append(s.Merges, xlsx.Range(siteRow+1, at, siteRow+1, at+2))
		limits = append(limits, nil, nil, c.LimitA)
		heads = append(heads, xlsx.Head("A"), xlsx.Head("B"), xlsx.Head("A+B"))
	}
	if len(cols) > 0 {
		s.Merges = append(s.Merges, xlsx.Range(siteRow, siteFrom, siteRow, 3*len(cols)))
	}
	s.Rows = append(s.Rows, sites, names)
	if rep.Group == "rack" {
		s.Rows = append(s.Rows, limits)
	}
	s.Rows = append(s.Rows, heads)
	s.FreezeRows, s.FreezeCols = len(s.Rows), 1
	for _, d := range starts {
		row := []any{xlsx.Date(d)}
		for _, c := range cols {
			v, ok := cells[cellKey{d, c.ID}]
			if !ok {
				row = append(row, nil, nil, nil)
				continue
			}
			row = append(row, v.A, v.B, limitCell(v.Total, c.LimitA))
		}
		s.Rows = append(s.Rows, row)
	}
	return s
}

// limitCell colours a total like the screen: warning from 80% of the limit,
// critical from 100%.
func limitCell(total float64, limit *float64) any {
	switch {
	case limit != nil && total >= *limit:
		return xlsx.Critical(total)
	case limit != nil && total >= 0.8**limit:
		return xlsx.Warning(total)
	}
	return xlsx.Strong(total)
}

// compareNatural orders Rak4 before Rak17.
func compareNatural(a, b string) int {
	for a != "" && b != "" {
		na, nb := digits(a), digits(b)
		if na != "" && nb != "" {
			ta, tb := strings.TrimLeft(na, "0"), strings.TrimLeft(nb, "0")
			if c := cmp.Or(cmp.Compare(len(ta), len(tb)), cmp.Compare(ta, tb)); c != 0 {
				return c
			}
			a, b = a[len(na):], b[len(nb):]
			continue
		}
		if a[0] != b[0] {
			return cmp.Compare(a[0], b[0])
		}
		a, b = a[1:], b[1:]
	}
	return cmp.Compare(len(a), len(b))
}

func digits(s string) string {
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	return s[:i]
}
