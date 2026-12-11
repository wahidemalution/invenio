#!/usr/bin/env bash
# PostgreSQL integration tests against a disposable database.
set -euo pipefail
cd /src/backend
go test -v -p 1 -race -count=1 -tags integration ./internal/store/... ./internal/auth/... ./internal/inventory/... ./internal/httpapi/... ./internal/collector/...
