package auth

import (
	"bytes"
	"context"
	"encoding/hex"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestArgon2HashAndVerify(t *testing.T) {
	h := NewHasher(TestArgon2, 2)
	ctx := context.Background()
	enc, err := h.Hash(ctx, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(enc, "$argon2id$v=19$m=1024,t=1,p=1$") {
		t.Fatalf("unexpected encoding %q", enc)
	}
	if ok, _ := h.Verify(ctx, "correct horse battery", enc); !ok {
		t.Fatal("correct password rejected")
	}
	if ok, _ := h.Verify(ctx, "wrong horse battery!", enc); ok {
		t.Fatal("wrong password accepted")
	}
	enc2, _ := h.Hash(ctx, "correct horse battery")
	if enc == enc2 {
		t.Fatal("salt not random")
	}
	if ok, err := h.Verify(ctx, "anything at all", ""); ok || err != nil {
		t.Fatal("unknown user path must return false without error")
	}
}

func TestPasswordPolicy(t *testing.T) {
	h := NewHasher(TestArgon2, 1)
	if _, err := h.Hash(context.Background(), "short"); err != ErrWeakPassword {
		t.Fatalf("got %v", err)
	}
	if _, err := h.Hash(context.Background(), strings.Repeat("a", 257)); err != ErrWeakPassword {
		t.Fatalf("got %v", err)
	}
}

func TestTamperedHashParametersRejected(t *testing.T) {
	h := NewHasher(TestArgon2, 1)
	bad := []string{
		"$argon2id$v=19$m=99999999,t=1,p=1$c2FsdHNhbHRzYWx0c2FsdA$" + strings.Repeat("A", 43),
		"$argon2i$v=19$m=1024,t=1,p=1$c2FsdHNhbHRzYWx0c2FsdA$" + strings.Repeat("A", 43),
		"plaintext",
	}
	for _, enc := range bad {
		if ok, err := h.Verify(context.Background(), "whatever password", enc); ok || err == nil {
			t.Errorf("accepted malformed hash %q", enc)
		}
	}
}

func TestNeedsRehash(t *testing.T) {
	weak := NewHasher(TestArgon2, 1)
	enc, _ := weak.Hash(context.Background(), "correct horse battery")
	if !NewHasher(Argon2Params{MemoryKiB: 2048, Iterations: 1, Parallelism: 1}, 1).NeedsRehash(enc) {
		t.Error("stronger params should require rehash")
	}
	if weak.NeedsRehash(enc) {
		t.Error("same params should not require rehash")
	}
}

func TestHasherRespectsContextWhenSaturated(t *testing.T) {
	h := NewHasher(TestArgon2, 1)
	h.sem <- struct{}{} // occupy the only slot
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := h.Verify(ctx, "x", ""); err == nil {
		t.Fatal("expected context error while saturated")
	}
}

// RFC 6238 Appendix B test vectors (SHA-1, 8 digits truncated to 6).
func TestTOTPRFCVectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	vectors := map[int64]string{
		59:          "287082",
		1111111109:  "081804",
		1111111111:  "050471",
		1234567890:  "005924",
		2000000000:  "279037",
		20000000000: "353130",
	}
	for ts, want := range vectors {
		if got := hotp(secret, uint64(ts/30)); got != want {
			t.Errorf("t=%d got %s want %s", ts, got, want)
		}
	}
}

func TestTOTPVerifySkewAndReplay(t *testing.T) {
	secret, _ := NewTOTPSecret()
	now := time.Unix(1_800_000_000, 0)
	step := now.Unix() / 30
	code := hotp(secret, uint64(step))

	got, ok := VerifyTOTP(secret, code, now, 0)
	if !ok || got != step {
		t.Fatalf("current code rejected")
	}
	if _, ok := VerifyTOTP(secret, code, now, step); ok {
		t.Fatal("replayed code accepted")
	}
	prev := hotp(secret, uint64(step-1))
	if _, ok := VerifyTOTP(secret, prev, now, 0); !ok {
		t.Fatal("one step drift rejected")
	}
	old := hotp(secret, uint64(step-3))
	if _, ok := VerifyTOTP(secret, old, now, 0); ok {
		t.Fatal("stale code accepted")
	}
	if _, ok := VerifyTOTP(secret, "12345", now, 0); ok {
		t.Fatal("short code accepted")
	}
}

func TestTOTPURI(t *testing.T) {
	uri := TOTPURI("Invenio", "admin", []byte("12345678901234567890"))
	if !strings.HasPrefix(uri, "otpauth://totp/Invenio:admin?") || !strings.Contains(uri, "secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ") {
		t.Errorf("unexpected uri %s", uri)
	}
}

func TestRecoveryCodes(t *testing.T) {
	codes, err := NewRecoveryCodes()
	if err != nil || len(codes) != 10 {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, c := range codes {
		if len(c) != 11 || c[5] != '-' || seen[c] {
			t.Errorf("bad or duplicate code %q", c)
		}
		seen[c] = true
	}
	if !bytes.Equal(HashRecoveryCode(codes[0]), HashRecoveryCode(" "+strings.ToLower(strings.ReplaceAll(codes[0], "-", ""))+" ")) {
		t.Error("recovery code normalisation failed")
	}
	if hex.EncodeToString(HashRecoveryCode(codes[0])) == codes[0] {
		t.Error("hash equals code")
	}
}

func TestScopes(t *testing.T) {
	siteA, siteB := uuid.New(), uuid.New()
	p := &Principal{Grants: []Grant{
		{Permission: PermInventoryRead, SiteID: &siteA},
		{Permission: PermUsersManage},
	}}
	if !p.Can(PermInventoryRead, siteA) {
		t.Error("site grant not honoured")
	}
	if p.Can(PermInventoryRead, siteB) {
		t.Error("site grant leaked to other site")
	}
	if p.Can(PermInventoryRead, uuid.Nil) {
		t.Error("site grant treated as global")
	}
	if !p.Can(PermUsersManage, siteB) || !p.Can(PermUsersManage, uuid.Nil) {
		t.Error("global grant not honoured")
	}
	if p.Can(PermPowerRequest, siteA) {
		t.Error("default deny violated")
	}
	var nilP *Principal
	if nilP.Can(PermInventoryRead, siteA) {
		t.Error("nil principal allowed")
	}
}
