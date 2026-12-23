#!/usr/bin/env bash
# Proves that the newest backups of a running stack can be restored: the
# application and the credential vault, in a
# throwaway project that is removed afterwards (plan T57).
#   scripts/restore-drill.sh           newest backup of the development stack
#   DRILL_BACKUP=FILE DRILL_VAULT_BACKUP=FILE scripts/...   given files instead
#   DRILL_KEYS=DIR scripts/...         directory with the keys kept apart
# Set COMPOSE_PROJECT_NAME, COMPOSE_FILE and SECRETS_DIR for another stack.
set -euo pipefail
cd "$(dirname "$0")/.."
src_keys="${DRILL_KEYS:-${SECRETS_DIR:-$PWD/.secrets}}"
counts="SELECT (SELECT count(*) FROM sites), (SELECT count(*) FROM racks), (SELECT count(*) FROM devices), (SELECT count(*) FROM rack_placements), (SELECT count(*) FROM bmc_endpoints), (SELECT count(*) FROM users)"

# From here on keys may lie in .secrets-drill: every exit removes them.
drill="$PWD/.secrets-drill"
cleanup() {
  COMPOSE_PROJECT_NAME=invenio-dcim-drill COMPOSE_FILE=compose.yaml SECRETS_DIR="$drill" RESTORE_DIR=/nonexistent \
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  find "$drill" -type f -delete
}
mkdir -p "$drill/restore"
chmod 700 "$drill" "$drill/restore"
trap cleanup EXIT
running=""
if [[ -n "${DRILL_BACKUP:-}" ]]; then
  cp "$DRILL_BACKUP" .secrets-drill/restore/app.dump.age
  cp "${DRILL_VAULT_BACKUP:?set DRILL_VAULT_BACKUP too}" .secrets-drill/restore/vault.dump.age
else
  { read -r app; read -r vault; } < <(scripts/backup.sh copy .secrets-drill/restore)
  mv "$app" .secrets-drill/restore/app.dump.age
  mv "$vault" .secrets-drill/restore/vault.dump.age
  running="$(docker compose exec -T postgres psql -U postgres -d dcim -XqAt -c "$counts")"
fi
echo "backups: application $(stat -c %s .secrets-drill/restore/app.dump.age) bytes, vault $(stat -c %s .secrets-drill/restore/vault.dump.age) bytes"

# A machine that has nothing but the backup and the keys.
scripts/bootstrap.sh "$PWD/.secrets-drill" >/dev/null
cp "$src_keys/backup_identity.txt" .secrets-drill/restore/backup_identity.txt
for f in mfa_kek_v1 vault_key.pem vault_key.pub.pem vault_key_previous.pem; do cp "$src_keys/$f" ".secrets-drill/$f"; done
# Compose needs the file to exist; nothing is backed up during a drill.
: >.secrets-drill/backup_recipient.txt

export COMPOSE_PROJECT_NAME=invenio-dcim-drill COMPOSE_FILE=compose.yaml SECRETS_DIR="$PWD/.secrets-drill" HTTPS_PORT=0
start=$SECONDS
scripts/restore.sh .secrets-drill/restore/app.dump.age .secrets-drill/restore/backup_identity.txt
# "vault check" opens every credential with the separately kept key.
scripts/restore.sh --vault .secrets-drill/restore/vault.dump.age .secrets-drill/restore/backup_identity.txt
if [[ -n "$running" ]]; then
  restored="$(docker compose exec -T postgres psql -U postgres -d dcim -XqAt -c "$counts")"
  echo "sites|racks|devices|placements|bmc|users  running: $running  restored: $restored"
fi
# The restored copy must serve the application too.
docker compose up -d --wait --wait-timeout 120 api
echo "API ready on the restored database"
echo "Restore drill passed in $((SECONDS - start)) s."
