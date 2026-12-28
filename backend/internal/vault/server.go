package vault

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
)

const maxBody = 16 << 20

type server struct {
	s    *Service
	log  *slog.Logger
	seen *expiry
}

func (h *server) answer(w http.ResponseWriter, r *http.Request, v any, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	var ve *Error
	switch {
	case errors.As(err, &ve):
		// Only the code and the path: a path holds IDs, never a secret.
		h.log.Info("vault refused", slog.String("path", r.URL.Path), slog.String("code", ve.Code))
		w.WriteHeader(ve.status)
		_ = json.NewEncoder(w).Encode(ve)
	case err != nil:
		h.log.Error("vault request failed", slog.String("path", r.URL.Path), slog.String("error", err.Error()))
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(&Error{Code: "internal"})
	default:
		b, err := json.Marshal(v)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write(b)
		clear(b)
	}
}

func read[T any](w http.ResponseWriter, r *http.Request) (T, error) {
	var v T
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	d.DisallowUnknownFields()
	if err := d.Decode(&v); err != nil {
		return v, ErrInvalid
	}
	return v, nil
}

func pathID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return id, ErrNotFound
	}
	return id, nil
}

type write[T any] struct {
	Actor *uuid.UUID `json:"actor"`
	Body  T          `json:"body"`
}

type deviceBody struct {
	DeviceID uuid.UUID `json:"device_id"`
}

type labelBody struct {
	Label string `json:"label"`
}

type releaseBody struct {
	Version int32  `json:"version"`
	Purpose string `json:"purpose"`
}

// APIHandler is what the application may do. No path returns a password.
func APIHandler(s *Service, log *slog.Logger) http.Handler { return apiHandler(s, log, &expiry{}) }

func apiHandler(s *Service, log *slog.Logger, seen *expiry) http.Handler {
	h := &server{s, log, seen}
	m := http.NewServeMux()
	m.HandleFunc("POST /v1/credentials", func(w http.ResponseWriter, r *http.Request) {
		in, err := read[write[Credential]](w, r)
		var out Meta
		if err == nil {
			out, err = s.Create(r.Context(), in.Body, in.Actor)
		}
		h.answer(w, r, out, err)
	})
	m.HandleFunc("GET /v1/credentials", func(w http.ResponseWriter, r *http.Request) {
		after, _ := uuid.Parse(r.URL.Query().Get("after"))
		out, err := s.List(r.Context(), after, 500)
		h.answer(w, r, out, err)
	})
	m.HandleFunc("POST /v1/staged", func(w http.ResponseWriter, r *http.Request) {
		in, err := read[write[[]Credential]](w, r)
		if err == nil {
			err = s.Stage(r.Context(), in.Body)
		}
		h.answer(w, r, struct{}{}, err)
	})
	m.HandleFunc("POST /v1/staged/activate", func(w http.ResponseWriter, r *http.Request) {
		in, err := read[write[[]Activation]](w, r)
		if err == nil {
			err = s.Activate(r.Context(), in.Body, in.Actor)
		}
		h.answer(w, r, struct{}{}, err)
	})
	m.HandleFunc("POST /v1/staged/discard", func(w http.ResponseWriter, r *http.Request) {
		in, err := read[write[[]uuid.UUID]](w, r)
		if err == nil {
			err = s.Discard(r.Context(), in.Body)
		}
		h.answer(w, r, struct{}{}, err)
	})
	// one builds a handler for a change of one credential.
	one := func(fn func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var out Meta
			id, err := pathID(r)
			if err == nil {
				out, err = fn(r, w, id)
			}
			h.answer(w, r, out, err)
		}
	}
	m.HandleFunc("GET /v1/credentials/{id}", one(func(r *http.Request, _ http.ResponseWriter, id uuid.UUID) (Meta, error) {
		return s.Get(r.Context(), id)
	}))
	m.HandleFunc("PUT /v1/credentials/{id}", one(func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error) {
		in, err := read[write[Credential]](w, r)
		if err != nil {
			return Meta{}, err
		}
		if in.Body.ID != id {
			return Meta{}, ErrInvalid
		}
		return s.Replace(r.Context(), in.Body, in.Actor)
	}))
	m.HandleFunc("POST /v1/credentials/{id}/label", one(func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error) {
		in, err := read[write[labelBody]](w, r)
		if err != nil {
			return Meta{}, err
		}
		return s.Rename(r.Context(), id, in.Body.Label, in.Actor)
	}))
	m.HandleFunc("POST /v1/credentials/{id}/bind", one(func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error) {
		in, err := read[write[deviceBody]](w, r)
		if err != nil {
			return Meta{}, err
		}
		return s.Bind(r.Context(), id, in.Body.DeviceID, in.Actor)
	}))
	m.HandleFunc("POST /v1/credentials/{id}/detach", one(func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error) {
		in, err := read[write[deviceBody]](w, r)
		if err != nil {
			return Meta{}, err
		}
		return s.Detach(r.Context(), id, in.Body.DeviceID, in.Actor)
	}))
	m.HandleFunc("POST /v1/credentials/{id}/retire", one(func(r *http.Request, w http.ResponseWriter, id uuid.UUID) (Meta, error) {
		in, err := read[write[struct{}]](w, r)
		if err != nil {
			return Meta{}, err
		}
		return s.Retire(r.Context(), id, in.Actor)
	}))
	m.HandleFunc("GET /v1/credentials/{id}/access", func(w http.ResponseWriter, r *http.Request) {
		var out []AccessEntry
		id, err := pathID(r)
		if err == nil {
			before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			out, err = s.Access(r.Context(), id, before, min(max(limit, 1), 201))
		}
		h.answer(w, r, out, err)
	})
	m.HandleFunc("GET /v1/status", func(w http.ResponseWriter, r *http.Request) {
		out, err := s.Status(r.Context())
		out.CertExpiresAt = seen.earliest()
		h.answer(w, r, out, err)
	})
	return m
}

// CollectorHandler has one operation: ask for one credential.
func CollectorHandler(s *Service, log *slog.Logger) http.Handler {
	h := &server{s, log, nil}
	m := http.NewServeMux()
	m.HandleFunc("POST /v1/credentials/{id}/release", func(w http.ResponseWriter, r *http.Request) {
		id, err := pathID(r)
		var in releaseBody
		if err == nil {
			in, err = read[releaseBody](w, r)
		}
		if err != nil {
			h.answer(w, r, nil, err)
			return
		}
		out, err := s.Release(r.Context(), id, in.Version, in.Purpose)
		if out != nil {
			defer clear(out.Password)
		}
		h.answer(w, r, out, err)
	})
	return m
}

// Servers builds the two listeners. They share the certificate of the vault
// but accept different clients.
func Servers(s *Service, log *slog.Logger, f Files, apiAddr, collectorAddr string) (api, collector *http.Server, err error) {
	seen := &expiry{}
	build := func(addr, identity string, h http.Handler) (*http.Server, error) {
		c, err := serverTLS(f, identity, seen)
		if err != nil {
			return nil, err
		}
		return &http.Server{Addr: addr, Handler: h, TLSConfig: c, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second,
			WriteTimeout: 60 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 16 << 10,
			ErrorLog: slog.NewLogLogger(log.Handler(), slog.LevelWarn)}, nil
	}
	if api, err = build(apiAddr, IdentityAPI, apiHandler(s, log, seen)); err != nil {
		return nil, nil, err
	}
	collector, err = build(collectorAddr, IdentityCollector, CollectorHandler(s, log))
	return api, collector, err
}
