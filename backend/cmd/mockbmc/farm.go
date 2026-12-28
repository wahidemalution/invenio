package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"
	"time"

	"invenio/backend/internal/redfish/mock"
	"invenio/backend/internal/redfish/testpki"
)

// The farm answers for many synthetic BMCs from one process (load test only).
// Device n has the address base+1+n/4 and the port farmPorts[n%4], its own
// password FAKE_PASSWORD_farm_<n> and its own serial numbers. Four ports per
// address keep the ARP table of the test host small.
var farmPorts = []int{443, 8443, 9443, 10443}

type farmDevice struct {
	Index   int    `json:"index"`
	Host    string `json:"host"`
	Port    int    `json:"port"`
	Fixture string `json:"fixture"`
	Serial  string `json:"serial"`
}

type farm struct {
	byAddr   map[netip.AddrPort]*mock.Handler
	devices  []farmDevice
	handlers []*mock.Handler
	requests atomic.Int64
	minDelay time.Duration
	maxDelay time.Duration
}

func farmPassword(n int) string { return fmt.Sprintf("FAKE_PASSWORD_farm_%d", n) }

func newFarm(n int, base netip.Addr, minDelay, maxDelay time.Duration) (*farm, error) {
	f := &farm{byAddr: map[netip.AddrPort]*mock.Handler{}, minDelay: minDelay, maxDelay: maxDelay}
	fixtures := []struct{ name, serial string }{{"dell-idrac9", "9A"}, {"dell-idrac8", "8A"}, {"generic", "-0001"}}
	addr := base
	for i := range n {
		if i%len(farmPorts) == 0 {
			addr = addr.Next()
		}
		fx := fixtures[i%len(fixtures)]
		prefix := fmt.Sprintf("LT%04d", i)
		h, err := mock.NewHandler(fx.name, mock.Creds{Username: "dcim-monitor", Password: farmPassword(i)}, mock.Options{Quiet: true,
			Transform: func(res map[string]map[string]any) {
				for uri, r := range res {
					res[uri] = renameSerials(r, prefix).(map[string]any)
				}
			}})
		if err != nil {
			return nil, err
		}
		port := farmPorts[i%len(farmPorts)]
		f.byAddr[netip.AddrPortFrom(addr, uint16(port))] = h
		f.handlers = append(f.handlers, h)
		f.devices = append(f.devices, farmDevice{Index: i, Host: addr.String(), Port: port, Fixture: fx.name, Serial: prefix + fx.serial})
	}
	return f, nil
}

// renameSerials gives every device its own serial numbers.
func renameSerials(v any, prefix string) any {
	switch t := v.(type) {
	case string:
		return strings.ReplaceAll(t, "SYNTH", prefix)
	case map[string]any:
		for k, e := range t {
			t[k] = renameSerials(e, prefix)
		}
	case []any:
		for i, e := range t {
			t[i] = renameSerials(e, prefix)
		}
	}
	return v
}

func (f *farm) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	local, ok := r.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr)
	if !ok {
		http.Error(w, "no address", http.StatusInternalServerError)
		return
	}
	ap := local.AddrPort()
	h := f.byAddr[netip.AddrPortFrom(ap.Addr().Unmap(), ap.Port())]
	if h == nil {
		http.Error(w, "no such device", http.StatusNotFound)
		return
	}
	f.requests.Add(1)
	if d := f.minDelay + time.Duration(rand.Int64N(int64(f.maxDelay-f.minDelay)+1)); d > 0 {
		select {
		case <-time.After(d):
		case <-r.Context().Done():
			return
		}
	}
	h.ServeHTTP(w, r)
}

// faults makes hang% of the devices stop answering and auth% refuse the
// stored password. All other devices work normally.
func (f *farm) faults(hang, auth int) {
	for i, h := range f.handlers {
		p := i % 100
		d := time.Duration(0)
		if p < hang {
			d = time.Minute // longer than every client timeout
		}
		h.SetDelay(d)
		pw := farmPassword(i)
		if p >= hang && p < hang+auth {
			pw = "FAKE_PASSWORD_changed"
		}
		h.SetPassword(pw) // also ends every session, as a BMC reset would
	}
}

func runFarm(n int, baseStr, control string, minDelay, maxDelay time.Duration, log *slog.Logger) error {
	base, err := netip.ParseAddr(baseStr)
	if err != nil {
		return fmt.Errorf("-farm-base: %w", err)
	}
	if !netip.MustParsePrefix("198.18.0.0/15").Contains(base) {
		return fmt.Errorf("-farm-base must be inside the benchmark range 198.18.0.0/15")
	}
	if minDelay < 0 || maxDelay < minDelay {
		return fmt.Errorf("the delays are not a valid range")
	}
	f, err := newFarm(n, base, minDelay, maxDelay)
	if err != nil {
		return err
	}
	p, err := testpki.New(base)
	if err != nil {
		return err
	}
	errs := make(chan error, len(farmPorts)+1)
	for _, port := range farmPorts {
		srv := &http.Server{Addr: fmt.Sprintf(":%d", port), Handler: f, TLSConfig: mock.TLSConfig(p), ReadHeaderTimeout: 10 * time.Second,
			ErrorLog: slog.NewLogLogger(log.Handler(), slog.LevelDebug)}
		go func() { errs <- srv.ListenAndServeTLS("", "") }()
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /devices", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"pin": hex.EncodeToString(p.PinSHA256[:]), "devices": f.devices})
	})
	mux.HandleFunc("GET /requests", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, f.requests.Load()) })
	mux.HandleFunc("POST /faults", func(w http.ResponseWriter, r *http.Request) {
		var hang, auth int
		if _, err := fmt.Sscanf(r.URL.RawQuery, "hang=%d&auth=%d", &hang, &auth); err != nil || hang < 0 || auth < 0 || hang+auth > 100 {
			http.Error(w, "want ?hang=N&auth=N in percent", http.StatusBadRequest)
			return
		}
		f.faults(hang, auth)
	})
	go func() {
		errs <- (&http.Server{Addr: control, Handler: mux, ReadHeaderTimeout: 5 * time.Second}).ListenAndServe()
	}()
	log.Info("farm ready", slog.Int("devices", n))
	return <-errs
}
