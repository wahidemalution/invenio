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
for role in migrator api worker collector; do
  make_secret "db_${role}_password" "$(rand_hex 24)"
done

# Database URLs are derived from the password files so they stay consistent.
for role in migrator api worker collector; do
  pw="$(cat "$dir/db_${role}_password")"
  make_secret "db_${role}_url" "postgres://dcim_${role}:${pw}@postgres:5432/dcim?sslmode=disable"
done

# Key-encryption key for the BMC credential vault (M1/W06). 32 random bytes, base64.
make_secret kek_v1 "$(head -c 32 /dev/urandom | base64 | tr -d '\n')"

# Compose secrets are mounted read-only into containers that run as non-root
# users with different UIDs, so the files must be world-readable inside the
# 0700 directory. The directory permission protects them on the host.
chmod 644 "$dir"/*
echo "Secrets ready in $dir (directory mode 700). Do not commit or share them."
