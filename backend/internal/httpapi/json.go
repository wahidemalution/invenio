package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
)

const maxJSONBody = 64 << 10

// decode reads a bounded JSON body and rejects unknown fields. On failure it
// writes a 422 and returns false.
func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		WriteError(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send application/json.", nil)
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJSONBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			WriteError(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "Request body is too large.", nil)
			return false
		}
		WriteError(w, r, http.StatusUnprocessableEntity, "invalid_json", "Request body is not valid JSON for this endpoint.", nil)
		return false
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		WriteError(w, r, http.StatusUnprocessableEntity, "invalid_json", "Request body must contain one JSON object.", nil)
		return false
	}
	return true
}

func invalid(w http.ResponseWriter, r *http.Request, field, msg string) {
	WriteError(w, r, http.StatusUnprocessableEntity, "validation_failed", msg, map[string]any{"field": field})
}

// pageLimit parses ?limit= with default 50 and maximum 200 (plan section 13).
func pageLimit(r *http.Request) int32 {
	n, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil || n <= 0 {
		return 50
	}
	return int32(min(n, 200))
}

type page[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}
