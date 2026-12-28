-- The default privileges of 10-roles.sh let every runtime role write each
-- table the migrator creates, the migration log included. A runtime role must
-- not be able to make migrations run twice or not at all.

-- +goose Up
REVOKE INSERT, UPDATE, DELETE ON goose_db_version, schema_identity FROM dcim_api, dcim_worker, dcim_collector;

-- +goose Down
GRANT INSERT, UPDATE, DELETE ON goose_db_version TO dcim_api, dcim_worker, dcim_collector;
