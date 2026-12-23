-- Queries run by the collector role (dcim_collector) for onboarding jobs.

-- Claim the oldest queued job, or a running job whose lease expired and has
-- been attempted fewer than two times. The fence increments on every claim
-- so a previous owner can no longer finish it.
-- name: ClaimBmcJob :one
UPDATE bmc_jobs SET status = 'running', fence = fence + 1, attempts = attempts + 1,
  lease_owner = sqlc.arg(owner), lease_expires_at = now() + make_interval(secs => sqlc.arg(lease_seconds)::double precision),
  started_at = coalesce(started_at, now())
WHERE id = (
  SELECT j.id FROM bmc_jobs j
  WHERE j.status = 'queued' OR (j.status = 'running' AND j.lease_expires_at < now() AND j.attempts < 2)
  ORDER BY j.created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1)
RETURNING *;

-- Jobs whose lease expired after the last allowed attempt fail visibly.
-- name: FailExhaustedBmcJobs :many
UPDATE bmc_jobs SET status = 'failed', finished_at = now(), lease_owner = NULL, lease_expires_at = NULL,
  result = '{"connectivity":"unknown","error_code":"lease_expired","elapsed_ms":null}'::jsonb
WHERE status = 'running' AND lease_expires_at < now() AND attempts >= 2
RETURNING id, endpoint_id;

-- name: FinishBmcJob :one
UPDATE bmc_jobs SET status = sqlc.arg(status), result = sqlc.arg(result), finished_at = now(), lease_owner = NULL, lease_expires_at = NULL
WHERE id = sqlc.arg(id) AND fence = sqlc.arg(fence) AND status = 'running'
RETURNING id;

-- name: CollectorEndpoint :one
SELECT e.*, d.serial_number AS device_serial
FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id
WHERE e.id = $1 AND e.archived_at IS NULL;

-- name: CollectorCredential :one
SELECT * FROM bmc_credentials WHERE secret_id = $1;

-- The vault did not answer: put the job back without using up an attempt.
-- name: RequeueBmcJob :execrows
UPDATE bmc_jobs SET status = 'queued', attempts = greatest(attempts - 1, 0), lease_owner = NULL, lease_expires_at = NULL
WHERE id = $1 AND fence = $2 AND status = 'running';

-- name: CollectorSiteCidrs :many
SELECT cidr, port FROM management_cidrs WHERE site_id = $1;

-- The result applies only if the endpoint did not change since the job was
-- queued and this job is still its latest.
-- name: ApplyBmcTestResult :execrows
UPDATE bmc_endpoints SET status = sqlc.arg(status), connectivity = sqlc.arg(connectivity), identity = sqlc.arg(identity),
  capabilities = sqlc.arg(capabilities), system_uri = sqlc.arg(system_uri),
  monitoring_enabled = monitoring_enabled AND sqlc.arg(status)::text = 'ready', updated_at = now()
WHERE id = sqlc.arg(id) AND last_job_id = sqlc.arg(job_id) AND archived_at IS NULL;

-- name: RecordCredentialResult :exec
UPDATE bmc_credentials SET last_validated_at = now(), last_result = sqlc.arg(result)
WHERE secret_id = sqlc.arg(secret_id) AND current_version = sqlc.arg(version);
