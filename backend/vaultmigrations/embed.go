// Package vaultmigrations embeds the SQL migrations of the credential
// vault's own database (ADR-0018).
package vaultmigrations

import "embed"

//go:embed *.sql
var FS embed.FS
