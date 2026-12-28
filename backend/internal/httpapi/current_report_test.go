package httpapi

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/xlsx"
)

func TestCompareNatural(t *testing.T) {
	names := []string{"Rak17-RW", "Rak5-DRI", "Rak4B", "Rak4A", "Rak04", "A"}
	slices.SortStableFunc(names, compareNatural)
	if want := []string{"A", "Rak04", "Rak4A", "Rak4B", "Rak5-DRI", "Rak17-RW"}; !slices.Equal(names, want) {
		t.Fatalf("%v", names)
	}
}

// The file has the owner's layout: dates down, racks across, A, B, A+B and limit.
func TestCurrentSheet(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	d1, d2 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	r17, r4, x1 := uuid.New(), uuid.New(), uuid.New()
	row := func(d time.Time, id uuid.UUID, name, site string, limit *float64, a, b *float64, total float64) currentRowDTO {
		return currentRowDTO{ID: id, Name: name, SiteCode: site, LimitA: limit, Highest: ampsDTO{a, b, total}, Average: ampsDTO{nil, nil, 1}, start: d}
	}
	rep := currentReportDTO{Group: "rack", Period: "day", From: "2026-12-01", To: "2026-12-02", Rows: []currentRowDTO{
		row(d2, r4, "Rak4", "TVI", f(20), f(10), f(10), 20), row(d1, r17, "Rak17", "TVI", nil, nil, nil, 17), row(d1, r4, "Rak4", "TVI", f(20), f(9), f(9.5), 18.5), row(d1, x1, "Rak1", "DTP", f(20), f(3), f(3), 6)}}
	s := currentSheet(rep, false, "All", d1)
	top := len(s.Rows) - 6 // site, name, limit, heads, two days
	want := [][]any{
		{xlsx.Head("Site"), xlsx.Head("DTP"), xlsx.Head(""), xlsx.Head(""), xlsx.Head("TVI"), xlsx.Head(""), xlsx.Head(""), xlsx.Head("TVI"), xlsx.Head(""), xlsx.Head("")},
		{xlsx.Head("Rack"), xlsx.Head("Rak1"), xlsx.Head(""), xlsx.Head(""), xlsx.Head("Rak4"), xlsx.Head(""), xlsx.Head(""), xlsx.Head("Rak17"), xlsx.Head(""), xlsx.Head("")},
		{xlsx.Head("Limit (A)"), nil, nil, 20.0, nil, nil, 20.0, nil, nil, nil},
		{xlsx.Head("Start date"), xlsx.Head("A"), xlsx.Head("B"), xlsx.Head("A+B"), xlsx.Head("A"), xlsx.Head("B"), xlsx.Head("A+B"), xlsx.Head("A"), xlsx.Head("B"), xlsx.Head("A+B")},
		{xlsx.Date(d1), 3.0, 3.0, xlsx.Strong(6), 9.0, 9.5, xlsx.Warning(18.5), nil, nil, xlsx.Strong(17)},
		{xlsx.Date(d2), nil, nil, nil, 10.0, 10.0, xlsx.Critical(20), nil, nil, nil},
	}
	for i, w := range want {
		for j, v := range w {
			got := s.Rows[top+i][j]
			if p, ok := got.(*float64); ok {
				if got = nil; p != nil {
					got = *p
				}
			}
			if got != v {
				t.Errorf("row %d col %d = %#v, want %#v", i, j, got, v)
			}
		}
	}
	if s.FreezeRows != top+4 || s.FreezeCols != 1 {
		t.Errorf("freeze %d %d", s.FreezeRows, s.FreezeCols)
	}
	if !slices.Contains(s.Merges, xlsx.Range(top, 4, top, 9)) || !slices.Contains(s.Merges, xlsx.Range(top+1, 1, top+1, 3)) {
		t.Errorf("merges %v", s.Merges)
	}
	if avg := currentSheet(rep, true, "All", d1); avg.Rows[top+4][3] != xlsx.Strong(1) {
		t.Errorf("average %#v", avg.Rows[top+4][3])
	}
	if got := currentFileName(rep, true); got != "current-rack-day-average_2026-12-01_2026-12-02.xlsx" {
		t.Errorf("file %s", got)
	}
}
