// Package config loads and validates process configuration from the
// environment. Secret values are only read from files (*_FILE variables),
// never from plain environment variables or command-line arguments.
package config

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Env string

const (
	EnvDevelopment Env = "development"
	EnvTest        Env = "test"
	EnvProduction  Env = "production"
)

type Config struct {
	Env             Env
	PublicURL       *url.URL
	DisplayTimezone *time.Location
	LogLevel        string

	// DatabaseURL is loaded from DATABASE_URL_FILE. Never log it.
	DatabaseURL string

	// Key material paths (ADR-0004). Each process receives only its own.
	MFAKEKFile string // api: symmetric key for TOTP seeds
	// BMCPrivateKeyFile is the key from before the vault, for its import only.
	BMCPrivateKeyFile string
	Vault             VaultConfig

	SessionIdle     time.Duration
	SessionAbsolute time.Duration
	// AllowedOrigins is the public URL origin plus EXTRA_ALLOWED_ORIGINS.
	AllowedOrigins []string

	HTTPAddr   string
	HealthAddr string

	// Outgoing notifications (ADR-0013). A channel without its file or
	// address is off. The webhook URL and SMTP password never leave here.
	Notify NotifyConfig

	PowerControlEnabled bool
	ForceActionsEnabled bool
	CollectorWorkers    int
	// OnboardingWorkers bounds concurrent BMC test jobs (ADR-0007).
	OnboardingWorkers int
	// PollSiteCap bounds polls in flight per site (ADR-0008).
	PollSiteCap         int
	MetricsRawRetention int
	TrustedProxyCIDRs   []netip.Prefix
	ShutdownGracePeriod time.Duration
}

// VaultConfig is the credential vault (ADR-0018). The API and the collector
// each have their own certificate; only the vault has the private key.
type VaultConfig struct {
	URL             string // api, collector: https://vault:8443 or :8444
	CertFile        string // this process's certificate, its key, and the private CA
	KeyFile         string
	CAFile          string
	PublicKeyFile   string // api: seals passwords
	PrivateKeyFile  string // vault: opens them
	PreviousKeyFile string // vault, during a key change; empty file: none
	APIAddr         string
	CollectorAddr   string
	DatabaseURL     string // vault import: the vault's own database
}

// NotifyConfig holds the worker's notification channels.
type NotifyConfig struct {
	WebhookURL    string // secret: it often carries a token
	WebhookChatID string
	SMTPAddr      string
	SMTPFrom      string
	SMTPTo        []string
	SMTPUsername  string
	SMTPPassword  string
	CAPEM         []byte // extra trust for an internal relay or webhook
	MinSeverity   string
}

// Getenv abstracts os.Getenv so tests can supply a map.
type Getenv func(string) string

// ReadFile abstracts os.ReadFile for tests.
type ReadFile func(string) ([]byte, error)

func Load() (*Config, error) { return LoadFrom(os.Getenv, os.ReadFile) }

func LoadFrom(getenv Getenv, readFile ReadFile) (*Config, error) {
	var errs []error
	get := func(key, def string) string {
		if v := strings.TrimSpace(getenv(key)); v != "" {
			return v
		}
		return def
	}

	c := &Config{
		Env:               Env(get("APP_ENV", string(EnvDevelopment))),
		LogLevel:          get("LOG_LEVEL", "info"),
		HTTPAddr:          get("HTTP_ADDR", ":8080"),
		HealthAddr:        get("HEALTH_ADDR", ":8081"),
		MFAKEKFile:        get("MFA_KEK_FILE", ""),
		BMCPrivateKeyFile: get("BMC_PRIVATE_KEY_FILE", ""),
		Vault: VaultConfig{
			URL:             get("VAULT_URL", ""),
			CertFile:        get("VAULT_TLS_CERT_FILE", ""),
			KeyFile:         get("VAULT_TLS_KEY_FILE", ""),
			CAFile:          get("VAULT_TLS_CA_FILE", ""),
			PublicKeyFile:   get("VAULT_PUBLIC_KEY_FILE", ""),
			PrivateKeyFile:  get("VAULT_PRIVATE_KEY_FILE", ""),
			PreviousKeyFile: get("VAULT_PREVIOUS_KEY_FILE", ""),
			APIAddr:         get("VAULT_API_ADDR", ":8443"),
			CollectorAddr:   get("VAULT_COLLECTOR_ADDR", ":8444"),
		},
	}

	switch c.Env {
	case EnvDevelopment, EnvTest, EnvProduction:
	default:
		errs = append(errs, fmt.Errorf("APP_ENV must be development, test or production, got %q", c.Env))
	}

	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		errs = append(errs, fmt.Errorf("LOG_LEVEL must be debug, info, warn or error, got %q", c.LogLevel))
	}

	if raw := get("APP_PUBLIC_URL", ""); raw != "" {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			errs = append(errs, fmt.Errorf("APP_PUBLIC_URL must be an absolute http(s) URL"))
		} else {
			c.PublicURL = u
		}
	}

	if c.PublicURL != nil {
		c.AllowedOrigins = append(c.AllowedOrigins, c.PublicURL.Scheme+"://"+c.PublicURL.Host)
	}
	for _, raw := range strings.Split(get("EXTRA_ALLOWED_ORIGINS", ""), ",") {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.Path != "" || (u.Scheme != "https" && u.Scheme != "http") {
			errs = append(errs, fmt.Errorf("EXTRA_ALLOWED_ORIGINS: %q is not an origin like https://host:port", raw))
			continue
		}
		c.AllowedOrigins = append(c.AllowedOrigins, u.Scheme+"://"+u.Host)
	}

	var err error
	c.SessionIdle, err = parseDurationRange(get("SESSION_IDLE_TIMEOUT", "30m"), time.Minute, 24*time.Hour)
	if err != nil {
		errs = append(errs, fmt.Errorf("SESSION_IDLE_TIMEOUT: %w", err))
	}
	c.SessionAbsolute, err = parseDurationRange(get("SESSION_ABSOLUTE_TIMEOUT", "12h"), time.Minute, 7*24*time.Hour)
	if err != nil {
		errs = append(errs, fmt.Errorf("SESSION_ABSOLUTE_TIMEOUT: %w", err))
	}

	tz := get("DISPLAY_TIMEZONE", "Asia/Jakarta")
	loc, err := time.LoadLocation(tz)
	if err != nil {
		errs = append(errs, fmt.Errorf("DISPLAY_TIMEZONE %q is not a valid IANA zone", tz))
	} else {
		c.DisplayTimezone = loc
	}

	if path := get("DATABASE_URL_FILE", ""); path != "" {
		b, err := readFile(path)
		if err != nil {
			errs = append(errs, fmt.Errorf("DATABASE_URL_FILE could not be read"))
		} else {
			c.DatabaseURL = strings.TrimSpace(string(b))
		}
	}
	if getenv("DATABASE_URL") != "" {
		errs = append(errs, errors.New("DATABASE_URL is not accepted; use DATABASE_URL_FILE so the secret stays out of the environment"))
	}

	// An empty secret file means "not configured"; a missing one is an error.
	secretFile := func(key string) string {
		path := get(key, "")
		if path == "" {
			return ""
		}
		b, err := readFile(path)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s could not be read", key))
		}
		return strings.TrimSpace(string(b))
	}
	c.Vault.DatabaseURL = secretFile("VAULT_DATABASE_URL_FILE")
	c.Notify = NotifyConfig{
		WebhookURL:    secretFile("NOTIFY_WEBHOOK_URL_FILE"),
		WebhookChatID: get("NOTIFY_WEBHOOK_CHAT_ID", ""),
		SMTPAddr:      get("NOTIFY_SMTP_ADDR", ""),
		SMTPFrom:      get("NOTIFY_SMTP_FROM", ""),
		SMTPUsername:  get("NOTIFY_SMTP_USERNAME", ""),
		SMTPPassword:  secretFile("NOTIFY_SMTP_PASSWORD_FILE"),
		CAPEM:         []byte(secretFile("NOTIFY_CA_FILE")),
		MinSeverity:   get("NOTIFY_MIN_SEVERITY", "warning"),
	}
	for _, a := range strings.Split(get("NOTIFY_SMTP_TO", ""), ",") {
		if a = strings.TrimSpace(a); a != "" {
			c.Notify.SMTPTo = append(c.Notify.SMTPTo, a)
		}
	}
	if s := c.Notify.MinSeverity; s != "warning" && s != "critical" {
		errs = append(errs, errors.New("NOTIFY_MIN_SEVERITY must be warning or critical"))
	}
	if c.Notify.SMTPAddr != "" && (c.Notify.SMTPFrom == "" || len(c.Notify.SMTPTo) == 0) {
		errs = append(errs, errors.New("NOTIFY_SMTP_ADDR requires NOTIFY_SMTP_FROM and NOTIFY_SMTP_TO"))
	}

	c.PowerControlEnabled, err = parseBool(get("POWER_CONTROL_ENABLED", "false"))
	if err != nil {
		errs = append(errs, fmt.Errorf("POWER_CONTROL_ENABLED: %w", err))
	}
	c.ForceActionsEnabled, err = parseBool(get("FORCE_ACTIONS_ENABLED", "false"))
	if err != nil {
		errs = append(errs, fmt.Errorf("FORCE_ACTIONS_ENABLED: %w", err))
	}
	if c.ForceActionsEnabled && !c.PowerControlEnabled {
		errs = append(errs, errors.New("FORCE_ACTIONS_ENABLED requires POWER_CONTROL_ENABLED"))
	}

	c.CollectorWorkers, err = parseIntRange(get("COLLECTOR_WORKERS", "20"), 1, 500)
	if err != nil {
		errs = append(errs, fmt.Errorf("COLLECTOR_WORKERS: %w", err))
	}
	c.OnboardingWorkers, err = parseIntRange(get("COLLECTOR_ONBOARDING_WORKERS", "4"), 1, 50)
	if err != nil {
		errs = append(errs, fmt.Errorf("COLLECTOR_ONBOARDING_WORKERS: %w", err))
	}
	c.PollSiteCap, err = parseIntRange(get("COLLECTOR_POLL_SITE_CAP", "10"), 1, 200)
	if err != nil {
		errs = append(errs, fmt.Errorf("COLLECTOR_POLL_SITE_CAP: %w", err))
	}
	c.MetricsRawRetention, err = parseIntRange(get("METRICS_RAW_RETENTION_DAYS", "14"), 1, 3650)
	if err != nil {
		errs = append(errs, fmt.Errorf("METRICS_RAW_RETENTION_DAYS: %w", err))
	}

	grace, err := time.ParseDuration(get("SHUTDOWN_GRACE_PERIOD", "15s"))
	if err != nil || grace <= 0 {
		errs = append(errs, errors.New("SHUTDOWN_GRACE_PERIOD must be a positive duration"))
	}
	c.ShutdownGracePeriod = grace

	for _, raw := range strings.Split(get("TRUSTED_PROXY_CIDRS", ""), ",") {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		p, err := netip.ParsePrefix(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("TRUSTED_PROXY_CIDRS: invalid prefix %q", raw))
			continue
		}
		c.TrustedProxyCIDRs = append(c.TrustedProxyCIDRs, p.Masked())
	}

	if c.Env == EnvProduction {
		errs = append(errs, c.validateProduction()...)
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

// validateProduction fails closed when settings required for a safe
// production boot are missing.
func (c *Config) validateProduction() []error {
	var errs []error
	if c.PublicURL == nil || c.PublicURL.Scheme != "https" {
		errs = append(errs, errors.New("production requires APP_PUBLIC_URL with https scheme"))
	}
	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("production requires DATABASE_URL_FILE"))
	}
	return errs
}

// RequireKeyFile checks that a key file setting is present and non-empty.
// Processes call it only for the keys their role needs.
func RequireKeyFile(name, path string, readFile ReadFile) error {
	if path == "" {
		return fmt.Errorf("%s is required for this process", name)
	}
	b, err := readFile(path)
	if err != nil || len(strings.TrimSpace(string(b))) == 0 {
		return fmt.Errorf("%s is missing or empty", name)
	}
	return nil
}

// RequireVault checks the settings of a process that talks to the vault.
func (c *Config) RequireVault(readFile ReadFile) error {
	if c.Vault.URL == "" {
		return errors.New("VAULT_URL is required for this process")
	}
	return c.RequireVaultTLS(readFile)
}

// RequireVaultTLS checks the certificate files of either side.
func (c *Config) RequireVaultTLS(readFile ReadFile) error {
	return errors.Join(
		RequireKeyFile("VAULT_TLS_CERT_FILE", c.Vault.CertFile, readFile),
		RequireKeyFile("VAULT_TLS_KEY_FILE", c.Vault.KeyFile, readFile),
		RequireKeyFile("VAULT_TLS_CA_FILE", c.Vault.CAFile, readFile))
}

// RequireDatabase is used by processes that cannot run without a database.
func (c *Config) RequireDatabase() error {
	if c.DatabaseURL == "" {
		return errors.New("DATABASE_URL_FILE is required for this process")
	}
	return nil
}

func parseBool(s string) (bool, error) {
	switch strings.ToLower(s) {
	case "true", "1", "yes":
		return true, nil
	case "false", "0", "no":
		return false, nil
	}
	return false, fmt.Errorf("invalid boolean %q", s)
}

func parseDurationRange(s string, lo, hi time.Duration) (time.Duration, error) {
	d, err := time.ParseDuration(s)
	if err != nil || d < lo || d > hi {
		return 0, fmt.Errorf("must be a duration between %s and %s", lo, hi)
	}
	return d, nil
}

func parseIntRange(s string, lo, hi int) (int, error) {
	n, err := strconv.Atoi(s)
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("must be an integer between %d and %d", lo, hi)
	}
	return n, nil
}
