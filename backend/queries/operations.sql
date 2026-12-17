-- Platform status, backups and the notification outbox (ADR-0013).

-- ---- Worker (dcim_worker) ----

-- name: PlatformInputs :one
SELECT i.created_at AS installed_at,
  COALESCE((SELECT max(b.finished_at) FROM backup_runs b WHERE b.status = 'ok'), 'epoch'::timestamptz)::timestamptz AS last_backup_at,
  COALESCE((SELECT b.status FROM backup_runs b WHERE b.status <> 'running' ORDER BY b.started_at DESC LIMIT 1), '')::text AS last_result,
  COALESCE((SELECT b.error_code FROM backup_runs b WHERE b.status <> 'running' ORDER BY b.started_at DESC LIMIT 1), '')::text AS last_error,
  p.oldest::date AS oldest_partition, p.today_ok::boolean AS today_ok, p.tomorrow_ok::boolean AS tomorrow_ok
FROM schema_identity i CROSS JOIN monitoring_partition_status() p;

-- name: StorageStatus :many
SELECT * FROM storage_status ORDER BY volume;

-- name: NotifyChannels :many
SELECT * FROM notify_channels ORDER BY channel;

-- name: UpsertNotifyChannel :exec
INSERT INTO notify_channels (channel, enabled, target, min_severity) VALUES ($1, $2, $3, $4)
ON CONFLICT (channel) DO UPDATE SET enabled = excluded.enabled, target = excluded.target, min_severity = excluded.min_severity, updated_at = now();

-- Active alerts nobody was told about. Acknowledged ones are known already,
-- suppressed ones wait for the end of the maintenance window. A drop from
-- critical to warning is not news.
-- name: EnqueueOpened :execrows
INSERT INTO notify_outbox (channel, kind, alert_id, severity)
SELECT sqlc.arg(channel), 'opened', a.id, a.severity FROM alerts a
WHERE a.status = 'open' AND a.suppressed_by IS NULL AND a.rule <> 'notify_failed'
  AND (a.severity = 'critical' OR sqlc.arg(min_severity)::text = 'warning')
  AND NOT EXISTS (SELECT 1 FROM notify_outbox o WHERE o.channel = sqlc.arg(channel) AND o.alert_id = a.id AND o.kind = 'opened'
    AND o.severity IN ('critical', a.severity))
ON CONFLICT DO NOTHING;

-- name: EnqueueResolved :execrows
INSERT INTO notify_outbox (channel, kind, alert_id, severity)
SELECT sqlc.arg(channel), 'resolved', a.id, a.severity FROM alerts a
WHERE a.status = 'resolved' AND a.resolved_at > now() - interval '1 day'
  AND EXISTS (SELECT 1 FROM notify_outbox o WHERE o.channel = sqlc.arg(channel) AND o.alert_id = a.id AND o.kind = 'opened' AND o.status IN ('pending', 'sent'))
  AND NOT EXISTS (SELECT 1 FROM notify_outbox o WHERE o.channel = sqlc.arg(channel) AND o.alert_id = a.id AND o.kind = 'resolved')
ON CONFLICT DO NOTHING;

-- name: PendingNotifications :many
SELECT o.id, o.kind, o.severity, o.attempts, o.created_at, a.title, a.opened_at, a.resolved_at, s.code AS site_code
FROM notify_outbox o LEFT JOIN alerts a ON a.id = o.alert_id LEFT JOIN sites s ON s.id = a.site_id
WHERE o.channel = sqlc.arg(channel) AND o.status = 'pending' AND o.next_attempt_at <= now()
ORDER BY (o.severity = 'critical') DESC NULLS FIRST, o.id LIMIT 500
FOR UPDATE OF o SKIP LOCKED;

-- name: MarkNotificationsSent :exec
UPDATE notify_outbox SET status = 'sent', attempts = attempts + 1, finished_at = now(), last_error = NULL WHERE id = ANY(sqlc.arg(ids)::bigint[]);

-- Waits 1, 2, 4 ... 60 minutes; gives up after a day.
-- name: MarkNotificationsFailed :exec
UPDATE notify_outbox SET attempts = attempts + 1, last_error = sqlc.arg(error),
  next_attempt_at = now() + LEAST(interval '1 hour', interval '1 minute' * power(2, LEAST(attempts, 6))),
  status = CASE WHEN created_at < now() - interval '1 day' OR kind = 'test' THEN 'failed' ELSE 'pending' END,
  finished_at = CASE WHEN created_at < now() - interval '1 day' OR kind = 'test' THEN now() END
WHERE id = ANY(sqlc.arg(ids)::bigint[]);

-- name: RecordChannelSuccess :exec
UPDATE notify_channels SET last_success_at = now() WHERE channel = $1;

-- name: RecordChannelFailure :exec
UPDATE notify_channels SET last_failure_at = now(), last_error = $2 WHERE channel = $1;

-- name: CancelDisabledNotifications :exec
UPDATE notify_outbox SET status = 'cancelled', finished_at = now() WHERE channel = $1 AND status = 'pending';

-- A channel that was switched off will never report a success.
-- name: ResolveDisabledChannelAlerts :execrows
WITH done AS (
  UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'auto', resolve_reason = 'Notification channel disabled', updated_at = now()
  WHERE rule = 'notify_failed' AND scope = sqlc.arg(channel)::text AND status <> 'resolved' RETURNING id)
INSERT INTO alert_history (alert_id, kind, note) SELECT id, 'resolved', 'Notification channel disabled' FROM done;

-- name: PruneNotifications :exec
DELETE FROM notify_outbox o WHERE o.status <> 'pending' AND o.finished_at < now() - interval '90 days'
  AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.id = o.alert_id AND a.status <> 'resolved');

-- ---- API (dcim_api) ----

-- name: SystemInfo :one
SELECT pg_database_size(current_database())::bigint AS database_bytes, p.oldest::date AS oldest_partition, p.newest::date AS newest_partition,
  p.today_ok::boolean AS today_ok, p.tomorrow_ok::boolean AS tomorrow_ok
FROM monitoring_partition_status() p;

-- name: RecentBackups :many
SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 10;

-- name: LastGoodBackup :one
SELECT * FROM backup_runs WHERE status = 'ok' ORDER BY finished_at DESC LIMIT 1;

-- name: NotifyPendingCounts :many
SELECT channel, count(*)::integer AS pending FROM notify_outbox WHERE status = 'pending' GROUP BY channel;

-- name: InsertTestNotification :one
INSERT INTO notify_outbox (channel, kind, requested_by) VALUES ($1, 'test', $2) RETURNING id;

-- name: GetNotification :one
SELECT id, channel, kind, status, last_error FROM notify_outbox WHERE id = $1 AND kind = 'test';
