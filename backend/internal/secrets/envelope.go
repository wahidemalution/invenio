// Package secrets implements envelope encryption for BMC credentials and
// MFA seeds (plan section 7.1, ADR-0004).
//
// Each value gets a fresh random 256-bit data key (DEK). The value is sealed
// with AES-256-GCM under the DEK; the DEK is wrapped by a key-wrapping
// implementation:
//
//   - HPKEWrapper (BMC credentials): RFC 9180 HPKE, DHKEM(X25519),
//     HKDF-SHA256, AES-256-GCM. The API holds only the public key and can
//     encrypt but never decrypt. The collector holds the private key.
//   - AESWrapper (MFA seeds): AES-256-GCM with a symmetric KEK held only by
//     the API process.
//
// Associated data binds every ciphertext to its secret ID, version, purpose
// and key ID, so a ciphertext copied to another row fails to decrypt.
package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"

	"github.com/google/uuid"
)

type Purpose string

const (
	PurposeBMCMonitor Purpose = "bmc_monitor"
	PurposeBMCControl Purpose = "bmc_control"
	PurposeMFATOTP    Purpose = "mfa_totp"
)

func (p Purpose) Valid() bool {
	switch p {
	case PurposeBMCMonitor, PurposeBMCControl, PurposeMFATOTP:
		return true
	}
	return false
}

// ErrDecrypt is returned for every decryption failure (wrong key, tampered
// data, mismatched binding). It carries no detail by design.
var ErrDecrypt = errors.New("secret could not be decrypted")

// ErrNoPrivateKey is returned when a wrapper can only encrypt.
var ErrNoPrivateKey = errors.New("this process has no key to decrypt secrets")

// Envelope is the stored, encrypted form of one secret version.
type Envelope struct {
	ID         uuid.UUID
	Version    int32
	Purpose    Purpose
	Alg        string
	KeyID      string
	WrappedDEK []byte
	Nonce      []byte
	Ciphertext []byte
	// Binding is nil for the original format. A 32-byte value (a hash of
	// what the secret may be used for) must be the same when it is opened.
	Binding []byte
}

// KeyWrapper wraps and unwraps data keys.
type KeyWrapper interface {
	Alg() string
	KeyID() string
	WrapDEK(dek, aad []byte) ([]byte, error)
	// UnwrapDEK returns ErrNoPrivateKey for encrypt-only wrappers.
	UnwrapDEK(wrapped, aad []byte) ([]byte, error)
}

func associatedData(id uuid.UUID, version int32, purpose Purpose, keyID string, binding []byte) []byte {
	if binding != nil {
		return fmt.Appendf(nil, "invenio-dcim/v2|%s|%d|%s|%s|%x", id, version, purpose, keyID, binding)
	}
	return fmt.Appendf(nil, "invenio-dcim/v1|%s|%d|%s|%s", id, version, purpose, keyID)
}

// Seal encrypts plaintext into a new envelope.
func Seal(w KeyWrapper, id uuid.UUID, version int32, purpose Purpose, plaintext []byte) (*Envelope, error) {
	return seal(w, id, version, purpose, nil, plaintext)
}

// SealBound is Seal with a 32-byte binding that is authenticated together
// with the ciphertext (ADR-0018).
func SealBound(w KeyWrapper, id uuid.UUID, version int32, purpose Purpose, binding, plaintext []byte) (*Envelope, error) {
	if len(binding) != 32 {
		return nil, errors.New("binding must be 32 bytes")
	}
	return seal(w, id, version, purpose, binding, plaintext)
}

func seal(w KeyWrapper, id uuid.UUID, version int32, purpose Purpose, binding, plaintext []byte) (*Envelope, error) {
	if !purpose.Valid() {
		return nil, fmt.Errorf("invalid purpose %q", purpose)
	}
	if version < 1 {
		return nil, errors.New("version must be positive")
	}
	dek := make([]byte, 32)
	if _, err := rand.Read(dek); err != nil {
		return nil, err
	}
	defer clear(dek)

	aad := associatedData(id, version, purpose, w.KeyID(), binding)
	gcm, err := newGCM(dek)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	ct := gcm.Seal(nil, nonce, plaintext, aad)

	wrapped, err := w.WrapDEK(dek, aad)
	if err != nil {
		return nil, err
	}
	return &Envelope{
		ID: id, Version: version, Purpose: purpose,
		Alg: w.Alg(), KeyID: w.KeyID(),
		WrappedDEK: wrapped, Nonce: nonce, Ciphertext: ct, Binding: binding,
	}, nil
}

// Open decrypts an envelope. Any failure returns ErrDecrypt (or
// ErrNoPrivateKey) without detail. The caller must clear the result after use.
func Open(w KeyWrapper, e *Envelope) ([]byte, error) {
	if e.Alg != w.Alg() || e.KeyID != w.KeyID() {
		return nil, ErrDecrypt
	}
	aad := associatedData(e.ID, e.Version, e.Purpose, e.KeyID, e.Binding)
	dek, err := w.UnwrapDEK(e.WrappedDEK, aad)
	if err != nil {
		if errors.Is(err, ErrNoPrivateKey) {
			return nil, err
		}
		return nil, ErrDecrypt
	}
	defer clear(dek)
	gcm, err := newGCM(dek)
	if err != nil {
		return nil, ErrDecrypt
	}
	if len(e.Nonce) != gcm.NonceSize() {
		return nil, ErrDecrypt
	}
	pt, err := gcm.Open(nil, e.Nonce, e.Ciphertext, aad)
	if err != nil {
		return nil, ErrDecrypt
	}
	return pt, nil
}

// Rewrap moves an envelope to a new key without touching its ciphertext
// (KEK rotation, plan section 7.1). from must be able to decrypt.
func Rewrap(from, to KeyWrapper, e *Envelope) (*Envelope, error) {
	if e.Alg != from.Alg() || e.KeyID != from.KeyID() {
		return nil, ErrDecrypt
	}
	oldAAD := associatedData(e.ID, e.Version, e.Purpose, e.KeyID, e.Binding)
	dek, err := from.UnwrapDEK(e.WrappedDEK, oldAAD)
	if err != nil {
		return nil, ErrDecrypt
	}
	defer clear(dek)

	// The data ciphertext is bound to the old key ID, so it is re-sealed
	// under the same DEK with the new binding.
	gcm, err := newGCM(dek)
	if err != nil {
		return nil, ErrDecrypt
	}
	pt, err := gcm.Open(nil, e.Nonce, e.Ciphertext, oldAAD)
	if err != nil {
		return nil, ErrDecrypt
	}
	defer clear(pt)
	newAAD := associatedData(e.ID, e.Version, e.Purpose, to.KeyID(), e.Binding)
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	wrapped, err := to.WrapDEK(dek, newAAD)
	if err != nil {
		return nil, err
	}
	return &Envelope{
		ID: e.ID, Version: e.Version, Purpose: e.Purpose,
		Alg: to.Alg(), KeyID: to.KeyID(),
		WrappedDEK: wrapped, Nonce: nonce, Ciphertext: gcm.Seal(nil, nonce, pt, newAAD), Binding: e.Binding,
	}, nil
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
