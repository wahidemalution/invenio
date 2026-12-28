// Package logging builds the structured slog logger used by every process.
// Attributes whose key looks secret-bearing are redacted before output as a
// safety net; code must still avoid passing secrets to the logger.
package logging

import (
	"io"
	"log/slog"
	"strings"
)

const Redacted = "[REDACTED]"

var sensitiveKeyParts = []string{
	"password", "passwd", "secret", "token", "authorization", "cookie",
	"session", "credential", "kek", "dek", "private_key", "database_url", "dsn",
}

// IsSensitiveKey reports whether an attribute key must never be logged in clear.
func IsSensitiveKey(key string) bool {
	k := strings.ToLower(key)
	for _, part := range sensitiveKeyParts {
		if strings.Contains(k, part) {
			return true
		}
	}
	return false
}

func New(w io.Writer, level string, process string) *slog.Logger {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(level))
	h := slog.NewJSONHandler(w, &slog.HandlerOptions{
		Level: lvl,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if IsSensitiveKey(a.Key) {
				return slog.String(a.Key, Redacted)
			}
			return a
		},
	})
	return slog.New(h).With(slog.String("process", process))
}
