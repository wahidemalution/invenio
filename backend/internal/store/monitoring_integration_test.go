//go:build integration

package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"invenio/backend/internal/store"
)

// TestMonitoringSchema checks the M5 tables' constraints, the grants per
// runtime role and the partition functions (ADR-0008).
func TestMonitoringSchema(t *testing.T) {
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
	col, err := store.Open(ctx, url(t, "TEST_COLLECTOR_DATABASE_URL_FILE"), "t-col")
	if err != nil {
		t.Fatal(err)
	}
	defer col.Close()

	f := seedBMC(t, ctx, mig, api)
	var ep uuid.UUID
	if err := mig.QueryRow(ctx, `INSERT INTO bmc_endpoints (device_id, site_id, host, tls_mode, tls_pin_sha256, credential_id, status)
		VALUES ($1, $2, '192.0.2.90', 'pin', decode(repeat('ab', 32), 'hex'), $3, 'ready') RETURNING id`, f.device, f.site, f.cred).Scan(&ep); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	if _, err := mig.Exec(ctx, `SELECT monitoring_ensure_partitions(3)`); err != nil {
		t.Fatal(err)
	}

	type step struct {
		name, sql string
		args      []any
		on        string // "mig", "api", "col"
		code      string // expected SQLSTATE; "" = success
	}
	pools := map[string]execer{"mig": mig, "api": api, "col": col}
	steps := []step{
		{"api creates a schedule", `INSERT INTO poll_schedules (endpoint_id, grp, site_id, next_due_at) VALUES ($1, 'state', $2, now())`, []any{ep, f.site}, "api", ""},
		{"duplicate schedule", `INSERT INTO poll_schedules (endpoint_id, grp, site_id, next_due_at) VALUES ($1, 'state', $2, now())`, []any{ep, f.site}, "api", "23505"},
		{"unknown group", `INSERT INTO poll_schedules (endpoint_id, grp, site_id, next_due_at) VALUES ($1, 'firmware', $2, now())`, []any{ep, f.site}, "api", "23514"},
		{"collector writes a component", `INSERT INTO hardware_components (endpoint_id, device_id, site_id, category, slot_key, resource_uri, health, presence)
			VALUES ($1, $2, $3, 'memory', 'DIMM_A1', '/redfish/v1/Systems/1/Memory/DIMM_A1', 'ok', 'present')`, []any{ep, f.device, f.site}, "col", ""},
		{"second active component in a slot", `INSERT INTO hardware_components (endpoint_id, device_id, site_id, category, slot_key, resource_uri, health, presence)
			VALUES ($1, $2, $3, 'memory', 'DIMM_A1', '/x', 'ok', 'present')`, []any{ep, f.device, f.site}, "col", "23505"},
		{"collector appends a change", `INSERT INTO component_changes (component_id, endpoint_id, site_id, kind, observed_at)
			SELECT id, endpoint_id, site_id, 'appeared', now() FROM hardware_components WHERE endpoint_id = $1`, []any{ep}, "col", ""},
		{"collector cannot rewrite a change", `UPDATE component_changes SET kind = 'retired' WHERE endpoint_id = $1`, []any{ep}, "col", "42501"},
		{"collector writes a sample", `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'power_consumed_w', 0, 'W', 'ok', '/redfish/v1/Chassis/1', $3, 1)`, []any{ep, f.site, now}, "col", ""},
		{"unknown metric key", `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'humidity', 1, '%', 'ok', '/x', $3, 1)`, []any{ep, f.site, now}, "col", "23514"},
		{"api cannot write samples", `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, value, unit, quality, source_path, sample_at, generation)
			VALUES ($1, $2, 'fan_rpm', 1, 'RPM', 'ok', '/x', $3, 1)`, []any{ep, f.site, now}, "api", "42501"},
		{"event dedup", `INSERT INTO hardware_events (endpoint_id, device_id, site_id, log_uri, entry_id, fingerprint, severity, message, received_at)
			VALUES ($1, $2, $3, '/l', '1', '\x01', 'critical', 'm', now()), ($1, $2, $3, '/l', '1', '\x01', 'critical', 'm', now())`, []any{ep, f.device, f.site}, "col", "23505"},
		{"snapshot too large", `INSERT INTO bmc_snapshots (endpoint_id, grp, generation, last_attempt_at, completeness, data)
			VALUES ($1, 'state', 1, now(), 'complete', jsonb_build_object('x', repeat(md5(random()::text), 4000)))`, []any{ep}, "col", "23514"},
	}
	for _, s := range steps {
		_, err := pools[s.on].Exec(ctx, s.sql, s.args...)
		if got := pgCode(err); got != s.code {
			t.Errorf("%s: SQLSTATE %q, want %q (%v)", s.name, got, s.code, err)
		}
	}

	privs := []struct {
		role, object, priv string
		want               bool
	}{
		{"dcim_worker", "monitoring_ensure_partitions(integer)", "EXECUTE", true},
		{"dcim_api", "monitoring_ensure_partitions(integer)", "EXECUTE", false},
		{"dcim_collector", "monitoring_drop_partitions(date)", "EXECUTE", false},
	}
	for _, p := range privs {
		var ok bool
		if err := mig.QueryRow(ctx, `SELECT has_function_privilege($1, $2, $3)`, p.role, p.object, p.priv).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		if ok != p.want {
			t.Errorf("%s %s %s = %v, want %v", p.role, p.priv, p.object, ok, p.want)
		}
	}

	// Partitions: today..today+3 exist; ensuring again is a no-op.
	var n int
	if _, err := mig.Exec(ctx, `SELECT monitoring_ensure_partitions(3)`); err != nil {
		t.Fatal(err)
	}
	if err := mig.QueryRow(ctx, `SELECT count(*) FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
		WHERE i.inhparent = 'metric_samples'::regclass AND c.relname >= 'metric_samples_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 4 {
		t.Errorf("partitions from today: %d, want 4", n)
	}
	// A day with samples but no 5m rollup is kept.
	old := now.AddDate(0, 0, -20)
	if _, err := mig.Exec(ctx, `SELECT monitoring_ensure_partitions_for($1::date)`, old); err != nil {
		t.Fatal(err)
	}
	if _, err := col.Exec(ctx, `INSERT INTO metric_samples (endpoint_id, site_id, metric_key, value, unit, quality, source_path, sample_at, generation)
		VALUES ($1, $2, 'fan_rpm', 4000, 'RPM', 'ok', '/x', $3, 1)`, ep, f.site, old); err != nil {
		t.Fatal(err)
	}
	var dropped int
	if err := mig.QueryRow(ctx, `SELECT monitoring_drop_partitions((now() - interval '14 days')::date)`).Scan(&dropped); err != nil {
		t.Fatal(err)
	}
	var kept bool
	if err := mig.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM metric_samples WHERE endpoint_id = $1 AND sample_at = $2)`, ep, old).Scan(&kept); err != nil {
		t.Fatal(err)
	}
	if !kept {
		t.Error("a day without rollups was dropped")
	}
	// With its rollup present, the day goes.
	if _, err := mig.Exec(ctx, `INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds)
		VALUES ($1, $2, 'fan_rpm', '', '5m', date_trunc('hour', $3::timestamptz), 1, 4000, 4000, 4000, 0)`, ep, f.site, old); err != nil {
		t.Fatal(err)
	}
	if err := mig.QueryRow(ctx, `SELECT monitoring_drop_partitions((now() - interval '14 days')::date)`).Scan(&dropped); err != nil {
		t.Fatal(err)
	}
	if dropped < 1 {
		t.Errorf("dropped %d partitions, want at least 1", dropped)
	}
	// Permission for Sync now.
	var roles int
	if err := mig.QueryRow(ctx, `SELECT count(*) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
		WHERE rp.permission_key = 'monitoring.sync' AND r.key IN ('noc_operator', 'inventory_admin', 'security_admin')`).Scan(&roles); err != nil {
		t.Fatal(err)
	}
	if roles != 3 {
		t.Errorf("monitoring.sync roles: %d", roles)
	}
}

type execer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}
