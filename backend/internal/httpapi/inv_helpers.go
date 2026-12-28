package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/inventory"
)

// encodeCursor packs the last row's sort key and id into an opaque token.
func encodeCursor(key string, id uuid.UUID) string {
	return base64.RawURLEncoding.EncodeToString([]byte(key + "\x00" + id.String()))
}

// decodeCursor returns the keyset start. An empty cursor starts at the
// beginning; a malformed one is rejected.
func decodeCursor(c string) (string, uuid.UUID, bool) {
	if c == "" {
		return "", uuid.Nil, true
	}
	raw, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return "", uuid.Nil, false
	}
	key, idText, ok := strings.Cut(string(raw), "\x00")
	if !ok {
		return "", uuid.Nil, false
	}
	id, err := uuid.Parse(idText)
	if err != nil {
		return "", uuid.Nil, false
	}
	return key, id, true
}

func readCursor(w http.ResponseWriter, r *http.Request) (string, uuid.UUID, bool) {
	key, id, ok := decodeCursor(r.URL.Query().Get("cursor"))
	if !ok {
		invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
	}
	return key, id, ok
}

// numericCursor is for history lists keyed by a bigint id (newest first).
func numericCursor(w http.ResponseWriter, r *http.Request) (int64, bool) {
	c := r.URL.Query().Get("cursor")
	if c == "" {
		return 1<<63 - 1, true
	}
	n, err := strconv.ParseInt(c, 10, 64)
	if err != nil || n < 1 {
		invalid(w, r, "cursor", "The cursor is not valid. Start again from the first page.")
		return 0, false
	}
	return n, true
}

// optional distinguishes an absent JSON field from an explicit null, which a
// PATCH needs to clear a nullable column.
type optional[T any] struct {
	Set   bool
	Value *T
}

func (o *optional[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	if string(b) == "null" {
		o.Value = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	o.Value = &v
	return nil
}

// or returns the new value when the field was sent, else the current one.
func (o optional[T]) or(cur *T) *T {
	if o.Set {
		return o.Value
	}
	return cur
}

func notFound(w http.ResponseWriter, r *http.Request) {
	WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
}

// canRead hides what the caller may not see: out of scope looks like missing.
func (a *api) canRead(w http.ResponseWriter, r *http.Request, site uuid.UUID) bool {
	_, p := authFrom(r.Context())
	if p.Can(auth.PermInventoryRead, site) {
		return true
	}
	notFound(w, r)
	return false
}

// canWrite requires inventory.write for the site. Someone who cannot even
// read the site gets 404; someone who can read it gets an audited 403.
func (a *api) canWrite(w http.ResponseWriter, r *http.Request, site uuid.UUID) bool {
	_, p := authFrom(r.Context())
	if p.Can(auth.PermInventoryWrite, site) {
		return true
	}
	if !p.Can(auth.PermInventoryRead, site) {
		notFound(w, r)
		return false
	}
	a.deny(w, r, auth.PermInventoryWrite, &site)
	return false
}

// pgViolation extracts the SQLSTATE and constraint of a database error.
func pgViolation(err error) (code, constraint string) {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return pg.Code, pg.ConstraintName
	}
	return "", ""
}

// conflictOn answers 409 with code/message when err is a unique violation of
// the named constraint. It returns true when it handled the error.
func conflictOn(w http.ResponseWriter, r *http.Request, err error, constraint, code, msg string, details map[string]any) bool {
	c, name := pgViolation(err)
	if c == "23505" && name == constraint {
		WriteError(w, r, http.StatusConflict, code, msg, details)
		return true
	}
	return false
}

func staleVersion(w http.ResponseWriter, r *http.Request) {
	WriteError(w, r, http.StatusConflict, "stale_version", "The record was changed by someone else. Reload and try again.", nil)
}

// domainError maps inventory errors to the standard envelope. It returns
// false when err is not a domain error so the caller can treat it as internal.
func (a *api) domainError(w http.ResponseWriter, r *http.Request, err error) bool {
	var de *inventory.Error
	if !errors.As(err, &de) {
		return false
	}
	status := http.StatusInternalServerError
	switch de.Kind {
	case inventory.KindNotFound:
		status = http.StatusNotFound
	case inventory.KindStale, inventory.KindConflict:
		status = http.StatusConflict
	case inventory.KindInvalid:
		status = http.StatusUnprocessableEntity
	}
	WriteError(w, r, status, de.Code, de.Message, de.Details)
	return true
}

func (a *api) fail(w http.ResponseWriter, r *http.Request, err error) {
	if a.domainError(w, r, err) {
		return
	}
	a.internal(w, r, err)
}

func issueResponse(w http.ResponseWriter, r *http.Request, issues []inventory.FieldIssue) {
	first := issues[0]
	WriteError(w, r, http.StatusUnprocessableEntity, first.Code, first.Message, map[string]any{"field": first.Field, "issues": issues})
}

func ptrIf(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func itoa64(n int64) string { return strconv.FormatInt(n, 10) }
