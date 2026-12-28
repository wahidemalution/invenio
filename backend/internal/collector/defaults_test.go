package collector

import (
	"testing"
	"time"

	"invenio/backend/internal/monitoring"
)

// Review M5 #5: a bucket may only be rolled up once every sample that can
// still be integrated into it has been written: the energy gap
// (2.5 intervals) plus one poll deadline.
func TestRollupGraceCoversEnergyGapAndDeadline(t *testing.T) {
	m := DefaultMaintainOptions()
	gap := time.Duration(monitoring.EnergyGapFactor * float64(m.SampleSpacing))
	if need := gap + DefaultPollOptions().Deadline; m.Grace < need {
		t.Fatalf("Grace %v < energy gap %v + poll deadline %v", m.Grace, gap, DefaultPollOptions().Deadline)
	}
}
