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
for missing in APP_PUBLIC_URL SITE_ADDRESS BIND_ADDRESS ALLOWED_CLIENT_CIDRS; do
  if (export APP_PUBLIC_URL=https://dcim.test SITE_ADDRESS=dcim.test BIND_ADDRESS=127.0.0.1 ALLOWED_CLIENT_CIDRS=192.0.2.0/24; unset "$missing"; docker compose --env-file /dev/null config -q) 2>/dev/null; then
    bad "compose accepts a missing $missing"
  fi
done
ok "refuses to start without public URL, site address, bind address and allowed clients"

# Bound to Docker's own bridge address, which exists on this host only, and
# called from this host's network address. Docker keeps that source address,
# as it does for other machines; from loopback Caddy would see the gateway.
BIND="$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')"
HOST="$(hostname -I | awk '{print $1}')"
export APP_PUBLIC_URL=https://dcim.test SITE_ADDRESS=dcim.test BIND_ADDRESS="$BIND" HTTPS_PORT=0 ALLOWED_CLIENT_CIDRS="192.0.2.0/24 $HOST/32"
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
refused "a collector without its certificate" "VAULT_TLS_CERT_FILE is missing or empty" -e VAULT_TLS_CERT_FILE=/dev/null collector collector
refused "an API without the vault's address" "VAULT_URL is required" -e VAULT_URL= api api
refused "a vault without its private key" "VAULT_PRIVATE_KEY_FILE is missing or empty" -e VAULT_PRIVATE_KEY_FILE=/dev/null vault vault

docker compose up -d --wait --wait-timeout 180 >/dev/null 2>&1 || { docker compose ps -a; docker compose logs --tail 20; bad "the stack did not become healthy"; }
ok "stack healthy"

# 2. Ports, users and privileges as they really run.
ports="$(docker compose ps -q | xargs docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{$p}}{{"\n"}}{{end}}{{end}}' | sed '/^$/d')"
[[ "$ports" == "$BIND 8443/tcp" ]] || bad "published ports: $ports"
ok "one published port, on the bind address only"
for s in api worker collector backup vault vault-backup caddy; do
  id="$(docker compose ps -q "$s")"
  read -r ro priv caps sec < <(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}' "$id")
  uid="$(docker top "$id" -eo pid,uid | awk 'NR>1 {print $2}' | sort -u | tr '\n' ' ')"
  [[ "$ro $priv $caps $sec" == "true false [ALL] [no-new-privileges:true]" && " $uid" != *" 0 "* ]] || bad "$s runs as uid $uid with $ro $priv $caps $sec"
done
ok "application containers: not root, read-only, no capabilities"
mounts() { docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' "$(docker compose ps -q "$1")"; }
nets() { docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$(docker compose ps -q "$1")" | sed "s/${COMPOSE_PROJECT_NAME}_//g"; }
for s in postgres vault-db vault-backup api worker collector backup caddy; do
  if mounts "$s" | grep -qE '/vault_key(_previous)? '; then bad "$s can read the vault's private key"; fi
done
mounts vault | grep -q '/vault_key ' || bad "the vault has no key"
if docker compose ps -q | xargs docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' | grep -q vault-ca; then bad "a container can read the key of the vault's CA"; fi
if docker compose ps -q | xargs docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' | grep -q backup_identity; then bad "a container can read the backup identity"; fi
ok "only the vault holds its private key; nobody holds the CA key or the backup identity"
want="api:backend vault-app |collector:backend management vault-collector |vault:vault-app vault-collector vault-data |vault-db:vault-data |vault-backup:vault-data |caddy:backend edge |postgres:backend |"
got=""; for s in api collector vault vault-db vault-backup caddy postgres; do got+="$s:$(nets "$s" | tr ' ' '\n' | sed '/^$/d' | sort | tr '\n' ' ')|"; done
[[ "$got" == "$want" ]] || bad "networks: $got"
for n in vault-app vault-collector vault-data; do
  [[ "$(docker network inspect -f '{{.Internal}}' "${COMPOSE_PROJECT_NAME}_$n")" == true ]] || bad "$n has a way out"
done
ok "the vault's networks: one per pair, none leads outside"

# The certificate decides who may use which listener (ADR-0018).
probe() { # port, client certificate name or -, path: prints an HTTP status or "refused"
  docker run --rm --network "${COMPOSE_PROJECT_NAME}_vault-app" --cap-drop ALL --read-only --memory 128m -u "$(id -u):$(id -g)" \
    -v "$SECRETS_DIR:/s:ro" node:24.21.0-bookworm-slim node -e '
      const [port, name, path] = process.argv.slice(1), fs = require("fs"), f = (x) => fs.readFileSync("/s/" + x)
      const own = name === "-" ? {} : { cert: f(name + ".pem"), key: f(name + ".key") }
      const r = require("https").request({ host: "vault", port, path, method: path.endsWith("release") ? "POST" : "GET", ca: f("vault_ca.pem"), ...own }, (a) => { console.log(a.statusCode); a.resume() })
      r.on("error", () => console.log("refused")); r.setTimeout(5000, () => r.destroy(new Error("t"))); r.end()' "$1" "$2" "$3"
}
rel=/v1/credentials/00000000-0000-4000-8000-000000000001/release
[[ "$(probe 8443 vault_api_client /v1/status)" == 200 ]] || bad "the API certificate is not accepted"
[[ "$(probe 8443 vault_api_client $rel)" == 40[45] ]] || bad "the API listener knows a release"
for x in "8444 vault_api_client $rel" "8443 vault_collector_client /v1/credentials" "8443 - /v1/status" "8444 - $rel"; do
  # shellcheck disable=SC2086
  [[ "$(probe $x)" == refused ]] || bad "the vault answers: $x"
done
ok "vault: each certificate opens its own listener only, none without one"

# 3. What a browser gets.
port="$(docker compose port caddy 8443 | sed 's/.*://')"
get() { curl -sS --interface "$HOST" --max-time 10 --cacert "$tls/ca.pem" --resolve "dcim.test:$port:$BIND" "$@"; }
[[ "$(get -o /dev/null -w '%{http_code}' "https://dcim.test:$port/")" == 200 ]] || bad "the page does not load"
[[ "$(get "https://dcim.test:$port/health/ready")" == *'"ready"'* ]] || bad "not ready"
h="$(get -D - -o /dev/null "https://dcim.test:$port/" | tr -d '\r' | tr 'A-Z' 'a-z')"
for want in "strict-transport-security: max-age=31536000" "x-content-type-options: nosniff" "x-frame-options: deny" "referrer-policy: no-referrer" "content-security-policy: default-src 'self'"; do
  [[ "$h" == *"$want"* ]] || bad "header missing: $want"
done
[[ "$h" != *$'\nserver:'* ]] || bad "the Server header is sent"
[[ "$(get -o /dev/null -w '%{http_code}' "https://dcim.test:$port/api/v1/sites")" == 401 ]] || bad "data without a login"
if curl -sS --interface "$HOST" --max-time 5 --tls-max 1.1 -k --resolve "dcim.test:$port:$BIND" "https://dcim.test:$port/" >/dev/null 2>&1; then bad "TLS 1.1 is accepted"; fi
ok "page, health, security headers, 401 without login, no old TLS"

# 4. Login, system page and one real notification through the worker.
printf 'FAKE_PASSWORD_prodtest_0\n' | docker compose exec -T api /usr/local/bin/dcim admin bootstrap -username ops.admin -display "Ops" >/dev/null 2>&1
# The test client sits inside Docker, so its address is allowed as well.
hook="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}/32 {{end}}' "$(docker compose ps -q hook)")"
ALLOWED_CLIENT_CIDRS="$HOST/32 $hook" docker compose up -d --no-deps --wait caddy >/dev/null 2>&1
docker compose exec -T -e PASSWORD="$PASSWORD" hook node /check.mjs || { docker compose logs --tail 10 worker; bad "login or notification"; }

# 5. First backup of the production package.
for _ in $(seq 1 45); do [[ "$(scripts/backup.sh list)" == *dcim-*vault-* ]] && break; sleep 2; done
[[ "$(scripts/backup.sh list)" == *dcim-*vault-* ]] || bad "no backup was made"
ok "first backups made, of the application and the vault"
if docker compose logs --no-log-prefix 2>&1 | grep -qE "FAKE_TOKEN_1|FAKE_PASSWORD|$(cat "$SECRETS_DIR/db_api_password")|$(cat "$SECRETS_DIR/vault_db_app_password")"; then bad "a secret is in the logs"; fi
ok "no secret in any log"

# 6. Another address gets no answer at all. The allowed list above named this
# host's address exactly, so Caddy sees who really connects.
ALLOWED_CLIENT_CIDRS="192.0.2.0/24" docker compose up -d --no-deps --wait caddy >/dev/null 2>&1
port="$(docker compose port caddy 8443 | sed 's/.*://')"
for p in / /health/ready /api/v1/sites; do
  if code="$(get -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: 192.0.2.7" "https://dcim.test:$port$p" 2>/dev/null)"; then bad "an address outside the allowed networks got $code for $p"; fi
done
ok "clients outside ALLOWED_CLIENT_CIDRS are cut off"
echo "Production package test passed."
