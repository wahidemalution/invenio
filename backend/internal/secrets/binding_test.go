package secrets

import (
	"bytes"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func testHPKE(t *testing.T) *HPKEWrapper {
	t.Helper()
	pem, _, err := GenerateX25519PEM()
	if err != nil {
		t.Fatal(err)
	}
	k, err := ParseX25519PrivatePEM(pem)
	if err != nil {
		t.Fatal(err)
	}
	w, err := NewHPKEWrapper(k.PublicKey(), k)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func TestBoundEnvelopeOpensOnlyWithItsBinding(t *testing.T) {
	w := testHPKE(t)
	bind := bytes.Repeat([]byte{1}, 32)
	e, err := SealBound(w, uuid.New(), 1, PurposeBMCMonitor, bind, []byte("FAKE_PASSWORD_1"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := Open(w, e)
	if err != nil || string(got) != "FAKE_PASSWORD_1" {
		t.Fatalf("open: %q %v", got, err)
	}
	for name, b := range map[string][]byte{"another binding": bytes.Repeat([]byte{2}, 32), "no binding": nil} {
		c := *e
		c.Binding = b
		if _, err := Open(w, &c); !errors.Is(err, ErrDecrypt) {
			t.Errorf("%s: opened, err %v", name, err)
		}
	}
	if _, err := SealBound(w, uuid.New(), 1, PurposeBMCMonitor, []byte("short"), []byte("x")); err == nil {
		t.Error("a binding that is not 32 bytes was accepted")
	}
}

func TestRewrapKeepsBinding(t *testing.T) {
	from, to := testHPKE(t), testHPKE(t)
	e, err := SealBound(from, uuid.New(), 3, PurposeBMCMonitor, bytes.Repeat([]byte{7}, 32), []byte("FAKE_PASSWORD_2"))
	if err != nil {
		t.Fatal(err)
	}
	n, err := Rewrap(from, to, e)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := Open(to, n); err != nil || string(got) != "FAKE_PASSWORD_2" {
		t.Fatalf("after rewrap: %q %v", got, err)
	}
	if _, err := Open(from, n); err == nil {
		t.Fatal("the old key still opens it")
	}
	n.Binding = bytes.Repeat([]byte{8}, 32)
	if _, err := Open(to, n); err == nil {
		t.Fatal("rewrap lost the binding")
	}
}
