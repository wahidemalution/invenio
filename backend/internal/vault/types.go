// Package vault keeps BMC credentials in a process and database of their own
// (ADR-0018). The API may store and manage credentials but has no way to read
// a password back. The collector may ask for one credential at a time and can
// do nothing else. Each caller has its own listener and client certificate.
package vault

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net/netip"
	"time"

	"github.com/google/uuid"

	"invenio/backend/internal/bmc"
	"invenio/backend/internal/secrets"
)

const (
	StatusStaged    = "staged"
	StatusAvailable = "available"
	StatusInUse     = "in_use"
	StatusRetired   = "retired"

	PurposeTest = "test"
	PurposePoll = "poll"
)

// Target is the only place a credential may be sent to.
type Target struct {
	Host       netip.Addr `json:"host"`
	Port       int32      `json:"port"`
	TLSMode    string     `json:"tls_mode"`
	CAPEM      *string    `json:"ca_pem,omitempty"`
	ServerName *string    `json:"server_name,omitempty"`
	PinSHA256  *string    `json:"pin_sha256,omitempty"` // lower-case hex
}

// PinHex converts a stored 32-byte pin; nil stays nil.
func PinHex(pin []byte) *string {
	if len(pin) != 32 {
		return nil
	}
	s := bmc.HexPin([32]byte(pin))
	return &s
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (t Target) valid() bool {
	if !t.Host.IsValid() || t.Host.Zone() != "" || t.Port < 1 || t.Port > 65535 {
		return false
	}
	switch t.TLSMode {
	case "ca":
		if t.CAPEM == nil || t.PinSHA256 != nil {
			return false
		}
		_, err := bmc.ParseCAPEM(*t.CAPEM)
		return err == nil
	case "pin":
		if t.PinSHA256 == nil || t.CAPEM != nil || t.ServerName != nil {
			return false
		}
		p, err := bmc.ParsePin(*t.PinSHA256)
		return err == nil && bmc.HexPin(p) == *t.PinSHA256
	}
	return false
}

// Binding hashes the target and the username. It is authenticated with the
// ciphertext, so changing either makes the password unreadable. Each field is
// preceded by its length: no two inputs give the same bytes.
func Binding(t Target, username string) []byte {
	h := sha256.New()
	put := func(s string) {
		var n [8]byte
		binary.BigEndian.PutUint64(n[:], uint64(len(s)))
		h.Write(n[:])
		h.Write([]byte(s))
	}
	put("invenio-vault/target/v1")
	put(username)
	put(t.Host.String())
	var port [8]byte
	binary.BigEndian.PutUint64(port[:], uint64(t.Port))
	h.Write(port[:])
	put(t.TLSMode)
	put(str(t.CAPEM))
	put(str(t.ServerName))
	put(str(t.PinSHA256))
	return h.Sum(nil)
}

// BindingHex is Binding in the form Meta carries it.
func BindingHex(t Target, username string) string { return hex.EncodeToString(Binding(t, username)) }

// Equal reports whether two targets lead to the same place with the same
// trust.
func (t Target) Equal(o Target) bool {
	return string(Binding(t, "")) == string(Binding(o, ""))
}

// Sealed is a password only the vault can open.
type Sealed struct {
	Alg        string `json:"alg"`
	KeyID      string `json:"key_id"`
	WrappedDEK []byte `json:"wrapped_dek"`
	Nonce      []byte `json:"nonce"`
	Ciphertext []byte `json:"ciphertext"`
}

// SealPassword encrypts a password for the vault, bound to its target.
func SealPassword(w secrets.KeyWrapper, id uuid.UUID, version int32, t Target, username string, password []byte) (Sealed, error) {
	e, err := secrets.SealBound(w, id, version, secrets.PurposeBMCMonitor, Binding(t, username), password)
	if err != nil {
		return Sealed{}, err
	}
	return Sealed{Alg: e.Alg, KeyID: e.KeyID, WrappedDEK: e.WrappedDEK, Nonce: e.Nonce, Ciphertext: e.Ciphertext}, nil
}

func (s Sealed) envelope(id uuid.UUID, version int32, t Target, username string) *secrets.Envelope {
	return &secrets.Envelope{ID: id, Version: version, Purpose: secrets.PurposeBMCMonitor, Alg: s.Alg, KeyID: s.KeyID,
		WrappedDEK: s.WrappedDEK, Nonce: s.Nonce, Ciphertext: s.Ciphertext, Binding: Binding(t, username)}
}

// Credential is one credential as the API stores it.
type Credential struct {
	ID       uuid.UUID `json:"id"`
	Label    string    `json:"label"`
	SiteID   uuid.UUID `json:"site_id"`
	Username string    `json:"username"`
	Version  int32     `json:"version"`
	Target   Target    `json:"target"`
	Sealed   Sealed    `json:"sealed"`
}

// Meta is what the vault tells the API about a credential.
type Meta struct {
	ID              uuid.UUID  `json:"id"`
	Status          string     `json:"status"`
	Version         int32      `json:"version"`
	DeviceID        *uuid.UUID `json:"device_id"`
	FirstReleasedAt *time.Time `json:"first_released_at"`
	// Binding is the hash of address, trust and username. It lets the
	// application notice that its own copy differs; it opens nothing.
	Binding string `json:"binding"`
}

type Activation struct {
	ID       uuid.UUID `json:"id"`
	Label    string    `json:"label"`
	DeviceID uuid.UUID `json:"device_id"`
}

type AccessEntry struct {
	ID       int64      `json:"id"`
	At       time.Time  `json:"at"`
	Caller   string     `json:"caller"`
	Action   string     `json:"action"`
	Result   string     `json:"result"`
	DeviceID *uuid.UUID `json:"device_id"`
	Version  *int32     `json:"version"`
	Purpose  *string    `json:"purpose"`
	Actor    *uuid.UUID `json:"actor"`
}

type Status struct {
	RefusedLastHour int        `json:"refused_last_hour"`
	LastBackupAt    *time.Time `json:"last_backup_at"`
	BackupFailed    bool       `json:"backup_failed"`
	InstalledAt     time.Time  `json:"installed_at"`
	CertExpiresAt   *time.Time `json:"cert_expires_at"` // earliest of the certificates in use
}

// Released is the only message that carries a password.
type Released struct {
	Username string `json:"username"`
	Password []byte `json:"password"`
	Target   Target `json:"target"`
}

// Error is a refusal with a stable code.
type Error struct {
	Code   string `json:"code"`
	status int
}

func (e *Error) Error() string { return "vault: " + e.Code }

func (e *Error) Is(target error) bool {
	t, ok := target.(*Error)
	return ok && t.Code == e.Code
}

var (
	ErrNotFound    = &Error{"not_found", 404}
	ErrInvalid     = &Error{"invalid", 422}
	ErrUnreadable  = &Error{"unreadable", 422}
	ErrExists      = &Error{"exists", 409}
	ErrInUse       = &Error{"credential_in_use", 409}
	ErrRetired     = &Error{"credential_retired", 409}
	ErrNotActive   = &Error{"credential_not_active", 409}
	ErrDeviceTaken = &Error{"device_has_credential", 409}
	ErrVersion     = &Error{"version_conflict", 409}
	ErrLimited     = &Error{"release_limited", 429}

	// ErrUnavailable means the vault could not be asked.
	ErrUnavailable = errors.New("vault: unavailable")
)
