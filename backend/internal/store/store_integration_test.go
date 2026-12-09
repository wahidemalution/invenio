//go:build integration

package store

import (
	"context"
	"os"
	"testing"
	"time"
)

// Runs against a disposable PostgreSQL started by compose.test.yaml.
// TEST_DATABASE_URL_FILE points at the migrator URL secret.
func testDatabaseURL(t *testing.T) string {
	t.Helper()
	path := os.Getenv("TEST_DATABASE_URL_FILE")
	if path == "" {
		t.Skip("TEST_DATABASE_URL_FILE not set")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read database url file: %v", err)
	}
	return string(b)
}

func TestMigrateFromCleanAndIdempotent(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	url := testDatabaseURL(t)

	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatalf("first migrate up: %v", err)
	}
	again, err := MigrateUp(ctx, url)
	if err != nil {
		t.Fatalf("second migrate up: %v", err)
	}
	if len(again) != 0 {
		t.Fatalf("second run applied %d migrations, want 0", len(again))
	}

	pool, err := Open(ctx, url, "dcim-test")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	want, err := ExpectedSchemaVersion()
	if err != nil {
		t.Fatal(err)
	}
	got, err := CurrentSchemaVersion(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("schema version %d, want %d", got, want)
	}

	id, err := New(pool).GetSchemaIdentity(ctx)
	if err != nil {
		t.Fatalf("sqlc query: %v", err)
	}
	if id.AppName != "invenio-dcim" {
		t.Errorf("app_name = %q", id.AppName)
	}

	var ext int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_extension WHERE extname = 'btree_gist'`).Scan(&ext); err != nil || ext != 1 {
		t.Fatalf("btree_gist missing (count=%d err=%v)", ext, err)
	}

	var tz string
	if err := pool.QueryRow(ctx, `SHOW timezone`).Scan(&tz); err != nil || tz != "UTC" {
		t.Errorf("session timezone = %q (err %v), want UTC", tz, err)
	}
}

func TestRuntimeRoleCannotModifySchemaIdentity(t *testing.T) {
	path := os.Getenv("TEST_API_DATABASE_URL_FILE")
	if path == "" {
		t.Skip("TEST_API_DATABASE_URL_FILE not set")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool, err := Open(ctx, string(b), "dcim-test-api")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	if _, err := New(pool).GetSchemaIdentity(ctx); err != nil {
		t.Fatalf("api role should read schema_identity: %v", err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM schema_identity`); err == nil {
		t.Fatal("api role must not delete schema_identity")
	}
	if _, err := pool.Exec(ctx, `CREATE TABLE should_fail (id int)`); err == nil {
		t.Fatal("api role must not create tables")
	}
}
