#!/usr/bin/env bash
# Runs once when the vault's own database is initialised (ADR-0018). Three
# roles: the owner migrates, the vault process reads and writes, the backup
# reads. The application's roles do not exist here.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$(cat /run/secrets/vault_db_owner_password)" \
  -v app_pw="$(cat /run/secrets/vault_db_app_password)" \
  -v backup_pw="$(cat /run/secrets/vault_db_backup_password)" <<'SQL'
CREATE ROLE vault_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE vault_app LOGIN PASSWORD :'app_pw';
CREATE ROLE vault_backup LOGIN PASSWORD :'backup_pw';
GRANT pg_read_all_data TO vault_backup;
CREATE DATABASE vault OWNER vault_owner;
REVOKE ALL ON DATABASE vault FROM PUBLIC;
GRANT CONNECT ON DATABASE vault TO vault_app, vault_backup;
SQL
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname vault <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vault_app, vault_backup;
SQL
