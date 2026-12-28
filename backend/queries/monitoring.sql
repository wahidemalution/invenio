-- Queries run by the collector (dcim_collector) and worker (dcim_worker)
-- for the monitoring engine (ADR-0008).

-- Claim the most overdue schedule whose endpoint is ready and monitored,
-- with no other group of that endpoint in flight and the site under its
-- cap. Every claim takes a new fence from a global sequence, so an earlier
-- owner can no longer finish, and a recreated schedule never reuses a
-- fence (snapshot generations stay increasing).
-- name: ClaimPollSchedule :one
WITH leased AS MATERIALIZED (
  SELECT endpoint_id, site_id FROM poll_schedules WHERE lease_expires_at > now()
), full_sites AS MATERIALIZED (
  SELECT site_id FROM leased GROUP BY site_id HAVING count(*) >= sqlc.arg(site_cap)::bigint
), c AS (
  SELECT s.endpoint_id, s.grp FROM poll_schedules s
  JOIN bmc_endpoints e ON e.id = s.endpoint_id
  WHERE s.next_due_at <= now()
    AND (s.paused_until IS NULL OR s.paused_until <= now())
    AND (s.lease_expires_at IS NULL OR s.lease_expires_at < now())
    AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
    -- The leases are read once, not once per candidate: with 1,000 endpoints
    -- that alone used two CPU cores (load report).
    AND s.endpoint_id NOT IN (SELECT endpoint_id FROM leased)
    AND s.site_id NOT IN (SELECT site_id FROM full_sites)
  ORDER BY s.next_due_at
  LIMIT 1
  FOR UPDATE OF s SKIP LOCKED
)
UPDATE poll_schedules p SET lease_owner = sqlc.arg(owner),
  lease_expires_at = now() + make_interval(secs => sqlc.arg(lease_seconds)::double precision), fence = nextval('poll_fence_seq')
FROM c WHERE p.endpoint_id = c.endpoint_id AND p.grp = c.grp
RETURNING p.*;

-- Give a claim back unchanged (the endpoint is already being polled here).
-- name: ReleasePollSchedule :exec
UPDATE poll_schedules SET lease_owner = NULL, lease_expires_at = NULL
WHERE endpoint_id = $1 AND grp = $2 AND fence = $3;

-- Finish a run only while this runner still holds the claim.
-- name: FinishPollSchedule :one
UPDATE poll_schedules SET lease_owner = NULL, lease_expires_at = NULL,
  next_due_at = sqlc.arg(next_due_at), failures = sqlc.arg(failures)
WHERE endpoint_id = sqlc.arg(endpoint_id) AND grp = sqlc.arg(grp) AND fence = sqlc.arg(fence) AND lease_owner = sqlc.arg(owner)
RETURNING fence;

-- name: PausePollEndpoint :exec
UPDATE poll_schedules SET paused_until = sqlc.arg(until) WHERE endpoint_id = sqlc.arg(endpoint_id);

-- A successful (complete, partial or unsupported) run. Only a newer
-- generation may replace a snapshot.
-- name: UpsertSnapshotSuccess :exec
INSERT INTO bmc_snapshots (endpoint_id, grp, generation, observed_at, last_attempt_at, last_success_at, completeness, error_code, data)
VALUES (sqlc.arg(endpoint_id), sqlc.arg(grp), sqlc.arg(generation), sqlc.arg(observed_at), now(), now(), sqlc.arg(completeness), NULL, sqlc.arg(data))
ON CONFLICT (endpoint_id, grp) DO UPDATE SET generation = excluded.generation, observed_at = excluded.observed_at,
  last_attempt_at = excluded.last_attempt_at, last_success_at = excluded.last_success_at,
  completeness = excluded.completeness, error_code = NULL, data = excluded.data
WHERE bmc_snapshots.generation < excluded.generation;

-- A failed run keeps the last observation, its time and last success.
-- name: RecordSnapshotFailure :exec
INSERT INTO bmc_snapshots (endpoint_id, grp, generation, observed_at, last_attempt_at, last_success_at, completeness, error_code, data)
VALUES (sqlc.arg(endpoint_id), sqlc.arg(grp), sqlc.arg(generation), NULL, now(), NULL, 'failed', sqlc.arg(error_code), NULL)
ON CONFLICT (endpoint_id, grp) DO UPDATE SET generation = excluded.generation, last_attempt_at = excluded.last_attempt_at,
  completeness = 'failed', error_code = excluded.error_code
WHERE bmc_snapshots.generation < excluded.generation;

-- name: GetSnapshot :one
SELECT * FROM bmc_snapshots WHERE endpoint_id = $1 AND grp = $2;

-- name: SetEndpointConnectivity :exec
UPDATE bmc_endpoints SET connectivity = sqlc.arg(connectivity), updated_at = now()
WHERE id = sqlc.arg(id) AND archived_at IS NULL AND connectivity IS DISTINCT FROM sqlc.arg(connectivity);

-- name: UpsertHeartbeat :exec
INSERT INTO collector_heartbeats (owner, role, started_at, last_seen_at) VALUES ($1, $2, $3, now())
ON CONFLICT (owner) DO UPDATE SET role = excluded.role, started_at = excluded.started_at, last_seen_at = now();

-- name: ActiveComponents :many
SELECT * FROM hardware_components WHERE endpoint_id = $1 AND retired_at IS NULL ORDER BY category, slot_key;

-- name: InsertComponent :one
INSERT INTO hardware_components (endpoint_id, device_id, site_id, category, slot_key, resource_uri, serial, part_number, model,
  capacity_mib, health, state_raw, presence, first_seen_at, last_seen_at)
VALUES (sqlc.arg(endpoint_id), sqlc.arg(device_id), sqlc.arg(site_id), sqlc.arg(category), sqlc.arg(slot_key), sqlc.arg(resource_uri),
  sqlc.arg(serial), sqlc.arg(part_number), sqlc.arg(model), sqlc.arg(capacity_mib), sqlc.arg(health), sqlc.arg(state_raw),
  sqlc.arg(presence), sqlc.arg(observed_at), sqlc.arg(observed_at))
RETURNING id;

-- name: UpdateComponent :exec
UPDATE hardware_components SET resource_uri = sqlc.arg(resource_uri), serial = sqlc.arg(serial), part_number = sqlc.arg(part_number),
  model = sqlc.arg(model), capacity_mib = sqlc.arg(capacity_mib), health = sqlc.arg(health), state_raw = sqlc.arg(state_raw),
  presence = sqlc.arg(presence), missing_count = sqlc.arg(missing_count), suspected_missing = sqlc.arg(suspected_missing),
  last_seen_at = CASE WHEN sqlc.arg(seen)::boolean THEN sqlc.arg(observed_at)::timestamptz ELSE last_seen_at END
WHERE id = sqlc.arg(id) AND retired_at IS NULL;

-- name: RetireComponent :exec
UPDATE hardware_components SET retired_at = sqlc.arg(retired_at) WHERE id = sqlc.arg(id) AND retired_at IS NULL;

-- name: InsertComponentChange :exec
INSERT INTO component_changes (component_id, endpoint_id, site_id, kind, before, after, observed_at)
VALUES ($1, $2, $3, $4, $5, $6, $7);

-- Event-log entries are deduplicated by fingerprint per endpoint.
-- name: InsertHardwareEvent :execrows
INSERT INTO hardware_events (endpoint_id, device_id, site_id, log_uri, entry_id, fingerprint, severity, severity_raw, message_id,
  message, occurred_at, received_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT (endpoint_id, fingerprint) DO NOTHING;

-- name: InsertPowerTransition :exec
INSERT INTO host_power_transitions (endpoint_id, device_id, site_id, from_state, to_state, from_observed_at, to_observed_at)
VALUES ($1, $2, $3, $4, $5, $6, $7);

-- name: InsertSample :exec
INSERT INTO metric_samples (endpoint_id, site_id, metric_key, scope, role, value, unit, quality, source_path, sample_at, generation)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
ON CONFLICT DO NOTHING;

-- name: EnsurePartitions :exec
SELECT monitoring_ensure_partitions(sqlc.arg(days)::integer);

-- name: DropOldPartitions :one
SELECT monitoring_drop_partitions(sqlc.arg(before)::date)::integer AS dropped;

-- Closed buckets (ended before `closed_before`) with samples since `since`
-- and no rollup of that resolution yet. Samples of a deleted endpoint are
-- skipped: they cannot be rolled up and go with their partition.
-- name: PendingRollups :many
SELECT DISTINCT s.endpoint_id, s.site_id, s.metric_key, s.scope,
  date_bin(sqlc.arg(width)::interval, s.sample_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')::timestamptz AS bucket_start
FROM metric_samples s
WHERE s.sample_at >= sqlc.arg(since)::timestamptz
  AND EXISTS (SELECT 1 FROM bmc_endpoints e WHERE e.id = s.endpoint_id)
  AND date_bin(sqlc.arg(width)::interval, s.sample_at, TIMESTAMPTZ '2000-01-01 00:00:00+00') + sqlc.arg(width)::interval <= sqlc.arg(closed_before)::timestamptz
  AND NOT EXISTS (SELECT 1 FROM metric_rollups r WHERE r.endpoint_id = s.endpoint_id AND r.metric_key = s.metric_key
    AND r.scope = s.scope AND r.resolution = sqlc.arg(resolution)::text
    AND r.bucket_start = date_bin(sqlc.arg(width)::interval, s.sample_at, TIMESTAMPTZ '2000-01-01 00:00:00+00'))
ORDER BY bucket_start
LIMIT sqlc.arg(max_rows)::integer;

-- name: SeriesSamples :many
SELECT sample_at, value, quality FROM metric_samples
WHERE endpoint_id = $1 AND metric_key = $2 AND scope = $3 AND sample_at >= sqlc.arg(from_at)::timestamptz AND sample_at < sqlc.arg(to_at)::timestamptz
ORDER BY sample_at;

-- name: UpsertRollup :exec
INSERT INTO metric_rollups (endpoint_id, site_id, metric_key, scope, resolution, bucket_start, count, min, max, avg, covered_seconds, energy_wh)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT (endpoint_id, metric_key, scope, resolution, bucket_start) DO UPDATE SET count = excluded.count, min = excluded.min,
  max = excluded.max, avg = excluded.avg, covered_seconds = excluded.covered_seconds, energy_wh = excluded.energy_wh;

-- name: DeleteRollupsBefore :execrows
DELETE FROM metric_rollups WHERE resolution = $1 AND bucket_start < $2;

-- ---- API read models (dcim_api) --------------------------------------------

-- name: EnablePollSchedules :exec
INSERT INTO poll_schedules (endpoint_id, grp, site_id, next_due_at)
SELECT sqlc.arg(endpoint_id)::uuid, g, sqlc.arg(site_id)::uuid, now() FROM unnest(ARRAY['state', 'telemetry', 'components', 'events']) g
ON CONFLICT (endpoint_id, grp) DO UPDATE SET next_due_at = now();

-- name: DeletePollSchedules :exec
DELETE FROM poll_schedules WHERE endpoint_id = $1;

-- Sync now: every group due immediately, at most once per 60 s.
-- name: RequestPollSync :execrows
UPDATE poll_schedules SET next_due_at = now(), sync_requested_at = now()
WHERE endpoint_id = $1 AND (sync_requested_at IS NULL OR sync_requested_at <= now() - interval '60 seconds');

-- name: EndpointPollSchedules :many
SELECT grp, paused_until, sync_requested_at FROM poll_schedules WHERE endpoint_id = $1;

-- name: EndpointSnapshots :many
SELECT * FROM bmc_snapshots WHERE endpoint_id = $1;

-- Latest sample of each series in the last day.
-- name: LatestReadings :many
SELECT DISTINCT ON (metric_key, scope) metric_key, scope, role, value, unit, quality, sample_at
FROM metric_samples WHERE endpoint_id = $1 AND sample_at > now() - interval '1 day'
ORDER BY metric_key, scope, sample_at DESC;

-- name: DeviceComponents :many
SELECT * FROM hardware_components WHERE device_id = $1 AND retired_at IS NULL ORDER BY category, slot_key;

-- name: ListComponentChanges :many
SELECT c.id, c.component_id, h.category, h.slot_key, c.kind, c.before, c.after, c.observed_at
FROM component_changes c JOIN hardware_components h ON h.id = c.component_id
WHERE h.device_id = sqlc.arg(device_id) AND (c.observed_at, c.id) < (sqlc.arg(after_at)::timestamptz, sqlc.arg(after_id)::uuid)
ORDER BY c.observed_at DESC, c.id DESC
LIMIT sqlc.arg(page_limit);

-- name: ListHardwareEvents :many
SELECT ev.id, ev.device_id, d.name AS device_name, ev.site_id, ev.entry_id, ev.severity, ev.severity_raw, ev.message_id, ev.message,
  ev.occurred_at, ev.received_at
FROM hardware_events ev JOIN devices d ON d.id = ev.device_id
WHERE (sqlc.arg(all_sites)::boolean OR ev.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR ev.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(device_id)::uuid IS NULL OR ev.device_id = sqlc.narg(device_id))
  AND (sqlc.narg(severity)::text IS NULL OR ev.severity = sqlc.narg(severity))
  AND (ev.received_at, ev.id) < (sqlc.arg(after_at)::timestamptz, sqlc.arg(after_id)::uuid)
ORDER BY ev.received_at DESC, ev.id DESC
LIMIT sqlc.arg(page_limit);

-- One numbered page of the event log. An unknown event time sorts last in both
-- directions; arrival and id settle ties, so pages never overlap.
-- name: SearchHardwareEvents :many
SELECT ev.id, ev.device_id, d.name AS device_name, ev.site_id, ev.entry_id, ev.severity, ev.severity_raw, ev.message_id, ev.message,
  ev.occurred_at, ev.received_at
FROM hardware_events ev JOIN devices d ON d.id = ev.device_id
WHERE (sqlc.arg(all_sites)::boolean OR ev.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR ev.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(device_id)::uuid IS NULL OR ev.device_id = sqlc.narg(device_id))
  AND (sqlc.narg(severity)::text IS NULL OR ev.severity = sqlc.narg(severity))
  AND (sqlc.narg(q)::text IS NULL OR d.name ILIKE '%' || sqlc.narg(q) || '%' OR ev.message ILIKE '%' || sqlc.narg(q) || '%'
    OR ev.message_id ILIKE '%' || sqlc.narg(q) || '%')
  AND (sqlc.narg(since)::timestamptz IS NULL OR CASE WHEN sqlc.arg(by_received)::boolean THEN ev.received_at ELSE ev.occurred_at END >= sqlc.narg(since))
  AND (sqlc.narg(until)::timestamptz IS NULL OR CASE WHEN sqlc.arg(by_received)::boolean THEN ev.received_at ELSE ev.occurred_at END < sqlc.narg(until))
ORDER BY
  CASE WHEN sqlc.arg(sort)::text = 'event_desc' THEN ev.occurred_at END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort)::text = 'event_asc' THEN ev.occurred_at END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort)::text IN ('event_desc', 'received_desc') THEN ev.received_at END DESC,
  CASE WHEN sqlc.arg(sort)::text IN ('event_asc', 'received_asc') THEN ev.received_at END ASC,
  ev.id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- Per severity, under every other filter of SearchHardwareEvents.
-- name: CountHardwareEvents :many
SELECT ev.severity, count(*)::int AS n
FROM hardware_events ev JOIN devices d ON d.id = ev.device_id
WHERE (sqlc.arg(all_sites)::boolean OR ev.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR ev.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(device_id)::uuid IS NULL OR ev.device_id = sqlc.narg(device_id))
  AND (sqlc.narg(q)::text IS NULL OR d.name ILIKE '%' || sqlc.narg(q) || '%' OR ev.message ILIKE '%' || sqlc.narg(q) || '%'
    OR ev.message_id ILIKE '%' || sqlc.narg(q) || '%')
  AND (sqlc.narg(since)::timestamptz IS NULL OR CASE WHEN sqlc.arg(by_received)::boolean THEN ev.received_at ELSE ev.occurred_at END >= sqlc.narg(since))
  AND (sqlc.narg(until)::timestamptz IS NULL OR CASE WHEN sqlc.arg(by_received)::boolean THEN ev.received_at ELSE ev.occurred_at END < sqlc.narg(until))
GROUP BY ev.severity;

-- name: ListPowerTransitions :many
SELECT id, from_state, to_state, from_observed_at, to_observed_at FROM host_power_transitions
WHERE device_id = sqlc.arg(device_id) AND (to_observed_at, id) < (sqlc.arg(after_at)::timestamptz, sqlc.arg(after_id)::uuid)
ORDER BY to_observed_at DESC, id DESC
LIMIT sqlc.arg(page_limit);

-- One row per monitored device; worst component health ranks
-- critical > warning > unknown > ok.
-- name: ListHealthRows :many
SELECT d.id AS device_id, d.name AS device_name, e.site_id, s.code AS site_code, e.id AS endpoint_id, e.connectivity,
  st.data AS state_data, st.observed_at, st.last_success_at,
  (SELECT CASE max(CASE c.health WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 WHEN 'unknown' THEN 1 ELSE 0 END)
     WHEN 3 THEN 'critical' WHEN 2 THEN 'warning' WHEN 1 THEN 'unknown' WHEN 0 THEN 'ok' ELSE '' END
   FROM hardware_components c WHERE c.endpoint_id = e.id AND c.retired_at IS NULL)::text AS worst_component_health
FROM bmc_endpoints e
JOIN devices d ON d.id = e.device_id
JOIN sites s ON s.id = e.site_id
LEFT JOIN bmc_snapshots st ON st.endpoint_id = e.id AND st.grp = 'state'
WHERE e.archived_at IS NULL AND e.monitoring_enabled
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR e.site_id = sqlc.narg(site_id))
  AND (lower(d.name), e.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(d.name), e.id
LIMIT sqlc.arg(page_limit);

-- name: ListHeartbeats :many
SELECT * FROM collector_heartbeats WHERE last_seen_at > now() - interval '1 day' ORDER BY role, owner;

-- Polls past due and not running, for endpoints that should be polled.
-- name: PollLag :one
SELECT count(*)::integer AS overdue, COALESCE(EXTRACT(EPOCH FROM now() - min(s.next_due_at)), 0)::double precision AS lag_seconds
FROM poll_schedules s JOIN bmc_endpoints e ON e.id = s.endpoint_id
WHERE s.next_due_at < now() AND (s.lease_expires_at IS NULL OR s.lease_expires_at < now())
  AND (s.paused_until IS NULL OR s.paused_until <= now())
  AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL;
