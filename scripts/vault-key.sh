#!/usr/bin/env bash
# Changes the private key of the credential vault (ADR-0018, decision 6) in a
# running stack. No password has to be typed again and polling continues.
#   scripts/vault-key.sh rotate
# The old key goes to SECRETS_DIR/vault-old-keys: backups made before today
# need it. Move it to where the backup identity is kept, off this host, and
# destroy it when the last of those backups has expired (BACKUP_KEEP_DAYS).
# Set COMPOSE_PROJECT_NAME, COMPOSE_FILE and SECRETS_DIR for another stack.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${1:-}" == rotate ]] || { sed -n '2,8p' "$0"; exit 2; }
dir="${SECRETS_DIR:-$PWD/.secrets}"
vault() { docker compose exec -T vault /usr/local/bin/dcim vault "$@"; }
# Compose mounts files, so they are rewritten in place.
umask 077
if [[ ! -s "$dir/vault_key_previous.pem" ]]; then
  mkdir -p "$dir/vault-old-keys"
  cp "$dir/vault_key.pem" "$dir/vault-old-keys/vault_key_until_$(date -u +%Y%m%dT%H%M%SZ).pem"
  cat "$dir/vault_key.pem" >"$dir/vault_key_previous.pem"
else
  echo "continuing the key change that was started earlier"
fi
if cmp -s "$dir/vault_key.pem" "$dir/vault_key_previous.pem"; then
  new="$(openssl genpkey -algorithm X25519 2>/dev/null)"
  printf '%s\n' "$new" >"$dir/vault_key.pem"
fi
openssl pkey -in "$dir/vault_key.pem" -pubout 2>/dev/null >"$dir/vault_key.pub.pem"
# The vault first: it must know the new key before the API seals with it.
docker compose up -d --no-deps --force-recreate --wait vault
docker compose up -d --no-deps --force-recreate --wait api
vault rewrap
report="$(vault check)"
echo "$report"
[[ "$report" == *'"sealed_with_previous_key": 0'* && "$report" == *'"failed": 0'* ]] || { echo "not finished: run this command again" >&2; exit 1; }
: >"$dir/vault_key_previous.pem"
docker compose up -d --no-deps --force-recreate --wait vault
echo "The vault uses its new key only. Old key: $dir/vault-old-keys (move it off this host)."
