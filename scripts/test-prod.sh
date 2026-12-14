#!/usr/bin/env bash
# Runs the production package in a throwaway project on a random loopback
# port: self-signed certificate, synthetic login, mock webhook. Nothing
# leaves this machine and everything is removed at the end.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=invenio-dcim-prodtest
export SECRETS_DIR="$PWD/.secrets-prodtest"
export COMPOSE_FILE=compose.yaml:compose.prod.yaml:compose.notify.yaml:compose.prodtest.yaml
PASSWORD=FAKE_PASSWORD_prodtest_1
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1" >&2; exit 1; }

scripts/bootstrap.sh "$SECRETS_DIR" >/dev/null
scripts/backup-key.sh "$SECRETS_DIR" >/dev/null
tls="$SECRETS_DIR/tls"
mkdir -p "$tls"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=Prodtest CA" \
  -addext "basicConstraints=critical,CA:TRUE" -keyout "$tls/ca.key" -out "$tls/ca.pem" 2>/dev/null
leaf() { # name, key file, certificate file
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$1" -keyout "$2" -out "$tls/leaf.csr" 2>/dev/null
  openssl x509 -req -in "$tls/leaf.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca.key" -CAcreateserial -days 2 \
    -extfile <(echo "subjectAltName=DNS:$1") -out "$3" 2>/dev/null
}
leaf dcim.test "$SECRETS_DIR/tls_key.pem" "$SECRETS_DIR/tls_cert.pem"
leaf hook.test "$tls/hook.key" "$tls/hook.pem"
chmod 644 "$tls"/*.pem "$tls"/*.key "$SECRETS_DIR"/tls_*.pem
printf 'https://hook.test:8443/hook/FAKE_TOKEN_1' >"$SECRETS_DIR/notify_webhook_url"

# 1. Required settings are really required.
for missing in APP_PUBLIC_URL SITE_ADDRESS BIND_ADDRESS; do
  if (export APP_PUBLIC_URL=https://dcim.test SITE_ADDRESS=dcim.test BIND_ADDRESS=127.0.0.1; unset "$missing"; docker compose --env-file /dev/null config -q) 2>/dev/null; then
    bad "compose accepts a missing $missing"
  fi
done
ok "refuses to start without public URL, site address and bind address"

export APP_PUBLIC_URL=https://dcim.test SITE_ADDRESS=dcim.test BIND_ADDRESS=127.0.0.1 HTTPS_PORT=0
cleanup() { docker compose down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker compose build -q
refused() { # what, expected words in the error, then docker compose run arguments
  local what="$1" words="$2" out code=0; shift 2
  out="$(timeout 30 docker compose run --rm -T --no-deps "$@" 2>&1)" || code=$?
  [[ $code != 0 && $code != 124 && "$out" == *"$words"* ]] || bad "$what: exit $code, $out"
  ok "refuses $what"
}
refused "a public URL without https" "APP_PUBLIC_URL with https" -e APP_PUBLIC_URL=http://dcim.test api api
refused "an API without its MFA key" "MFA_KEK_FILE is missing or empty" -e MFA_KEK_FILE=/dev/null api api
refused "a collector without its private key" "BMC_PRIVATE_KEY_FILE is missing or empty" -e BMC_PRIVATE_KEY_FILE=/dev/null collector collector

docker compose up -d --wait --wait-timeout 180 >/dev/null 2>&1 || { docker compose ps -a; docker compose logs --tail 20; bad "the stack did not become healthy"; }
ok "stack healthy"

# 2. Ports, users and privileges as they really run.
ports="$(docker compose ps -q | xargs docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{$p}}{{"\n"}}{{end}}{{end}}' | sed '/^$/d')"
[[ "$ports" == "127.0.0.1 8443/tcp" ]] || bad "published ports: $ports"
ok "one published port, on the bind address only"
for s in api worker collector backup caddy; do
  id="$(docker compose ps -q "$s")"
  read -r ro priv caps sec < <(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}' "$id")
  uid="$(docker top "$id" -eo pid,uid | awk 'NR>1 {print $2}' | sort -u | tr '\n' ' ')"
  [[ "$ro $priv $caps $sec" == "true false [ALL] [no-new-privileges:true]" && " $uid" != *" 0 "* ]] || bad "$s runs as uid $uid with $ro $priv $caps $sec"
done
ok "application containers: not root, read-only, no capabilities"
for s in api worker backup caddy; do
  if docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' "$(docker compose ps -q "$s")" | grep -q 'bmc_key_v1 '; then bad "$s can read the BMC private key"; fi
done
if docker compose ps -q | xargs docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' | grep -q backup_identity; then bad "a container can read the backup identity"; fi
ok "only the collector holds the BMC private key; nobody holds the backup identity"

# 3. What a browser gets.
port="$(docker compose port caddy 8443 | sed 's/.*://')"
get() { curl -sS --max-time 10 --cacert "$tls/ca.pem" --resolve "dcim.test:$port:127.0.0.1" "$@"; }
[[ "$(get -o /dev/null -w '%{http_code}' "https://dcim.test:$port/")" == 200 ]] || bad "the page does not load"
[[ "$(get "https://dcim.test:$port/health/ready")" == *'"ready"'* ]] || bad "not ready"
h="$(get -D - -o /dev/null "https://dcim.test:$port/" | tr -d '\r' | tr 'A-Z' 'a-z')"
for want in "strict-transport-security: max-age=31536000" "x-content-type-options: nosniff" "x-frame-options: deny" "referrer-policy: no-referrer" "content-security-policy: default-src 'self'"; do
  [[ "$h" == *"$want"* ]] || bad "header missing: $want"
done
[[ "$h" != *$'\nserver:'* ]] || bad "the Server header is sent"
[[ "$(get -o /dev/null -w '%{http_code}' "https://dcim.test:$port/api/v1/sites")" == 401 ]] || bad "data without a login"
if curl -sS --max-time 5 --tls-max 1.1 -k --resolve "dcim.test:$port:127.0.0.1" "https://dcim.test:$port/" >/dev/null 2>&1; then bad "TLS 1.1 is accepted"; fi
ok "page, health, security headers, 401 without login, no old TLS"

# 4. Login, system page and one real notification through the worker.
printf 'FAKE_PASSWORD_prodtest_0\n' | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username ops.admin -display "Ops" >/dev/null 2>&1
docker compose exec -T -e PASSWORD="$PASSWORD" hook node /check.mjs || { docker compose logs --tail 10 worker; bad "login or notification"; }

# 5. First backup of the production package.
for _ in $(seq 1 45); do [[ -n "$(scripts/backup.sh list)" ]] && break; sleep 2; done
[[ -n "$(scripts/backup.sh list)" ]] || bad "no backup was made"
ok "first backup made"
if docker compose logs --no-log-prefix 2>&1 | grep -qE "FAKE_TOKEN_1|FAKE_PASSWORD|$(cat "$SECRETS_DIR/db_api_password")"; then bad "a secret is in the logs"; fi
ok "no secret in any log"
echo "Production package test passed."
