package httpapi

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/xlsx"
)

// The Excel energy report is English (ADR-0015) and keeps its cell types.
func TestEnergySheetEnglish(t *testing.T) {
	if energySheetName != "Energy" {
		t.Errorf("sheet %q", energySheetName)
	}
	if got := energyFileName("rack", "week", "2026-12-01", "2026-12-31"); got != "energy-rack-week_2026-12-01_2026-12-31.xlsx" {
		t.Errorf("file name %q", got)
	}
	jkt := time.FixedZone("WIB", 7*3600)
	now := time.Date(2026, 12, 17, 10, 30, 0, 0, jkt)
	kwh, peak := 12.5, 400.0
	peakAt := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)
	id := uuid.New()
	room := "DH1"
	day := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	rep := energyReportDTO{Group: "rack", Period: "month", From: "2026-12-01", To: "2026-12-31", Rows: []energyRowDTO{
		{ID: &id, Name: "A01", SiteCode: "JKT1", RoomCode: &room, KWh: &kwh, PeakW: &peak, PeakAt: &peakAt, Servers: 3, ServersRead: 2, Coverage: 0.5, InProgress: true, start: day, end: day},
		{Name: "", SiteCode: "JKT1", Servers: 1, start: day, end: day},
	}}
	rows := energySheet(rep, "All sites accessible to the report creator", now)
	text := func(r, c int) any {
		if r >= len(rows) || c >= len(rows[r]) {
			return nil
		}
		if b, ok := rows[r][c].(xlsx.Bold); ok {
			return string(b)
		}
		return rows[r][c]
	}
	for _, x := range []struct {
		r, c int
		want any
	}{
		{0, 0, "Server energy report"},
		{1, 0, "Date range"}, {1, 1, "2026-12-01 to 2026-12-31"},
		{2, 0, "Data scope"}, {2, 1, "All sites accessible to the report creator"},
		{3, 0, "Period"}, {3, 1, "Monthly"},
		{4, 0, "Generated at"}, {4, 1, "2026-12-17 10:30 WIB"},
		{5, 0, "Estimated from server BMC readings, not utility meter readings. Switches, storage, PDUs, and cooling are excluded."},
		{7, 0, "Start"}, {7, 1, "End"}, {7, 2, "Site"}, {7, 3, "Room"}, {7, 4, "Rack"}, {7, 5, "Energy (kWh)"}, {7, 6, "Peak (W)"},
		{7, 7, "Peak time"}, {7, 8, "Servers"}, {7, 9, "Servers reporting"}, {7, 10, "Coverage"}, {7, 11, "Status"},
		{8, 4, "A01"}, {8, 7, "2026-12-01 10:00 WIB"}, {8, 8, 3}, {8, 9, 2}, {8, 11, "In progress"},
		{9, 4, "Outside rack"}, {9, 11, "Completed"},
		{10, 0, "Total"}, {10, 5, 12.5},
	} {
		if got := text(x.r, x.c); got != x.want {
			t.Errorf("row %d col %d = %#v, want %#v", x.r, x.c, got, x.want)
		}
	}
	// Numbers stay numbers, missing energy stays empty, coverage a percent.
	if v, ok := rows[8][5].(*float64); !ok || *v != 12.5 {
		t.Errorf("kWh cell %#v", rows[8][5])
	}
	if v, ok := rows[9][5].(*float64); !ok || v != nil {
		t.Errorf("missing kWh must be a nil cell, got %#v", rows[9][5])
	}
	if v, ok := rows[8][10].(xlsx.Percent); !ok || float64(v) != 0.5 {
		t.Errorf("coverage cell %#v", rows[8][10])
	}
	if _, ok := rows[8][0].(xlsx.Date); !ok {
		t.Errorf("start cell %#v", rows[8][0])
	}
}
