package vault

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Limits bound how fast the collector can collect passwords.
type Limits struct {
	PerCredential int // releases of one credential per hour
	TotalFactor   int // releases of all, per credential in use, per hour
	TotalMin      int // the total limit is never below this
}

func DefaultLimits() Limits { return Limits{PerCredential: 12, TotalFactor: 4, TotalMin: 40} }

const stagedFor = time.Hour

type Service struct {
	pool *pgxpool.Pool
	keys *Keys
	lim  Limits
}

func NewService(pool *pgxpool.Pool, keys *Keys, lim Limits) *Service {
	return &Service{pool: pool, keys: keys, lim: lim}
}

type row struct {
	Credential
	status    string
	device    *uuid.UUID
	released  *time.Time
	releasedV *int32
	expires   *time.Time
}

func (r *row) meta() Meta {
	return Meta{ID: r.ID, Status: r.status, Version: r.Version, DeviceID: r.device, FirstReleasedAt: r.released,
		Binding: BindingHex(r.Target, r.Username)}
}

const columns = `id, label, site_id, username, host, port, tls_mode, tls_ca_pem, tls_server_name, tls_pin_sha256, version,
	coalesce(alg, ''), coalesce(key_id, ''), wrapped_dek, nonce, ciphertext, status, device_id, first_released_at, released_version, expires_at`

func scan(s pgx.Row) (*row, error) {
	var r row
	err := s.Scan(&r.ID, &r.Label, &r.SiteID, &r.Username, &r.Target.Host, &r.Target.Port, &r.Target.TLSMode, &r.Target.CAPEM, &r.Target.ServerName,
		&r.Target.PinSHA256, &r.Version, &r.Sealed.Alg, &r.Sealed.KeyID, &r.Sealed.WrappedDEK, &r.Sealed.Nonce, &r.Sealed.Ciphertext,
		&r.status, &r.device, &r.released, &r.releasedV, &r.expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &r, err
}

func lock(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*row, error) {
	return scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM credentials WHERE id = $1 FOR UPDATE`, id))
}

type entry struct {
	caller, action, result string
	id                     uuid.UUID
	label                  *string
	device                 *uuid.UUID
	version                *int32
	purpose                *string
	actor                  *uuid.UUID
}

func record(ctx context.Context, tx pgx.Tx, e entry) error {
	_, err := tx.Exec(ctx, `INSERT INTO access_log (caller, action, result, credential_id, label, device_id, version, purpose, actor)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, e.caller, e.action, e.result, e.id, e.label, e.device, e.version, e.purpose, e.actor)
	return err
}

func constraint(err error) string {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return pg.ConstraintName
	}
	return ""
}

func validLabel(s string) bool {
	return s != "" && s == strings.TrimSpace(s) && utf8.RuneCountInString(s) <= 100
}

// check refuses a credential the vault could not use later: a wrong key, a
// target that differs from the sealed one, or an empty password.
func (s *Service) check(c Credential) error {
	if c.ID == uuid.Nil || c.SiteID == uuid.Nil || c.Version < 1 || !c.Target.valid() || c.Username == "" || utf8.RuneCountInString(c.Username) > 128 {
		return ErrInvalid
	}
	pw, err := s.keys.open(c.Sealed.envelope(c.ID, c.Version, c.Target, c.Username))
	defer clear(pw)
	if err != nil || len(pw) == 0 || len(pw) > 256 {
		return ErrUnreadable
	}
	return nil
}

func insert(ctx context.Context, tx pgx.Tx, c Credential, status string, device *uuid.UUID, expires, released *time.Time) error {
	_, err := tx.Exec(ctx, `INSERT INTO credentials (id, label, site_id, username, host, port, tls_mode, tls_ca_pem, tls_server_name, tls_pin_sha256,
		version, alg, key_id, wrapped_dek, nonce, ciphertext, status, device_id, expires_at, first_released_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
		c.ID, c.Label, c.SiteID, c.Username, c.Target.Host, c.Target.Port, c.Target.TLSMode, c.Target.CAPEM, c.Target.ServerName, c.Target.PinSHA256,
		c.Version, c.Sealed.Alg, c.Sealed.KeyID, c.Sealed.WrappedDEK, c.Sealed.Nonce, c.Sealed.Ciphertext, status, device, expires, released)
	switch constraint(err) {
	case "credentials_pkey":
		return ErrExists
	case "credentials_device_unique":
		return ErrDeviceTaken
	}
	return err
}

// Create stores a new credential as available.
func (s *Service) Create(ctx context.Context, c Credential, actor *uuid.UUID) (Meta, error) {
	if !validLabel(c.Label) || c.Version != 1 {
		return Meta{}, ErrInvalid
	}
	if err := s.check(c); err != nil {
		return Meta{}, err
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := insert(ctx, tx, c, StatusAvailable, nil, nil, nil); err != nil {
			return err
		}
		return record(ctx, tx, entry{caller: "api", action: "create", result: "ok", id: c.ID, label: &c.Label, version: &c.Version, actor: actor})
	})
	return Meta{ID: c.ID, Status: StatusAvailable, Version: c.Version, Binding: BindingHex(c.Target, c.Username)}, err
}

// Stage keeps the credentials of an upload preview for at most an hour.
// Nothing staged can be released.
func (s *Service) Stage(ctx context.Context, cs []Credential) error {
	for _, c := range cs {
		if err := s.check(c); err != nil {
			return err
		}
	}
	until := time.Now().Add(stagedFor)
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM credentials WHERE status = 'staged' AND expires_at < now()`); err != nil {
			return err
		}
		for _, c := range cs {
			c.Label = ""
			if err := insert(ctx, tx, c, StatusStaged, nil, &until, nil); err != nil {
				return err
			}
		}
		return nil
	})
}

// Activate turns staged credentials into credentials in use, all or none.
func (s *Service) Activate(ctx context.Context, as []Activation, actor *uuid.UUID) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		for _, a := range as {
			if !validLabel(a.Label) || a.DeviceID == uuid.Nil {
				return ErrInvalid
			}
			r, err := lock(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			if r.status == StatusInUse && *r.device == a.DeviceID {
				continue // the same commit again
			}
			if r.status != StatusStaged || r.expires.Before(time.Now()) {
				return ErrNotActive
			}
			if _, err := tx.Exec(ctx, `UPDATE credentials SET status = 'in_use', label = $2, device_id = $3, expires_at = NULL, updated_at = now() WHERE id = $1`,
				a.ID, a.Label, a.DeviceID); err != nil {
				if constraint(err) == "credentials_device_unique" {
					return ErrDeviceTaken
				}
				return err
			}
			if err := record(ctx, tx, entry{caller: "api", action: "create", result: "ok", id: a.ID, label: &a.Label, device: &a.DeviceID, version: &r.Version, actor: actor}); err != nil {
				return err
			}
		}
		return nil
	})
}

// Discard deletes staged credentials; others are left alone.
func (s *Service) Discard(ctx context.Context, ids []uuid.UUID) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM credentials WHERE status = 'staged' AND (id = ANY($1) OR expires_at < now())`, ids)
	return err
}

func (s *Service) change(ctx context.Context, id uuid.UUID, fn func(tx pgx.Tx, r *row) error) (Meta, error) {
	var m Meta
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		r, err := lock(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := fn(tx, r); err != nil {
			return err
		}
		if r, err = lock(ctx, tx, id); err != nil {
			return err
		}
		m = r.meta()
		return nil
	})
	return m, err
}

// Replace stores a new password, and possibly a new address, as the next
// version. The same version may be sent again until it has been released, so
// a caller that lost the answer can retry.
func (s *Service) Replace(ctx context.Context, c Credential, actor *uuid.UUID) (Meta, error) {
	if err := s.check(c); err != nil {
		return Meta{}, err
	}
	return s.change(ctx, c.ID, func(tx pgx.Tx, r *row) error {
		switch r.status {
		case StatusRetired:
			return ErrRetired
		case StatusStaged:
			return ErrNotActive
		}
		again := c.Version == r.Version && (r.releasedV == nil || *r.releasedV < r.Version) && c.Version > 1
		if c.SiteID != r.SiteID || (c.Version != r.Version+1 && !again) {
			return ErrVersion
		}
		t := c.Target
		if _, err := tx.Exec(ctx, `UPDATE credentials SET username = $2, host = $3, port = $4, tls_mode = $5, tls_ca_pem = $6, tls_server_name = $7,
			tls_pin_sha256 = $8, version = $9, alg = $10, key_id = $11, wrapped_dek = $12, nonce = $13, ciphertext = $14, updated_at = now() WHERE id = $1`,
			c.ID, c.Username, t.Host, t.Port, t.TLSMode, t.CAPEM, t.ServerName, t.PinSHA256, c.Version, c.Sealed.Alg, c.Sealed.KeyID,
			c.Sealed.WrappedDEK, c.Sealed.Nonce, c.Sealed.Ciphertext); err != nil {
			return err
		}
		return record(ctx, tx, entry{caller: "api", action: "replace", result: "ok", id: c.ID, label: &r.Label, device: r.device, version: &c.Version, actor: actor})
	})
}

func (s *Service) Rename(ctx context.Context, id uuid.UUID, label string, actor *uuid.UUID) (Meta, error) {
	if !validLabel(label) {
		return Meta{}, ErrInvalid
	}
	return s.change(ctx, id, func(tx pgx.Tx, r *row) error {
		if r.status == StatusRetired {
			return ErrRetired
		}
		if _, err := tx.Exec(ctx, `UPDATE credentials SET label = $2, updated_at = now() WHERE id = $1`, id, label); err != nil {
			return err
		}
		return record(ctx, tx, entry{caller: "api", action: "rename", result: "ok", id: id, label: &label, device: r.device, actor: actor})
	})
}

// Bind gives an available credential to one device. Binding it to the same
// device again is not an error.
func (s *Service) Bind(ctx context.Context, id, device uuid.UUID, actor *uuid.UUID) (Meta, error) {
	if device == uuid.Nil {
		return Meta{}, ErrInvalid
	}
	return s.change(ctx, id, func(tx pgx.Tx, r *row) error {
		switch r.status {
		case StatusRetired:
			return ErrRetired
		case StatusStaged:
			return ErrNotActive
		case StatusInUse:
			if *r.device == device {
				return nil
			}
			return ErrInUse
		}
		if _, err := tx.Exec(ctx, `UPDATE credentials SET status = 'in_use', device_id = $2, updated_at = now() WHERE id = $1`, id, device); err != nil {
			if constraint(err) == "credentials_device_unique" {
				return ErrDeviceTaken
			}
			return err
		}
		return record(ctx, tx, entry{caller: "api", action: "bind", result: "ok", id: id, label: &r.Label, device: &device, version: &r.Version, actor: actor})
	})
}

func retire(ctx context.Context, tx pgx.Tx, r *row, caller, action string, actor *uuid.UUID) error {
	if _, err := tx.Exec(ctx, `UPDATE credentials SET status = 'retired', alg = NULL, key_id = NULL, wrapped_dek = NULL, nonce = NULL, ciphertext = NULL,
		expires_at = NULL, retired_at = now(), updated_at = now() WHERE id = $1`, r.ID); err != nil {
		return err
	}
	return record(ctx, tx, entry{caller: caller, action: action, result: "retired", id: r.ID, label: &r.Label, device: r.device, version: &r.Version, actor: actor})
}

// Detach ends the use by a device. A password that was never released becomes
// available again; one that was used is retired and erased.
func (s *Service) Detach(ctx context.Context, id, device uuid.UUID, actor *uuid.UUID) (Meta, error) {
	return s.change(ctx, id, func(tx pgx.Tx, r *row) error {
		if r.status != StatusInUse {
			return nil // done earlier
		}
		if *r.device != device {
			return ErrInUse
		}
		if r.released != nil {
			return retire(ctx, tx, r, "api", "detach", actor)
		}
		if _, err := tx.Exec(ctx, `UPDATE credentials SET status = 'available', device_id = NULL, updated_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		return record(ctx, tx, entry{caller: "api", action: "detach", result: "available", id: id, label: &r.Label, device: &device, version: &r.Version, actor: actor})
	})
}

// Retire erases a credential no device uses.
func (s *Service) Retire(ctx context.Context, id uuid.UUID, actor *uuid.UUID) (Meta, error) {
	return s.change(ctx, id, func(tx pgx.Tx, r *row) error {
		switch r.status {
		case StatusRetired:
			return nil
		case StatusInUse:
			return ErrInUse
		}
		return retire(ctx, tx, r, "api", "retire", actor)
	})
}

// ForceRetire is for an operator with a shell on the vault's host: it erases
// a credential the application no longer knows.
func (s *Service) ForceRetire(ctx context.Context, id uuid.UUID) error {
	_, err := s.change(ctx, id, func(tx pgx.Tx, r *row) error {
		if r.status == StatusRetired {
			return nil
		}
		return retire(ctx, tx, r, "operator", "retire", nil)
	})
	return err
}

// releaseLock serialises releases so that the limits count correctly.
const releaseLock = 0x5641554c54 // "VAULT"

// Release opens one credential for the collector. The decision is written to
// the log and committed before the password leaves this function.
func (s *Service) Release(ctx context.Context, id uuid.UUID, version int32, purpose string) (*Released, error) {
	if purpose != PurposeTest && purpose != PurposePoll {
		return nil, ErrInvalid
	}
	var out *Released
	var refusal *Error
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, releaseLock); err != nil {
			return err
		}
		e := entry{caller: "collector", action: "release", id: id, version: &version, purpose: &purpose}
		refuse := func(why *Error) error {
			refusal, e.result = why, why.Code
			return record(ctx, tx, e)
		}
		r, err := lock(ctx, tx, id)
		if errors.Is(err, ErrNotFound) {
			return refuse(ErrNotFound)
		}
		if err != nil {
			return err
		}
		e.label, e.device = &r.Label, r.device
		switch {
		case r.status == StatusRetired:
			return refuse(ErrRetired)
		case r.status != StatusInUse:
			return refuse(ErrNotActive)
		case r.Version != version:
			return refuse(ErrVersion)
		}
		var one, all, inUse int
		if err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE credential_id = $1), count(*), (SELECT count(*) FROM credentials WHERE status = 'in_use')
			FROM access_log WHERE action = 'release' AND result = 'released' AND at > now() - interval '1 hour'`, id).Scan(&one, &all, &inUse); err != nil {
			return err
		}
		if one >= s.lim.PerCredential || all >= max(s.lim.TotalMin, s.lim.TotalFactor*inUse) {
			return refuse(ErrLimited)
		}
		pw, err := s.keys.open(r.Sealed.envelope(r.ID, r.Version, r.Target, r.Username))
		if err != nil {
			return refuse(ErrUnreadable)
		}
		out = &Released{Username: r.Username, Password: pw, Target: r.Target}
		if _, err := tx.Exec(ctx, `UPDATE credentials SET first_released_at = coalesce(first_released_at, now()), released_version = version WHERE id = $1`, id); err != nil {
			return err
		}
		e.result = "released"
		return record(ctx, tx, e)
	})
	if err != nil {
		if out != nil {
			clear(out.Password)
		}
		return nil, err
	}
	if refusal != nil {
		return nil, refusal
	}
	return out, nil
}

func (s *Service) Get(ctx context.Context, id uuid.UUID) (Meta, error) {
	r, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM credentials WHERE id = $1 AND status <> 'staged'`, id))
	if err != nil {
		return Meta{}, err
	}
	return r.meta(), nil
}

// List pages through all credentials except staged ones, for the comparison
// with the application's own records.
func (s *Service) List(ctx context.Context, after uuid.UUID, limit int) ([]Meta, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+columns+` FROM credentials WHERE status <> 'staged' AND id > $1 ORDER BY id LIMIT $2`, after, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(c pgx.CollectableRow) (Meta, error) {
		r, err := scan(c)
		if err != nil {
			return Meta{}, err
		}
		return r.meta(), nil
	})
}

func (s *Service) Access(ctx context.Context, id uuid.UUID, before int64, limit int) ([]AccessEntry, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, at, caller, action, result, device_id, version, purpose, actor FROM access_log
		WHERE credential_id = $1 AND ($2::bigint = 0 OR id < $2) ORDER BY id DESC LIMIT $3`, id, before, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (AccessEntry, error) {
		var e AccessEntry
		err := r.Scan(&e.ID, &e.At, &e.Caller, &e.Action, &e.Result, &e.DeviceID, &e.Version, &e.Purpose, &e.Actor)
		return e, err
	})
}

func (s *Service) Status(ctx context.Context) (Status, error) {
	var st Status
	var last *string
	err := s.pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM access_log WHERE action = 'release' AND result <> 'released' AND at > now() - interval '1 hour'),
		(SELECT max(finished_at) FROM backup_runs WHERE status = 'ok'),
		(SELECT status FROM backup_runs WHERE status <> 'running' ORDER BY started_at DESC LIMIT 1),
		(SELECT min(tstamp)::timestamptz FROM goose_db_version)`).Scan(&st.RefusedLastHour, &st.LastBackupAt, &last, &st.InstalledAt)
	st.BackupFailed = last != nil && *last == "failed"
	return st, err
}
