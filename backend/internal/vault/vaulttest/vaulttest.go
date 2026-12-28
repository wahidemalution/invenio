//go:build integration

// Package vaulttest runs a real vault on the disposable test database, for
// integration tests of the API and the collector.
package vaulttest

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

type Vault struct {
	*vault.Service
	t         testing.TB
	Client    *vault.Client          // the API's side
	Collector *vault.CollectorClient // the collector's side
	Seal      secrets.KeyWrapper     // public key only
	Keys      *vault.Keys
	Owner     *pgxpool.Pool // setup and inspection only
	down      atomic.Bool
}

func pool(t testing.TB, env string) *pgxpool.Pool {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Skip(env + " not set")
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(context.Background(), strings.TrimSpace(string(b)), "t-vault")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// New starts an empty vault with a new key.
func New(t testing.TB) *Vault {
	t.Helper()
	ctx := context.Background()
	owner := pool(t, "TEST_VAULT_OWNER_URL_FILE")
	if _, err := vault.Migrate(ctx, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `TRUNCATE credentials, access_log, backup_runs`); err != nil {
		t.Fatal(err)
	}
	pem, _, err := secrets.GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	priv, err := secrets.ParseX25519PrivatePEM(pem)
	if err != nil {
		t.Fatal(err)
	}
	full, err := secrets.NewHPKEWrapper(priv.PublicKey(), priv)
	if err != nil {
		t.Fatal(err)
	}
	public, err := secrets.NewHPKEWrapper(priv.PublicKey(), nil)
	if err != nil {
		t.Fatal(err)
	}
	keys := vault.NewKeys(full)
	v := &Vault{t: t, Seal: public, Keys: keys, Owner: owner, Service: vault.NewService(pool(t, "TEST_VAULT_APP_URL_FILE"), keys, vault.DefaultLimits())}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	serve := func(h http.Handler) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if v.down.Load() {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			h.ServeHTTP(w, r)
		}))
		t.Cleanup(s.Close)
		return s
	}
	a, c := serve(vault.APIHandler(v.Service, log)), serve(vault.CollectorHandler(v.Service, log))
	v.Client, v.Collector = vault.NewTestClient(a.URL, a.Client()), vault.NewTestCollectorClient(c.URL, c.Client())
	return v
}

// SetDown makes the vault stop or resume answering.
func (v *Vault) SetDown(down bool) { v.down.Store(down) }

// Put stores a credential that device already uses.
func (v *Vault) Put(id, site, device uuid.UUID, target vault.Target, username, password string) {
	v.t.Helper()
	sealed, err := vault.SealPassword(v.Seal, id, 1, target, username, []byte(password))
	if err != nil {
		v.t.Fatal(err)
	}
	if _, err := v.Create(context.Background(), vault.Credential{ID: id, Label: "test-" + id.String()[:8], SiteID: site, Username: username, Version: 1, Target: target, Sealed: sealed}, nil); err != nil {
		v.t.Fatal(err)
	}
	if _, err := v.Bind(context.Background(), id, device, nil); err != nil {
		v.t.Fatal(err)
	}
}

// Count runs a counting query on the vault's database.
func (v *Vault) Count(sql string, args ...any) int {
	v.t.Helper()
	var n int
	if err := v.Owner.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		v.t.Fatal(err)
	}
	return n
}
