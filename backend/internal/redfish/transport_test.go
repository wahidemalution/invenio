package redfish

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"invenio/backend/internal/redfish/testpki"
)

var loopback = netip.MustParseAddr("127.0.0.1")

// tlsServer starts an HTTPS server on 127.0.0.1 with a leaf from p.
func tlsServer(t *testing.T, p *testpki.PKI, h http.Handler) (*httptest.Server, netip.AddrPort) {
	t.Helper()
	s := httptest.NewUnstartedServer(h)
	s.TLS = &tls.Config{Certificates: []tls.Certificate{p.Leaf}}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s, netip.MustParseAddrPort(s.Listener.Addr().String())
}

func newPKI(t *testing.T) *testpki.PKI {
	t.Helper()
	p, err := testpki.New(loopback)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func loopScope(ap netip.AddrPort) Scope {
	return StaticScope([]netip.Prefix{netip.PrefixFrom(ap.Addr(), 32)}, ap.Port())
}

func testOpts() TransportOptions {
	o := DefaultTransportOptions()
	o.AllowLoopbackInTests = true
	return o
}

func get(t *testing.T, c *http.Client, ap netip.AddrPort, path string) (*http.Response, error) {
	t.Helper()
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, BaseURL(ap).String()+path, nil)
	return c.Do(req)
}

func ok() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, `{}`) })
}

func TestCAWithIPSANOK(t *testing.T) {
	p := newPKI(t)
	_, ap := tlsServer(t, p, ok())
	c, err := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustCA, CAPEM: p.CAPEM}}, loopScope(ap), testOpts())
	if err != nil {
		t.Fatal(err)
	}
	resp, err := get(t, c, ap, "/redfish/v1")
	if err != nil {
		t.Fatalf("trusted CA refused: %v", err)
	}
	resp.Body.Close()
}

// oneSegment stands in for a BMC whose TLS stack never answers a ClientHello
// that does not fit one Ethernet frame, as a real iDRAC9 did.
type oneSegment struct{ net.Listener }

type peeked struct {
	net.Conn
	r io.Reader
}

func (c peeked) Read(b []byte) (int, error) { return c.r.Read(b) }

func (l oneSegment) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		head := make([]byte, 5) // TLS record header; the last two bytes are its length
		if _, err := io.ReadFull(c, head); err == nil && int(head[3])<<8+int(head[4]) <= 1400 {
			return peeked{c, io.MultiReader(bytes.NewReader(head), c)}, nil
		}
		defer c.Close()
	}
}

func TestClientHelloFitsOneSegment(t *testing.T) {
	p := newPKI(t)
	s := httptest.NewUnstartedServer(ok())
	s.TLS = &tls.Config{Certificates: []tls.Certificate{p.Leaf}}
	s.Listener = oneSegment{s.Listener}
	s.StartTLS()
	t.Cleanup(s.Close)
	ap := netip.MustParseAddrPort(s.Listener.Addr().String())
	o := testOpts()
	o.TLSTimeout = time.Second
	c, err := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustCA, CAPEM: p.CAPEM}}, loopScope(ap), o)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := get(t, c, ap, "/redfish/v1")
	if err != nil {
		t.Fatalf("a BMC that needs a small ClientHello is not reached: %v", err)
	}
	resp.Body.Close()
}

func TestUnknownCAFails(t *testing.T) {
	p, other := newPKI(t), newPKI(t)
	_, ap := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustCA, CAPEM: other.CAPEM}}, loopScope(ap), testOpts())
	_, err := get(t, c, ap, "/redfish/v1")
	var te *TLSError
	if !errors.As(Classify(err), &te) || te.Reason != "unknown_authority" {
		t.Fatalf("want unknown_authority, got %v", Classify(err))
	}
}

func TestServerNameMismatchFails(t *testing.T) {
	p := newPKI(t)
	_, ap := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustCA, CAPEM: p.CAPEM, ServerName: "idrac-other.example"}}, loopScope(ap), testOpts())
	_, err := get(t, c, ap, "/redfish/v1")
	var te *TLSError
	if !errors.As(Classify(err), &te) || te.Reason != "hostname_mismatch" {
		t.Fatalf("want hostname_mismatch, got %v", Classify(err))
	}
}

func TestExpiredCertificateFails(t *testing.T) {
	p, err := testpki.NewWith(testpki.Options{IPs: []netip.Addr{loopback}, NotBefore: time.Now().Add(-48 * time.Hour), NotAfter: time.Now().Add(-24 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	_, ap := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustCA, CAPEM: p.CAPEM}}, loopScope(ap), testOpts())
	_, err = get(t, c, ap, "/redfish/v1")
	var te *TLSError
	if !errors.As(Classify(err), &te) || te.Reason != "expired" {
		t.Fatalf("want expired, got %v", Classify(err))
	}
}

func TestPinMatchOK(t *testing.T) {
	p := newPKI(t)
	_, ap := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: p.PinSHA256}}, loopScope(ap), testOpts())
	resp, err := get(t, c, ap, "/redfish/v1")
	if err != nil {
		t.Fatalf("matching pin refused: %v", err)
	}
	resp.Body.Close()
}

func TestPinMismatchFailsClosed(t *testing.T) {
	p, other := newPKI(t), newPKI(t)
	var hits atomic.Int32
	_, ap := tlsServer(t, p, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hits.Add(1) }))
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: other.PinSHA256}}, loopScope(ap), testOpts())
	_, err := get(t, c, ap, "/redfish/v1")
	var te *TLSError
	if !errors.As(Classify(err), &te) || te.Reason != "pin_mismatch" {
		t.Fatalf("want pin_mismatch, got %v", Classify(err))
	}
	if hits.Load() != 0 {
		t.Fatal("request reached the server despite pin mismatch")
	}
}

func TestInvalidTrustConfigRefused(t *testing.T) {
	ap := netip.MustParseAddrPort("192.0.2.11:443")
	s := loopScope(ap)
	for name, tc := range map[string]TrustConfig{
		"no mode":       {},
		"ca no pem":     {Mode: TrustCA},
		"ca bad pem":    {Mode: TrustCA, CAPEM: []byte("not a cert")},
		"pin zero hash": {Mode: TrustPin},
	} {
		if _, err := NewTransport(Target{Addr: ap, TLS: tc}, s, DefaultTransportOptions()); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestNoRedirectFollowed(t *testing.T) {
	p := newPKI(t)
	var followed atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/redfish/v1", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/redfish/v1/elsewhere", http.StatusFound)
	})
	mux.HandleFunc("/redfish/v1/elsewhere", func(http.ResponseWriter, *http.Request) { followed.Add(1) })
	_, ap := tlsServer(t, p, mux)
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: p.PinSHA256}}, loopScope(ap), testOpts())
	_, err := get(t, c, ap, "/redfish/v1")
	if !errors.Is(err, ErrRedirect) {
		t.Fatalf("want ErrRedirect, got %v", err)
	}
	if followed.Load() != 0 {
		t.Fatal("redirect target was requested")
	}
}

func TestBodyCap(t *testing.T) {
	big := bytes.Repeat([]byte("a"), 9<<20)
	if _, err := ReadLimited(io.NopCloser(bytes.NewReader(big)), 8<<20); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("want ErrBodyTooLarge, got %v", err)
	}
	b, err := ReadLimited(io.NopCloser(strings.NewReader("{}")), 8<<20)
	if err != nil || string(b) != "{}" {
		t.Fatalf("small body: %q %v", b, err)
	}
}

func TestProxyEnvIgnored(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://192.0.2.200:3128")
	t.Setenv("https_proxy", "http://192.0.2.200:3128")
	p := newPKI(t)
	_, ap := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: p.PinSHA256}}, loopScope(ap), testOpts())
	resp, err := get(t, c, ap, "/redfish/v1")
	if err != nil {
		t.Fatalf("request went through a proxy or failed: %v", err)
	}
	resp.Body.Close()
}

// A listener that counts accepted connections proves no TCP connect happens
// when the scope refuses the target.
func TestDialRechecksScope(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var accepted atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			c.Close()
		}
	}()
	ap := netip.MustParseAddrPort(ln.Addr().String())
	empty := StaticScope(nil, ap.Port())
	if _, err := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: [32]byte{1}}}, empty, testOpts()); !errors.Is(err, ErrOutOfScope) {
		t.Fatalf("NewTransport accepted out-of-scope target: %v", err)
	}
	// Scope revoked after the client was built: the dialer refuses.
	sc := &mutableScope{allow: true, ap: ap}
	c, err := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: [32]byte{1}}}, sc, testOpts())
	if err != nil {
		t.Fatal(err)
	}
	sc.allow = false
	if _, err := get(t, c, ap, "/redfish/v1"); !errors.Is(err, ErrOutOfScope) {
		t.Fatalf("want ErrOutOfScope at dial, got %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	if accepted.Load() != 0 {
		t.Fatalf("%d TCP connections reached the listener", accepted.Load())
	}
}

func TestOtherHostRefusedAtDial(t *testing.T) {
	p := newPKI(t)
	_, ap := tlsServer(t, p, ok())
	_, other := tlsServer(t, p, ok())
	c, _ := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: p.PinSHA256}}, loopScope(ap), testOpts())
	if _, err := get(t, c, other, "/redfish/v1"); !errors.Is(err, ErrOutOfScope) {
		t.Fatalf("client bound to %s reached %s: %v", ap, other, err)
	}
}

func TestLoopbackNeedsTestFlag(t *testing.T) {
	ap := netip.MustParseAddrPort("127.0.0.1:443")
	if _, err := NewTransport(Target{Addr: ap, TLS: TrustConfig{Mode: TrustPin, PinSHA256: [32]byte{1}}}, loopScope(ap), DefaultTransportOptions()); !errors.Is(err, ErrForbiddenAddress) {
		t.Fatalf("loopback accepted without test flag: %v", err)
	}
}

type mutableScope struct {
	allow bool
	ap    netip.AddrPort
}

func (m *mutableScope) Allows(ap netip.AddrPort) bool { return m.allow && ap == m.ap }
