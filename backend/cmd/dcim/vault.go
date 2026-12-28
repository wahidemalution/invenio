package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/config"
	"invenio/backend/internal/process"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
	"invenio/backend/internal/vaultimport"
	"invenio/backend/internal/version"
)

const vaultUsage = `usage: dcim vault [serve|migrate|check|rewrap|retire ID|import|finalise]`

func vaultFiles(cfg *config.Config) vault.Files {
	return vault.Files{Cert: cfg.Vault.CertFile, Key: cfg.Vault.KeyFile, CA: cfg.Vault.CAFile}
}

// runVault is the credential vault (ADR-0018) and its administration, which
// needs a shell on the host.
func runVault(ctx context.Context, cfg *config.Config, log *slog.Logger, args []string) error {
	sub := "serve"
	if len(args) > 0 {
		sub, args = args[0], args[1:]
	}
	if err := cfg.RequireDatabase(); err != nil {
		return err
	}
	var keys *vault.Keys
	if sub != "migrate" {
		if err := config.RequireKeyFile("VAULT_PRIVATE_KEY_FILE", cfg.Vault.PrivateKeyFile, os.ReadFile); err != nil {
			return err
		}
		k, err := vault.LoadKeys(cfg.Vault.PrivateKeyFile, cfg.Vault.PreviousKeyFile)
		if err != nil {
			return err
		}
		keys = k
	}
	if sub == "serve" {
		if err := cfg.RequireVaultTLS(os.ReadFile); err != nil {
			return err
		}
	}
	pool, err := store.OpenWithRetry(ctx, log, cfg.DatabaseURL, "dcim-vault-"+sub)
	if err != nil {
		return err
	}
	defer pool.Close()
	if sub == "migrate" {
		n, err := vault.Migrate(ctx, pool)
		if err != nil {
			return err
		}
		log.Info("vault migrations complete", slog.Int("applied", n))
		return nil
	}
	svc := vault.NewService(pool, keys, vault.DefaultLimits())
	switch sub {
	case "serve":
		return serveVault(ctx, cfg, log, pool, svc)
	case "check":
		rep, err := vault.Check(ctx, pool, keys)
		if err != nil {
			return err
		}
		if err := printJSON(rep); err != nil {
			return err
		}
		if rep.Failed > 0 {
			return fmt.Errorf("%d credentials do not open", rep.Failed)
		}
		return nil
	case "rewrap":
		n, err := vault.Rewrap(ctx, pool, keys)
		log.Info("credentials moved to the current key", slog.Int("moved", n))
		return err
	case "retire":
		if len(args) != 1 {
			return errors.New(vaultUsage)
		}
		id, err := uuid.Parse(args[0])
		if err != nil {
			return errors.New("the credential ID must be a UUID")
		}
		return svc.ForceRetire(ctx, id)
	case "import", "finalise":
		return moveCredentials(ctx, cfg, log, sub, pool)
	}
	return errors.New(vaultUsage)
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func serveVault(ctx context.Context, cfg *config.Config, log *slog.Logger, pool *pgxpool.Pool, svc *vault.Service) error {
	api, col, err := vault.Servers(svc, log, vaultFiles(cfg), cfg.Vault.APIAddr, cfg.Vault.CollectorAddr)
	if err != nil {
		return err
	}
	log.Info("starting", slog.String("version", version.Version), slog.String("env", string(cfg.Env)), slog.String("role", "vault"))

	const interval = 15 * time.Second
	health := process.NewHealth(4 * interval)
	go process.Heartbeat(ctx, interval, health, func(ctx context.Context) error {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		// Also drops staged credentials whose hour is over.
		if err := svc.Discard(ctx, nil); err != nil {
			log.Warn("heartbeat failed: vault database unreachable")
			return err
		}
		return nil
	})
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	errs := make(chan error, 3)
	go func() {
		errs <- process.Serve(ctx, log, process.NewServer(cfg.HealthAddr, health.Handler()), cfg.ShutdownGracePeriod)
	}()
	go func() { errs <- process.Serve(ctx, log, api, cfg.ShutdownGracePeriod) }()
	go func() { errs <- process.Serve(ctx, log, col, cfg.ShutdownGracePeriod) }()
	// One listener that stops takes the others with it.
	var first error
	for range 3 {
		if err := <-errs; err != nil && first == nil {
			first = err
		}
		cancel()
	}
	return first
}

// moveCredentials runs with DATABASE_URL_FILE naming the application's
// database as its owner and VAULT_DATABASE_URL_FILE naming the vault's.
func moveCredentials(ctx context.Context, cfg *config.Config, log *slog.Logger, sub string, old *pgxpool.Pool) error {
	if cfg.Vault.DatabaseURL == "" {
		return errors.New("VAULT_DATABASE_URL_FILE is required for this command")
	}
	keys, err := vault.LoadKeys(cfg.Vault.PrivateKeyFile, cfg.Vault.PreviousKeyFile)
	if err != nil {
		return err
	}
	db, err := store.OpenWithRetry(ctx, log, cfg.Vault.DatabaseURL, "dcim-vault-"+sub)
	if err != nil {
		return err
	}
	defer db.Close()
	if sub == "finalise" {
		n, err := vaultimport.Finalise(ctx, old, db, keys)
		if err != nil {
			return err
		}
		log.Info("old BMC envelopes deleted", slog.Int64("deleted", n))
		return nil
	}
	if err := config.RequireKeyFile("BMC_PRIVATE_KEY_FILE", cfg.BMCPrivateKeyFile, os.ReadFile); err != nil {
		return err
	}
	oldKey, err := vault.LoadPrivateKey(cfg.BMCPrivateKeyFile)
	if err != nil {
		return err
	}
	seal, err := vault.LoadPrivateKey(cfg.Vault.PrivateKeyFile)
	if err != nil {
		return err
	}
	rep, err := vaultimport.Run(ctx, old, vault.NewService(db, keys, vault.DefaultLimits()), oldKey, seal)
	if err != nil {
		return err
	}
	if err := printJSON(rep); err != nil {
		return err
	}
	if len(rep.Failed) > 0 {
		return fmt.Errorf("%d credentials were not moved", len(rep.Failed))
	}
	return nil
}
