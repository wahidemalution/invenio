package config

import (
	"errors"
	"strings"
	"testing"
)

func env(m map[string]string) Getenv { return func(k string) string { return m[k] } }

func files(m map[string]string) ReadFile {
	return func(p string) ([]byte, error) {
		if v, ok := m[p]; ok {
			return []byte(v), nil
		}
		return nil, errors.New("not found")
	}
}

func TestDefaults(t *testing.T) {
	c, err := LoadFrom(env(nil), files(nil))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if c.Env != EnvDevelopment {
		t.Errorf("env = %q", c.Env)
	}
	if c.PowerControlEnabled || c.ForceActionsEnabled {
		t.Error("power control must default to disabled")
	}
	if c.DisplayTimezone.String() != "Asia/Jakarta" {
		t.Errorf("timezone = %s", c.DisplayTimezone)
	}
	if c.CollectorWorkers != 20 || c.MetricsRawRetention != 14 {
		t.Errorf("workers=%d retention=%d", c.CollectorWorkers, c.MetricsRawRetention)
	}
}

func TestDatabaseURLReadFromFileAndTrimmed(t *testing.T) {
	c, err := LoadFrom(env(map[string]string{"DATABASE_URL_FILE": "/run/secrets/db"}),
		files(map[string]string{"/run/secrets/db": "postgres://u:p@h/db\n"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.DatabaseURL != "postgres://u:p@h/db" {
		t.Errorf("got %q", c.DatabaseURL)
	}
}

func TestPlainDatabaseURLRejected(t *testing.T) {
	_, err := LoadFrom(env(map[string]string{"DATABASE_URL": "postgres://u:p@h/db"}), files(nil))
	if err == nil || !strings.Contains(err.Error(), "DATABASE_URL_FILE") {
		t.Fatalf("expected rejection, got %v", err)
	}
}

func TestErrorDoesNotLeakSecretFilePathContents(t *testing.T) {
	_, err := LoadFrom(env(map[string]string{"DATABASE_URL_FILE": "/missing"}), files(nil))
	if err == nil {
		t.Fatal("expected error")
	}
}

func TestForceRequiresPowerControl(t *testing.T) {
	_, err := LoadFrom(env(map[string]string{"FORCE_ACTIONS_ENABLED": "true"}), files(nil))
	if err == nil {
		t.Fatal("expected error when force enabled without power control")
	}
}

func TestInvalidValues(t *testing.T) {
	cases := map[string]string{
		"APP_ENV":                      "staging",
		"LOG_LEVEL":                    "verbose",
		"DISPLAY_TIMEZONE":             "Mars/Olympus",
		"POWER_CONTROL_ENABLED":        "maybe",
		"COLLECTOR_WORKERS":            "0",
		"COLLECTOR_ONBOARDING_WORKERS": "51",
		"COLLECTOR_POLL_SITE_CAP":      "0",
		"TRUSTED_PROXY_CIDRS":          "10.0.0.0/33",
		"APP_PUBLIC_URL":               "not a url",
		"SHUTDOWN_GRACE_PERIOD":        "-1s",
	}
	for k, v := range cases {
		t.Run(k, func(t *testing.T) {
			if _, err := LoadFrom(env(map[string]string{k: v}), files(nil)); err == nil {
				t.Fatalf("%s=%q accepted", k, v)
			}
		})
	}
}

func TestProductionFailsClosed(t *testing.T) {
	_, err := LoadFrom(env(map[string]string{"APP_ENV": "production"}), files(nil))
	if err == nil {
		t.Fatal("production boot without required settings must fail")
	}
	for _, want := range []string{"APP_PUBLIC_URL", "DATABASE_URL_FILE"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error missing %s: %v", want, err)
		}
	}
}

func TestProductionRejectsHTTP(t *testing.T) {
	_, err := LoadFrom(env(map[string]string{
		"APP_ENV":           "production",
		"APP_PUBLIC_URL":    "http://dcim.example.internal",
		"DATABASE_URL_FILE": "/db",
	}), files(map[string]string{"/db": "postgres://x"}))
	if err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("got %v", err)
	}
}

func TestRequireKeyFile(t *testing.T) {
	if RequireKeyFile("K", "", files(nil)) == nil {
		t.Error("unset path accepted")
	}
	if RequireKeyFile("K", "/k", files(map[string]string{"/k": "  "})) == nil {
		t.Error("empty key accepted")
	}
	if RequireKeyFile("K", "/k", files(nil)) == nil {
		t.Error("missing key accepted")
	}
	if err := RequireKeyFile("K", "/k", files(map[string]string{"/k": "a2V5"})); err != nil {
		t.Errorf("valid key rejected: %v", err)
	}
}

func TestAllowedOriginsAndSessions(t *testing.T) {
	c, err := LoadFrom(env(map[string]string{
		"APP_PUBLIC_URL":        "https://dcim.example.internal:9443/some/path",
		"EXTRA_ALLOWED_ORIGINS": "http://127.0.0.1:5173",
		"SESSION_IDLE_TIMEOUT":  "15m",
	}), files(nil))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"https://dcim.example.internal:9443", "http://127.0.0.1:5173"}
	if len(c.AllowedOrigins) != 2 || c.AllowedOrigins[0] != want[0] || c.AllowedOrigins[1] != want[1] {
		t.Errorf("origins = %v", c.AllowedOrigins)
	}
	if c.SessionIdle.Minutes() != 15 || c.SessionAbsolute.Hours() != 12 {
		t.Errorf("session timeouts %v %v", c.SessionIdle, c.SessionAbsolute)
	}
	for k, v := range map[string]string{"EXTRA_ALLOWED_ORIGINS": "https://x/path", "SESSION_IDLE_TIMEOUT": "10s"} {
		if _, err := LoadFrom(env(map[string]string{k: v}), files(nil)); err == nil {
			t.Errorf("%s=%q accepted", k, v)
		}
	}
}

func TestProductionValid(t *testing.T) {
	c, err := LoadFrom(env(map[string]string{
		"APP_ENV":             "production",
		"APP_PUBLIC_URL":      "https://dcim.example.internal",
		"DATABASE_URL_FILE":   "/db",
		"TRUSTED_PROXY_CIDRS": "10.0.0.5/24, 172.16.0.0/12",
	}), files(map[string]string{"/db": "postgres://x"}))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.TrustedProxyCIDRs[0].String(); got != "10.0.0.0/24" {
		t.Errorf("prefix not masked: %s", got)
	}
}

func TestNotifySettings(t *testing.T) {
	c, err := LoadFrom(env(map[string]string{"NOTIFY_WEBHOOK_URL_FILE": "/s/url", "NOTIFY_SMTP_PASSWORD_FILE": "/s/pw",
		"NOTIFY_SMTP_ADDR": "mail.example:587", "NOTIFY_SMTP_FROM": "dcim@example.org", "NOTIFY_SMTP_TO": " a@example.org, ,b@example.org"}),
		files(map[string]string{"/s/url": "", "/s/pw": "FAKE_PASSWORD_1\n"}))
	if err != nil {
		t.Fatal(err)
	}
	// An empty secret file means: not configured.
	if n := c.Notify; n.WebhookURL != "" || n.SMTPPassword != "FAKE_PASSWORD_1" || strings.Join(n.SMTPTo, "|") != "a@example.org|b@example.org" || n.MinSeverity != "warning" {
		t.Errorf("notify = %+v", n)
	}
	for name, m := range map[string]map[string]string{
		"missing file":  {"NOTIFY_WEBHOOK_URL_FILE": "/nope"},
		"severity":      {"NOTIFY_MIN_SEVERITY": "info"},
		"no recipients": {"NOTIFY_SMTP_ADDR": "mail.example:587", "NOTIFY_SMTP_FROM": "dcim@example.org"},
	} {
		if _, err := LoadFrom(env(m), files(nil)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
