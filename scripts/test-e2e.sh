#!/usr/bin/env bash
# Boots the full compose stack in an isolated project, runs Playwright smoke
# tests against Caddy, then removes the stack and its volumes. Arguments go to
# Playwright, for example: scripts/test-e2e.sh smoke stage7
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-e2e
export SECRETS_DIR="$PWD/.secrets-e2e"
export HTTPS_PORT=0   # random loopback port; avoids clashing with `make dev`
export EXTRA_ALLOWED_ORIGINS=https://caddy:8443   # Playwright reaches Caddy by service name
# Synthetic credential for the disposable e2e stack only.
E2E_ADMIN_PASSWORD="FAKE_PASSWORD_e2e_admin_1"
scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null
scripts/backup-key.sh "$SECRETS_DIR" >/dev/null

# Synthetic BMCs (compose.e2e.yaml): one unique synthetic password per mock.
# Each mock writes its CA and SPKI pin next to the password at start-up.
export COMPOSE_FILE=compose.yaml:compose.e2e.yaml
export E2E_UID="$(id -u)" E2E_GID="$(id -g)"
mkdir -p "$SECRETS_DIR/mockbmc" && chmod 700 "$SECRETS_DIR/mockbmc"
rm -f "$SECRETS_DIR"/mockbmc/*.pin "$SECRETS_DIR"/mockbmc/*.ca.pem
for n in 11 12 13; do printf 'FAKE_PASSWORD_bmc_%s\n' "$n" > "$SECRETS_DIR/mockbmc/192.0.2.$n.password"; done

cleanup() {
  if [[ "${KEEP_STACK:-0}" != 1 ]]; then
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

docker compose up -d --build --wait --wait-timeout 180

for n in 11 12 13; do
  for _ in $(seq 1 30); do [[ -s "$SECRETS_DIR/mockbmc/192.0.2.$n.pin" ]] && break; sleep 1; done
  [[ -s "$SECRETS_DIR/mockbmc/192.0.2.$n.pin" ]] || { echo "mock BMC 192.0.2.$n did not start" >&2; exit 1; }
done
BMC_PINS="$(for n in 11 12 13; do printf '%s=%s,' "$n" "$(tr -d '\n' < "$SECRETS_DIR/mockbmc/192.0.2.$n.pin")"; done)"

# First administrator, created the same way an operator would (password on stdin).
printf '%s\n' "$E2E_ADMIN_PASSWORD" | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username e2e.admin -display "Admin E2E"

docker run --rm --network invenio-dcim-e2e_edge \
  --cpus 2 --memory 2g --ipc=host \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=true -e BASE_URL=https://caddy:8443 -e E2E_ADMIN_PASSWORD="$E2E_ADMIN_PASSWORD" -e E2E_BMC_PINS="$BMC_PINS" \
  -v "$PWD/frontend":/app -w /app \
  mcr.microsoft.com/playwright:v1.65.2-noble \
  npx playwright test "$@"
