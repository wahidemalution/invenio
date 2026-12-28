package secrets

import (
	"bytes"
	"crypto/rand"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func hpkePair(t *testing.T) (encryptOnly, full *HPKEWrapper) {
	t.Helper()
	privPEM, pubPEM, err := GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	pub, err := ParseX25519PublicPEM(pubPEM)
	if err != nil {
		t.Fatal(err)
	}
	priv, err := ParseX25519PrivatePEM(privPEM)
	if err != nil {
		t.Fatal(err)
	}
	encryptOnly, err = NewHPKEWrapper(pub, nil)
	if err != nil {
		t.Fatal(err)
	}
	full, err = NewHPKEWrapper(pub, priv)
	if err != nil {
		t.Fatal(err)
	}
	return encryptOnly, full
}

func aesWrapper(t *testing.T) *AESWrapper {
	t.Helper()
	k := make([]byte, 32)
	_, _ = rand.Read(k)
	w, err := NewAESWrapper(k)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func TestHPKERoundTripAPICannotDecrypt(t *testing.T) {
	api, collector := hpkePair(t)
	id := uuid.New()
	secret := []byte("FAKE_PASSWORD_1")

	env, err := Seal(api, id, 1, PurposeBMCMonitor, secret)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(env.Ciphertext, secret) || bytes.Contains(env.WrappedDEK, secret) {
		t.Fatal("plaintext visible in envelope")
	}
	if _, err := Open(api, env); !errors.Is(err, ErrNoPrivateKey) {
		t.Fatalf("encrypt-only wrapper decrypted or wrong error: %v", err)
	}
	got, err := Open(collector, env)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, secret) {
		t.Fatalf("got %q", got)
	}
}

// T17: wrong KEK or tampered ciphertext fails closed.
func TestTamperAndWrongKeyFailClosed(t *testing.T) {
	_, collector := hpkePair(t)
	_, otherCollector := hpkePair(t)
	mfa := aesWrapper(t)

	for name, w := range map[string]KeyWrapper{"hpke": collector, "aes": mfa} {
		t.Run(name, func(t *testing.T) {
			purpose := PurposeBMCMonitor
			if name == "aes" {
				purpose = PurposeMFATOTP
			}
			env, err := Seal(w, uuid.New(), 1, purpose, []byte("FAKE_SECRET"))
			if err != nil {
				t.Fatal(err)
			}
			mutations := map[string]func(e Envelope) Envelope{
				"ciphertext bit": func(e Envelope) Envelope { e.Ciphertext = flip(e.Ciphertext); return e },
				"wrapped dek":    func(e Envelope) Envelope { e.WrappedDEK = flip(e.WrappedDEK); return e },
				"nonce":          func(e Envelope) Envelope { e.Nonce = flip(e.Nonce); return e },
				"other id":       func(e Envelope) Envelope { e.ID = uuid.New(); return e },
				"other version":  func(e Envelope) Envelope { e.Version++; return e },
				"other purpose":  func(e Envelope) Envelope { e.Purpose = PurposeBMCControl; return e },
				"other key id":   func(e Envelope) Envelope { e.KeyID = "0000000000000000"; return e },
				"short nonce":    func(e Envelope) Envelope { e.Nonce = e.Nonce[:4]; return e },
			}
			for mname, mutate := range mutations {
				m := mutate(*env)
				if _, err := Open(w, &m); !errors.Is(err, ErrDecrypt) {
					t.Errorf("%s: got %v, want ErrDecrypt", mname, err)
				}
			}
		})
	}

	env, _ := Seal(collector, uuid.New(), 1, PurposeBMCMonitor, []byte("FAKE_SECRET"))
	if _, err := Open(otherCollector, env); !errors.Is(err, ErrDecrypt) {
		t.Errorf("wrong private key: got %v", err)
	}
	if _, err := Open(mfa, env); !errors.Is(err, ErrDecrypt) {
		t.Errorf("wrong algorithm: got %v", err)
	}
}

func flip(b []byte) []byte {
	c := bytes.Clone(b)
	c[len(c)-1] ^= 0x01
	return c
}

func TestRewrapToNewKey(t *testing.T) {
	_, oldKey := hpkePair(t)
	_, newKey := hpkePair(t)
	env, err := Seal(oldKey, uuid.New(), 3, PurposeBMCControl, []byte("FAKE_PASSWORD_2"))
	if err != nil {
		t.Fatal(err)
	}
	moved, err := Rewrap(oldKey, newKey, env)
	if err != nil {
		t.Fatal(err)
	}
	if moved.KeyID == env.KeyID {
		t.Fatal("key id unchanged")
	}
	got, err := Open(newKey, moved)
	if err != nil || string(got) != "FAKE_PASSWORD_2" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := Open(oldKey, moved); err == nil {
		t.Fatal("old key still opens rewrapped envelope")
	}
}

func TestSealValidation(t *testing.T) {
	w := aesWrapper(t)
	if _, err := Seal(w, uuid.New(), 1, Purpose("other"), []byte("x")); err == nil {
		t.Error("invalid purpose accepted")
	}
	if _, err := Seal(w, uuid.New(), 0, PurposeMFATOTP, []byte("x")); err == nil {
		t.Error("version 0 accepted")
	}
}

func TestKeyParsing(t *testing.T) {
	if _, err := ParseKEK([]byte("c2hvcnQ=")); err == nil {
		t.Error("short KEK accepted")
	}
	if _, err := ParseX25519PublicPEM([]byte("not pem")); err == nil {
		t.Error("garbage public key accepted")
	}
	privPEM, pubPEM, _ := GenerateX25519PEM()
	if _, err := ParseX25519PublicPEM(privPEM); err == nil {
		t.Error("private PEM accepted as public")
	}
	_, otherPub, _ := GenerateX25519PEM()
	pub, _ := ParseX25519PublicPEM(otherPub)
	priv, _ := ParseX25519PrivatePEM(privPEM)
	if _, err := NewHPKEWrapper(pub, priv); err == nil {
		t.Error("mismatched key pair accepted")
	}
	_ = pubPEM
}

func TestKeyIDDoesNotRevealKey(t *testing.T) {
	k := bytes.Repeat([]byte{0x42}, 32)
	w, _ := NewAESWrapper(k)
	if len(w.KeyID()) != 16 || bytes.Contains([]byte(w.KeyID()), []byte("4242")) {
		t.Errorf("suspicious key id %q", w.KeyID())
	}
}
