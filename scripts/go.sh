#!/usr/bin/env bash
# Runs a command in the capped Go tools container (2 CPU, 2 GB RAM).
# Example: scripts/go.sh go test ./internal/auth/...
set -euo pipefail
cd "$(dirname "$0")/.."
vol=invenio-dcim-dev-gocache
if ! docker volume inspect "$vol" >/dev/null 2>&1; then
  docker volume create "$vol" >/dev/null
  docker run --rm -v "$vol":/cache busybox:1.37 sh -c "mkdir -p /cache/go-build /cache/mod && chown -R $(id -u):$(id -g) /cache"
fi
exec docker run --rm --cpus=2 --memory=2g --memory-swap=2g --pids-limit=512 \
  -e GOMAXPROCS=2 -e GOMEMLIMIT=1536MiB -e HOME=/tmp \
  -e GOCACHE=/cache/go-build -e GOMODCACHE=/cache/mod -e GOPATH=/cache/gopath -e GOFLAGS="${GOFLAGS:--mod=readonly}" \
  -u "$(id -u):$(id -g)" -v "$vol":/cache -v "$PWD":/src -w /src/backend \
  invenio-dcim-tools:dev "$@"
