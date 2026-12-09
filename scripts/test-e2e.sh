#!/usr/bin/env bash
# Boots the full compose stack in an isolated project, runs Playwright smoke
# tests against Caddy, then removes the stack and its volumes.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-e2e
export SECRETS_DIR="$PWD/.secrets-e2e"
export HTTPS_PORT=0   # random loopback port; avoids clashing with `make dev`
scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null

cleanup() {
  if [[ "${KEEP_STACK:-0}" != 1 ]]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

docker compose up -d --build --wait --wait-timeout 180

docker run --rm --network invenio-dcim-e2e_edge \
  --cpus 2 --memory 2g --ipc=host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=true -e BASE_URL=https://caddy:8443 \
  -v "$PWD/frontend":/app -w /app \
  mcr.microsoft.com/playwright:v1.65.2-noble \
  npx playwright test
