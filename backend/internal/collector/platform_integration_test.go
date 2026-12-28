//go:build integration

package collector

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"invenio/backend/internal/notify"
	"invenio/backend/internal/store"
)

func (h *harness) activeRule(rule string) *alertRow {
	h.t.Helper()
	for _, a := range h.alerts(rule) {
		if a.Status != "resolved" {
			return &a
		}
	}
	return nil
}

// platform resets the status tables and returns an evaluator.
func (h *harness) platform() *AlertEvaluator {
	e := h.evaluator()
	h.sql(`TRUNCATE backup_runs, storage_status, notify_channels, notify_outbox, vault_status`)
	h.sql(`UPDATE schema_identity SET created_at = now()`)
	h.collectorAlive()
	must(h.t, store.New(e.pool).EnsurePartitions(h.ctx, 3))
	return e
}

func TestBackupOverdueAlert(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	h.eval(e)
	if a := h.activeRule("backup_overdue"); a != nil {
		t.Fatalf("a new installation has no overdue backup: %+v", a)
	}
	h.sql(`UPDATE schema_identity SET created_at = now() - interval '3 days'`)
	h.eval(e)
	if a := h.activeRule("backup_overdue"); a == nil || a.Severity != "critical" {
		t.Fatalf("no backup for three days: %+v", a)
	}
	ok := `INSERT INTO backup_runs (started_at, finished_at, status, file_name, size_bytes, sha256) VALUES (now(), now(), 'ok', 'x.age', 10, repeat('a', 64))`
	h.sql(ok)
	h.eval(e)
	h.eval(e)
	if a := h.activeRule("backup_overdue"); a != nil {
		t.Fatalf("a fresh backup resolves it: %+v", a)
	}
	h.sql(`INSERT INTO backup_runs (started_at, finished_at, status, error_code) VALUES (now() + interval '1 second', now(), 'failed', 'dump_failed')`)
	h.eval(e)
	if a := h.activeRule("backup_overdue"); a == nil || a.Severity != "warning" || a.Evidence["error_code"] != "dump_failed" {
		t.Fatalf("a failed run with a fresh backup is a warning: %+v", a)
	}
}

func TestPartitionAndRetentionAlerts(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	day := func(d int) string { return time.Now().UTC().AddDate(0, 0, d).Format("20060102") }
	h.sql(`DROP TABLE metric_samples_` + day(1))
	h.eval(e)
	if a := h.activeRule("partition_missing"); a == nil || a.Severity != "warning" {
		t.Fatalf("tomorrow is missing: %+v", a)
	}
	must(t, store.New(e.pool).EnsurePartitions(h.ctx, 3))
	h.eval(e)
	h.eval(e)
	if a := h.activeRule("partition_missing"); a != nil {
		t.Fatalf("repaired: %+v", a)
	}
	// T58: raw data that cannot be dropped stays and raises an alert.
	h.sql(`SELECT monitoring_ensure_partitions_for((now() AT TIME ZONE 'UTC')::date - 18)`)
	defer h.sql(`DROP TABLE IF EXISTS metric_samples_` + day(-18))
	h.eval(e)
	if a := h.activeRule("retention_stalled"); a == nil {
		t.Fatal("an 18 day old partition with 14 days of retention must raise an alert")
	}
	h.sql(`DROP TABLE metric_samples_` + day(-18))
	h.eval(e)
	h.eval(e)
	if a := h.activeRule("retention_stalled"); a != nil {
		t.Fatalf("recovered: %+v", a)
	}
}

func TestStorageAlertNeedsFreshMeasurement(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	set := func(free int, at string) {
		h.sql(`INSERT INTO storage_status VALUES ('database', 100, $1, now() - $2::interval) ON CONFLICT (volume) DO UPDATE SET free_bytes = excluded.free_bytes, checked_at = excluded.checked_at`, free, at)
		h.eval(e)
	}
	set(5, "1 hour")
	if a := h.activeRule("storage_low"); a != nil {
		t.Fatalf("an old measurement proves nothing: %+v", a)
	}
	set(12, "0")
	if a := h.activeRule("storage_low"); a == nil || a.Severity != "warning" || a.Scope != "database" {
		t.Fatalf("12%% free: %+v", a)
	}
	set(5, "0")
	if a := h.activeRule("storage_low"); a == nil || a.Severity != "critical" {
		t.Fatalf("5%% free: %+v", a)
	}
	set(16, "0")
	set(16, "0")
	if a := h.activeRule("storage_low"); a == nil {
		t.Fatal("16% is between the limits and must not resolve")
	}
	set(40, "0")
	set(40, "0")
	if a := h.activeRule("storage_low"); a != nil {
		t.Fatalf("40%% free: %+v", a)
	}
}

// ADR-0018: the worker judges what the API learned from the vault.
func TestVaultAlerts(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	set := func(checked, ok, cert, backup string, refused, diff int) {
		t.Helper()
		h.sql(`DELETE FROM vault_status`)
		h.sql(`INSERT INTO vault_status (singleton, checked_at, last_ok_at, cert_expires_at, last_backup_at, refused_last_hour, differences, installed_at)
			VALUES (true, now() - $1::interval, now() - $2::interval, now() + $3::interval, now() - $4::interval, $5, $6, now() - interval '9 days')`,
			checked, ok, cert, backup, refused, diff)
		h.eval(e)
		h.eval(e)
	}
	want := func(name string, sev map[string]string) {
		t.Helper()
		for _, rule := range []string{"vault_unavailable", "vault_mismatch", "vault_refused", "vault_certificate", "backup_overdue"} {
			got := ""
			if a := h.activeRule(rule); a != nil {
				got = a.Severity
			}
			if got != sev[rule] {
				t.Errorf("%s: %s is %q, want %q", name, rule, got, sev[rule])
			}
		}
	}
	h.eval(e)
	want("no vault status yet", nil)
	set("0", "0", "300 days", "1 hour", 0, 0)
	want("healthy", nil)
	set("0", "0", "20 days", "3 days", 2, 1)
	want("everything", map[string]string{"vault_mismatch": "critical", "vault_refused": "warning", "vault_certificate": "warning", "backup_overdue": "critical"})
	// The vault stops: the other conditions are not known any more and stay.
	set("0", "10 minutes", "300 days", "1 hour", 0, 0)
	want("down", map[string]string{"vault_unavailable": "critical", "vault_mismatch": "critical", "vault_refused": "warning", "vault_certificate": "warning", "backup_overdue": "critical"})
	set("0", "0", "300 days", "1 hour", 0, 0)
	want("back", nil)
	// The API itself is down: no conclusion about the vault.
	set("1 hour", "2 hours", "300 days", "1 hour", 0, 0)
	want("nobody checked", nil)
}

type fakeChannel struct {
	sent []string
	err  error
}

func (f *fakeChannel) Name() string   { return "webhook" }
func (f *fakeChannel) Target() string { return "hook.example" }
func (f *fakeChannel) Send(_ context.Context, m notify.Message) error {
	if f.err != nil {
		return f.err
	}
	f.sent = append(f.sent, m.Text)
	return nil
}

func TestNotificationOutbox(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	ch := &fakeChannel{}
	run := func(chs ...notify.Channel) {
		t.Helper()
		must(t, notify.New(e.pool, slog.New(slog.NewJSONHandler(h.logs, nil)), notify.Options{Channels: chs, PublicURL: "https://dcim.example"}).RunOnce(h.ctx))
	}
	count := func(where string) (n int) {
		t.Helper()
		must(t, h.admin.QueryRow(h.ctx, `SELECT count(*) FROM notify_outbox WHERE `+where).Scan(&n))
		return n
	}

	// Off: alerts open, nothing is queued.
	run()
	h.sql(`UPDATE schema_identity SET created_at = now() - interval '3 days'`)
	h.eval(e)
	if h.activeRule("backup_overdue") == nil || count("true") != 0 {
		t.Fatalf("queued while off: %d", count("true"))
	}
	// Switched on: the alert that is still open is sent, once.
	run(ch)
	h.eval(e)
	h.eval(e)
	run(ch)
	run(ch)
	if len(ch.sent) != 1 || !strings.Contains(ch.sent[0], "CRITICAL: Backup overdue") || !strings.Contains(ch.sent[0], "https://dcim.example/monitoring/alerts") {
		t.Fatalf("sent %q", ch.sent)
	}
	// Recovery is sent once too.
	h.sql(`INSERT INTO backup_runs (started_at, finished_at, status, file_name, size_bytes, sha256) VALUES (now(), now(), 'ok', 'x.age', 10, repeat('a', 64))`)
	for range 3 {
		h.eval(e)
		run(ch)
	}
	if len(ch.sent) != 2 || !strings.Contains(ch.sent[1], "RESOLVED: Backup overdue") {
		t.Fatalf("sent %q", ch.sent)
	}

	// A failing channel keeps the row, waits before the next try, raises an
	// alert inside the application and does not report itself to itself.
	ch.err = errors.New("dial https://hook.example/FAKE_TOKEN")
	h.sql(`INSERT INTO storage_status VALUES ('database', 100, 5, now())`)
	h.eval(e)
	run(ch)
	run(ch)
	if count(`status = 'pending' AND attempts = 1 AND last_error = 'unreachable' AND next_attempt_at > now()`) != 1 {
		t.Fatal("a failed send must wait and count one attempt")
	}
	h.eval(e)
	if a := h.activeRule("notify_failed"); a == nil || a.Evidence["error_code"] != "unreachable" {
		t.Fatalf("failing channel alert: %+v", a)
	}
	if count(`status = 'pending'`) != 1 {
		t.Fatal("notify_failed must not be queued")
	}
	if strings.Contains(h.logs.String(), "FAKE_TOKEN") {
		t.Fatal("the log contains the webhook token")
	}
	ch.err = nil
	h.sql(`UPDATE notify_outbox SET next_attempt_at = now() WHERE status = 'pending'`)
	run(ch)
	if len(ch.sent) != 3 || !strings.Contains(ch.sent[2], "Critically low disk space: database") {
		t.Fatalf("sent %q", ch.sent)
	}
	// Switched off again: its alert ends, nothing waits.
	ch.err = errors.New("x")
	h.sql(`INSERT INTO notify_outbox (channel, kind) VALUES ('webhook', 'test')`)
	run(ch)
	if count(`kind = 'test' AND status = 'failed'`) != 1 {
		t.Fatal("a failed test is final")
	}
	h.eval(e)
	run()
	h.eval(e)
	if a := h.activeRule("notify_failed"); a != nil || count(`status = 'pending'`) != 0 {
		t.Fatalf("after switching off: %+v", a)
	}
}

// Alerts under maintenance are not sent while the window lasts.
func TestNotificationsWaitForMaintenance(t *testing.T) {
	h := newHarness(t)
	e := h.platform()
	ch := &fakeChannel{}
	n := notify.New(e.pool, slog.New(slog.NewJSONHandler(h.logs, nil)), notify.Options{Channels: []notify.Channel{ch}})
	must(t, n.RunOnce(h.ctx))
	var win string
	must(t, h.admin.QueryRow(h.ctx, `INSERT INTO maintenance_windows (site_id, starts_at, ends_at, reason, created_by)
		SELECT s.id, now() - interval '1 hour', now() + interval '1 hour', 'uji', u.id FROM sites s, users u LIMIT 1 RETURNING id`).Scan(&win))
	// Stored before ADR-0015, so its title is still Indonesian; it is sent in English.
	h.sql(`INSERT INTO alerts (rule, site_id, severity, title) SELECT 'component_critical', site_id, 'critical', 'Komponen kritis: uji' FROM maintenance_windows WHERE id = $1`, win)
	h.eval(e)
	must(t, n.RunOnce(h.ctx))
	if len(ch.sent) != 0 {
		t.Fatalf("sent during maintenance: %q", ch.sent)
	}
	h.sql(`UPDATE maintenance_windows SET ended_early_at = now() WHERE id = $1`, win)
	h.eval(e)
	must(t, n.RunOnce(h.ctx))
	if len(ch.sent) != 1 || !strings.Contains(ch.sent[0], "CRITICAL: Critical component: uji") {
		t.Fatalf("after maintenance: %q", ch.sent)
	}
}
