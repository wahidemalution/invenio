package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/secrets"
)

// RestoreReport is what a restore drill proves about a restored database.
type RestoreReport struct {
	SchemaVersion   int64            `json:"schema_version"`
	ExpectedVersion int64            `json:"expected_schema_version"`
	Rows            map[string]int64 `json:"rows"`
	SecretsOpened   int              `json:"secrets_opened"`
	SecretsFailed   int              `json:"secrets_failed"`
	Problems        []string         `json:"problems"`
}

var restoreCounts = map[string]string{
	"sites":             `SELECT count(*) FROM sites`,
	"racks":             `SELECT count(*) FROM racks`,
	"devices":           `SELECT count(*) FROM devices`,
	"placements":        `SELECT count(*) FROM rack_placements`,
	"placement_history": `SELECT count(*) FROM placement_history`,
	"ip_addresses":      `SELECT count(*) FROM ip_addresses`,
	"bmc_endpoints":     `SELECT count(*) FROM bmc_endpoints`,
	"bmc_credentials":   `SELECT count(*) FROM bmc_credentials`,
	"users":             `SELECT count(*) FROM users`,
	"audit_events":      `SELECT count(*) FROM audit_events`,
	"energy_days":       `SELECT count(*) FROM energy_daily`,
	"current_days":      `SELECT count(*) FROM current_daily`,
}

// Each query counts rows that must not exist.
var restoreInvariants = map[string]string{
	"constraints that are not valid":               `SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND NOT c.convalidated`,
	"indexes that are not valid":                   `SELECT count(*) FROM pg_index WHERE NOT indisvalid`,
	"credentials that still need the vault import": `SELECT count(*) FROM bmc_credentials WHERE status = 'in_use' AND NOT in_vault`,
	"sessions that are still open":                 `SELECT count(*) FROM sessions WHERE revoked_at IS NULL AND absolute_expires_at > now()`,
	"poll leases from before the crash":            `SELECT count(*) FROM poll_schedules WHERE lease_owner IS NOT NULL`,
	"jobs that look as if they run":                `SELECT count(*) FROM bmc_jobs WHERE status = 'running'`,
	"notifications waiting to be sent":             `SELECT count(*) FROM notify_outbox WHERE status = 'pending'`,
}

// CheckRestore reads a restored database as its owner and opens every active
// MFA seed with the separately kept key. BMC passwords are in the vault's own
// backup and are checked by "dcim vault check". It never prints a secret.
func CheckRestore(ctx context.Context, pool *pgxpool.Pool, mfa secrets.KeyWrapper) (*RestoreReport, error) {
	rep := &RestoreReport{Rows: map[string]int64{}, Problems: []string{}}
	var err error
	if rep.SchemaVersion, err = CurrentSchemaVersion(ctx, pool); err != nil {
		return nil, err
	}
	if rep.ExpectedVersion, err = ExpectedSchemaVersion(); err != nil {
		return nil, err
	}
	if rep.SchemaVersion > rep.ExpectedVersion {
		rep.Problems = append(rep.Problems, "the backup is newer than this program")
	}
	for name, sql := range restoreCounts {
		var n int64
		if err := pool.QueryRow(ctx, sql).Scan(&n); err != nil {
			return nil, fmt.Errorf("count %s: %w", name, err)
		}
		rep.Rows[name] = n
	}
	for name, sql := range restoreInvariants {
		var n int64
		if err := pool.QueryRow(ctx, sql).Scan(&n); err != nil {
			return nil, fmt.Errorf("check %s: %w", name, err)
		}
		if n > 0 {
			rep.Problems = append(rep.Problems, fmt.Sprintf("%d %s", n, name))
		}
	}
	rows, err := pool.Query(ctx, `SELECT id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext FROM secret_envelopes WHERE status = 'active' AND purpose = 'mfa_totp'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var e secrets.Envelope
		if err := rows.Scan(&e.ID, &e.Version, &e.Purpose, &e.Alg, &e.KeyID, &e.WrappedDEK, &e.Nonce, &e.Ciphertext); err != nil {
			return nil, err
		}
		plain, err := secrets.Open(mfa, &e)
		clear(plain)
		if err != nil {
			rep.SecretsFailed++
			continue
		}
		rep.SecretsOpened++
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if rep.SecretsFailed > 0 {
		rep.Problems = append(rep.Problems, fmt.Sprintf("%d secrets do not open with these keys", rep.SecretsFailed))
	}
	return rep, nil
}

// ErrRestoreIncomplete is returned when a restored database fails a check.
var ErrRestoreIncomplete = errors.New("the restored database failed its checks")
