-- Alert engine (dcim_worker) and alert/maintenance API (dcim_api), ADR-0009.

-- name: ActiveAlerts :many
SELECT * FROM alerts WHERE status <> 'resolved';

-- name: InsertAlert :one
INSERT INTO alerts (rule, site_id, endpoint_id, device_id, scope, severity, title, evidence, last_observed_at)
VALUES (sqlc.arg(rule), sqlc.narg(site_id), sqlc.narg(endpoint_id), sqlc.narg(device_id), sqlc.arg(scope),
  sqlc.arg(severity), sqlc.arg(title), sqlc.arg(evidence), sqlc.narg(last_observed_at))
ON CONFLICT DO NOTHING
RETURNING id;

-- Still bad: refresh evidence and severity; never touches the status.
-- name: TouchAlert :exec
UPDATE alerts SET last_seen_at = now(), last_observed_at = sqlc.narg(last_observed_at), healthy_streak = 0,
  severity = sqlc.arg(severity), title = sqlc.arg(title), evidence = sqlc.arg(evidence), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: CountAlertHealthy :exec
UPDATE alerts SET healthy_streak = sqlc.arg(healthy_streak), last_observed_at = sqlc.arg(last_observed_at), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: ResolveAlertAuto :execrows
UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'auto', healthy_streak = sqlc.arg(healthy_streak),
  last_observed_at = sqlc.arg(last_observed_at), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: SetAlertSuppression :exec
UPDATE alerts SET suppressed_by = sqlc.narg(window_id), updated_at = now() WHERE id = sqlc.arg(id);

-- name: InsertAlertHistory :exec
INSERT INTO alert_history (alert_id, kind, actor_id, note) VALUES (sqlc.arg(alert_id), sqlc.arg(kind), sqlc.narg(actor_id), sqlc.narg(note));

-- Windows active now.
-- name: ActiveMaintenance :many
SELECT id, site_id, device_ids FROM maintenance_windows
WHERE starts_at <= now() AND ends_at > now() AND ended_early_at IS NULL
ORDER BY starts_at, id;

-- name: DefaultAlertSettings :one
SELECT * FROM alert_settings WHERE site_id IS NULL;

-- ---- rule inputs (dcim_worker) ----

-- Every endpoint that should be polled, with its state group.
-- name: AlertEndpointInputs :many
SELECT e.id AS endpoint_id, e.site_id, e.device_id, d.name AS device_name, e.connectivity,
  s.observed_at, s.last_success_at, s.last_attempt_at, s.error_code,
  COALESCE(p.failures, 0)::integer AS failures, p.paused_until
FROM bmc_endpoints e
JOIN devices d ON d.id = e.device_id
LEFT JOIN bmc_snapshots s ON s.endpoint_id = e.id AND s.grp = 'state'
LEFT JOIN poll_schedules p ON p.endpoint_id = e.id AND p.grp = 'state'
WHERE e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
ORDER BY e.id;

-- Components of polled endpoints, with the components group's last good read.
-- name: AlertComponentInputs :many
SELECT c.id, c.endpoint_id, c.site_id, c.device_id, d.name AS device_name, c.category, c.slot_key, c.resource_uri,
  c.serial, c.health, c.state_raw, c.presence, c.suspected_missing, c.last_seen_at, c.retired_at,
  s.last_success_at AS group_success_at
FROM hardware_components c
JOIN bmc_endpoints e ON e.id = c.endpoint_id
JOIN devices d ON d.id = c.device_id
LEFT JOIN bmc_snapshots s ON s.endpoint_id = c.endpoint_id AND s.grp = 'components'
WHERE e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
  AND (c.retired_at IS NULL OR c.retired_at > now() - interval '1 day')
ORDER BY c.endpoint_id, c.category, c.slot_key, c.id;

-- Recent inlet temperature samples, newest first per sensor.
-- name: AlertInletSamples :many
SELECT m.endpoint_id, m.site_id, e.device_id, d.name AS device_name, m.scope, m.value, m.quality, m.sample_at, m.source_path
FROM metric_samples m
JOIN bmc_endpoints e ON e.id = m.endpoint_id
JOIN devices d ON d.id = e.device_id
WHERE m.metric_key = 'temperature_c' AND m.role = 'inlet' AND m.sample_at > now() - interval '15 minutes'
  AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
ORDER BY m.endpoint_id, m.scope, m.sample_at DESC;

-- name: AlertCollectorInputs :one
-- 'epoch' means no collector was ever seen; now() means nothing is due.
SELECT COALESCE((SELECT max(last_seen_at) FROM collector_heartbeats WHERE role = 'collector'), 'epoch'::timestamptz)::timestamptz AS last_collector_seen,
  (SELECT count(*) FROM bmc_endpoints WHERE status = 'ready' AND monitoring_enabled AND archived_at IS NULL)::integer AS monitored,
  COALESCE((SELECT min(s.next_due_at) FROM poll_schedules s JOIN bmc_endpoints e ON e.id = s.endpoint_id
    WHERE (s.lease_expires_at IS NULL OR s.lease_expires_at < now())
      AND (s.paused_until IS NULL OR s.paused_until <= now())
      AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL), now())::timestamptz AS oldest_due;

-- name: TryAlertLock :one
SELECT pg_try_advisory_xact_lock(7230001) AS locked;
