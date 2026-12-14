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
	if _, err := pool.Exec(ctx, `INSERT INTO goose_db_version (version_id, is_applied) VALUES (9999, true)`); err == nil {
		t.Fatal("api role must not write the migration log")
	}
	if _, err := pool.Exec(ctx, `CREATE TABLE should_fail (id int)`); err == nil {
		t.Fatal("api role must not create tables")
	}
}

// Migrating from the previous schema must keep existing rows (the plan asks
// for clean and prior-schema runs). The M2 migrations are rolled back to the
// M1 schema, M1-era rows are written, then everything is applied again.
func TestMigrateFromPriorSchemaKeepsData(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	url := testDatabaseURL(t)
	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatal(err)
	}
	p, db, err := newProvider(url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := p.DownTo(ctx, 2); err != nil {
		t.Fatalf("down to the M1 schema: %v", err)
	}
	pool, err := Open(ctx, url, "dcim-test-prior")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for _, tbl := range []string{"racks", "devices", "interfaces", "cables"} {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_tables WHERE tablename = $1`, tbl).Scan(&n); err != nil || n != 0 {
			t.Fatalf("table %s should not exist at schema version 2 (n=%d err=%v)", tbl, n, err)
		}
	}
	if _, err := pool.Exec(ctx, `TRUNCATE sites, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO sites (code, name) VALUES ('PRIOR-1', 'Existing site')`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users (username, display_name, password_hash) VALUES ('prior.user', 'Prior', 'x')`); err != nil {
		t.Fatal(err)
	}

	applied, err := MigrateUp(ctx, url)
	if err != nil {
		t.Fatalf("migrate up from the prior schema: %v", err)
	}
	latest, err := ExpectedSchemaVersion()
	if err != nil {
		t.Fatal(err)
	}
	if want := int(latest) - 2; len(applied) != want {
		t.Fatalf("expected migrations 3 to %d to apply, got %d", latest, len(applied))
	}
	var defaults int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM vrfs WHERE is_default`).Scan(&defaults); err != nil || defaults != 1 {
		t.Fatalf("the default VRF must exist exactly once after upgrade (n=%d err=%v)", defaults, err)
	}
	var half bool
	if err := pool.QueryRow(ctx, `SELECT allow_half_depth FROM sites WHERE code = 'PRIOR-1'`).Scan(&half); err != nil || half {
		t.Fatalf("existing site must survive with the conservative default (half=%v err=%v)", half, err)
	}
	var users int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE username = 'prior.user'`).Scan(&users); err != nil || users != 1 {
		t.Fatalf("existing user lost (n=%d err=%v)", users, err)
	}
	// The new tables accept data tied to the old rows.
	if _, err := pool.Exec(ctx, `INSERT INTO rooms (site_id, code, name) SELECT id, 'R1', 'Room' FROM sites WHERE code = 'PRIOR-1'`); err != nil {
		t.Fatalf("M2 tables unusable after upgrade: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE sites, users CASCADE`); err != nil {
		t.Fatal(err)
	}
}
