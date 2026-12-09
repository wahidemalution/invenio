// Command dcim is the single binary for every process role:
//
//	dcim api          REST API and health endpoints
//	dcim worker       background jobs, alerts, retention (jobs arrive in M5/M6)
//	dcim collector    Redfish polling (BMC traffic arrives in M4; none in M0)
//	dcim migrate up   apply pending SQL migrations
//	dcim migrate status
//	dcim healthcheck URL   container healthcheck probe
//	dcim version
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/config"
	"invenio/backend/internal/httpapi"
	"invenio/backend/internal/logging"
	"invenio/backend/internal/process"
	"invenio/backend/internal/store"
	"invenio/backend/internal/version"
)

const usage = `usage: dcim <api|worker|collector|migrate up|migrate status|healthcheck URL|version>`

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
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-api")
	if err != nil {
		return err
	}
	defer pool.Close()

	log.Info("starting",
		slog.String("version", version.Version),
		slog.String("env", string(cfg.Env)),
		slog.Int64("expected_schema_version", expected),
		slog.Bool("power_control_enabled", cfg.PowerControlEnabled))

	h := httpapi.NewRouter(httpapi.Deps{
		Log:                   log,
		DB:                    poolChecker{pool},
		ExpectedSchemaVersion: expected,
		DisplayTimezone:       cfg.DisplayTimezone.String(),
		Environment:           string(cfg.Env),
	})
	return process.Serve(ctx, log, process.NewServer(cfg.HTTPAddr, h), cfg.ShutdownGracePeriod)
}

// runBackground is the M0 skeleton for the worker and collector roles: it
// connects to the database, reports liveness and heartbeats. It performs no
// BMC traffic and executes no jobs yet.
func runBackground(ctx context.Context, cfg *config.Config, log *slog.Logger, role string) error {
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	// Only the collector receives the key-encryption key. Fail closed in
	// production when it is missing.
	if role == "collector" && cfg.Env == config.EnvProduction {
		if err := cfg.RequireKEK(os.ReadFile); err != nil {
			return err
		}
	}
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-"+role)
	if err != nil {
		return err
	}
	defer pool.Close()

	log.Info("starting",
		slog.String("version", version.Version),
		slog.String("env", string(cfg.Env)),
		slog.String("note", "M0 skeleton: no jobs and no BMC requests"))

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
	return process.Serve(ctx, log, process.NewServer(cfg.HealthAddr, health.Handler()), cfg.ShutdownGracePeriod)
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
