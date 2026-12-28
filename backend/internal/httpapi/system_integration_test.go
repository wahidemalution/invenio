//go:build integration

package httpapi

import (
	"strings"
	"testing"
)

func TestSystemStatusPermissionsAndContent(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	e.exec(`TRUNCATE backup_runs, storage_status, notify_channels, notify_outbox`)
	viewer := e.mkUser(admin, "view.sys", "viewer", nil)
	noc := e.mkUser(admin, "noc.sys", "noc_operator", nil)
	expect(t, viewer.do("GET", "/system/status", nil), 403, "forbidden")

	r := noc.do("GET", "/system/status", nil)
	expect(t, r, 200, "")
	if r.body["last_good_backup_at"] != nil || len(r.body["backups"].([]any)) != 0 || r.body["database_bytes"].(float64) <= 0 {
		t.Fatalf("empty platform: %s", r.raw)
	}
	e.exec(`INSERT INTO backup_runs (started_at, finished_at, status, file_name, size_bytes, sha256, schema_version) VALUES
		(now() - interval '2 hours', now() - interval '2 hours', 'ok', 'dcim-1.dump.age', 1234, repeat('a', 64), 16)`)
	e.exec(`INSERT INTO backup_runs (started_at, finished_at, status, error_code) VALUES (now(), now(), 'failed', 'dump_failed')`)
	e.exec(`INSERT INTO storage_status VALUES ('database', 1000, 400, now())`)
	r = noc.do("GET", "/system/status", nil)
	b := r.body["backups"].([]any)
	if r.body["last_good_backup_at"] == nil || len(b) != 2 || b[0].(map[string]any)["error_code"] != "dump_failed" || b[1].(map[string]any)["size_bytes"] != 1234.0 {
		t.Fatalf("%s", r.raw)
	}
	if s := r.body["storage"].([]any)[0].(map[string]any); s["free_bytes"] != 400.0 {
		t.Fatalf("%s", r.raw)
	}
}

func TestNotificationTestMessage(t *testing.T) {
	e := setup(t)
	admin := e.bootstrap()
	e.exec(`TRUNCATE notify_channels, notify_outbox`)
	noc := e.mkUser(admin, "noc.tst", "noc_operator", nil)
	body := map[string]any{"channel": "webhook"}
	expect(t, noc.do("POST", "/system/notifications/test", body), 403, "forbidden")
	expect(t, admin.do("POST", "/system/notifications/test", body), 409, "channel_disabled")
	e.exec(`INSERT INTO notify_channels (channel, enabled, target) VALUES ('webhook', true, 'hook.example'), ('email', false, NULL)`)
	expect(t, admin.do("POST", "/system/notifications/test", map[string]any{"channel": "email"}), 409, "channel_disabled")
	r := admin.do("POST", "/system/notifications/test", body)
	expect(t, r, 202, "")
	id := r.body["id"].(string)
	e.exec(`UPDATE notify_outbox SET status = 'failed', last_error = 'http_403', finished_at = now()`)
	r = admin.do("GET", "/system/notifications/test/"+id, nil)
	if expect(t, r, 200, ""); r.body["status"] != "failed" || r.body["last_error"] != "http_403" {
		t.Fatalf("%s", r.raw)
	}
	expect(t, noc.do("GET", "/system/notifications/test/"+id, nil), 403, "forbidden")
	expect(t, admin.do("GET", "/system/notifications/test/999999", nil), 404, "not_found")
	if n := e.sqlCount(`SELECT count(*) FROM audit_events WHERE action = 'system.notification_test'`); n != 1 {
		t.Fatalf("audits: %d", n)
	}
	if strings.Contains(r.raw, "hook.example") {
		t.Fatal("unexpected target")
	}
}
