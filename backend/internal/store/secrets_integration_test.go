//go:build integration

package store_test

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/secrets"
	"invenio/backend/internal/store"
)

func url(t *testing.T, env string) string {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Skip(env + " not set")
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(b))
}

func toEnvelope(r store.SecretEnvelope) *secrets.Envelope {
	return &secrets.Envelope{ID: r.ID, Version: r.Version, Purpose: secrets.Purpose(r.Purpose), Alg: r.Alg,
		KeyID: r.KeyID, WrappedDEK: r.WrappedDek, Nonce: r.Nonce, Ciphertext: r.Ciphertext}
}

func insert(t *testing.T, q *store.Queries, e *secrets.Envelope) {
	t.Helper()
	if err := q.InsertSecretEnvelope(context.Background(), store.InsertSecretEnvelopeParams{
		ID: e.ID, Version: e.Version, Purpose: string(e.Purpose), Alg: e.Alg, KeyID: e.KeyID,
		WrappedDek: e.WrappedDEK, Nonce: e.Nonce, Ciphertext: e.Ciphertext,
	}); err != nil {
		t.Fatal(err)
	}
}

// ADR-0018: this database holds MFA seeds only. The API reads and writes
// those; no role sees a BMC envelope left from before the vault, except the
// owner, who runs the vault import. A tampered row fails closed (T17).
func TestEnvelopeRoleSeparation(t *testing.T) {
	ctx := context.Background()
	migURL := url(t, "TEST_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	open := func(env, name string) *pgxpool.Pool {
		t.Helper()
		p, err := store.Open(ctx, url(t, env), name)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(p.Close)
		return p
	}
	owner, api, col := open("TEST_DATABASE_URL_FILE", "t-owner"), open("TEST_API_DATABASE_URL_FILE", "t-api"), open("TEST_COLLECTOR_DATABASE_URL_FILE", "t-collector")

	kek := make([]byte, 32)
	_, _ = rand.Read(kek)
	w, _ := secrets.NewAESWrapper(kek)
	mfa, err := secrets.Seal(w, uuid.New(), 1, secrets.PurposeMFATOTP, []byte("seed"))
	if err != nil {
		t.Fatal(err)
	}
	insert(t, store.New(api), mfa)
	old, err := secrets.Seal(w, uuid.New(), 1, secrets.PurposeBMCMonitor, []byte("FAKE_PASSWORD_1"))
	if err != nil {
		t.Fatal(err)
	}
	insert(t, store.New(owner), old)
	defer owner.Exec(ctx, `DELETE FROM secret_envelopes WHERE id = $1`, old.ID)

	row, err := store.New(api).GetActiveSecretEnvelope(ctx, mfa.ID)
	if err != nil {
		t.Fatalf("API role cannot read its MFA envelope: %v", err)
	}
	if _, err := store.New(api).GetActiveSecretEnvelope(ctx, old.ID); err == nil {
		t.Error("API role can read a BMC envelope")
	}
	for _, id := range []uuid.UUID{mfa.ID, old.ID} {
		if _, err := store.New(col).GetActiveSecretEnvelope(ctx, id); err == nil {
			t.Error("the collector can read an envelope")
		}
	}
	if got, err := secrets.Open(w, toEnvelope(row)); err != nil || string(got) != "seed" {
		t.Fatalf("%q %v", got, err)
	}
	for name, change := range map[string]func(*secrets.Envelope){
		"ciphertext": func(e *secrets.Envelope) { e.Ciphertext[0] ^= 1 },
		"purpose":    func(e *secrets.Envelope) { e.Purpose = secrets.PurposeBMCControl },
	} {
		bad := toEnvelope(row)
		bad.Ciphertext = append([]byte(nil), bad.Ciphertext...)
		change(bad)
		if _, err := secrets.Open(w, bad); err == nil {
			t.Errorf("an envelope with a changed %s opened", name)
		}
	}
}
