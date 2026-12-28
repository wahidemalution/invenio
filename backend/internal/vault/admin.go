package vault

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"invenio/backend/internal/secrets"
	"invenio/backend/vaultmigrations"
)

// Migrate brings the vault's database up to date and returns how many
// migrations it applied. Run it as the database owner.
func Migrate(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	p, err := goose.NewProvider(goose.DialectPostgres, db, vaultmigrations.FS)
	if err != nil {
		return 0, err
	}
	res, err := p.Up(ctx)
	return len(res), err
}

func activeIDs(ctx context.Context, pool *pgxpool.Pool) ([]uuid.UUID, error) {
	rows, err := pool.Query(ctx, `SELECT id FROM credentials WHERE status <> 'retired' ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// Rewrap moves every credential to the current key. It can be stopped and
// run again; the vault keeps answering meanwhile because it knows both keys.
func Rewrap(ctx context.Context, pool *pgxpool.Pool, keys *Keys) (moved int, err error) {
	ids, err := activeIDs(ctx, pool)
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			r, err := lock(ctx, tx, id)
			if errors.Is(err, ErrNotFound) || (err == nil && (r.status == StatusRetired || r.Sealed.KeyID == keys.current.KeyID())) {
				return nil
			}
			if err != nil {
				return err
			}
			from := keys.byID[r.Sealed.KeyID]
			if from == nil {
				return fmt.Errorf("credential %s is sealed with a key that is not configured", id)
			}
			n, err := secrets.Rewrap(from, keys.current, r.Sealed.envelope(r.ID, r.Version, r.Target, r.Username))
			if err != nil {
				return fmt.Errorf("credential %s does not open", id)
			}
			moved++
			_, err = tx.Exec(ctx, `UPDATE credentials SET alg = $2, key_id = $3, wrapped_dek = $4, nonce = $5, ciphertext = $6, updated_at = now() WHERE id = $1`,
				id, n.Alg, n.KeyID, n.WrappedDEK, n.Nonce, n.Ciphertext)
			return err
		})
		if err != nil {
			return moved, err
		}
	}
	return moved, nil
}

// Report is the result of Check.
type Report struct {
	Opened      int `json:"opened"`
	Failed      int `json:"failed"`
	PreviousKey int `json:"sealed_with_previous_key"`
}

// Check opens every credential that is not retired: the proof after a
// restore or a key change. It never prints a secret.
func Check(ctx context.Context, pool *pgxpool.Pool, keys *Keys) (Report, error) {
	var rep Report
	ids, err := activeIDs(ctx, pool)
	if err != nil {
		return rep, err
	}
	for _, id := range ids {
		r, err := scan(pool.QueryRow(ctx, `SELECT `+columns+` FROM credentials WHERE id = $1`, id))
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return rep, err
		}
		pw, err := keys.open(r.Sealed.envelope(r.ID, r.Version, r.Target, r.Username))
		clear(pw)
		if err != nil {
			rep.Failed++
			continue
		}
		rep.Opened++
		if r.Sealed.KeyID != keys.current.KeyID() {
			rep.PreviousKey++
		}
	}
	return rep, nil
}

// Import stores a password that was sealed before the vault existed, as in
// use by its device, and reads it back. It counts as released: it has been
// used, so it can never move to another device. Importing again is safe.
func (s *Service) Import(ctx context.Context, c Credential, device uuid.UUID, password []byte) error {
	if !validLabel(c.Label) || device == uuid.Nil {
		return ErrInvalid
	}
	if err := s.check(c); err != nil {
		return err
	}
	now := time.Now()
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := insert(ctx, tx, c, StatusInUse, &device, nil, &now); err != nil {
			return err
		}
		return record(ctx, tx, entry{caller: "operator", action: "import", result: "ok", id: c.ID, label: &c.Label, device: &device, version: &c.Version})
	})
	if err != nil && !errors.Is(err, ErrExists) {
		return err
	}
	r, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM credentials WHERE id = $1`, c.ID))
	if err != nil {
		return err
	}
	if r.status != StatusInUse || *r.device != device || r.Version != c.Version || !r.Target.Equal(c.Target) || r.Username != c.Username {
		return ErrExists
	}
	got, err := s.keys.open(r.Sealed.envelope(r.ID, r.Version, r.Target, r.Username))
	defer clear(got)
	if err != nil || subtle.ConstantTimeCompare(got, password) != 1 {
		return ErrUnreadable
	}
	return nil
}
