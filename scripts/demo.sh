#!/usr/bin/env bash
# Demo stack with synthetic data on https://localhost:9444, separate from the
# development stack (own project, database and secrets).
#   scripts/demo.sh        build it from zero; anything changed in the demo is lost
#   scripts/demo.sh down   remove it with its data
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-demo
export COMPOSE_FILE=compose.yaml:compose.demo.yaml
export SECRETS_DIR="$PWD/.secrets-demo"
export HTTPS_PORT="${DEMO_PORT:-9444}"
export APP_PUBLIC_URL="https://localhost:$HTTPS_PORT"
export DEMO_UID="$(id -u)" DEMO_GID="$(id -g)"
# Synthetic login for this loopback-only, disposable stack.
DEMO_USER=demo
DEMO_PASSWORD=FAKE_PASSWORD_demo_1

docker compose down -v --remove-orphans
[[ "${1:-up}" == down ]] && { rm -rf "$SECRETS_DIR"; exit 0; }

scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null
scripts/backup-key.sh "$SECRETS_DIR" >/dev/null
mock="$SECRETS_DIR/mockbmc"
mkdir -p "$mock" && chmod 700 "$mock"
rm -f "$mock"/*.pin "$mock"/*.ca.pem
# One address per mock BMC in compose.demo.yaml, which explains the numbering.
hosts="$(grep -oE 'ipv4_address: 198\.51\.100\.[0-9]+' compose.demo.yaml | grep -oE '[0-9]+$' | tr '\n' ' ')"
for n in $hosts; do printf 'FAKE_PASSWORD_bmc_%s\n' "$n" >"$mock/198.51.100.$n.password"; done

docker compose up -d --build --wait --wait-timeout 180

pins=""
for n in $hosts; do
  for _ in $(seq 1 30); do [[ -s "$mock/198.51.100.$n.pin" ]] && break; sleep 1; done
  [[ -s "$mock/198.51.100.$n.pin" ]] || { echo "mock BMC 198.51.100.$n did not start" >&2; exit 1; }
  pins+="$n=$(tr -d '\n' <"$mock/198.51.100.$n.pin"),"
done

printf 'FAKE_PASSWORD_demo_0\n' | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username "$DEMO_USER" -display "Demo Account"
docker run --rm --network invenio-dcim-demo_backend --cpus 1 --memory 256m --read-only -u "$(id -u):$(id -g)" \
  -e ORIGIN="$APP_PUBLIC_URL" -e DEMO_USER="$DEMO_USER" -e DEMO_PASSWORD="$DEMO_PASSWORD" -e PINS="$pins" \
  -v "$PWD/scripts/demo-seed.mjs:/seed/demo-seed.mjs:ro" -v "$PWD/scripts/demo-parts.mjs:/seed/demo-parts.mjs:ro" node:24.21.0-bookworm-slim node /seed/demo-seed.mjs

echo "Demo: $APP_PUBLIC_URL  username: $DEMO_USER  password: $DEMO_PASSWORD"
