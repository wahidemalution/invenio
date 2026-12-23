// Package vaultimport moves the BMC passwords of an installation that is
// older than the credential vault (ADR-0018, decision 8). It is the only code
// that sees both databases, and runs once, by hand, with the collector
// stopped.
package vaultimport

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

// Report counts what happened. Failed names credentials that did not move;
// they stay as they were.
type Report struct {
	Moved  int      `json:"moved"`
	Failed []string `json:"failed"`
}

// Run opens each old envelope, seals it for the vault, reads it back from
// the vault and compares, and only then marks it as moved. old is the owner's
// connection to the application's database. Nothing is deleted.
func Run(ctx context.Context, old *pgxpool.Pool, v *vault.Service, oldKey, vaultKey secrets.KeyWrapper) (Report, error) {
	rep := Report{Failed: []string{}}
	rows, err := old.Query(ctx, `SELECT secret_id FROM bmc_credentials WHERE status = 'in_use' AND NOT in_vault ORDER BY label`)
	if err != nil {
		return rep, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return rep, err
	}
	for _, id := range ids {
		if err := move(ctx, old, v, oldKey, vaultKey, id); err != nil {
			if ctx.Err() != nil {
				return rep, ctx.Err()
			}
			rep.Failed = append(rep.Failed, fmt.Sprintf("%s: %v", id, err))
			continue
		}
		rep.Moved++
	}
	return rep, nil
}

func move(ctx context.Context, old *pgxpool.Pool, v *vault.Service, oldKey, vaultKey secrets.KeyWrapper, id uuid.UUID) error {
	c, err := store.New(old).GetBmcCredential(ctx, id)
	if err != nil {
		return err
	}
	if c.Host == nil || c.Port == nil || c.TlsMode == nil || c.DeviceID == nil {
		return errors.New("the credential has no address or device")
	}
	var e secrets.Envelope
	err = old.QueryRow(ctx, `SELECT id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext FROM secret_envelopes
		WHERE id = $1 AND version = $2 AND purpose = 'bmc_monitor' AND status = 'active'`, id, c.CurrentVersion).
		Scan(&e.ID, &e.Version, &e.Purpose, &e.Alg, &e.KeyID, &e.WrappedDEK, &e.Nonce, &e.Ciphertext)
	if err != nil {
		return errors.New("the old envelope is missing")
	}
	pw, err := secrets.Open(oldKey, &e)
	if err != nil {
		return errors.New("the old envelope does not open with this key")
	}
	defer clear(pw)
	t := vault.Target{Host: *c.Host, Port: *c.Port, TLSMode: *c.TlsMode, CAPEM: c.TlsCaPem, ServerName: c.TlsServerName, PinSHA256: vault.PinHex(c.TlsPinSha256)}
	sealed, err := vault.SealPassword(vaultKey, id, c.CurrentVersion, t, c.Username, pw)
	if err != nil {
		return err
	}
	if err := v.Import(ctx, vault.Credential{ID: id, Label: c.Label, SiteID: c.SiteID, Username: c.Username, Version: c.CurrentVersion, Target: t, Sealed: sealed}, *c.DeviceID, pw); err != nil {
		return err
	}
	_, err = old.Exec(ctx, `UPDATE bmc_credentials SET in_vault = true, updated_at = now() WHERE secret_id = $1`, id)
	return err
}

// ErrNotFinished means some credential in use is not in the vault yet.
var ErrNotFinished = errors.New("some credentials in use have not been moved to the vault; run the import first")

// Finalise deletes the old envelopes, after every credential in use is in
// the vault and opens there. The old key must be kept until the last backup
// that holds old envelopes has expired.
func Finalise(ctx context.Context, old, vaultDB *pgxpool.Pool, keys *vault.Keys) (int64, error) {
	var left int
	if err := old.QueryRow(ctx, `SELECT count(*) FROM bmc_credentials WHERE status = 'in_use' AND NOT in_vault`).Scan(&left); err != nil {
		return 0, err
	}
	if left > 0 {
		return 0, ErrNotFinished
	}
	rep, err := vault.Check(ctx, vaultDB, keys)
	if err != nil {
		return 0, err
	}
	if rep.Failed > 0 {
		return 0, fmt.Errorf("%d credentials in the vault do not open; nothing was deleted", rep.Failed)
	}
	rows, err := old.Query(ctx, `SELECT secret_id FROM bmc_credentials WHERE status = 'in_use'`)
	if err != nil {
		return 0, err
	}
	want, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return 0, err
	}
	var have int
	if err := vaultDB.QueryRow(ctx, `SELECT count(*) FROM credentials WHERE status = 'in_use' AND id = ANY($1)`, want).Scan(&have); err != nil {
		return 0, err
	}
	if have != len(want) {
		return 0, ErrNotFinished
	}
	tag, err := old.Exec(ctx, `DELETE FROM secret_envelopes WHERE purpose IN ('bmc_monitor', 'bmc_control')`)
	return tag.RowsAffected(), err
}
