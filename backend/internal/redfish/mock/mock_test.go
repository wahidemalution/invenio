package mock

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func client(t *testing.T, s *Server) *http.Client {
	t.Helper()
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(s.CAPEM) {
		t.Fatal("bad CA")
	}
	return &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, ServerName: "127.0.0.1"}}}
}

func do(t *testing.T, c *http.Client, method, url, token, body string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	if token != "" {
		req.Header.Set("X-Auth-Token", token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func login(t *testing.T, c *http.Client, s *Server, user, pass string) *http.Response {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"UserName": user, "Password": pass})
	return do(t, c, http.MethodPost, s.URL+"/redfish/v1/SessionService/Sessions", "", string(b))
}

func TestFixturesLoad(t *testing.T) {
	for _, name := range Fixtures() {
		if _, err := NewHandler(name, Creds{Username: "u", Password: "FAKE_PASSWORD_1"}, Options{}); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(Fixtures()) < 4 {
		t.Fatalf("want at least 4 fixtures, got %v", Fixtures())
	}
	if _, err := NewHandler("nope", Creds{}, Options{}); err == nil {
		t.Fatal("unknown fixture accepted")
	}
}

func TestMockRequiresSession(t *testing.T) {
	s := New(t, "generic", Creds{Username: "dcim-monitor", Password: "FAKE_PASSWORD_1"})
	c := client(t, s)
	if r := do(t, c, http.MethodGet, s.URL+"/redfish/v1", "", ""); r.StatusCode != 200 {
		t.Fatalf("service root without auth: %d", r.StatusCode)
	}
	if r := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems", "", ""); r.StatusCode != 401 {
		t.Fatalf("collection without token: %d", r.StatusCode)
	}
	if r := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems", "forged", ""); r.StatusCode != 401 {
		t.Fatalf("forged token: %d", r.StatusCode)
	}
}

func TestMockLogin(t *testing.T) {
	s := New(t, "dell-idrac9", Creds{Username: "dcim-monitor", Password: "FAKE_PASSWORD_1"})
	c := client(t, s)
	r := login(t, c, s, "dcim-monitor", "FAKE_PASSWORD_1")
	tok, loc := r.Header.Get("X-Auth-Token"), r.Header.Get("Location")
	if r.StatusCode != 201 || tok == "" || !strings.HasPrefix(loc, "/redfish/v1/SessionService/Sessions/") {
		t.Fatalf("login: %d token=%t loc=%q", r.StatusCode, tok != "", loc)
	}
	g := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems/System.Embedded.1", tok, "")
	body, _ := io.ReadAll(g.Body)
	if g.StatusCode != 200 || !strings.Contains(string(body), "SYNTH9A") {
		t.Fatalf("system: %d %s", g.StatusCode, body)
	}
	if r := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Nope", tok, ""); r.StatusCode != 404 {
		t.Fatalf("missing resource: %d", r.StatusCode)
	}
	if s.Logins() != 1 || s.LoginAttempts() != 1 || s.Usernames()[0] != "dcim-monitor" {
		t.Fatalf("counters: logins=%d attempts=%d users=%v", s.Logins(), s.LoginAttempts(), s.Usernames())
	}
}

func TestMockWrongPassword(t *testing.T) {
	s := New(t, "generic", Creds{Username: "dcim-monitor", Password: "FAKE_PASSWORD_1"})
	c := client(t, s)
	r := login(t, c, s, "dcim-monitor", "FAKE_PASSWORD_2")
	if r.StatusCode != 401 || r.Header.Get("X-Auth-Token") != "" {
		t.Fatalf("wrong password: %d", r.StatusCode)
	}
	if s.Logins() != 0 || s.LoginAttempts() != 1 {
		t.Fatalf("counters: %d %d", s.Logins(), s.LoginAttempts())
	}
}

func TestMockDeleteSessionAndExpire(t *testing.T) {
	s := New(t, "generic", Creds{Username: "u", Password: "FAKE_PASSWORD_1"})
	c := client(t, s)
	r := login(t, c, s, "u", "FAKE_PASSWORD_1")
	tok, loc := r.Header.Get("X-Auth-Token"), r.Header.Get("Location")
	if d := do(t, c, http.MethodDelete, s.URL+loc, tok, ""); d.StatusCode != 204 {
		t.Fatalf("delete session: %d", d.StatusCode)
	}
	if g := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems", tok, ""); g.StatusCode != 401 {
		t.Fatalf("token alive after logout: %d", g.StatusCode)
	}
	r = login(t, c, s, "u", "FAKE_PASSWORD_1")
	tok = r.Header.Get("X-Auth-Token")
	s.ExpireSessions()
	if g := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems", tok, ""); g.StatusCode != 401 {
		t.Fatalf("token alive after expiry: %d", g.StatusCode)
	}
}

func TestMockForbiddenAndTransform(t *testing.T) {
	s := New(t, "generic", Creds{Username: "u", Password: "FAKE_PASSWORD_1"}, Options{
		Forbidden: []string{"/redfish/v1/Systems/1/Memory"},
		Transform: func(r map[string]map[string]any) { delete(r, "/redfish/v1/Chassis/1") },
	})
	c := client(t, s)
	tok := login(t, c, s, "u", "FAKE_PASSWORD_1").Header.Get("X-Auth-Token")
	if g := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Systems/1/Memory", tok, ""); g.StatusCode != 403 {
		t.Fatalf("forbidden path: %d", g.StatusCode)
	}
	if g := do(t, c, http.MethodGet, s.URL+"/redfish/v1/Chassis/1", tok, ""); g.StatusCode != 404 {
		t.Fatalf("transformed away: %d", g.StatusCode)
	}
	if got := s.Requests(); len(got) == 0 || got[len(got)-1] != "GET /redfish/v1/Chassis/1" {
		t.Fatalf("requests: %v", got)
	}
}
