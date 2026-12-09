package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"invenio/backend/migrations"
)

// MigrationResult describes one applied migration.
type MigrationResult struct {
	Version  int64
	Source   string
	Duration string
}

func newProvider(databaseURL string) (*goose.Provider, *sql.DB, error) {
	pool, err := Open(context.Background(), databaseURL, "dcim-migrate")
	if err != nil {
		return nil, nil, err
	}
	db := stdlib.OpenDBFromPool(pool)
	p, err := goose.NewProvider(goose.DialectPostgres, db, migrations.FS)
	if err != nil {
		_ = db.Close()
		return nil, nil, fmt.Errorf("init migration provider: %w", err)
	}
	return p, db, nil
}

// MigrateUp applies all pending migrations. Migrations are forward-only in
// normal operation; there is intentionally no "down" command in the CLI.
func MigrateUp(ctx context.Context, databaseURL string) ([]MigrationResult, error) {
	p, db, err := newProvider(databaseURL)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	res, err := p.Up(ctx)
	out := make([]MigrationResult, 0, len(res))
	for _, r := range res {
		out = append(out, MigrationResult{Version: r.Source.Version, Source: r.Source.Path, Duration: r.Duration.String()})
	}
	if err != nil {
		var partial *goose.PartialError
		if errors.As(err, &partial) {
			return out, fmt.Errorf("migration %d failed: %w", partial.Failed.Source.Version, partial.Err)
		}
		return out, err
	}
	return out, nil
}

// MigrationStatus lists every embedded migration and whether it is applied.
func MigrationStatus(ctx context.Context, databaseURL string) ([]*goose.MigrationStatus, error) {
	p, db, err := newProvider(databaseURL)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	return p.Status(ctx)
}
