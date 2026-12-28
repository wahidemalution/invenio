package httpapi

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

// VaultWatcher compares the application's records with the vault and stores
// what it learned for the worker's alert rules (ADR-0018). It reports
// differences and repairs nothing: after a restore either side may be the
// older one.
type VaultWatcher struct {
	Pool  *pgxpool.Pool
	Vault *vault.Client
	Log   *slog.Logger
	// A change is committed here a moment after the vault made it, so only
	// what differs in two checks in a row counts.
	last map[uuid.UUID]bool
}

func (w *VaultWatcher) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := w.Check(ctx); err != nil && ctx.Err() == nil {
			w.Log.Warn("credential vault check failed", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (w *VaultWatcher) Check(ctx context.Context) error {
	q := store.New(w.Pool)
	st, err := w.Vault.Status(ctx)
	var metas []vault.Meta
	if err == nil {
		metas, err = w.Vault.List(ctx)
	}
	if err != nil {
		if qerr := q.VaultUnreachable(ctx); qerr != nil {
			return qerr
		}
		return err
	}
	creds, err := q.AllBmcCredentials(ctx)
	if err != nil {
		return err
	}
	now := differences(metas, creds)
	moved, err := q.BmcTargetDifferences(ctx)
	if err != nil {
		return err
	}
	for _, id := range moved {
		now[id] = "endpoint_address"
	}
	n := int32(0)
	for id := range now {
		if w.last[id] {
			n++
			w.Log.Warn("vault and application disagree about a credential", slog.String("credential_id", id.String()), slog.String("what", now[id]))
		}
	}
	w.last = map[uuid.UUID]bool{}
	for id := range now {
		w.last[id] = true
	}
	return q.UpsertVaultStatus(ctx, store.UpsertVaultStatusParams{RefusedLastHour: int32(st.RefusedLastHour), Differences: n, CertExpiresAt: st.CertExpiresAt,
		LastBackupAt: st.LastBackupAt, BackupFailed: st.BackupFailed, InstalledAt: &st.InstalledAt})
}

// differences names every credential the two sides describe differently.
func differences(metas []vault.Meta, creds []store.BmcCredential) map[uuid.UUID]string {
	out := map[uuid.UUID]string{}
	here := make(map[uuid.UUID]store.BmcCredential, len(creds))
	for _, c := range creds {
		here[c.SecretID] = c
	}
	seen := make(map[uuid.UUID]bool, len(metas))
	for _, m := range metas {
		seen[m.ID] = true
		c, ok := here[m.ID]
		switch {
		case !ok:
			// Retired long ago here, or created by a request that failed:
			// harmless once the vault has erased it.
			if m.Status != vault.StatusRetired {
				out[m.ID] = "unknown_here"
			}
		case m.Status != c.Status:
			out[m.ID] = "status"
		case m.Status == vault.StatusRetired:
		case m.Version != c.CurrentVersion:
			out[m.ID] = "version"
		case m.Status == vault.StatusInUse && (m.DeviceID == nil || c.DeviceID == nil || *m.DeviceID != *c.DeviceID):
			out[m.ID] = "device"
		default:
			if t, ok := credentialTarget(c); !ok || vault.BindingHex(t.vault(), c.Username) != m.Binding {
				out[m.ID] = "address"
			}
		}
	}
	for id, c := range here {
		if !seen[id] && c.Status != vault.StatusRetired {
			out[id] = "missing_in_vault"
		}
	}
	return out
}
