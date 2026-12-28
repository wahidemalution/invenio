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

// ADR-0017: migration 22 maps the old hand-picked lifecycle onto the status
// that installation and hostname imply, and records each change.
func TestMigrateDeviceStatusKeepsMeaning(t *testing.T) {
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
	if _, err := p.DownTo(ctx, 21); err != nil {
		t.Fatalf("down to schema 21: %v", err)
	}
	pool, err := Open(ctx, url, "dcim-test-status")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	exec(`TRUNCATE sites, users, manufacturers CASCADE`)
	exec(`INSERT INTO sites (code, name) VALUES ('OLD', 'Old site')`)
	exec(`INSERT INTO rooms (site_id, code, name) SELECT id, 'R1', 'Room' FROM sites`)
	exec(`INSERT INTO racks (site_id, room_id, code, name, height_u) SELECT site_id, id, 'A01', 'Rack', 42 FROM rooms`)
	exec(`INSERT INTO manufacturers (name) VALUES ('Synth')`)
	exec(`INSERT INTO device_types (manufacturer_id, model, category, height_u) SELECT id, 'S1', 'server', 1 FROM manufacturers`)
	devices := []struct {
		name, lifecycle string
		placed          bool
	}{
		{"active-racked", "active", true}, {"active-loose", "active", false}, {"maint", "maintenance", true},
		{"planned-racked", "planned", true}, {"planned-loose", "planned", false},
	}
	for i, d := range devices {
		exec(`INSERT INTO devices (name, type_id, manufacturer_id, site_id, lifecycle)
			SELECT $1, t.id, t.manufacturer_id, s.id, $2 FROM device_types t, sites s`, d.name, d.lifecycle)
		if d.placed {
			exec(`INSERT INTO rack_placements (device_id, rack_id, site_id, start_u, height_u, face)
				SELECT d.id, r.id, r.site_id, $2, 1, 'full' FROM devices d, racks r WHERE d.name = $1`, d.name, i+1)
		}
	}
	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatalf("migrate up: %v", err)
	}
	want := map[string]string{"active-racked": "threshold", "active-loose": "planned", "maint": "offline",
		"planned-racked": "threshold", "planned-loose": "planned"}
	rows, err := pool.Query(ctx, `SELECT d.name, d.lifecycle, d.hostname IS NULL,
		(SELECT count(*) FROM device_history h WHERE h.device_id = d.id AND h.cause = 'migration' AND h.from_value IS NOT NULL)
		FROM devices d`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name, status string
		var noHost bool
		var logged int
		if err := rows.Scan(&name, &status, &noHost, &logged); err != nil {
			t.Fatal(err)
		}
		if status != want[name] || !noHost {
			t.Errorf("%s: status %s (hostname empty %v), want %s", name, status, noHost, want[name])
		}
		if changed := name != "planned-loose"; (logged == 1) != changed {
			t.Errorf("%s: %d migration history rows", name, logged)
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE devices SET lifecycle = 'active' WHERE name = 'planned-loose'`); err == nil {
		t.Fatal("active without a hostname must be refused")
	}
	exec(`TRUNCATE sites, users, manufacturers CASCADE`)
}

// ADR-0018, decision 8: the upgrade labels existing credentials after their
// device, marks them as not imported, and keeps their old envelopes.
func TestMigrateToVaultKeepsCredentials(t *testing.T) {
	ctx := context.Background()
	url := testDatabaseURL(t)
	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatal(err)
	}
	pool, err := Open(ctx, url, "t-vault-upgrade")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	exec(`TRUNCATE sites, users, manufacturers, bmc_credentials, secret_envelopes CASCADE`)
	p, db, err := newProvider(url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := p.DownTo(ctx, 22); err != nil {
		t.Fatalf("down to schema 22: %v", err)
	}
	exec(`INSERT INTO sites (code, name) VALUES ('A', 'A'), ('B', 'B')`)
	exec(`INSERT INTO manufacturers (name) VALUES ('Synth')`)
	exec(`INSERT INTO device_types (manufacturer_id, model, category, height_u) SELECT id, 'S1', 'server', 1 FROM manufacturers`)
	// The same name at two sites, and one endpoint that was removed.
	for i, d := range []struct{ site, name, archived string }{{"A", "db-01", "NULL"}, {"B", "DB-01", "NULL"}, {"A", "old-01", "now()"}} {
		exec(`WITH d AS (INSERT INTO devices (name, type_id, manufacturer_id, site_id) SELECT $1, t.id, t.manufacturer_id, s.id FROM device_types t, sites s WHERE s.code = $2 RETURNING id, site_id),
			c AS (INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id) SELECT gen_random_uuid(), 'bmc_monitor', 'u', 4, site_id FROM d RETURNING secret_id),
			s AS (INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext) SELECT secret_id, 4, 'bmc_monitor', 'x', 'x', 'x', 'x', 'x' FROM c)
			INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id, archived_at)
			SELECT d.id, d.site_id, ('192.0.2.' || $3::int)::inet, 443, 'pin', decode(repeat('ab', 32), 'hex'), c.secret_id, `+d.archived+` FROM d, c`, d.name, d.site, 11+i)
	}
	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatalf("migrate up: %v", err)
	}
	count := func(sql string) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	for name, x := range map[string]struct {
		sql  string
		want int
	}{
		"in use":     {`SELECT count(*) FROM bmc_credentials c JOIN bmc_endpoints e ON e.credential_id = c.secret_id AND e.device_id = c.device_id AND e.host = c.host WHERE c.status = 'in_use' AND NOT c.in_vault AND c.current_version = 4`, 2},
		"plain name": {`SELECT count(*) FROM bmc_credentials WHERE lower(label) = 'db-01-idrac'`, 1},
		"with an id": {`SELECT count(*) FROM bmc_credentials WHERE lower(label) LIKE 'db-01-idrac-%'`, 1},
		"retired":    {`SELECT count(*) FROM bmc_credentials WHERE label = 'old-01-idrac' AND status = 'retired'`, 1},
		"envelopes":  {`SELECT count(*) FROM secret_envelopes`, 3},
	} {
		if n := count(x.sql); n != x.want {
			t.Errorf("%s: %d, want %d", name, n, x.want)
		}
	}
	exec(`TRUNCATE sites, users, manufacturers, bmc_credentials, secret_envelopes CASCADE`)
}
