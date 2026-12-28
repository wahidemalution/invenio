//go:build integration

package vaultimport

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
	"invenio/backend/internal/vault/vaulttest"
)

func TestImportAndFinalise(t *testing.T) {
	ctx := context.Background()
	b, err := os.ReadFile(os.Getenv("TEST_DATABASE_URL_FILE"))
	if err != nil {
		t.Skip("TEST_DATABASE_URL_FILE not set")
	}
	url := strings.TrimSpace(string(b))
	if _, err := store.MigrateUp(ctx, url); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(ctx, url, "t-import")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	v := vaulttest.New(t)
	key := func() *secrets.HPKEWrapper {
		pem, _, _ := secrets.GenerateX25519PEM()
		k, _ := secrets.ParseX25519PrivatePEM(pem)
		w, err := secrets.NewHPKEWrapper(k.PublicKey(), k)
		if err != nil {
			t.Fatal(err)
		}
		return w
	}
	oldKey, otherKey := key(), key()
	one := func(sql string, args ...any) (id uuid.UUID) {
		t.Helper()
		if err := db.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	if _, err := db.Exec(ctx, `TRUNCATE bmc_jobs, bmc_endpoints, bmc_credentials, secret_envelopes CASCADE`); err != nil {
		t.Fatal(err)
	}
	code := strings.ToUpper(uuid.NewString()[:6])
	site := one(`INSERT INTO sites (code, name) VALUES ($1, 'Import') RETURNING id`, "IM"+code)
	mfr := one(`INSERT INTO manufacturers (name) VALUES ($1) RETURNING id`, "M-"+code)
	typ := one(`INSERT INTO device_types (manufacturer_id, model, category, height_u) VALUES ($1, 'S', 'server', 1) RETURNING id`, mfr)
	seed := func(n, version int, w secrets.KeyWrapper) uuid.UUID {
		id := uuid.New()
		dev := one(`INSERT INTO devices (name, type_id, manufacturer_id, site_id) VALUES ($1, $2, $3, $4) RETURNING id`, "srv-"+uuid.NewString()[:8], typ, mfr, site)
		e, err := secrets.Seal(w, id, int32(version), secrets.PurposeBMCMonitor, []byte("FAKE_PASSWORD_"+string(rune('0'+n))))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(ctx, `INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext) VALUES ($1, $2, 'bmc_monitor', $3, $4, $5, $6, $7)`,
			id, version, e.Alg, e.KeyID, e.WrappedDEK, e.Nonce, e.Ciphertext); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(ctx, `INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id, label, status, device_id, host, port, tls_mode, tls_pin_sha256, in_vault)
			VALUES ($1, 'bmc_monitor', 'monitor', $2, $3, $4, 'in_use', $5, ('192.0.2.' || $6::int)::inet, 443, 'pin', decode(repeat('ab', 32), 'hex'), false)`,
			id, version, site, "srv-"+id.String()[:8]+"-idrac", dev, 10+n); err != nil {
			t.Fatal(err)
		}
		return id
	}
	a, broken := seed(1, 3, oldKey), seed(2, 1, otherKey)

	if _, err := Finalise(ctx, db, v.Owner, v.Keys); err != ErrNotFinished {
		t.Fatalf("finalise before the import: %v", err)
	}
	rep, err := Run(ctx, db, v.Service, oldKey, v.Seal)
	if err != nil || rep.Moved != 1 || len(rep.Failed) != 1 || !strings.Contains(rep.Failed[0], broken.String()) {
		t.Fatalf("import: %+v %v", rep, err)
	}
	got, err := v.Release(ctx, a, 3, vault.PurposePoll)
	if err != nil || string(got.Password) != "FAKE_PASSWORD_1" || got.Target.Host.String() != "192.0.2.11" {
		t.Fatalf("released %+v %v", got, err)
	}
	var left int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM secret_envelopes WHERE purpose = 'bmc_monitor'`).Scan(&left); err != nil || left != 2 {
		t.Fatalf("the import deleted old envelopes: %d left", left)
	}
	// An import that stopped between the two databases continues.
	if _, err := db.Exec(ctx, `UPDATE bmc_credentials SET in_vault = false WHERE secret_id = $1`, a); err != nil {
		t.Fatal(err)
	}
	if rep, err = Run(ctx, db, v.Service, oldKey, v.Seal); err != nil || rep.Moved != 1 {
		t.Fatalf("again: %+v %v", rep, err)
	}
	if rep, err = Run(ctx, db, v.Service, otherKey, v.Seal); err != nil || rep.Moved != 1 || len(rep.Failed) != 0 {
		t.Fatalf("with the other key: %+v %v", rep, err)
	}
	n, err := Finalise(ctx, db, v.Owner, v.Keys)
	if err != nil || n != 2 {
		t.Fatalf("finalise: %d %v", n, err)
	}
}
