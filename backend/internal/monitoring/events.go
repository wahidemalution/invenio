package monitoring

import (
	"crypto/sha256"
	"time"

	"invenio/backend/internal/redfish"
)

// Fingerprint identifies one event-log entry: an id reused after a log
// clear, with another time or text, is a different event.
func Fingerprint(e redfish.Event) [32]byte {
	h := sha256.New()
	created := ""
	if e.Created != nil {
		created = e.Created.UTC().Format(time.RFC3339Nano)
	}
	mid := ""
	if e.MessageID != nil {
		mid = *e.MessageID
	}
	for _, part := range []string{e.LogURI, e.EntryID, created, mid, e.Message} {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// MaxEventsPerRun bounds the log entries stored from one poll.
const MaxEventsPerRun = 200
