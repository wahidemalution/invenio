#!/usr/bin/env bash
# Boots the full compose stack in an isolated project, runs Playwright smoke
# tests against Caddy, then removes the stack and its volumes.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-e2e
export SECRETS_DIR="$PWD/.secrets-e2e"
export HTTPS_PORT=0   # random loopback port; avoids clashing with `make dev`
export EXTRA_ALLOWED_ORIGINS=https://caddy:8443   # Playwright reaches Caddy by service name
# Synthetic credential for the disposable e2e stack only.
E2E_ADMIN_PASSWORD="FAKE_PASSWORD_e2e_admin_1"
scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null

cleanup() {
  if [[ "${KEEP_STACK:-0}" != 1 ]]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

docker compose up -d --build --wait --wait-timeout 180

# First administrator, created the same way an operator would (password on stdin).
printf '%s\n' "$E2E_ADMIN_PASSWORD" | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username e2e.admin -display "Admin E2E"

docker run --rm --network invenio-dcim-e2e_edge \
  --cpus 2 --memory 2g --ipc=host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=true -e BASE_URL=https://caddy:8443 -e E2E_ADMIN_PASSWORD="$E2E_ADMIN_PASSWORD" \
  -v "$PWD/frontend":/app -w /app \
  mcr.microsoft.com/playwright:v1.65.2-noble \
  npx playwright test
