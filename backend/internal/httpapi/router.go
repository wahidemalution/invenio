// Package httpapi exposes the REST API (/api/v1) and health endpoints.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"invenio/backend/internal/version"
)

// SchemaChecker reports the applied schema version. Implemented by the
// database in production and by fakes in tests.
type SchemaChecker interface {
	Ping(ctx context.Context) error
	SchemaVersion(ctx context.Context) (int64, error)
}

type Deps struct {
	Log                   *slog.Logger
	DB                    SchemaChecker
	ExpectedSchemaVersion int64
	DisplayTimezone       string
	Environment           string
}

func NewRouter(d Deps) http.Handler {
	r := chi.NewRouter()
	r.Use(requestID, securityHeaders, recoverer(d.Log), accessLog(d.Log))

	r.Get("/health/live", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	r.Get("/health/ready", readyHandler(d))

	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/meta", metaHandler(d))
		api.NotFound(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		})
		api.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusMethodNotAllowed, "method_not_allowed", "The method is not allowed for this resource.", nil)
		})
	})
	return r
}

type readyResponse struct {
	Status                string `json:"status"`
	Database              string `json:"database"`
	SchemaVersion         int64  `json:"schema_version"`
	ExpectedSchemaVersion int64  `json:"expected_schema_version"`
}

func readyHandler(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		resp := readyResponse{Status: "not_ready", Database: "unavailable", ExpectedSchemaVersion: d.ExpectedSchemaVersion}
		if d.DB == nil || d.DB.Ping(ctx) != nil {
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.Database = "ok"
		v, err := d.DB.SchemaVersion(ctx)
		if err != nil {
			resp.Database = "schema_unknown"
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.SchemaVersion = v
		if v < d.ExpectedSchemaVersion {
			resp.Database = "schema_outdated"
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.Status = "ready"
		writeJSON(w, http.StatusOK, resp)
	}
}

type metaResponse struct {
	APIVersion      string `json:"api_version"`
	AppVersion      string `json:"app_version"`
	Environment     string `json:"environment"`
	DisplayTimezone string `json:"display_timezone"`
	ServerTime      string `json:"server_time"`
}

func metaHandler(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, metaResponse{
			APIVersion:      "v1",
			AppVersion:      version.Version,
			Environment:     d.Environment,
			DisplayTimezone: d.DisplayTimezone,
			ServerTime:      time.Now().UTC().Format(time.RFC3339),
		})
	}
}
