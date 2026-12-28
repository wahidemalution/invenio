// Package inventory holds the DCIM domain rules: rack geometry, placement,
// move and reservation transactions. It knows nothing about HTTP; callers map
// Error kinds to status codes.
package inventory

import "fmt"

// Kind classifies a domain failure for the transport layer.
type Kind int

const (
	KindNotFound Kind = iota + 1 // 404
	KindStale                    // 409, row version moved on
	KindConflict                 // 409, state forbids the change
	KindInvalid                  // 422, input violates a business rule
)

// Error is a stable, client-safe domain error. Code never changes once
// released; Details must not carry database text.
type Error struct {
	Kind    Kind
	Code    string
	Message string
	Details map[string]any
}

func (e *Error) Error() string { return fmt.Sprintf("%s: %s", e.Code, e.Message) }

func newErr(kind Kind, code, msg string, details map[string]any) *Error {
	return &Error{Kind: kind, Code: code, Message: msg, Details: details}
}

var (
	errDeviceNotFound = newErr(KindNotFound, "not_found", "The requested resource does not exist.", nil)
	errStale          = newErr(KindStale, "stale_version", "The record was changed by someone else. Reload and try again.", nil)
)
