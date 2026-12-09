#!/usr/bin/env bash
# Runs once on first database initialisation (docker-entrypoint-initdb.d).
# Creates least-privilege roles. Passwords come from mounted secret files and
# are passed to psql as variables, never on the command line.
set -euo pipefail

read_secret() { cat "/run/secrets/$1"; }

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_pw="$(read_secret db_migrator_password)" \
  -v api_pw="$(read_secret db_api_password)" \
  -v worker_pw="$(read_secret db_worker_password)" \
  -v collector_pw="$(read_secret db_collector_password)" <<'SQL'
CREATE ROLE dcim_migrator LOGIN PASSWORD :'migrator_pw';
CREATE ROLE dcim_api LOGIN PASSWORD :'api_pw';
CREATE ROLE dcim_worker LOGIN PASSWORD :'worker_pw';
CREATE ROLE dcim_collector LOGIN PASSWORD :'collector_pw';

CREATE DATABASE dcim OWNER dcim_migrator;
REVOKE ALL ON DATABASE dcim FROM PUBLIC;
GRANT CONNECT ON DATABASE dcim TO dcim_api, dcim_worker, dcim_collector;
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname dcim <<'SQL'
-- public schema is owned by the database owner (dcim_migrator) via pg_database_owner.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dcim_api, dcim_worker, dcim_collector;

-- Baseline: runtime roles can read and write rows in tables the migrator creates.
-- Later migrations narrow this per table (for example audit_events becomes
-- insert-only, secret tables readable only by the collector).
ALTER DEFAULT PRIVILEGES FOR ROLE dcim_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dcim_api, dcim_worker, dcim_collector;
ALTER DEFAULT PRIVILEGES FOR ROLE dcim_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO dcim_api, dcim_worker, dcim_collector;
SQL
