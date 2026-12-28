package inventory

import (
	"context"

	"github.com/google/uuid"

	"invenio/backend/internal/store"
)

// ApplyStatusTx stores a hostname and the status it implies, and records
// each change in the device history. dev must be locked by the caller.
// cause says what led to the change: hostname, status, install or release.
func ApplyStatusTx(ctx context.Context, q *store.Queries, dev store.Device, hostname *string, installed bool,
	actor uuid.UUID, cause, reason string) (store.Device, error) {
	status := DeriveStatus(dev.Lifecycle, hostname, installed)
	return setStatus(ctx, q, dev, hostname, status, actor, cause, reason)
}

// SetOfflineTx sets or clears the operator's Offline status.
func SetOfflineTx(ctx context.Context, q *store.Queries, dev store.Device, offline, installed bool, actor uuid.UUID, reason string) (store.Device, error) {
	status := StatusOffline
	if !offline {
		status = OnlineStatus(dev.Hostname, installed)
	}
	return setStatus(ctx, q, dev, dev.Hostname, status, actor, "status", reason)
}

func setStatus(ctx context.Context, q *store.Queries, dev store.Device, hostname *string, status string,
	actor uuid.UUID, cause, reason string) (store.Device, error) {
	hostChanged := !sameString(dev.Hostname, hostname)
	if !hostChanged && status == dev.Lifecycle {
		return dev, nil
	}
	after, err := q.SetDeviceStatus(ctx, store.SetDeviceStatusParams{ID: dev.ID, Hostname: hostname, Lifecycle: status})
	if err != nil {
		return dev, err
	}
	var why *string
	if reason != "" {
		why = &reason
	}
	who := &actor
	if actor == uuid.Nil {
		who = nil
	}
	if hostChanged {
		if err := q.InsertDeviceHistory(ctx, store.InsertDeviceHistoryParams{DeviceID: dev.ID, ActorID: who, Field: "hostname",
			FromValue: dev.Hostname, ToValue: hostname, Cause: cause, Reason: why}); err != nil {
			return dev, err
		}
	}
	if status != dev.Lifecycle {
		from, to := dev.Lifecycle, status
		if err := q.InsertDeviceHistory(ctx, store.InsertDeviceHistoryParams{DeviceID: dev.ID, ActorID: who, Field: "status",
			FromValue: &from, ToValue: &to, Cause: cause, Reason: why}); err != nil {
			return dev, err
		}
	}
	return after, nil
}

func sameString(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}
