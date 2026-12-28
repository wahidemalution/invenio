package vault

import (
	"errors"
	"os"
	"strings"

	"invenio/backend/internal/secrets"
)

// Keys opens credentials with the current key, or with the previous one
// while a key rotation is in progress.
type Keys struct {
	current *secrets.HPKEWrapper
	byID    map[string]*secrets.HPKEWrapper
}

func NewKeys(current *secrets.HPKEWrapper, previous ...*secrets.HPKEWrapper) *Keys {
	k := &Keys{current: current, byID: map[string]*secrets.HPKEWrapper{current.KeyID(): current}}
	for _, p := range previous {
		k.byID[p.KeyID()] = p
	}
	return k
}

func (k *Keys) open(e *secrets.Envelope) ([]byte, error) {
	w := k.byID[e.KeyID]
	if w == nil {
		return nil, secrets.ErrDecrypt
	}
	return secrets.Open(w, e)
}

// LoadPrivateKey reads an X25519 key file.
func LoadPrivateKey(path string) (*secrets.HPKEWrapper, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("vault private key could not be read")
	}
	defer clear(b)
	priv, err := secrets.ParseX25519PrivatePEM(b)
	if err != nil {
		return nil, err
	}
	return secrets.NewHPKEWrapper(priv.PublicKey(), priv)
}

// LoadPublicKey reads the key the API seals with.
func LoadPublicKey(path string) (*secrets.HPKEWrapper, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("vault public key could not be read")
	}
	pub, err := secrets.ParseX25519PublicPEM(b)
	if err != nil {
		return nil, err
	}
	return secrets.NewHPKEWrapper(pub, nil)
}

// LoadKeys reads the current key and, when its file is not empty, the
// previous one.
func LoadKeys(currentPath, previousPath string) (*Keys, error) {
	cur, err := LoadPrivateKey(currentPath)
	if err != nil {
		return nil, err
	}
	if previousPath == "" {
		return NewKeys(cur), nil
	}
	b, err := os.ReadFile(previousPath)
	if err != nil {
		return nil, errors.New("previous vault key could not be read")
	}
	empty := strings.TrimSpace(string(b)) == ""
	clear(b)
	if empty {
		return NewKeys(cur), nil
	}
	prev, err := LoadPrivateKey(previousPath)
	if err != nil {
		return nil, err
	}
	return NewKeys(cur, prev), nil
}
