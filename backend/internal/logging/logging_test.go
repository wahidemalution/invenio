package logging

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestSensitiveAttributesRedacted(t *testing.T) {
	var buf bytes.Buffer
	log := New(&buf, "debug", "test")
	log.Info("enrol",
		slog.String("password", "FAKE_PASSWORD_1"),
		slog.String("X-Auth-Token", "FAKE_TOKEN"),
		slog.String("database_url", "postgres://u:FAKE@h/db"),
		slog.Group("bmc", slog.String("session_token", "FAKE_SESSION")),
		slog.String("endpoint_id", "demo-endpoint"),
	)
	out := buf.String()
	for _, leaked := range []string{"FAKE_PASSWORD_1", "FAKE_TOKEN", "FAKE@h", "FAKE_SESSION"} {
		if strings.Contains(out, leaked) {
			t.Errorf("log leaked %q: %s", leaked, out)
		}
	}
	if !strings.Contains(out, "demo-endpoint") {
		t.Errorf("non-sensitive attribute missing: %s", out)
	}
	if !strings.Contains(out, `"process":"test"`) {
		t.Errorf("process attribute missing: %s", out)
	}
}

func TestLevelFilter(t *testing.T) {
	var buf bytes.Buffer
	log := New(&buf, "warn", "test")
	log.Info("hidden")
	if buf.Len() != 0 {
		t.Errorf("info logged at warn level: %s", buf.String())
	}
}
