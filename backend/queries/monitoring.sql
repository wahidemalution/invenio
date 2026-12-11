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
