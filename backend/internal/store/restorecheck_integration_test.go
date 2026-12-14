//go:build integration

package store

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

	"invenio/backend/internal/secrets"
)

func TestCheckRestore(t *testing.T) {
	ctx := context.Background()
	url := testDatabaseURL(t)
	if _, err := MigrateUp(ctx, url); err != nil {
		t.Fatal(err)
	}
	pool, err := Open(ctx, url, "t-restore")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	exec(`TRUNCATE bmc_jobs, bmc_endpoints, bmc_credentials, secret_envelopes, sessions, notify_outbox CASCADE`)

	hpke := func() *secrets.HPKEWrapper {
		pem, _, err := secrets.GenerateX25519PEM()
		if err != nil {
			t.Fatal(err)
		}
		k, _ := secrets.ParseX25519PrivatePEM(pem)
		w, _ := secrets.NewHPKEWrapper(k.PublicKey(), k)
		return w
	}
	kek := make([]byte, 32)
	_, _ = rand.Read(kek)
	mfa, _ := secrets.NewAESWrapper(kek)
	bmc := hpke()
	for _, x := range []struct {
		w secrets.KeyWrapper
		p secrets.Purpose
	}{{bmc, secrets.PurposeBMCMonitor}, {mfa, secrets.PurposeMFATOTP}} {
		e, err := secrets.Seal(x.w, uuid.New(), 1, x.p, []byte("FAKE_PASSWORD_1"))
		if err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			e.ID, e.Version, e.Purpose, e.Alg, e.KeyID, e.WrappedDEK, e.Nonce, e.Ciphertext)
	}
	user := uuid.New()
	exec(`INSERT INTO users (id, username, display_name, password_hash) VALUES ($1, $2, 'Uji', 'x')`, user, "restore."+user.String()[:8])
	exec(`INSERT INTO sessions (token_hash, user_id, csrf_token, idle_expires_at, absolute_expires_at) VALUES (sha256('a'), $1, 'x', now() + interval '1 hour', now() + interval '1 hour')`, user)
	exec(`INSERT INTO notify_outbox (channel, kind) VALUES ('webhook', 'test')`)

	rep, err := CheckRestore(ctx, pool, bmc, mfa)
	if err != nil {
		t.Fatal(err)
	}
	all := strings.Join(rep.Problems, "; ")
	if rep.SecretsOpened != 2 || !strings.Contains(all, "1 sessions") || !strings.Contains(all, "1 notifications") {
		t.Fatalf("before after-restore.sql: %+v", rep)
	}

	sql, err := os.ReadFile("../../../deploy/postgres/after-restore.sql")
	if err != nil {
		t.Fatal(err)
	}
	exec(strings.Replace(string(sql), `\set ON_ERROR_STOP on`, "", 1))
	rep, err = CheckRestore(ctx, pool, bmc, mfa)
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("after after-restore.sql: %+v %v", rep, err)
	}
	// The wrong key is found, not ignored.
	rep, err = CheckRestore(ctx, pool, hpke(), mfa)
	if err != nil || rep.SecretsFailed != 1 || len(rep.Problems) != 1 {
		t.Fatalf("wrong key: %+v %v", rep, err)
	}
}
