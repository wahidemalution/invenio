-- Queries run by the collector (dcim_collector) and worker (dcim_worker)
-- for the monitoring engine (ADR-0008).

-- Claim the most overdue schedule whose endpoint is ready and monitored,
-- with no other group of that endpoint in flight and the site under its
-- cap. The fence increments on every claim, so an earlier owner can no
-- longer finish.
-- name: ClaimPollSchedule :one
WITH c AS (
  SELECT s.endpoint_id, s.grp FROM poll_schedules s
  JOIN bmc_endpoints e ON e.id = s.endpoint_id
  WHERE s.next_due_at <= now()
    AND (s.paused_until IS NULL OR s.paused_until <= now())
    AND (s.lease_expires_at IS NULL OR s.lease_expires_at < now())
    AND e.status = 'ready' AND e.monitoring_enabled AND e.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM poll_schedules o
      WHERE o.endpoint_id = s.endpoint_id AND o.grp <> s.grp AND o.lease_expires_at > now())
    AND (SELECT count(*) FROM poll_schedules o WHERE o.site_id = s.site_id AND o.lease_expires_at > now()) < sqlc.arg(site_cap)::bigint
  ORDER BY s.next_due_at
  LIMIT 1
  FOR UPDATE OF s SKIP LOCKED
)
UPDATE poll_schedules p SET lease_owner = sqlc.arg(owner),
  lease_expires_at = now() + make_interval(secs => sqlc.arg(lease_seconds)::double precision), fence = p.fence + 1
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
-- and no rollup of that resolution yet.
-- name: PendingRollups :many
SELECT DISTINCT s.endpoint_id, s.site_id, s.metric_key, s.scope,
  date_bin(sqlc.arg(width)::interval, s.sample_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')::timestamptz AS bucket_start
FROM metric_samples s
WHERE s.sample_at >= sqlc.arg(since)::timestamptz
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
