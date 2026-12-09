#!/usr/bin/env bash
# Go static checks and unit tests. Runs inside the capped tools container.
set -euo pipefail
cd /src/backend

echo "== go mod verify"
go mod download
go mod verify

echo "== gofmt"
unformatted="$(gofmt -l .)"
if [[ -n "$unformatted" ]]; then
  echo "gofmt needed:"; echo "$unformatted"; exit 1
fi

echo "== go vet"
go vet ./...

echo "== sqlc generated code is current"
sqlc diff

echo "== unit tests (race, -p 2)"
go test -p 2 -race -count=1 ./...

echo "== govulncheck"
govulncheck ./...
