#!/usr/bin/env bash
# Backup commands for a running stack (ADR-0013). Each works on both
# databases: the application's and the credential vault's (ADR-0018).
#   scripts/backup.sh now          back up now
#   scripts/backup.sh list         backups on the volumes, newest first
#   scripts/backup.sh copy [DIR]   copy the newest backups to DIR (default ./backups)
#   scripts/backup.sh role         create the backup role on an older installation
# Set COMPOSE_PROJECT_NAME, COMPOSE_FILE and SECRETS_DIR for another stack.
set -euo pipefail
cd "$(dirname "$0")/.."
run() { docker compose exec -T "$1" /usr/local/bin/dcim-backup "$2"; }
case "${1:-}" in
  now)
    code=0
    for s in backup vault-backup; do run "$s" now || code=1; done
    exit "$code" ;;
  list) for s in backup vault-backup; do run "$s" list; done ;;
  copy)
    dir="${2:-backups}"
    mkdir -p "$dir"
    for s in backup vault-backup; do
      name="$(run "$s" list | head -1)"
      [[ "$name" =~ ^(dcim|vault)-[0-9TZ]+\.dump\.age$ ]] || { echo "no backup found in $s" >&2; exit 1; }
      docker compose exec -T "$s" cat "/backups/$name" >"$dir/$name"
      docker compose exec -T "$s" cat "/backups/$name.sha256" >"$dir/$name.sha256"
      (cd "$dir" && sha256sum -c --quiet "$name.sha256")
      echo "$dir/$name"
    done ;;
  role)
    docker compose up -d --wait postgres
    docker compose exec -T postgres bash /docker-entrypoint-initdb.d/11-backup-role.sh >/dev/null
    echo "backup role ready" ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
