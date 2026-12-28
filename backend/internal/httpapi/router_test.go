package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type fakeDB struct {
	pingErr   error
	version   int64
	schemaErr error
}

func (f fakeDB) Ping(context.Context) error { return f.pingErr }
func (f fakeDB) SchemaVersion(context.Context) (int64, error) {
	return f.version, f.schemaErr
}

func newTestRouter(db SchemaChecker) http.Handler {
	return NewRouter(Deps{
		Log:                   slog.New(slog.NewTextHandler(io.Discard, nil)),
		DB:                    db,
		ExpectedSchemaVersion: 1,
		DisplayTimezone:       "Asia/Jakarta",
		Environment:           "test",
	})
}

func do(t *testing.T, h http.Handler, method, path string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestLive(t *testing.T) {
	rec := do(t, newTestRouter(nil), http.MethodGet, "/health/live", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestReady(t *testing.T) {
	cases := []struct {
		name   string
		db     SchemaChecker
		status int
		state  string
	}{
		{"no db", nil, 503, "unavailable"},
		{"ping fails", fakeDB{pingErr: errors.New("down")}, 503, "unavailable"},
		{"schema unknown", fakeDB{schemaErr: errors.New("no table")}, 503, "schema_unknown"},
		{"schema outdated", fakeDB{version: 0}, 503, "schema_outdated"},
		{"ready", fakeDB{version: 1}, 200, "ok"},
		{"newer schema still ready", fakeDB{version: 2}, 200, "ok"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := do(t, newTestRouter(tc.db), http.MethodGet, "/health/ready", nil)
			if rec.Code != tc.status {
				t.Fatalf("status %d, want %d", rec.Code, tc.status)
			}
			var body readyResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Database != tc.state {
				t.Errorf("database = %q, want %q", body.Database, tc.state)
			}
		})
	}
}

func TestUnknownAPIRouteUsesErrorEnvelope(t *testing.T) {
	rec := do(t, newTestRouter(nil), http.MethodGet, "/api/v1/does-not-exist", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status %d", rec.Code)
	}
	var body ErrorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error.Code != "not_found" || body.Error.RequestID == "" {
		t.Errorf("unexpected body %+v", body)
	}
	if body.Error.RequestID != rec.Header().Get(RequestIDHeader) {
		t.Error("request_id in body must match response header")
	}
}

func TestMethodNotAllowed(t *testing.T) {
	rec := do(t, newTestRouter(nil), http.MethodPost, "/api/v1/meta", nil)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestRequestIDAcceptsSafeValueOnly(t *testing.T) {
	h := newTestRouter(nil)
	rec := do(t, h, http.MethodGet, "/health/live", map[string]string{RequestIDHeader: "corr-12345678"})
	if got := rec.Header().Get(RequestIDHeader); got != "corr-12345678" {
		t.Errorf("safe id not kept: %q", got)
	}
	rec = do(t, h, http.MethodGet, "/health/live", map[string]string{RequestIDHeader: "bad id\r\ninjected"})
	if got := rec.Header().Get(RequestIDHeader); got == "" || got == "bad id\r\ninjected" {
		t.Errorf("unsafe id not replaced: %q", got)
	}
}

func TestMeta(t *testing.T) {
	rec := do(t, newTestRouter(nil), http.MethodGet, "/api/v1/meta", nil)
	var body metaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.APIVersion != "v1" || body.DisplayTimezone != "Asia/Jakarta" {
		t.Errorf("unexpected %+v", body)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Error("API responses must not be cached")
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Error("security headers missing")
	}
}

func TestPanicReturnsSanitizedError(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := requestID(recoverer(log)(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("secret FAKE_PASSWORD_1 in panic")
	})))
	rec := do(t, h, http.MethodGet, "/", nil)
	if rec.Code != 500 {
		t.Fatalf("status %d", rec.Code)
	}
	if got := rec.Body.String(); strings.Contains(got, "FAKE_PASSWORD_1") {
		t.Errorf("panic value leaked: %s", got)
	}
}
