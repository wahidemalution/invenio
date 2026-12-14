// Command dcim is the single binary for every process role:
//
//	dcim api          REST API and health endpoints
//	dcim worker       metric rollups and retention (M5), alerts (M6)
//	dcim collector    BMC onboarding test jobs (M4); polling follows in M5
//	dcim migrate up   apply pending SQL migrations
//	dcim migrate status
//	dcim admin bootstrap -username NAME [-display NAME]   first admin; password on stdin
//	dcim restore-check   prove that a restored database is complete and its secrets open
//	dcim healthcheck URL   container healthcheck probe
//	dcim version
package main

import (
	"bufio"
	"context"
	"crypto/ecdh"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/collector"
	"invenio/backend/internal/config"
	"invenio/backend/internal/httpapi"
	"invenio/backend/internal/logging"
	"invenio/backend/internal/notify"
	"invenio/backend/internal/process"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
	"invenio/backend/internal/version"
)

const usage = `usage: dcim <api|worker|collector|migrate up|migrate status|admin bootstrap|restore-check|healthcheck URL|version>`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	cmd := os.Args[1]

	switch cmd {
	case "version":
		fmt.Printf("dcim %s (%s)\n", version.Version, version.Commit)
		return
	case "healthcheck":
		os.Exit(healthcheck(os.Args[2:]))
	}

	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintf(os.Stderr, "configuration invalid:\n%v\n", err)
		os.Exit(1)
	}
	log := logging.New(os.Stdout, cfg.LogLevel, cmd)
	slog.SetDefault(log)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	switch cmd {
	case "api":
		err = runAPI(ctx, cfg, log)
	case "worker":
		err = runBackground(ctx, cfg, log, "worker")
	case "collector":
		err = runBackground(ctx, cfg, log, "collector")
	case "migrate":
		err = runMigrate(ctx, cfg, log, os.Args[2:])
	case "restore-check":
		err = runRestoreCheck(ctx, cfg, log)
	case "admin":
		err = runAdmin(ctx, cfg, log, os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		log.Error("exit with error", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

type poolChecker struct{ pool *pgxpool.Pool }

func (p poolChecker) Ping(ctx context.Context) error { return p.pool.Ping(ctx) }
func (p poolChecker) SchemaVersion(ctx context.Context) (int64, error) {
	return store.CurrentSchemaVersion(ctx, p.pool)
}

func runAPI(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	expected, err := store.ExpectedSchemaVersion()
	if err != nil {
		return err
	}
	svc, pool, err := newAuthService(ctx, cfg, log, "dcim-api")
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := config.RequireKeyFile("BMC_PUBLIC_KEY_FILE", cfg.BMCPublicKeyFile, os.ReadFile); err != nil {
		return err
	}
	bmcSealer, err := loadBMCWrapper(cfg.BMCPublicKeyFile, "")
	if err != nil {
		return err
	}

	log.Info("starting",
		slog.String("version", version.Version),
		slog.String("env", string(cfg.Env)),
		slog.Int64("expected_schema_version", expected),
		slog.Bool("power_control_enabled", cfg.PowerControlEnabled))

	// Expired BMC CSV previews revoke their staged envelopes (ADR-0007).
	go httpapi.RunBMCImportSweeper(ctx, pool, log, time.Minute)

	h := httpapi.NewRouter(httpapi.Deps{
		Log:                   log,
		DB:                    poolChecker{pool},
		ExpectedSchemaVersion: expected,
		DisplayTimezone:       cfg.DisplayTimezone.String(),
		Environment:           string(cfg.Env),
		Auth:                  svc,
		Pool:                  pool,
		BMCSealer:             bmcSealer,
		AllowedOrigins:        cfg.AllowedOrigins,
		TrustedProxies:        cfg.TrustedProxyCIDRs,
		Shutdown:              ctx,
	})
	if len(cfg.AllowedOrigins) == 0 {
		log.Warn("no allowed origins configured; all browser mutations will be rejected (set APP_PUBLIC_URL)")
	}
	return process.Serve(ctx, log, process.NewServer(cfg.HTTPAddr, h), cfg.ShutdownGracePeriod)
}

// runBackground runs the worker and collector roles: it connects to the
// database, reports liveness and heartbeats. The collector runs BMC
// onboarding test jobs (M4) and monitoring polls (M5); the worker keeps
// metric partitions, rollups and retention (M5).
func runBackground(ctx context.Context, cfg *config.Config, log *slog.Logger, role string) error {
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	var bmcKeys secrets.KeyWrapper
	// Only the collector receives the BMC private key. It fails closed if
	// the key is missing or does not parse (ADR-0004).
	if role == "collector" {
		if err := config.RequireKeyFile("BMC_PRIVATE_KEY_FILE", cfg.BMCPrivateKeyFile, os.ReadFile); err != nil {
			return err
		}
		w, err := loadBMCWrapper(cfg.BMCPublicKeyFile, cfg.BMCPrivateKeyFile)
		if err != nil {
			return err
		}
		bmcKeys = w
	}
	var nopt notify.Options
	if role == "worker" {
		o, err := notifyOptions(cfg)
		if err != nil {
			return err
		}
		nopt = o
	}
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-"+role)
	if err != nil {
		return err
	}
	defer pool.Close()

	log.Info("starting",
		slog.String("version", version.Version),
		slog.String("env", string(cfg.Env)),
		slog.String("role", role))

	// Loops are waited for after Serve returns and before the deferred
	// pool.Close, so the poller can log out of its BMC sessions.
	var bg process.Background
	if role == "collector" {
		opt := collector.DefaultOptions()
		opt.Owner = hostOwner()
		opt.Workers = cfg.OnboardingWorkers
		bg.Go(func() { _ = collector.NewRunner(pool, bmcKeys, log, opt).Run(ctx) })
		popt := collector.DefaultPollOptions()
		popt.Owner = hostOwner()
		popt.Workers = cfg.CollectorWorkers
		popt.SiteCap = cfg.PollSiteCap
		bg.Go(func() { _ = collector.NewPoller(pool, bmcKeys, log, popt).Run(ctx) })
	}
	if role == "worker" {
		mopt := collector.DefaultMaintainOptions()
		mopt.Owner = hostOwner()
		mopt.RawRetention = cfg.MetricsRawRetention
		aopt := collector.DefaultAlertOptions()
		aopt.RawRetentionDays = cfg.MetricsRawRetention
		bg.Go(func() { _ = collector.NewMaintainer(pool, log, mopt).Run(ctx) })
		bg.Go(func() { _ = collector.NewAlertEvaluator(pool, log, aopt).Run(ctx) })
		bg.Go(func() { _ = notify.New(pool, log, nopt).Run(ctx) })
	}

	const interval = 15 * time.Second
	health := process.NewHealth(4 * interval)
	go process.Heartbeat(ctx, interval, health, func(ctx context.Context) error {
		pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		if err := pool.Ping(pingCtx); err != nil {
			log.Warn("heartbeat failed: database unreachable")
			return err
		}
		log.Debug("heartbeat")
		return nil
	})
	err = process.Serve(ctx, log, process.NewServer(cfg.HealthAddr, health.Handler()), cfg.ShutdownGracePeriod)
	if !bg.Wait(cfg.ShutdownGracePeriod) {
		log.Warn("background work did not stop within the shutdown grace period")
	}
	return err
}

// notifyOptions builds the configured channels. A wrong setting stops the
// worker at start instead of losing alerts silently.
func notifyOptions(cfg *config.Config) (notify.Options, error) {
	n := cfg.Notify
	o := notify.Options{MinSeverity: n.MinSeverity, Location: cfg.DisplayTimezone}
	if cfg.PublicURL != nil {
		o.PublicURL = cfg.PublicURL.String()
	}
	var roots *x509.CertPool
	if len(n.CAPEM) > 0 {
		var err error
		if roots, err = x509.SystemCertPool(); err != nil {
			roots = x509.NewCertPool()
		}
		if !roots.AppendCertsFromPEM(n.CAPEM) {
			return o, errors.New("NOTIFY_CA_FILE holds no certificate")
		}
	}
	if n.WebhookURL != "" {
		w, err := notify.NewWebhook(n.WebhookURL, n.WebhookChatID, roots, false)
		if err != nil {
			return o, fmt.Errorf("NOTIFY_WEBHOOK_URL_FILE: %w", err)
		}
		o.Channels = append(o.Channels, w)
	}
	if n.SMTPAddr != "" {
		e, err := notify.NewEmail(n.SMTPAddr, n.SMTPFrom, n.SMTPTo, n.SMTPUsername, n.SMTPPassword, roots)
		if err != nil {
			return o, fmt.Errorf("NOTIFY_SMTP_*: %w", err)
		}
		o.Channels = append(o.Channels, e)
	}
	return o, nil
}

func runMigrate(ctx context.Context, cfg *config.Config, log *slog.Logger, args []string) error {
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	sub := "up"
	if len(args) > 0 {
		sub = args[0]
	}
	// Wait for PostgreSQL to accept connections before migrating.
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-migrate")
	if err != nil {
		return err
	}
	pool.Close()

	switch sub {
	case "up":
		res, err := store.MigrateUp(ctx, cfg.DatabaseURL)
		for _, r := range res {
			log.Info("migration applied", slog.Int64("version", r.Version), slog.String("source", r.Source), slog.String("duration", r.Duration))
		}
		if err != nil {
			return err
		}
		log.Info("migrations complete", slog.Int("applied", len(res)))
		return nil
	case "status":
		st, err := store.MigrationStatus(ctx, cfg.DatabaseURL)
		if err != nil {
			return err
		}
		for _, s := range st {
			fmt.Printf("%05d  %-8s  %s\n", s.Source.Version, s.State, s.Source.Path)
		}
		return nil
	}
	return fmt.Errorf("unknown migrate subcommand %q (use up or status)", sub)
}

// healthcheck is used by container HEALTHCHECK in distroless images that
// have no curl/wget. Only loopback URLs are accepted.
func healthcheck(args []string) int {
	if len(args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: dcim healthcheck http://127.0.0.1:PORT/health/live")
		return 2
	}
	req, err := http.NewRequest(http.MethodGet, args[0], nil)
	if err != nil || (req.URL.Hostname() != "127.0.0.1" && req.URL.Hostname() != "localhost") {
		fmt.Fprintln(os.Stderr, "healthcheck URL must target loopback")
		return 2
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		fmt.Fprintln(os.Stderr, "unhealthy: request failed")
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "unhealthy: status %d\n", resp.StatusCode)
		return 1
	}
	return 0
}

// loadBMCWrapper builds the BMC credential key wrapper. With only a public
// key it can encrypt; with a private key it can also decrypt. The public key
// is derived from the private key when its file is not given.
// hostOwner names this collector process in job leases.
func hostOwner() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		h = "collector"
	}
	return h + "-" + strconv.Itoa(os.Getpid())
}

func loadBMCWrapper(pubPath, privPath string) (*secrets.HPKEWrapper, error) {
	var priv *ecdh.PrivateKey
	if privPath != "" {
		b, err := os.ReadFile(privPath)
		if err != nil {
			return nil, errors.New("BMC private key could not be read")
		}
		k, err := secrets.ParseX25519PrivatePEM(b)
		if err != nil {
			return nil, err
		}
		priv = k
	}
	if pubPath == "" {
		if priv == nil {
			return nil, errors.New("BMC key not configured")
		}
		return secrets.NewHPKEWrapper(priv.PublicKey(), priv)
	}
	b, err := os.ReadFile(pubPath)
	if err != nil {
		return nil, errors.New("BMC public key could not be read")
	}
	pub, err := secrets.ParseX25519PublicPEM(b)
	if err != nil {
		return nil, err
	}
	return secrets.NewHPKEWrapper(pub, priv)
}

func newAuthService(ctx context.Context, cfg *config.Config, log *slog.Logger, appName string) (*auth.Service, *pgxpool.Pool, error) {
	if err := config.RequireKeyFile("MFA_KEK_FILE", cfg.MFAKEKFile, os.ReadFile); err != nil {
		return nil, nil, err
	}
	mfaKey, err := loadMFAWrapper(cfg.MFAKEKFile)
	if err != nil {
		return nil, nil, err
	}
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, appName)
	if err != nil {
		return nil, nil, err
	}
	ac := auth.DefaultConfig()
	ac.SessionIdle, ac.SessionAbsolute = cfg.SessionIdle, cfg.SessionAbsolute
	// At most two concurrent Argon2id computations (64 MiB each).
	return auth.NewService(pool, auth.NewHasher(auth.DefaultArgon2, 2), mfaKey, ac), pool, nil
}

// runRestoreCheck is the proof step of a restore drill. It needs the keys
// that are kept apart from the backups.
func runRestoreCheck(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	if err := config.RequireKeyFile("BMC_PRIVATE_KEY_FILE", cfg.BMCPrivateKeyFile, os.ReadFile); err != nil {
		return err
	}
	if err := config.RequireKeyFile("MFA_KEK_FILE", cfg.MFAKEKFile, os.ReadFile); err != nil {
		return err
	}
	bmc, err := loadBMCWrapper("", cfg.BMCPrivateKeyFile)
	if err != nil {
		return err
	}
	mfa, err := loadMFAWrapper(cfg.MFAKEKFile)
	if err != nil {
		return err
	}
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-restore-check")
	if err != nil {
		return err
	}
	defer pool.Close()
	rep, err := store.CheckRestore(ctx, pool, bmc, mfa)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(rep); err != nil {
		return err
	}
	if len(rep.Problems) > 0 {
		return store.ErrRestoreIncomplete
	}
	return nil
}

func loadMFAWrapper(path string) (*secrets.AESWrapper, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("MFA_KEK_FILE could not be read")
	}
	kek, err := secrets.ParseKEK(raw)
	clear(raw)
	if err != nil {
		return nil, err
	}
	w, err := secrets.NewAESWrapper(kek)
	clear(kek)
	return w, err
}

// runAdmin implements `dcim admin bootstrap`. The password is read from
// stdin so it never appears in process arguments or shell history.
func runAdmin(ctx context.Context, cfg *config.Config, log *slog.Logger, args []string) error {
	if len(args) == 0 || args[0] != "bootstrap" {
		return errors.New("usage: dcim admin bootstrap -username NAME [-display NAME] < password")
	}
	fs := flag.NewFlagSet("bootstrap", flag.ContinueOnError)
	username := fs.String("username", "", "login name for the first administrator")
	display := fs.String("display", "Administrator", "display name")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "Enter the initial password (12+ characters) on stdin, then press Enter:")
	line, err := bufio.NewReader(io.LimitReader(os.Stdin, 1024)).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return errors.New("could not read password from stdin")
	}
	password := strings.TrimRight(line, "\r\n")
	svc, pool, err := newAuthService(ctx, cfg, log, "dcim-admin")
	if err != nil {
		return err
	}
	defer pool.Close()
	id, err := svc.BootstrapAdmin(ctx, *username, *display, password)
	switch {
	case errors.Is(err, auth.ErrConflict):
		return errors.New("bootstrap refused: users already exist")
	case errors.Is(err, auth.ErrInvalidInput):
		return errors.New("invalid username or display name")
	case errors.Is(err, auth.ErrWeakPassword):
		return errors.New("password must be 12 to 256 characters")
	case err != nil:
		return err
	}
	log.Info("first administrator created; password change required at first login",
		slog.String("user_id", id.String()), slog.String("role", "security_admin"))
	return nil
}
