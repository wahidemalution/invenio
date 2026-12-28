#!/usr/bin/env bash
# Creates local development secrets in .secrets/ (gitignored), or in the
# directory given as the first argument.
# Idempotent: existing files are kept so the database keeps working.
# Never prints secret values.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-$root/.secrets}"
mkdir -p "$dir"
chmod 700 "$dir"

rand_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

make_secret() {
  local name="$1" value="$2"
  local file="$dir/$name"
  if [[ -s "$file" ]]; then
    echo "keep    $name"
    return
  fi
  umask 077
  printf '%s' "$value" >"$file"
  echo "created $name"
}

make_secret postgres_superuser_password "$(rand_hex 24)"
for role in migrator api worker collector backup; do
  make_secret "db_${role}_password" "$(rand_hex 24)"
done

# Database URLs are derived from the password files so they stay consistent.
for role in migrator api worker collector; do
  pw="$(cat "$dir/db_${role}_password")"
  make_secret "db_${role}_url" "postgres://dcim_${role}:${pw}@postgres:5432/dcim?sslmode=disable"
done

# MFA seed key-encryption key (API only). 32 random bytes, base64.
make_secret mfa_kek_v1 "$(head -c 32 /dev/urandom | base64 | tr -d '\n')"

# Outgoing notifications (ADR-0013). Empty means: not configured.
for name in notify_webhook_url notify_smtp_password; do
  [[ -e "$dir/$name" ]] || { (umask 077; : >"$dir/$name"); echo "created $name (empty)"; }
done

# Credential vault (ADR-0018): its own database roles, its key pair and the
# certificates of its callers. The API gets the public key and can seal a
# password but not open it. Only the vault gets the private key.
make_secret vault_postgres_password "$(rand_hex 24)"
for role in owner app backup; do
  make_secret "vault_db_${role}_password" "$(rand_hex 24)"
done
for role in owner app; do
  pw="$(cat "$dir/vault_db_${role}_password")"
  make_secret "vault_db_${role}_url" "postgres://vault_${role}:${pw}@vault-db:5432/vault?sslmode=disable"
done
if [[ ! -s "$dir/vault_key.pem" ]]; then
  (umask 077
  openssl genpkey -algorithm X25519 -out "$dir/vault_key.pem" 2>/dev/null
  openssl pkey -in "$dir/vault_key.pem" -pubout -out "$dir/vault_key.pub.pem" 2>/dev/null)
  echo "created vault_key.pem / vault_key.pub.pem"
else
  echo "keep    vault_key.pem"
fi
# Empty unless a key rotation is in progress (scripts/vault-key.sh).
[[ -e "$dir/vault_key_previous.pem" ]] || { (umask 077; : >"$dir/vault_key_previous.pem"); echo "created vault_key_previous.pem (empty)"; }
"$root/scripts/vault-certs.sh" "$dir"
rm -f "$dir/kek_v1"  # superseded by mfa_kek_v1 and the key pairs (ADR-0004)

# Compose secrets are mounted read-only into containers that run as non-root
# users with different UIDs, so the files must be world-readable inside the
# 0700 directory. The directory permission protects them on the host.
# The backup identity and old dumps are not mounted anywhere and stay private.
find "$dir" -maxdepth 1 -type f ! -name backup_identity.txt ! -name "*.dump" -exec chmod 644 {} +
echo "Secrets ready in $dir (directory mode 700). Do not commit or share them."
