// Package audit records security-relevant events. Rows are append-only for
// runtime database roles. Details must be sanitized: never include
// passwords, tokens, keys or secret-bearing bodies.
package audit

import (
	"context"
	"encoding/json"
	"net/netip"

	"github.com/google/uuid"

	"invenio/backend/internal/logging"
	"invenio/backend/internal/store"
)

type Result string

const (
	Success Result = "success"
	Denied  Result = "denied"
	Failure Result = "failure"
)

type Event struct {
	ActorID       *uuid.UUID
	ActorUsername string
	Action        string
	EntityType    string
	EntityID      string
	SiteID        *uuid.UUID
	Result        Result
	RequestID     string
	IP            *netip.Addr
	Details       map[string]any
}

// Record inserts ev using q, which may be a transaction so the audit row
// commits or rolls back with the change it describes.
func Record(ctx context.Context, q *store.Queries, ev Event) error {
	details := []byte("{}")
	if len(ev.Details) > 0 {
		clean := make(map[string]any, len(ev.Details))
		for k, v := range ev.Details {
			if logging.IsSensitiveKey(k) {
				v = logging.Redacted
			}
			clean[k] = v
		}
		b, err := json.Marshal(clean)
		if err != nil {
			return err
		}
		details = b
	}
	return q.InsertAuditEvent(ctx, store.InsertAuditEventParams{
		ActorUserID:   ev.ActorID,
		ActorUsername: strPtr(ev.ActorUsername),
		Action:        ev.Action,
		EntityType:    strPtr(ev.EntityType),
		EntityID:      strPtr(ev.EntityID),
		SiteID:        ev.SiteID,
		Result:        string(ev.Result),
		RequestID:     strPtr(ev.RequestID),
		Ip:            ev.IP,
		Details:       details,
	})
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
