#!/usr/bin/env bash
# Restores a backup into this stack's EMPTY database:
#   scripts/restore.sh dcim-....dump.age backup_identity.txt
#   scripts/restore.sh --vault vault-....dump.age backup_identity.txt
# It refuses a database that holds tables, so it cannot overwrite anything.
# The secrets directory must hold the mfa_kek_v1 (application) and
# vault_key.pem (vault) files that belong to the backups.
# Read docs/runbooks/backup-restore.md first.
set -euo pipefail
cd "$(dirname "$0")/.."
vault=0
if [[ "${1:-}" == --vault ]]; then vault=1; shift; fi
[[ $# == 2 && -s "$1" && -s "$2" ]] || { sed -n '2,9p' "$0"; exit 2; }
if ((vault)); then
  db=vault-db name=vault restore=vault-restore migrate=vault-migrate
  check=(vault vault check)
else
  db=postgres name=dcim restore=restore migrate=migrate
  check=(restore-check)
fi
# A backup is encrypted, not signed: compare this value with the one on the
# Sistem page or in your off-host log before trusting a file from elsewhere.
sum="$(sha256sum "$1" | cut -d' ' -f1)"
echo "sha256 of the backup: $sum"
if [[ -s "$1.sha256" && "$(cut -d' ' -f1 "$1.sha256")" != "$sum" ]]; then
  echo "refused: the file does not match $1.sha256" >&2
  exit 1
fi
umask 077
work="$(mktemp -d)"
trap 'find "$work" -type f -delete; rmdir "$work"' EXIT
cp "$1" "$work/backup.dump.age"
cp "$2" "$work/backup_identity.txt"
export RESTORE_DIR="$work" HOST_UID="$(id -u)" HOST_GID="$(id -g)"
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml}:compose.restore.yaml"

docker compose build -q backup migrate
docker compose up -d --wait --no-recreate "$db"
# Checked before anything stops, so a mistake on a live stack changes nothing.
tables="$(docker compose exec -T "$db" psql -U postgres -d "$name" -XqAt -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
[[ "$tables" == 0 ]] || { echo "refused: this database already holds $tables tables; restore only into an empty one" >&2; exit 1; }
docker compose stop caddy api worker collector backup vault vault-backup 2>/dev/null || true
docker compose run --rm -T --no-deps "$restore"
docker compose run --rm -T --no-deps "$migrate"
docker compose run --rm -T --no-deps "${check[@]}"
echo "Restore checked. Start the application with the usual command."
