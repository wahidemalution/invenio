#!/usr/bin/env bash
# Backup commands for a running stack (ADR-0013):
#   scripts/backup.sh now          back up now
#   scripts/backup.sh list         backups on the volume, newest first
#   scripts/backup.sh copy [DIR]   copy the newest backup to DIR (default ./backups)
#   scripts/backup.sh role         create the backup role on an older installation
# Set COMPOSE_PROJECT_NAME, COMPOSE_FILE and SECRETS_DIR for another stack.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  now)  docker compose exec -T backup /usr/local/bin/dcim-backup now ;;
  list) docker compose exec -T backup /usr/local/bin/dcim-backup list ;;
  copy)
    dir="${2:-backups}"
    name="$(docker compose exec -T backup /usr/local/bin/dcim-backup list | head -1)"
    [[ "$name" =~ ^dcim-[0-9TZ]+\.dump\.age$ ]] || { echo "no backup found" >&2; exit 1; }
    mkdir -p "$dir"
    docker compose exec -T backup cat "/backups/$name" >"$dir/$name"
    docker compose exec -T backup cat "/backups/$name.sha256" >"$dir/$name.sha256"
    (cd "$dir" && sha256sum -c --quiet "$name.sha256")
    echo "$dir/$name" ;;
  role)
    docker compose up -d --wait postgres
    docker compose exec -T postgres bash /docker-entrypoint-initdb.d/11-backup-role.sh >/dev/null
    echo "backup role ready" ;;
  *) sed -n '2,8p' "$0"; exit 2 ;;
esac
