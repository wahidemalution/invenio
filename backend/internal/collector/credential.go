package collector

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/store"
	"invenio/backend/internal/vault"
)

// Vault releases one credential at a time (ADR-0018).
type Vault interface {
	Release(ctx context.Context, id uuid.UUID, version int32, purpose string) (*vault.Released, error)
}

var errTargetMismatch = errors.New("the vault has another address for this credential")

func endpointTarget(e store.CollectorEndpointRow) vault.Target {
	return vault.Target{Host: e.Host, Port: e.Port, TLSMode: e.TlsMode, CAPEM: e.TlsCaPem, ServerName: e.TlsServerName, PinSHA256: vault.PinHex(e.TlsPinSha256)}
}

// loginSource asks the vault for the password at each login. The address the
// session talks to came from the application's database; if the vault, which
// sealed the password for one address and one TLS trust, names another, the
// password is thrown away and no login is sent.
func loginSource(v Vault, e store.CollectorEndpointRow, cred store.BmcCredential, purpose string) redfish.LoginSource {
	return func(ctx context.Context) (redfish.Login, error) {
		r, err := v.Release(ctx, cred.SecretID, cred.CurrentVersion, purpose)
		if err != nil {
			return redfish.Login{}, err
		}
		if !r.Target.Equal(endpointTarget(e)) {
			clear(r.Password)
			return redfish.Login{}, errTargetMismatch
		}
		return redfish.Login{Username: r.Username, Password: r.Password}, nil
	}
}

// sourceCode names why a login could not be fetched; "" when err is
// something else.
func sourceCode(err error) string {
	var se *redfish.SourceError
	if !errors.As(err, &se) {
		return ""
	}
	switch {
	case errors.Is(se, errTargetMismatch), errors.Is(se, vault.ErrVersion):
		return "target_mismatch"
	case errors.Is(se, vault.ErrLimited):
		return "release_limited"
	case errors.Is(se, vault.ErrUnreadable), errors.Is(se, vault.ErrNotFound), errors.Is(se, vault.ErrRetired), errors.Is(se, vault.ErrNotActive):
		return "credential_unreadable"
	}
	return "vault_unavailable"
}
