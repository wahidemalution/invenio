#!/usr/bin/env bash
# Restores one encrypted backup into an empty database. Started by
# scripts/restore.sh and scripts/restore-drill.sh, never by a running stack.
# /restore holds backup.dump.age and backup_identity.txt, read-only.
set -euo pipefail
PGPASSWORD="$(cat "${PGPASSWORD_FILE:-/run/secrets/postgres_superuser_password}")"
export PGPASSWORD PGHOST="${PGHOST:-postgres}" PGUSER=postgres PGDATABASE="${PGDATABASE:-dcim}"

tables="$(psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
if [[ "$tables" != 0 ]]; then
  echo "refused: the database already holds $tables tables; restore only into an empty one" >&2
  exit 1
fi
age -d -i /restore/backup_identity.txt /restore/backup.dump.age | pg_restore -d "$PGDATABASE" --exit-on-error
psql -XqAt -v ON_ERROR_STOP=1 -f "${AFTER_RESTORE:-/usr/local/share/dcim/after-restore.sql}"
echo "restored"
