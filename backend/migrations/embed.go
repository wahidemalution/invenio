// Package migrations embeds the authoritative SQL migrations (Goose format).
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
