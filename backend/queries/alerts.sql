-- Alert engine (dcim_worker) and alert/maintenance API (dcim_api), ADR-0009.

-- name: ActiveAlerts :many
SELECT * FROM alerts WHERE status <> 'resolved';

-- name: InsertAlert :one
INSERT INTO alerts (rule, site_id, endpoint_id, device_id, scope, severity, title, evidence, last_observed_at)
VALUES (sqlc.arg(rule), sqlc.narg(site_id), sqlc.narg(endpoint_id), sqlc.narg(device_id), sqlc.arg(scope),
  sqlc.arg(severity), sqlc.arg(title), sqlc.arg(evidence), sqlc.narg(last_observed_at))
ON CONFLICT DO NOTHING
RETURNING id;

-- Still bad: refresh evidence and severity. The status stays, except that a
-- warning somebody acknowledged needs a new look when it turns critical.
-- name: TouchAlert :execrows
UPDATE alerts SET status = CASE WHEN sqlc.arg(reopen)::boolean THEN 'open' ELSE status END,
  acknowledged_at = CASE WHEN sqlc.arg(reopen)::boolean THEN NULL ELSE acknowledged_at END,
  acknowledged_by = CASE WHEN sqlc.arg(reopen)::boolean THEN NULL ELSE acknowledged_by END,
  last_seen_at = now(), last_observed_at = sqlc.narg(last_observed_at), healthy_streak = 0,
  severity = sqlc.arg(severity), title = sqlc.arg(title), evidence = sqlc.arg(evidence), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: CountAlertHealthy :exec
UPDATE alerts SET healthy_streak = sqlc.arg(healthy_streak), last_observed_at = sqlc.arg(last_observed_at), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: ResolveAlertAuto :execrows
UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'auto', healthy_streak = sqlc.arg(healthy_streak),
  last_observed_at = sqlc.arg(last_observed_at), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- Alerts of BMCs an operator stopped monitoring or removed. Not a recovery,
-- so the reason says what happened.
-- name: ResolveUnmonitoredAlerts :many
UPDATE alerts a SET status = 'resolved', resolved_at = now(), resolution = 'auto', resolve_reason = sqlc.arg(reason)::text, updated_at = now()
FROM bmc_endpoints e
WHERE e.id = a.endpoint_id AND a.status <> 'resolved' AND (NOT e.monitoring_enabled OR e.archived_at IS NOT NULL)
RETURNING a.id;

-- name: RecordAlertEvaluation :exec
INSERT INTO alert_engine (evaluated_at) VALUES (now()) ON CONFLICT (singleton) DO UPDATE SET evaluated_at = now();

-- Last finished evaluation; 'epoch' means never.
-- name: AlertEvaluatedAt :one
SELECT COALESCE((SELECT evaluated_at FROM alert_engine), 'epoch'::timestamptz)::timestamptz AS evaluated_at;

-- name: SetAlertSuppression :exec
UPDATE alerts SET suppressed_by = sqlc.narg(window_id), updated_at = now() WHERE id = sqlc.arg(id);

-- name: InsertAlertHistory :exec
INSERT INTO alert_history (alert_id, kind, actor_id, note) VALUES (sqlc.arg(alert_id), sqlc.arg(kind), sqlc.narg(actor_id), sqlc.narg(note));

-- Windows active now.
-- name: ActiveMaintenance :many
SELECT id, site_id, device_ids FROM maintenance_windows
WHERE starts_at <= now() AND ends_at > now() AND ended_early_at IS NULL
ORDER BY starts_at, id;

-- name: AlertSettings :many
SELECT * FROM alert_settings;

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
-- removal_accepted: an operator closed the missing alert that followed the
-- latest disappearance, so the same disappearance is not reported again.
-- name: AlertComponentInputs :many
SELECT c.id, c.endpoint_id, c.site_id, c.device_id, d.name AS device_name, c.category, c.slot_key, c.resource_uri,
  c.serial, c.health, c.state_raw, c.presence, c.suspected_missing, c.last_seen_at, c.retired_at,
  s.last_success_at AS group_success_at,
  (c.suspected_missing AND EXISTS (
    SELECT 1 FROM alerts a
    WHERE a.rule = 'component_missing' AND a.endpoint_id = c.endpoint_id AND a.scope = c.category || ':' || c.slot_key
      AND a.resolution = 'manual'
      AND a.opened_at >= (SELECT max(h.observed_at) FROM component_changes h WHERE h.component_id = c.id AND h.kind = 'suspected_missing')
  ))::boolean AS removal_accepted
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

-- ---- API (dcim_api) ----

-- name: ListAlerts :many
SELECT a.id, a.rule, a.site_id, a.endpoint_id, a.device_id, d.name AS device_name, a.scope, a.severity, a.status, a.title,
  a.opened_at, a.last_seen_at, a.acknowledged_at, a.resolved_at, a.resolution, a.suppressed_by
FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
WHERE (a.site_id IS NULL OR sqlc.arg(all_sites)::boolean OR a.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  -- A site filter keeps global alerts: a dead collector affects every site.
  AND (sqlc.narg(site_id)::uuid IS NULL OR a.site_id IS NULL OR a.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(device_id)::uuid IS NULL OR a.device_id = sqlc.narg(device_id))
  AND (sqlc.narg(severity)::text IS NULL OR a.severity = sqlc.narg(severity))
  AND (sqlc.arg(status)::text = 'all' OR (sqlc.arg(status)::text = 'active' AND a.status <> 'resolved')
       OR (sqlc.arg(status)::text = 'resolved' AND a.status = 'resolved'))
  AND (a.opened_at, a.id) < (sqlc.arg(after_at)::timestamptz, sqlc.arg(after_id)::uuid)
ORDER BY a.opened_at DESC, a.id DESC
LIMIT sqlc.arg(page_limit);

-- name: GetAlert :one
SELECT a.*, d.name AS device_name, ack.username AS acknowledged_by_name, res.username AS resolved_by_name
FROM alerts a LEFT JOIN devices d ON d.id = a.device_id
LEFT JOIN users ack ON ack.id = a.acknowledged_by LEFT JOIN users res ON res.id = a.resolved_by
WHERE a.id = $1;

-- name: AlertHistory :many
SELECT h.id, h.at, h.kind, h.note, u.username AS actor
FROM alert_history h LEFT JOIN users u ON u.id = h.actor_id
WHERE h.alert_id = $1 ORDER BY h.at, h.id LIMIT 500;

-- name: AckAlert :execrows
UPDATE alerts SET status = 'acknowledged', acknowledged_by = sqlc.arg(actor), acknowledged_at = now(), updated_at = now()
WHERE id = sqlc.arg(id) AND status = 'open';

-- name: ResolveAlertManual :execrows
UPDATE alerts SET status = 'resolved', resolved_by = sqlc.arg(actor), resolved_at = now(), resolution = 'manual',
  resolve_reason = sqlc.arg(reason), updated_at = now()
WHERE id = sqlc.arg(id) AND status <> 'resolved';

-- name: AlertCounts :one
SELECT count(*) FILTER (WHERE severity = 'critical')::integer AS critical,
  count(*) FILTER (WHERE severity = 'warning')::integer AS warning,
  count(*) FILTER (WHERE status = 'acknowledged')::integer AS acknowledged,
  count(*) FILTER (WHERE suppressed_by IS NOT NULL)::integer AS suppressed
FROM alerts
WHERE status <> 'resolved'
  AND (site_id IS NULL OR sqlc.arg(all_sites)::boolean OR site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR site_id IS NULL OR site_id = sqlc.narg(site_id));

-- name: ListMaintenanceWindows :many
SELECT m.id, m.site_id, s.name AS site_name, m.device_ids, m.starts_at, m.ends_at, m.reason, u.username AS created_by_name,
  m.created_at, m.ended_early_at,
  (SELECT count(*) FROM alerts a WHERE a.suppressed_by = m.id)::integer AS suppressed_alerts
FROM maintenance_windows m JOIN sites s ON s.id = m.site_id JOIN users u ON u.id = m.created_by
WHERE (sqlc.arg(all_sites)::boolean OR m.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.arg(include_past)::boolean OR (m.ends_at > now() AND m.ended_early_at IS NULL))
  AND (m.starts_at, m.id) < (sqlc.arg(after_at)::timestamptz, sqlc.arg(after_id)::uuid)
ORDER BY m.starts_at DESC, m.id DESC
LIMIT sqlc.arg(page_limit);

-- name: InsertMaintenanceWindow :one
INSERT INTO maintenance_windows (site_id, device_ids, starts_at, ends_at, reason, created_by)
VALUES (sqlc.arg(site_id), sqlc.narg(device_ids), sqlc.arg(starts_at), sqlc.arg(ends_at), sqlc.arg(reason), sqlc.arg(created_by))
RETURNING id;

-- name: GetMaintenanceWindow :one
SELECT * FROM maintenance_windows WHERE id = $1;

-- name: EndMaintenanceWindow :execrows
UPDATE maintenance_windows SET ended_early_at = now(), ended_by = sqlc.arg(actor)
WHERE id = sqlc.arg(id) AND ended_early_at IS NULL AND ends_at > now();

-- Devices of a site that a window may name (all must belong to the site).
-- name: CountSiteDevices :one
SELECT count(*)::integer FROM devices WHERE site_id = sqlc.arg(site_id) AND id = ANY(sqlc.arg(ids)::uuid[]);

-- Latest device-aggregate power reading of every server in scope, one per
-- device, with whether it is monitored (T36). No rack: nil uuid; no
-- reading: value NULL (sample_at is then meaningless). Supplies are the
-- per-PSU ampere of the latest poll only, so two polls are never mixed.
-- name: DevicePowerRows :many
SELECT d.id AS device_id, d.name AS device_name, d.site_id, s.name AS site_name, COALESCE(rp.rack_id, '00000000-0000-0000-0000-000000000000'::uuid)::uuid AS rack_id, COALESCE(rk.name, '')::text AS rack_name, rk.rated_current_a AS rack_rated_current_a,
  (e.id IS NOT NULL AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL)::boolean AS monitored,
  lp.value, COALESCE(lp.sample_at, 'epoch'::timestamptz)::timestamptz AS sample_at,
  la.value AS amps, COALESCE(la.sample_at, 'epoch'::timestamptz)::timestamptz AS amps_at,
  COALESCE(ps.names, '{}')::text[] AS supply_names, COALESCE(ps.amps, '{}')::double precision[] AS supply_amps, COALESCE(ps.sample_at, 'epoch'::timestamptz)::timestamptz AS supplies_at,
  (SELECT count(*) FROM alerts al WHERE al.device_id = d.id AND al.status <> 'resolved')::int AS open_alerts
FROM devices d
JOIN sites s ON s.id = d.site_id
JOIN device_types dt ON dt.id = d.type_id
LEFT JOIN rack_placements rp ON rp.device_id = d.id
LEFT JOIN racks rk ON rk.id = rp.rack_id
LEFT JOIN bmc_endpoints e ON e.device_id = d.id AND e.archived_at IS NULL
LEFT JOIN LATERAL (
  SELECT m.value, m.sample_at FROM metric_samples m
  WHERE m.endpoint_id = e.id AND m.metric_key = 'power_consumed_w' AND m.scope = '' AND m.quality = 'ok'
    AND m.sample_at > now() - interval '1 hour'
  ORDER BY m.sample_at DESC LIMIT 1
) lp ON true
LEFT JOIN LATERAL (
  SELECT m.value, m.sample_at FROM metric_samples m
  WHERE m.endpoint_id = e.id AND m.metric_key = 'current_a' AND m.scope = '' AND m.quality = 'ok'
    AND m.sample_at > now() - interval '1 hour'
  ORDER BY m.sample_at DESC LIMIT 1
) la ON true
LEFT JOIN LATERAL (
  SELECT array_agg(m.scope ORDER BY m.scope) AS names, array_agg(m.value ORDER BY m.scope) AS amps, m.sample_at
  FROM metric_samples m
  WHERE m.endpoint_id = e.id AND m.metric_key = 'current_a' AND m.scope > '' AND m.quality = 'ok'
    AND m.sample_at > now() - interval '1 hour'
  GROUP BY m.sample_at ORDER BY m.sample_at DESC LIMIT 1
) ps ON true
WHERE d.archived_at IS NULL AND dt.category = 'server'
  AND (sqlc.narg(rack_id)::uuid IS NULL OR rp.rack_id = sqlc.narg(rack_id))
  AND (sqlc.arg(all_sites)::boolean OR d.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR d.site_id = sqlc.narg(site_id))
ORDER BY s.name, rk.name NULLS LAST, d.name, d.id;

-- name: SeriesRaw :many
SELECT sample_at, value, quality FROM metric_samples
WHERE endpoint_id = sqlc.arg(endpoint_id) AND metric_key = sqlc.arg(metric_key) AND scope = sqlc.arg(scope)
  AND sample_at >= sqlc.arg(from_at) AND sample_at <= sqlc.arg(to_at)
ORDER BY sample_at
LIMIT 50000;

-- name: SeriesRollups :many
SELECT bucket_start, count, min, max, avg, covered_seconds, energy_wh FROM metric_rollups
WHERE endpoint_id = sqlc.arg(endpoint_id) AND metric_key = sqlc.arg(metric_key) AND scope = sqlc.arg(scope)
  AND resolution = '1h' AND bucket_start >= sqlc.arg(from_at) AND bucket_start < sqlc.arg(to_at)
ORDER BY bucket_start
LIMIT 1000;

-- Series a device offers (for the chart's sensor picker): recent samples,
-- and the rollups of the longest range so a BMC that went silent keeps its
-- history. Rollups carry no role.
-- name: DeviceSeries :many
SELECT DISTINCT ON (x.metric_key, x.scope) x.metric_key::text AS metric_key, x.scope::text AS scope, x.role, x.unit::text AS unit
FROM (
  SELECT m.metric_key, m.scope, m.role, m.unit FROM metric_samples m
  WHERE m.endpoint_id = $1 AND m.sample_at > now() - interval '24 hours'
  UNION
  SELECT r.metric_key, r.scope, NULL::text, CASE r.metric_key WHEN 'power_consumed_w' THEN 'W' WHEN 'current_a' THEN 'A' WHEN 'temperature_c' THEN 'Cel' WHEN 'fan_rpm' THEN 'RPM' ELSE '%' END
  FROM metric_rollups r WHERE r.endpoint_id = $1 AND r.resolution = '1h' AND r.bucket_start > now() - interval '30 days'
) x
ORDER BY x.metric_key, x.scope, x.role NULLS LAST;

-- Host health and last good state read of every polled endpoint in scope.
-- name: OverviewHealthRows :many
SELECT COALESCE(s.data->>'health', '')::text AS health, s.last_success_at
FROM bmc_endpoints e
LEFT JOIN bmc_snapshots s ON s.endpoint_id = e.id AND s.grp = 'state'
WHERE e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR e.site_id = sqlc.narg(site_id));
