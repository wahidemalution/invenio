//go:build integration

package store_test

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/store"
)

type bmcFixture struct {
	site, device, device2, cred, cred2 uuid.UUID
}

// seedBMC creates a site, two devices and two monitor credentials with the
// migrator role, so the constraint checks below run as the API role.
func seedBMC(t *testing.T, ctx context.Context, mig, api *pgxpool.Pool) bmcFixture {
	t.Helper()
	var f bmcFixture
	code := "BMC" + uuid.NewString()[:6]
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(mig.QueryRow(ctx, `INSERT INTO sites (code, name) VALUES (upper($1), 'BMC test') RETURNING id`, code).Scan(&f.site))
	var mfr, typ uuid.UUID
	must(mig.QueryRow(ctx, `INSERT INTO manufacturers (name) VALUES ($1) RETURNING id`, "M-"+code).Scan(&mfr))
	must(mig.QueryRow(ctx, `INSERT INTO device_types (manufacturer_id, model, category, height_u) VALUES ($1, 'S1', 'server', 1) RETURNING id`, mfr).Scan(&typ))
	for _, d := range []*uuid.UUID{&f.device, &f.device2} {
		must(mig.QueryRow(ctx, `INSERT INTO devices (name, type_id, manufacturer_id, site_id) VALUES ($1, $2, $3, $4) RETURNING id`,
			"srv-"+uuid.NewString()[:8], typ, mfr, f.site).Scan(d))
	}
	for i, c := range []*uuid.UUID{&f.cred, &f.cred2} {
		*c = uuid.New()
		_, err := api.Exec(ctx, `INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id, label, status, host, port, tls_mode, tls_pin_sha256)
			VALUES ($1, 'bmc_monitor', 'dcim-monitor', 1, $2, $3, 'available', ('192.0.2.' || $4::int)::inet, 443, 'pin', decode(repeat('ab', 32), 'hex'))`, *c, f.site, "c-"+c.String(), i+1)
		must(err)
	}
	return f
}

func pgCode(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

func TestBMCSchemaConstraints(t *testing.T) {
	ctx := context.Background()
	migURL := url(t, "TEST_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	mig, err := store.Open(ctx, migURL, "t-mig")
	if err != nil {
		t.Fatal(err)
	}
	defer mig.Close()
	api, err := store.Open(ctx, url(t, "TEST_API_DATABASE_URL_FILE"), "t-api")
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	col, err := store.Open(ctx, url(t, "TEST_COLLECTOR_DATABASE_URL_FILE"), "t-collector")
	if err != nil {
		t.Fatal(err)
	}
	defer col.Close()

	f := seedBMC(t, ctx, mig, api)
	host := "192.0.2." + []string{"11", "12", "13", "14", "15", "16", "17", "18"}[int(f.site[0])%8]
	pin := make([]byte, 32)

	var ep uuid.UUID
	if err := api.QueryRow(ctx, `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id)
		VALUES ($1, $2, $3, 443, 'pin', $4, $5) RETURNING id`, f.device, f.site, host, pin, f.cred).Scan(&ep); err != nil {
		t.Fatalf("valid endpoint refused: %v", err)
	}

	cases := []struct {
		name, sql, code string
		args            []any
	}{
		{"second endpoint for device", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '198.51.100.1', 443, 'pin', $3, $4)`, "23505", []any{f.device, f.site, pin, f.cred2}},
		{"same host and port", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, $3, 443, 'pin', $4, $5)`, "23505", []any{f.device2, f.site, host, pin, f.cred2}},
		{"monitoring while pending", `UPDATE bmc_endpoints SET monitoring_enabled = true WHERE id = $1`, "23514", []any{ep}},
		{"pin mode without pin", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, credential_id) VALUES ($1, $2, '198.51.100.2', 443, 'pin', $3)`, "23514", []any{f.device2, f.site, f.cred2}},
		{"ca mode without bundle", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, credential_id) VALUES ($1, $2, '198.51.100.2', 443, 'ca', $3)`, "23514", []any{f.device2, f.site, f.cred2}},
		{"short pin", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '198.51.100.2', 443, 'pin', '\x00', $3)`, "23514", []any{f.device2, f.site, f.cred2}},
		{"network as host", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '192.0.2.0/24', 443, 'pin', $3, $4)`, "23514", []any{f.device2, f.site, pin, f.cred2}},
		{"port out of range", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '198.51.100.3', 70000, 'pin', $3, $4)`, "23514", []any{f.device2, f.site, pin, f.cred2}},
		{"device of other site", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, gen_random_uuid(), '198.51.100.4', 443, 'pin', $2, $3)`, "23503", []any{f.device2, pin, f.cred2}},
		{"credential shared by two endpoints", `INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_pin_sha256, credential_id) VALUES ($1, $2, '198.51.100.5', 443, 'pin', $3, $4)`, "23505", []any{f.device2, f.site, pin, f.cred}},
		{"cidr port out of range", `INSERT INTO management_cidrs (site_id, cidr, port) VALUES ($1, '192.0.2.0/24', 0)`, "23514", []any{f.site}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := api.Exec(ctx, c.sql, c.args...)
			if got := pgCode(err); got != c.code {
				t.Fatalf("want SQLSTATE %s, got %q (%v)", c.code, got, err)
			}
		})
	}

	t.Run("one active job per endpoint", func(t *testing.T) {
		if _, err := api.Exec(ctx, `INSERT INTO bmc_jobs (endpoint_id, site_id, kind, endpoint_row_version, credential_version) VALUES ($1, $2, 'test', 1, 1)`, ep, f.site); err != nil {
			t.Fatal(err)
		}
		_, err := api.Exec(ctx, `INSERT INTO bmc_jobs (endpoint_id, site_id, kind, endpoint_row_version, credential_version) VALUES ($1, $2, 'test', 1, 1)`, ep, f.site)
		if pgCode(err) != "23505" {
			t.Fatalf("second queued job: %v", err)
		}
	})

	// ADR-0018: BMC passwords do not pass through this database any more.
	t.Run("no role can write or read bmc envelopes", func(t *testing.T) {
		if _, err := api.Exec(ctx, `INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext)
			VALUES (gen_random_uuid(), 1, 'bmc_monitor', 'x', 'x', 'x', 'x', 'x')`); pgCode(err) != "42501" {
			t.Fatalf("the API may store a BMC envelope: %v", err)
		}
		var n int
		if err := col.QueryRow(ctx, `SELECT count(*) FROM secret_envelopes`).Scan(&n); pgCode(err) != "42501" {
			t.Fatalf("the collector may read envelopes: %d %v", n, err)
		}
	})

	t.Run("credential states", func(t *testing.T) {
		for name, c := range map[string]struct {
			sql, code string
			args      []any
		}{
			"in use without a device":  {`UPDATE bmc_credentials SET status = 'in_use' WHERE secret_id = $1`, "23514", []any{f.cred2}},
			"available with a device":  {`UPDATE bmc_credentials SET device_id = $2 WHERE secret_id = $1`, "23514", []any{f.cred2, f.device2}},
			"label differs in case":    {`UPDATE bmc_credentials SET label = upper((SELECT label FROM bmc_credentials WHERE secret_id = $2)) WHERE secret_id = $1`, "23505", []any{f.cred2, f.cred}},
			"available without target": {`UPDATE bmc_credentials SET host = NULL WHERE secret_id = $1`, "23514", []any{f.cred2}},
		} {
			if _, err := api.Exec(ctx, c.sql, c.args...); pgCode(err) != c.code {
				t.Errorf("%s: want %s, got %v", name, c.code, err)
			}
		}
	})

	t.Run("collector cannot change endpoint trust", func(t *testing.T) {
		if _, err := col.Exec(ctx, `UPDATE bmc_endpoints SET tls_pin_sha256 = $2 WHERE id = $1`, ep, make([]byte, 32)); pgCode(err) != "42501" {
			t.Fatalf("collector changed trust: %v", err)
		}
		if _, err := col.Exec(ctx, `UPDATE bmc_endpoints SET status = 'failed', connectivity = 'unreachable' WHERE id = $1`, ep); err != nil {
			t.Fatalf("collector cannot write status: %v", err)
		}
	})
}
