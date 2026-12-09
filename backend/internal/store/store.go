// Package store owns database connectivity, sqlc-generated queries and
// transaction helpers.
package store

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/migrations"
)

// Open creates a pool. It does not log the connection string.
func Open(ctx context.Context, databaseURL string, appName string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		// pgx errors can echo the DSN; return a generic message instead.
		return nil, errors.New("database URL could not be parsed")
	}
	cfg.ConnConfig.RuntimeParams["application_name"] = appName
	cfg.ConnConfig.RuntimeParams["timezone"] = "UTC"
	cfg.MaxConns = 10
	cfg.MaxConnIdleTime = 5 * time.Minute
	return pgxpool.NewWithConfig(ctx, cfg)
}

// OpenWithRetry waits for the database to accept connections, with bounded
// exponential backoff, until ctx is cancelled.
func OpenWithRetry(ctx context.Context, log *slog.Logger, databaseURL, appName string) (*pgxpool.Pool, error) {
	delay := 500 * time.Millisecond
	for {
		pool, err := Open(ctx, databaseURL, appName)
		if err == nil {
			pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			err = pool.Ping(pingCtx)
			cancel()
			if err == nil {
				return pool, nil
			}
			pool.Close()
		}
		log.Warn("database not ready, retrying", slog.Duration("retry_in", delay))
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delay):
		}
		delay = min(delay*2, 10*time.Second)
	}
}

// ExpectedSchemaVersion is the highest migration version embedded in this
// binary. Readiness requires the database to be at least this version.
func ExpectedSchemaVersion() (int64, error) {
	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		return 0, err
	}
	var maxV int64
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".sql") {
			continue
		}
		prefix, _, ok := strings.Cut(name, "_")
		if !ok {
			return 0, fmt.Errorf("migration %q lacks version prefix", name)
		}
		v, err := strconv.ParseInt(prefix, 10, 64)
		if err != nil {
			return 0, fmt.Errorf("migration %q has invalid version", name)
		}
		maxV = max(maxV, v)
	}
	return maxV, nil
}

// CurrentSchemaVersion reads the applied Goose version.
func CurrentSchemaVersion(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (int64, error) {
	var v int64
	err := db.QueryRow(ctx,
		`SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&v)
	if err != nil {
		return 0, err
	}
	return v, nil
}
