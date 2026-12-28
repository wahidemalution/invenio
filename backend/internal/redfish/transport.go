package redfish

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"syscall"
	"testing"
	"time"
)

const (
	TrustCA  = "ca"
	TrustPin = "pin"
)

var (
	ErrRedirect     = errors.New("redfish: redirect refused")
	ErrBodyTooLarge = errors.New("redfish: response body exceeds limit")
	ErrUnreachable  = errors.New("redfish: endpoint unreachable")
	errPinMismatch  = errors.New("redfish: certificate pin mismatch")
)

// TrustConfig is the operator-supplied TLS trust anchor (ADR-0007): a CA
// bundle (hostname verified) or the SPKI SHA-256 of the leaf certificate.
type TrustConfig struct {
	Mode       string
	CAPEM      []byte
	ServerName string // CA mode only; default is the IP address (IP SAN)
	PinSHA256  [32]byte
}

// Target is one enrolled BMC.
type Target struct {
	Addr netip.AddrPort
	TLS  TrustConfig
}

type TransportOptions struct {
	ConnectTimeout time.Duration
	TLSTimeout     time.Duration
	RequestTimeout time.Duration
	MaxBody        int64
	// AllowLoopbackInTests lets tests reach mock servers on 127.0.0.1. It
	// is honoured only inside a test binary (testing.Testing()).
	AllowLoopbackInTests bool
}

// DefaultTransportOptions are the starting values of plan section 8.1.
func DefaultTransportOptions() TransportOptions {
	return TransportOptions{ConnectTimeout: 3 * time.Second, TLSTimeout: 5 * time.Second, RequestTimeout: 10 * time.Second, MaxBody: 8 << 20}
}

// TLSError classifies a failed handshake without exposing certificate data.
type TLSError struct{ Reason string }

func (e *TLSError) Error() string { return "redfish: tls failed: " + e.Reason }

// NewTransport returns a client that can only reach t.Addr, over TLS with
// the configured trust, without proxies or redirects. The scope is checked
// now and again at every dial, so a CIDR removed later stops traffic.
func NewTransport(t Target, s Scope, o TransportOptions) (*http.Client, error) {
	allowLoop := o.AllowLoopbackInTests && testing.Testing()
	if err := validateTarget(t.Addr, s, allowLoop); err != nil {
		return nil, err
	}
	tlsCfg, err := tlsConfig(t)
	if err != nil {
		return nil, err
	}
	d := &net.Dialer{
		Timeout: o.ConnectTimeout,
		// Control runs with the address actually being connected.
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil {
				return ErrForbiddenAddress
			}
			ap = netip.AddrPortFrom(ap.Addr().Unmap(), ap.Port())
			if ap != t.Addr {
				return ErrOutOfScope
			}
			return validateTarget(ap, s, allowLoop)
		},
	}
	tr := &http.Transport{
		Proxy: nil, // never use ambient proxy settings for BMC traffic
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			ap, err := netip.ParseAddrPort(addr)
			if err != nil || ap != t.Addr {
				return nil, ErrOutOfScope
			}
			return d.DialContext(ctx, "tcp", addr)
		},
		TLSClientConfig:       tlsCfg,
		TLSHandshakeTimeout:   o.TLSTimeout,
		ForceAttemptHTTP2:     false,
		MaxConnsPerHost:       1,
		MaxIdleConns:          1,
		MaxIdleConnsPerHost:   1,
		IdleConnTimeout:       60 * time.Second,
		ResponseHeaderTimeout: o.RequestTimeout,
		DisableCompression:    true,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   o.RequestTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return ErrRedirect
		},
	}, nil
}

func tlsConfig(t Target) (*tls.Config, error) {
	// Go's default adds a post-quantum key share, which makes the ClientHello
	// too large for one packet. An iDRAC9 never answered it, so only classic
	// curves are offered. Certificate checks are the same either way.
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384}}
	switch t.TLS.Mode {
	case TrustCA:
		pool := x509.NewCertPool()
		if len(t.TLS.CAPEM) == 0 || !pool.AppendCertsFromPEM(t.TLS.CAPEM) {
			return nil, errors.New("redfish: CA bundle has no certificate")
		}
		cfg.RootCAs = pool
		cfg.ServerName = t.TLS.ServerName
		if cfg.ServerName == "" {
			cfg.ServerName = t.Addr.Addr().String()
		}
	case TrustPin:
		if t.TLS.PinSHA256 == ([32]byte{}) {
			return nil, errors.New("redfish: empty certificate pin")
		}
		pin := t.TLS.PinSHA256
		// Pin mode replaces chain and hostname verification with an exact
		// match on the leaf public key, verified out of band by the operator
		// (BMCs usually present self-signed certificates). The handshake
		// fails before any request if the key differs.
		cfg.InsecureSkipVerify = true
		cfg.VerifyConnection = func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errPinMismatch
			}
			got := sha256.Sum256(cs.PeerCertificates[0].RawSubjectPublicKeyInfo)
			if subtle.ConstantTimeCompare(got[:], pin[:]) != 1 {
				return errPinMismatch
			}
			return nil
		}
	default:
		return nil, fmt.Errorf("redfish: unknown TLS mode %q", t.TLS.Mode)
	}
	return cfg, nil
}

// Classify maps a transport error to a stable class: *TLSError,
// ErrRedirect, ErrOutOfScope, ErrForbiddenAddress, ErrBodyTooLarge or
// ErrUnreachable. Other errors pass through unchanged.
func Classify(err error) error {
	if err == nil {
		return nil
	}
	var se *SourceError
	if errors.As(err, &se) {
		return se
	}
	var (
		unknown  x509.UnknownAuthorityError
		hostname x509.HostnameError
		invalid  x509.CertificateInvalidError
		te       *TLSError
		rec      tls.RecordHeaderError
		alert    tls.AlertError
		verify   *tls.CertificateVerificationError
	)
	switch {
	case errors.As(err, &te):
		return te
	case errors.Is(err, ErrRedirect), errors.Is(err, ErrOutOfScope), errors.Is(err, ErrForbiddenAddress), errors.Is(err, ErrBodyTooLarge):
		for _, e := range []error{ErrRedirect, ErrOutOfScope, ErrForbiddenAddress, ErrBodyTooLarge} {
			if errors.Is(err, e) {
				return e
			}
		}
	case errors.Is(err, errPinMismatch):
		return &TLSError{Reason: "pin_mismatch"}
	case errors.As(err, &unknown):
		return &TLSError{Reason: "unknown_authority"}
	case errors.As(err, &hostname):
		return &TLSError{Reason: "hostname_mismatch"}
	case errors.As(err, &invalid):
		if invalid.Reason == x509.Expired {
			return &TLSError{Reason: "expired"}
		}
		return &TLSError{Reason: "invalid_certificate"}
	case errors.As(err, &verify), errors.As(err, &rec), errors.As(err, &alert):
		return &TLSError{Reason: "handshake"}
	}
	var ne net.Error
	if errors.As(err, &ne) || errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) {
		return ErrUnreachable
	}
	return err
}

// ReadLimited reads at most max bytes and fails if the body is longer.
func ReadLimited(body io.ReadCloser, max int64) ([]byte, error) {
	defer body.Close()
	b, err := io.ReadAll(io.LimitReader(body, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, ErrBodyTooLarge
	}
	return b, nil
}
