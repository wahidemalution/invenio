#!/usr/bin/env bash
# Creates the backup role (ADR-0013). Runs at first initialisation, and can be
# run again on an older installation (scripts/backup.sh role). Reads every
# table, writes only to the status tables that migration 00016 grants.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER:-postgres}" --dbname postgres \
  -v backup_pw="$(cat /run/secrets/db_backup_password)" <<'SQL'
SELECT 'CREATE ROLE dcim_backup LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dcim_backup') \gexec
ALTER ROLE dcim_backup WITH LOGIN BYPASSRLS PASSWORD :'backup_pw';
GRANT pg_read_all_data TO dcim_backup;
GRANT CONNECT ON DATABASE dcim TO dcim_backup;
SQL
