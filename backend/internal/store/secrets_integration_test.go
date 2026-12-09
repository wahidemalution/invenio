//go:build integration

package store_test

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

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

// ADR-0004: the API writes BMC envelopes but cannot read them back; the
// collector reads them and decrypts with the restored private key file; a
// wrong key or a tampered row fails closed (T17).
func TestBMCEnvelopeRoleSeparationAndRestore(t *testing.T) {
	ctx := context.Background()
	migURL := url(t, "TEST_DATABASE_URL_FILE")
	if _, err := store.MigrateUp(ctx, migURL); err != nil {
		t.Fatal(err)
	}
	apiPool, err := store.Open(ctx, url(t, "TEST_API_DATABASE_URL_FILE"), "t-api")
	if err != nil {
		t.Fatal(err)
	}
	defer apiPool.Close()
	colPool, err := store.Open(ctx, url(t, "TEST_COLLECTOR_DATABASE_URL_FILE"), "t-collector")
	if err != nil {
		t.Fatal(err)
	}
	defer colPool.Close()

	privPEM, pubPEM, err := secrets.GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	pub, err := secrets.ParseX25519PublicPEM(pubPEM)
	if err != nil {
		t.Fatal(err)
	}
	encryptOnly, err := secrets.NewHPKEWrapper(pub, nil)
	if err != nil {
		t.Fatal(err)
	}

	plain := []byte("FAKE_PASSWORD_1")
	bmc, err := secrets.Seal(encryptOnly, uuid.New(), 1, secrets.PurposeBMCMonitor, plain)
	if err != nil {
		t.Fatal(err)
	}
	insert(t, store.New(apiPool), bmc)

	kek := make([]byte, 32)
	_, _ = rand.Read(kek)
	mfaW, _ := secrets.NewAESWrapper(kek)
	mfa, err := secrets.Seal(mfaW, uuid.New(), 1, secrets.PurposeMFATOTP, []byte("seed"))
	if err != nil {
		t.Fatal(err)
	}
	insert(t, store.New(apiPool), mfa)

	// API: sees MFA rows only.
	if _, err := store.New(apiPool).GetActiveSecretEnvelope(ctx, bmc.ID); err == nil {
		t.Error("API role can read a BMC envelope")
	}
	if _, err := store.New(apiPool).GetActiveSecretEnvelope(ctx, mfa.ID); err != nil {
		t.Errorf("API role cannot read its MFA envelope: %v", err)
	}
	// Collector: sees BMC rows only, cannot write.
	if _, err := store.New(colPool).GetActiveSecretEnvelope(ctx, mfa.ID); err == nil {
		t.Error("collector can read an MFA envelope")
	}
	if _, err := colPool.Exec(ctx, `UPDATE secret_envelopes SET status = 'revoked'`); err == nil {
		t.Error("collector can modify envelopes")
	}
	row, err := store.New(colPool).GetActiveSecretEnvelope(ctx, bmc.ID)
	if err != nil {
		t.Fatal(err)
	}

	// The API's encrypt-only wrapper cannot decrypt.
	if _, err := secrets.Open(encryptOnly, toEnvelope(row)); err == nil {
		t.Error("public-key-only wrapper decrypted a BMC envelope")
	}

	// Restore: a collector started from the key file decrypts.
	priv, err := secrets.ParseX25519PrivatePEM(privPEM)
	if err != nil {
		t.Fatal(err)
	}
	restored, _ := secrets.NewHPKEWrapper(priv.PublicKey(), priv)
	got, err := secrets.Open(restored, toEnvelope(row))
	if err != nil || string(got) != string(plain) {
		t.Fatalf("restored key: %q, %v", got, err)
	}

	// Wrong key fails closed.
	otherPriv, _, _ := secrets.GenerateX25519PEM()
	op, _ := secrets.ParseX25519PrivatePEM(otherPriv)
	wrong, _ := secrets.NewHPKEWrapper(op.PublicKey(), op)
	if _, err := secrets.Open(wrong, toEnvelope(row)); err == nil {
		t.Error("wrong key decrypted")
	}
	// Tampered ciphertext fails closed.
	bad := toEnvelope(row)
	bad.Ciphertext[0] ^= 1
	if _, err := secrets.Open(restored, bad); err == nil {
		t.Error("tampered ciphertext decrypted")
	}
	// Purpose swap fails closed (AAD binding).
	swapped := toEnvelope(row)
	swapped.Purpose = secrets.PurposeBMCControl
	if _, err := secrets.Open(restored, swapped); err == nil {
		t.Error("purpose swap decrypted")
	}
}
