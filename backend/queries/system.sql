-- name: GetSchemaIdentity :one
SELECT app_name, created_at FROM schema_identity WHERE singleton;
