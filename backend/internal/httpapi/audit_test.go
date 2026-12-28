package httpapi

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestDateRangeUsesWholeDaysOfTheDisplayZone(t *testing.T) {
	a := &api{d: Deps{DisplayTimezone: "Asia/Jakarta"}}
	w := httptest.NewRecorder()
	since, until, ok := a.dateRange(w, httptest.NewRequest("GET", "/audit?from=2026-12-23&to=2026-12-23", nil))
	if !ok {
		t.Fatalf("refused: %s", w.Body)
	}
	from, to := since.UTC().Format(time.RFC3339), until.UTC().Format(time.RFC3339)
	if from != "2026-12-22T17:00:00Z" || to != "2026-12-23T17:00:00Z" {
		t.Fatalf("from %s until %s", from, to)
	}
}
