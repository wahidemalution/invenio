#!/usr/bin/env bash
# Restores a backup into this stack's EMPTY database:
#   scripts/restore.sh BACKUP.dump.age backup_identity.txt
# It refuses a database that holds tables, so it cannot overwrite anything.
# The secrets directory must hold the mfa_kek_v1 and bmc_key_v1 files that
# belong to the backup. Read docs/runbooks/backup-restore.md first.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# == 2 && -s "$1" && -s "$2" ]] || { sed -n '2,7p' "$0"; exit 2; }
umask 077
work="$(mktemp -d)"
trap 'find "$work" -type f -delete; rmdir "$work"' EXIT
cp "$1" "$work/backup.dump.age"
cp "$2" "$work/backup_identity.txt"
export RESTORE_DIR="$work" HOST_UID="$(id -u)" HOST_GID="$(id -g)"
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}:compose.restore.yaml"

docker compose stop caddy api worker collector backup 2>/dev/null || true
docker compose build -q backup migrate
docker compose up -d --wait postgres
docker compose run --rm -T --no-deps restore
docker compose run --rm -T --no-deps migrate
docker compose run --rm -T --no-deps restore-check
echo "Restore checked. Start the application with the usual command."
