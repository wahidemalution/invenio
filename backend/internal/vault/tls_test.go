package vault

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

type ca struct {
	t    *testing.T
	dir  string
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	path string
}

func writePEM(t *testing.T, path, typ string, b []byte) string {
	t.Helper()
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: b}), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func newCA(t *testing.T) *ca {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Test CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, _ := x509.ParseCertificate(der)
	dir := t.TempDir()
	return &ca{t, dir, cert, key, writePEM(t, filepath.Join(dir, "ca.pem"), "CERTIFICATE", der)}
}

func (c *ca) leaf(name, identity string, notAfter time.Time) Files {
	c.t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), NotBefore: time.Now().Add(-2 * time.Hour), NotAfter: notAfter, KeyUsage: x509.KeyUsageDigitalSignature}
	if identity == "" {
		tpl.DNSNames, tpl.ExtKeyUsage = []string{serverName}, []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
	} else {
		u, _ := url.Parse(identity)
		tpl.URIs, tpl.ExtKeyUsage = []*url.URL{u}, []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, c.cert, &key.PublicKey, c.key)
	if err != nil {
		c.t.Fatal(err)
	}
	kb, _ := x509.MarshalPKCS8PrivateKey(key)
	return Files{Cert: writePEM(c.t, filepath.Join(c.dir, name+".pem"), "CERTIFICATE", der), Key: writePEM(c.t, filepath.Join(c.dir, name+".key"), "PRIVATE KEY", kb), CA: c.path}
}

// Each listener admits exactly one identity from our own CA.
func TestListenersAdmitOnlyTheirClient(t *testing.T) {
	good, evil := newCA(t), newCA(t)
	later := time.Now().Add(time.Hour)
	seen := &expiry{}
	serve := func(identity string) string {
		cfg, err := serverTLS(good.leaf("server-"+uuid.NewString(), "", later), identity, seen)
		if err != nil {
			t.Fatal(err)
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		srv := &http.Server{TLSConfig: cfg, ErrorLog: slog.NewLogLogger(slog.NewTextHandler(io.Discard, nil), slog.LevelError),
			Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{}`)) })}
		go func() { _ = srv.ServeTLS(ln, "", "") }()
		t.Cleanup(func() { _ = srv.Close() })
		return "https://" + ln.Addr().String()
	}
	urls := map[string]string{IdentityAPI: serve(IdentityAPI), IdentityCollector: serve(IdentityCollector)}
	foreign := evil.leaf("api", IdentityAPI, later)
	foreign.CA = good.path
	clients := map[string]Files{
		"api":          good.leaf("api", IdentityAPI, later),
		"collector":    good.leaf("collector", IdentityCollector, later),
		"expired":      good.leaf("expired", IdentityAPI, time.Now().Add(-time.Minute)),
		"foreign CA":   foreign,
		"other person": good.leaf("other", "spiffe://invenio-dcim/worker", later),
		"server cert":  good.leaf("server", "", later),
	}
	for listener, u := range urls {
		for name, f := range clients {
			c, err := dial(u, f)
			if err != nil {
				t.Fatal(err)
			}
			err = c.do(context.Background(), "GET", "/", nil, nil)
			allowed := (name == "api" && listener == IdentityAPI) || (name == "collector" && listener == IdentityCollector)
			if allowed && err != nil {
				t.Errorf("%s refused on %s: %v", name, listener, err)
			}
			if !allowed && !errors.Is(err, ErrUnavailable) {
				t.Errorf("%s admitted on %s (%v)", name, listener, err)
			}
		}
	}
	// No certificate at all, and a server that is not ours.
	hc := &http.Client{Transport: &http.Transport{TLSClientConfig: nil}}
	if _, err := hc.Get(urls[IdentityAPI]); err == nil {
		t.Error("a client without certificate was admitted")
	}
	imposter := evil.leaf("server", "", later)
	cfg, _ := serverTLS(Files{imposter.Cert, imposter.Key, good.path}, IdentityAPI, &expiry{})
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	srv := &http.Server{TLSConfig: cfg, Handler: http.NotFoundHandler(), ErrorLog: slog.NewLogLogger(slog.NewTextHandler(io.Discard, nil), slog.LevelError)}
	go func() { _ = srv.ServeTLS(ln, "", "") }()
	defer srv.Close()
	c, _ := dial("https://"+ln.Addr().String(), clients["api"])
	if err := c.do(context.Background(), "GET", "/", nil, nil); !errors.Is(err, ErrUnavailable) {
		t.Errorf("the client trusted a server of another CA: %v", err)
	}
	if e := seen.earliest(); e == nil || e.After(later.Add(time.Second)) {
		t.Errorf("certificate expiry not recorded: %v", e)
	}
}

func TestClientNeedsHTTPS(t *testing.T) {
	if _, err := dial("http://vault:8443", Files{}); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("plain http accepted: %v", err)
	}
}

func TestBindingSeparatesFields(t *testing.T) {
	base := func() Target {
		p := strings.Repeat("ab", 32)
		return Target{Host: netip.MustParseAddr("192.0.2.1"), Port: 443, TLSMode: "pin", PinSHA256: &p}
	}
	seen := map[string]string{string(Binding(base(), "monitor")): "base"}
	add := func(name string, t2 Target, user string) {
		k := string(Binding(t2, user))
		if o, dup := seen[k]; dup {
			t.Errorf("%s has the same binding as %s", name, o)
		}
		seen[k] = name
	}
	v := base()
	v.Port = 8443
	add("port", v, "monitor")
	v = base()
	v.Host = netip.MustParseAddr("192.0.2.11")
	add("host", v, "monitor")
	add("user", base(), "monitor1")
	ca, sn := "x", "y"
	add("ca", Target{Host: v.Host, Port: 443, TLSMode: "ca", CAPEM: &ca, ServerName: &sn}, "monitor")
	ca2, sn2 := "xy", ""
	add("ca shifted", Target{Host: v.Host, Port: 443, TLSMode: "ca", CAPEM: &ca2, ServerName: &sn2}, "monitor")
}
