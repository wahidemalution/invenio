-- Run once on a restored vault database, before the vault starts (ADR-0018).
\set ON_ERROR_STOP on
BEGIN;
UPDATE backup_runs SET status = 'failed', finished_at = now(), error_code = 'restored_from_backup' WHERE status = 'running';
DELETE FROM storage_status;
DELETE FROM credentials WHERE status = 'staged';
COMMIT;
