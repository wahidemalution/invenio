#!/usr/bin/env bash
# PostgreSQL integration tests against a disposable database.
# Usage: go-integration.sh [go test arguments and packages]
# TEST_DATABASE=2 or 3 uses another copy of the databases, so that groups of
# packages can run at the same time. Within a group packages run one by one.
set -euo pipefail
cd /src/backend
if [[ -n "${TEST_DATABASE:-}" ]]; then
  urls="$(mktemp -d)"
  for v in TEST_DATABASE_URL_FILE TEST_API_DATABASE_URL_FILE TEST_COLLECTOR_DATABASE_URL_FILE TEST_WORKER_DATABASE_URL_FILE TEST_VAULT_OWNER_URL_FILE TEST_VAULT_APP_URL_FILE; do
    sed -E "s#/(dcim|vault)\?#/\1_${TEST_DATABASE}?#" "${!v}" >"$urls/$v"
    export "$v=$urls/$v"
  done
fi
if [[ $# -eq 0 ]]; then
  set -- ./internal/store/... ./internal/auth/... ./internal/inventory/... ./internal/vault/... ./internal/vaultimport/... ./internal/httpapi/... ./internal/collector/...
fi
go test -v -p 1 -race -count=1 -tags integration "$@"
