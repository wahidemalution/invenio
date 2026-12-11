package redfish_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"invenio/backend/internal/redfish"
	"invenio/backend/internal/redfish/mock"
)

func discover(t *testing.T, fixture string, opts ...mock.Options) (*redfish.Discovery, *mock.Server, error) {
	t.Helper()
	s := mock.New(t, fixture, mock.Creds{Username: "u", Password: testPassword}, opts...)
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", testPassword)
	d, err := redfish.Discover(context.Background(), c)
	return d, s, err
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

// T22: legacy and modern fixtures map to the right adapter and capabilities.
func TestDiscoverFixtures(t *testing.T) {
	cases := []struct {
		fixture, adapter, systemURI, serial, tag, firmware string
		systems                                            int
		caps                                               map[string]redfish.Capability
	}{
		{"generic", "generic", "/redfish/v1/Systems/1", "SYNTH-0001", "<nil>", "1.00.00", 1, map[string]redfish.Capability{
			"host": redfish.Supported, "cpu": redfish.Supported, "memory": redfish.Supported, "storage": redfish.Supported,
			"network": redfish.Supported, "psu": redfish.Supported, "thermal": redfish.Supported, "logs": redfish.Unsupported,
			"firmware": redfish.Supported, "actions": redfish.Supported}},
		{"dell-idrac8", "dell", "/redfish/v1/Systems/System.Embedded.1", "SYNTH-0008", "SYNTH8A", "2.70.70.70", 1, map[string]redfish.Capability{
			"storage": redfish.Supported, "psu": redfish.Supported, "thermal": redfish.Supported, "logs": redfish.Supported}},
		{"dell-idrac9", "dell", "/redfish/v1/Systems/System.Embedded.1", "SYNTH-0009", "SYNTH9A", "7.00.00.00", 1, map[string]redfish.Capability{
			"psu": redfish.Supported, "thermal": redfish.Supported, "logs": redfish.Supported}},
		{"multi-system", "generic", "/redfish/v1/Systems/sys-a", "SYNTH-000A", "<nil>", "3.1.0", 2, nil},
	}
	for _, c := range cases {
		t.Run(c.fixture, func(t *testing.T) {
			d, _, err := discover(t, c.fixture)
			if err != nil {
				t.Fatal(err)
			}
			if d.Adapter != c.adapter || len(d.Systems) != c.systems || d.RedfishVersion != "1.6.0" {
				t.Fatalf("adapter=%s systems=%d version=%s", d.Adapter, len(d.Systems), d.RedfishVersion)
			}
			s := d.Systems[0]
			if s.URI != c.systemURI || str(s.Serial) != c.serial || str(s.ServiceTag) != c.tag {
				t.Fatalf("system %+v serial=%s tag=%s", s.URI, str(s.Serial), str(s.ServiceTag))
			}
			if str(d.Firmware) != c.firmware {
				t.Fatalf("firmware %s", str(d.Firmware))
			}
			for g, want := range c.caps {
				if got := d.Capabilities[g]; got != want {
					t.Errorf("capability %s = %q, want %q", g, got, want)
				}
			}
			if len(d.Partial) != 0 {
				t.Errorf("unexpected partial errors: %+v", d.Partial)
			}
		})
	}
}

func TestResetTypesFromAllowableValues(t *testing.T) {
	d, _, err := discover(t, "dell-idrac9")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(d.Systems[0].ResetTypes, ","); got != "On,ForceOff,GracefulShutdown,GracefulRestart,ForceRestart" {
		t.Fatalf("reset types: %s", got)
	}
}

// No hardcoded System.Embedded.1: rename the system everywhere and discovery
// still finds it by following links.
func TestNoHardcodedSystemID(t *testing.T) {
	rename := func(r map[string]map[string]any) {
		b, _ := json.Marshal(r)
		b = []byte(strings.ReplaceAll(string(b), "System.Embedded.1", "Node-7"))
		fresh := map[string]map[string]any{}
		_ = json.Unmarshal(b, &fresh)
		clear(r)
		for k, v := range fresh {
			r[k] = v
		}
	}
	d, _, err := discover(t, "dell-idrac9", mock.Options{Transform: rename})
	if err != nil {
		t.Fatal(err)
	}
	if d.Systems[0].URI != "/redfish/v1/Systems/Node-7" || str(d.Systems[0].ServiceTag) != "SYNTH9A" {
		t.Fatalf("renamed system not found: %+v", d.Systems[0])
	}
}

func TestPermissionDeniedIsCapabilityNotFailure(t *testing.T) {
	d, _, err := discover(t, "generic", mock.Options{Forbidden: []string{"/redfish/v1/Systems/1/Memory"}})
	if err != nil {
		t.Fatal(err)
	}
	if d.Capabilities["memory"] != redfish.PermissionDenied {
		t.Fatalf("memory = %q", d.Capabilities["memory"])
	}
	if len(d.Partial) != 1 || d.Partial[0].Path != "/redfish/v1/Systems/1/Memory" || d.Partial[0].Code != "permission_denied" {
		t.Fatalf("partial: %+v", d.Partial)
	}
}

func TestMissingSystemsIsProtocolError(t *testing.T) {
	_, _, err := discover(t, "generic", mock.Options{Transform: func(r map[string]map[string]any) { delete(r["/redfish/v1"], "Systems") }})
	if !errors.Is(err, redfish.ErrProtocol) {
		t.Fatalf("want ErrProtocol, got %v", err)
	}
}

func TestDiscoveryAuthFailure(t *testing.T) {
	s := mock.New(t, "generic", mock.Creds{Username: "u", Password: testPassword})
	c, _ := clientFor(t, s, redfish.NewSessions(), "u", "FAKE_PASSWORD_WRONG")
	if _, err := redfish.Discover(context.Background(), c); !errors.Is(err, redfish.ErrAuthFailed) {
		t.Fatalf("want ErrAuthFailed, got %v", err)
	}
	if s.LoginAttempts() != 1 {
		t.Fatalf("login attempts: %d", s.LoginAttempts())
	}
}

func TestDiscoveryRequestBudget(t *testing.T) {
	_, s, err := discover(t, "dell-idrac9")
	if err != nil {
		t.Fatal(err)
	}
	if n := len(s.Requests()); n > 30 {
		t.Fatalf("discovery made %d requests, budget 30", n)
	}
}
