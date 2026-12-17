// Command mockbmc serves one synthetic Redfish tree over TLS for the e2e
// stack (ADR-0007). It is built into the test image only, never into the
// production image, and it contacts nothing.
//
//	mockbmc -listen :443 -fixture dell-idrac9 -ip 192.0.2.11 \
//	        -username dcim-monitor -password-file /run/secrets/mock_pw -cert-dir /certs
//
// It writes <cert-dir>/<ip>.ca.pem and <cert-dir>/<ip>.pin (hex SPKI
// SHA-256) so tests can enrol it with either trust mode.
package main

import (
	"encoding/hex"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"time"

	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/redfish/testpki"
)

func main() {
	listen := flag.String("listen", ":443", "listen address")
	fixture := flag.String("fixture", "generic", "fixture name: "+strings.Join(mock.Fixtures(), ", "))
	ip := flag.String("ip", "", "IP address placed in the certificate SAN (documentation range)")
	user := flag.String("username", "dcim-monitor", "username this mock accepts")
	pwFile := flag.String("password-file", "", "file holding the password this mock accepts")
	certDir := flag.String("cert-dir", "", "directory to write the CA and pin into")
	badDIMM := flag.String("critical-dimm", "", "Id of a memory module that reports Critical health")
	load := flag.Float64("load", 1, "demo: multiply power and current readings by this factor")
	farm := flag.Int("farm", 0, "load test: answer for this many devices instead of one")
	farmBase := flag.String("farm-base", "198.18.0.0", "load test: address before the first device")
	control := flag.String("control", ":9100", "load test: plain HTTP control address")
	minDelay := flag.Duration("min-delay", 0, "load test: shortest answer time")
	maxDelay := flag.Duration("max-delay", 0, "load test: longest answer time")
	flag.Parse()
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if *farm > 0 {
		if err := runFarm(*farm, *farmBase, *control, *minDelay, *maxDelay, log); err != nil {
			log.Error("farm failed", slog.String("error", err.Error()))
			os.Exit(1)
		}
		return
	}
	if *load <= 0 || *load > 10 {
		log.Error("-load must be above 0 and at most 10")
		os.Exit(2)
	}
	if err := run(*listen, *fixture, *ip, *user, *pwFile, *certDir, *badDIMM, *load); err != nil {
		log.Error("mockbmc failed", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

func run(listen, fixture, ipStr, user, pwFile, certDir, badDIMM string, load float64) error {
	addr, err := netip.ParseAddr(ipStr)
	if err != nil {
		return fmt.Errorf("-ip: %w", err)
	}
	pw, err := os.ReadFile(pwFile)
	if err != nil {
		return fmt.Errorf("read password file: %w", err)
	}
	h, err := mock.NewHandler(fixture, mock.Creds{Username: user, Password: strings.TrimSpace(string(pw))}, mock.Options{Transform: func(res map[string]map[string]any) {
		for uri, r := range res {
			if badDIMM != "" && strings.HasSuffix(uri, "/Memory/"+badDIMM) {
				r["Status"] = map[string]any{"Health": "Critical", "State": "Enabled"}
			}
		}
		if load != 1 {
			scaleLoad(res, load)
		}
	}})
	if err != nil {
		return err
	}
	p, err := testpki.New(addr)
	if err != nil {
		return err
	}
	if certDir != "" {
		base := filepath.Join(certDir, addr.String())
		if err := os.WriteFile(base+".ca.pem", p.CAPEM, 0o644); err != nil {
			return err
		}
		if err := os.WriteFile(base+".pin", []byte(hex.EncodeToString(p.PinSHA256[:])+"\n"), 0o644); err != nil {
			return err
		}
	}
	srv := &http.Server{Addr: listen, Handler: h, TLSConfig: mock.TLSConfig(p), ReadHeaderTimeout: 5 * time.Second}
	return srv.ListenAndServeTLS("", "")
}
