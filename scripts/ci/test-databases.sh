#!/usr/bin/env bash
# Extra copies of the empty test databases, so groups of packages can run at
# the same time without sharing rows. Test server only.
set -euo pipefail
for n in 2 3; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE DATABASE dcim_$n TEMPLATE dcim OWNER dcim_migrator;
REVOKE ALL ON DATABASE dcim_$n FROM PUBLIC;
GRANT CONNECT ON DATABASE dcim_$n TO dcim_api, dcim_worker, dcim_collector, dcim_backup;
CREATE DATABASE vault_$n TEMPLATE vault OWNER vault_owner;
REVOKE ALL ON DATABASE vault_$n FROM PUBLIC;
GRANT CONNECT ON DATABASE vault_$n TO vault_app, vault_backup;
SQL
done
