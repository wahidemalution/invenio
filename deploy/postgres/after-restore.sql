-- Run once on a restored database, before any service starts (ADR-0013).
-- The backup froze sessions, leases and queued work of another moment; none
-- of it may continue as if nothing happened.
\set ON_ERROR_STOP on
BEGIN;
UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;
UPDATE poll_schedules SET lease_owner = NULL, lease_expires_at = NULL, next_due_at = now();
UPDATE bmc_jobs SET status = 'failed', finished_at = now(), lease_owner = NULL, lease_expires_at = NULL,
  result = '{"connectivity":"unknown","error_code":"restored_from_backup","elapsed_ms":null}'::jsonb
WHERE status IN ('queued', 'running');
UPDATE notify_outbox SET status = 'cancelled', finished_at = now() WHERE status = 'pending';
UPDATE backup_runs SET status = 'failed', finished_at = now(), error_code = 'restored_from_backup' WHERE status = 'running';
DELETE FROM collector_heartbeats;
DELETE FROM storage_status;
INSERT INTO audit_events (action, result, details) VALUES ('system.restored', 'success', '{}');
COMMIT;
