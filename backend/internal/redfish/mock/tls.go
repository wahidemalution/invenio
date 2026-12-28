package mock

import (
	"crypto/tls"

	"invenio/backend/internal/redfish/testpki"
)

func tlsConfig(p *testpki.PKI) *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{p.Leaf}}
}

// TLSConfig is used by the mockbmc binary.
func TLSConfig(p *testpki.PKI) *tls.Config { return tlsConfig(p) }
