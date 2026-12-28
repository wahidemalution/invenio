package vault

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"os"
	"sync"
	"time"
)

// Client identities, as URI names in their certificates (scripts/vault-certs.sh).
const (
	IdentityAPI       = "spiffe://invenio-dcim/api"
	IdentityCollector = "spiffe://invenio-dcim/collector"
	serverName        = "vault"
)

// Files names the certificate, key and CA of one party.
type Files struct{ Cert, Key, CA string }

func (f Files) load() (tls.Certificate, *x509.CertPool, error) {
	cert, err := tls.LoadX509KeyPair(f.Cert, f.Key)
	if err != nil {
		return cert, nil, errors.New("vault certificate or key could not be loaded")
	}
	ca, err := os.ReadFile(f.CA)
	if err != nil {
		return cert, nil, errors.New("vault CA could not be read")
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return cert, nil, errors.New("vault CA file holds no certificate")
	}
	return cert, pool, nil
}

// expiry remembers when the certificates seen by this process expire.
type expiry struct {
	mu sync.Mutex
	m  map[string]time.Time
}

func (e *expiry) set(who string, at time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.m == nil {
		e.m = map[string]time.Time{}
	}
	e.m[who] = at
}

func (e *expiry) earliest() *time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out *time.Time
	for _, t := range e.m {
		if out == nil || t.Before(*out) {
			out = &t
		}
	}
	return out
}

// serverTLS accepts only clients whose certificate comes from our CA and
// names the given identity.
func serverTLS(f Files, identity string, seen *expiry) (*tls.Config, error) {
	cert, pool, err := f.load()
	if err != nil {
		return nil, err
	}
	seen.set("vault", cert.Leaf.NotAfter)
	return &tls.Config{
		MinVersion:             tls.VersionTLS13,
		Certificates:           []tls.Certificate{cert},
		ClientAuth:             tls.RequireAndVerifyClientCert,
		ClientCAs:              pool,
		SessionTicketsDisabled: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			leaf := cs.PeerCertificates[0]
			for _, u := range leaf.URIs {
				if u.String() == identity {
					seen.set(identity, leaf.NotAfter)
					return nil
				}
			}
			return errors.New("client certificate is for another role")
		},
	}, nil
}

func clientTLS(f Files) (*tls.Config, error) {
	cert, pool, err := f.load()
	if err != nil {
		return nil, err
	}
	return &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}, RootCAs: pool, ServerName: serverName}, nil
}
