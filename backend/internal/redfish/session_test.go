package redfish_test

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/redfish/mock"
)

const testPassword = "FAKE_PASSWORD_1"

func clientFor(t *testing.T, s *mock.Server, sessions *redfish.Sessions, user, pass string) (*redfish.Client, redfish.SessionKey) {
	t.Helper()
	hc := httpClient(t, s)
	key := redfish.SessionKey{EndpointID: uuid.New(), Purpose: "bmc_monitor", CredVersion: 1}
	c := sessions.Client(key, hc, redfish.BaseURL(s.Addr), redfish.Credential{Username: user, Password: []byte(pass), Version: 1})
	t.Cleanup(func() { sessions.Close(context.Background(), key) })
	return c, key
}

func httpClient(t *testing.T, s *mock.Server) *http.Client {
	t.Helper()
	opt := redfish.DefaultTransportOptions()
	opt.AllowLoopbackInTests = true
	hc, err := redfish.NewTransport(redfish.Target{Addr: s.Addr, TLS: redfish.TrustConfig{Mode: redfish.TrustPin, PinSHA256: s.PinSHA256}},
		redfish.StaticScope([]netip.Prefix{netip.PrefixFrom(s.Addr.Addr(), 32)}, s.Addr.Port()), opt)
	if err != nil {
		t.Fatal(err)
	}
	return hc
}

func TestSingleflightLogin(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "dcim-monitor", Password: testPassword})
	c, _ := clientFor(t, s, redfish.NewSessions(), "dcim-monitor", testPassword)
	var wg sync.WaitGroup
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var v map[string]any
			errs <- c.Get(context.Background(), "/redfish/v1/Systems", &v)
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if s.LoginAttempts() != 1 {
		t.Fatalf("want 1 login for 20 concurrent GETs, got %d", s.LoginAttempts())
	}
}

// T21: an expired session is refreshed once for many concurrent safe GETs.
func TestExpiredSessionRefreshOnce(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "dcim-monitor", Password: testPassword})
	c, _ := clientFor(t, s, redfish.NewSessions(), "dcim-monitor", testPassword)
	var v map[string]any
	if err := c.Get(context.Background(), "/redfish/v1/Systems", &v); err != nil {
		t.Fatal(err)
	}
	s.ExpireSessions()
	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var v map[string]any
			errs <- c.Get(context.Background(), "/redfish/v1/Chassis", &v)
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("GET after refresh: %v", err)
		}
	}
	if s.LoginAttempts() != 2 {
		t.Fatalf("want exactly 2 logins (initial + one refresh), got %d", s.LoginAttempts())
	}
}

// T15: a wrong password produces one login attempt, then fails fast.
func TestWrongPasswordNoStorm(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "dcim-monitor", Password: testPassword})
	c, _ := clientFor(t, s, redfish.NewSessions(), "dcim-monitor", "FAKE_PASSWORD_WRONG")
	for range 5 {
		var v map[string]any
		err := c.Get(context.Background(), "/redfish/v1/Systems", &v)
		if !errors.Is(err, redfish.ErrAuthFailed) {
			t.Fatalf("want ErrAuthFailed, got %v", err)
		}
		if strings.Contains(err.Error(), "FAKE_PASSWORD") {
			t.Fatal("error leaks the password")
		}
	}
	if s.LoginAttempts() != 1 {
		t.Fatalf("want 1 login attempt, got %d", s.LoginAttempts())
	}
}

func TestStatusMapping(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: testPassword}, mock.Options{Forbidden: []string{"/redfish/v1/Systems/1/Memory"}})
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", testPassword)
	var v map[string]any
	if err := c.Get(context.Background(), "/redfish/v1/Systems/1/Memory", &v); !errors.Is(err, redfish.ErrPermissionDenied) {
		t.Fatalf("403: %v", err)
	}
	if err := c.Get(context.Background(), "/redfish/v1/Nope", &v); !errors.Is(err, redfish.ErrNotFound) {
		t.Fatalf("404: %v", err)
	}
	if err := c.Get(context.Background(), "https://198.51.100.1/redfish/v1", &v); !errors.Is(err, redfish.ErrBadLink) {
		t.Fatalf("absolute link: %v", err)
	}
	if s.LoginAttempts() != 1 {
		t.Fatalf("logins: %d", s.LoginAttempts())
	}
}

func TestCloseLogsOutSession(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: testPassword})
	sessions := redfish.NewSessions()
	c, key := clientFor(t, s, sessions, "u", testPassword)
	var v map[string]any
	if err := c.Get(context.Background(), "/redfish/v1/Systems", &v); err != nil {
		t.Fatal(err)
	}
	sessions.Close(context.Background(), key)
	reqs := s.Requests()
	if last := reqs[len(reqs)-1]; !strings.HasPrefix(last, "DELETE /redfish/v1/SessionService/Sessions/") {
		t.Fatalf("no logout: %v", reqs)
	}
}
