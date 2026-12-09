package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hpke"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"strings"
)

const (
	AlgHPKE = "A256GCM+HPKE-X25519-HKDFSHA256-A256GCM"
	AlgAES  = "A256GCM+A256GCMKW"
)

// HPKEWrapper wraps DEKs to an X25519 public key. With a nil private key it
// is encrypt-only.
type HPKEWrapper struct {
	pub   hpke.PublicKey
	priv  hpke.PrivateKey
	keyID string
}

func keyIDFor(material []byte) string {
	sum := sha256.Sum256(material)
	return hex.EncodeToString(sum[:8])
}

// NewHPKEWrapper builds a wrapper from an X25519 public key and an optional
// private key.
func NewHPKEWrapper(pub *ecdh.PublicKey, priv *ecdh.PrivateKey) (*HPKEWrapper, error) {
	if pub == nil || pub.Curve() != ecdh.X25519() {
		return nil, errors.New("HPKE wrapper requires an X25519 public key")
	}
	pk, err := hpke.NewDHKEMPublicKey(pub)
	if err != nil {
		return nil, err
	}
	w := &HPKEWrapper{pub: pk, keyID: keyIDFor(pub.Bytes())}
	if priv != nil {
		if !priv.PublicKey().Equal(pub) {
			return nil, errors.New("private key does not match public key")
		}
		sk, err := hpke.NewDHKEMPrivateKey(priv)
		if err != nil {
			return nil, err
		}
		w.priv = sk
	}
	return w, nil
}

func (w *HPKEWrapper) Alg() string   { return AlgHPKE }
func (w *HPKEWrapper) KeyID() string { return w.keyID }

func (w *HPKEWrapper) WrapDEK(dek, aad []byte) ([]byte, error) {
	return hpke.Seal(w.pub, hpke.HKDFSHA256(), hpke.AES256GCM(), aad, dek)
}

func (w *HPKEWrapper) UnwrapDEK(wrapped, aad []byte) ([]byte, error) {
	if w.priv == nil {
		return nil, ErrNoPrivateKey
	}
	return hpke.Open(w.priv, hpke.HKDFSHA256(), hpke.AES256GCM(), aad, wrapped)
}

// AESWrapper wraps DEKs with a symmetric 256-bit KEK (AES-256-GCM).
type AESWrapper struct {
	gcm   cipher.AEAD
	keyID string
}

func NewAESWrapper(kek []byte) (*AESWrapper, error) {
	if len(kek) != 32 {
		return nil, errors.New("KEK must be 32 bytes")
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	// The key ID is derived from a hash of the key, never the key itself.
	return &AESWrapper{gcm: gcm, keyID: keyIDFor(append([]byte("aes-kek|"), kek...))}, nil
}

func (w *AESWrapper) Alg() string   { return AlgAES }
func (w *AESWrapper) KeyID() string { return w.keyID }

func (w *AESWrapper) WrapDEK(dek, aad []byte) ([]byte, error) {
	nonce := make([]byte, w.gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return w.gcm.Seal(nonce, nonce, dek, aad), nil
}

func (w *AESWrapper) UnwrapDEK(wrapped, aad []byte) ([]byte, error) {
	n := w.gcm.NonceSize()
	if len(wrapped) < n {
		return nil, ErrDecrypt
	}
	return w.gcm.Open(nil, wrapped[:n], wrapped[n:], aad)
}

// ParseX25519PublicPEM parses a PKIX "PUBLIC KEY" PEM block.
func ParseX25519PublicPEM(b []byte) (*ecdh.PublicKey, error) {
	block, _ := pem.Decode(b)
	if block == nil || block.Type != "PUBLIC KEY" {
		return nil, errors.New("expected PEM PUBLIC KEY")
	}
	k, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, errors.New("public key could not be parsed")
	}
	pub, ok := k.(*ecdh.PublicKey)
	if !ok || pub.Curve() != ecdh.X25519() {
		return nil, errors.New("public key is not X25519")
	}
	return pub, nil
}

// ParseX25519PrivatePEM parses a PKCS#8 "PRIVATE KEY" PEM block.
func ParseX25519PrivatePEM(b []byte) (*ecdh.PrivateKey, error) {
	block, _ := pem.Decode(b)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("expected PEM PRIVATE KEY")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, errors.New("private key could not be parsed")
	}
	priv, ok := k.(*ecdh.PrivateKey)
	if !ok || priv.Curve() != ecdh.X25519() {
		return nil, errors.New("private key is not X25519")
	}
	return priv, nil
}

// ParseKEK decodes a base64 32-byte symmetric key file.
func ParseKEK(b []byte) ([]byte, error) {
	k, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(k) != 32 {
		return nil, errors.New("KEK must be base64 of exactly 32 bytes")
	}
	return k, nil
}

// GenerateX25519PEM creates a new key pair as PEM (used by tests and the
// key generation command).
func GenerateX25519PEM() (privPEM, pubPEM []byte, err error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, nil, err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(priv.PublicKey())
	if err != nil {
		return nil, nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER}), nil
}
