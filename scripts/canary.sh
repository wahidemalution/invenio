#!/usr/bin/env bash
# The canary: the production package on this machine's loopback, for the first
# real servers (docs/release-checklist.md, part 4). It starts empty and reads
# a BMC only after its network is approved and the BMC is enrolled in the UI.
#   scripts/canary.sh             start or update, https://localhost:9445
#   scripts/canary.sh pin FILE    pin of a BMC certificate saved from a browser
#   scripts/canary.sh pause       stop reading BMCs at once; pages keep working
#   scripts/canary.sh stop        stop everything; the data stays
set -euo pipefail
if [[ "${1:-up}" == pin ]]; then
  [[ -s "${2:-}" ]] || { echo "usage: $0 pin FILE" >&2; exit 2; }
  der=DER; if grep -qa "BEGIN CERTIFICATE" "$2"; then der=PEM; fi
  openssl x509 -inform "$der" -in "$2" -noout -subject -enddate
  openssl x509 -inform "$der" -in "$2" -pubkey -noout | openssl pkey -pubin -outform der | sha256sum | cut -d' ' -f1
  exit
fi
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-canary COMPOSE_FILE=compose.yaml:compose.prod.yaml
export SECRETS_DIR="$PWD/.secrets-canary" HTTPS_PORT=9445 BIND_ADDRESS=127.0.0.1
# Reachable from this machine only; Caddy sees Docker's own gateway address.
export ALLOWED_CLIENT_CIDRS="127.0.0.0/8 172.16.0.0/12 192.168.0.0/16"
export SITE_ADDRESS=localhost APP_PUBLIC_URL=https://localhost:9445
case "${1:-up}" in
  up) ;;
  pause) docker compose stop collector; exit ;;
  stop) docker compose stop; exit ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null
scripts/backup-key.sh "$SECRETS_DIR" >/dev/null
if [[ ! -s "$SECRETS_DIR/tls_cert.pem" ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 365 -subj "/CN=localhost" \
    -addext "subjectAltName=DNS:localhost" -keyout "$SECRETS_DIR/tls_key.pem" -out "$SECRETS_DIR/tls_cert.pem" 2>/dev/null
  # Caddy runs as another user; the directory itself stays closed to others.
  chmod 644 "$SECRETS_DIR/tls_key.pem" "$SECRETS_DIR/tls_cert.pem"
fi
# Passwords stored before the credential vault move into it (ADR-0018).
scripts/vault-import.sh
docker compose up -d --build --wait --wait-timeout 180
first="$SECRETS_DIR/first_password"
if [[ "$(docker compose exec -T postgres psql -U postgres -d dcim -XqAt -c 'SELECT count(*) FROM users')" == 0 ]]; then
  (umask 077; openssl rand -hex 12 >"$first")
  docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username admin -display "Admin" <"$first" >/dev/null
fi
echo "Canary: https://localhost:9445  username: admin  first password: cat $first"
