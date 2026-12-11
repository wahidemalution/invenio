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
