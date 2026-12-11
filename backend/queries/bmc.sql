-- ---- Management CIDRs ------------------------------------------------------

-- name: ListManagementCidrs :many
SELECT m.*, s.code AS site_code FROM management_cidrs m JOIN sites s ON s.id = m.site_id
WHERE (sqlc.arg(all_sites)::boolean OR m.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR m.site_id = sqlc.narg(site_id))
ORDER BY s.code, m.cidr, m.port;

-- name: CreateManagementCidr :one
INSERT INTO management_cidrs (site_id, cidr, port, description, created_by)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: GetManagementCidr :one
SELECT m.*, s.code AS site_code FROM management_cidrs m JOIN sites s ON s.id = m.site_id WHERE m.id = $1;

-- name: DeleteManagementCidr :exec
DELETE FROM management_cidrs WHERE id = $1;

-- name: SiteManagementCidrs :many
SELECT cidr, port FROM management_cidrs WHERE site_id = $1;

-- ---- Credentials -----------------------------------------------------------

-- name: InsertBmcCredential :exec
INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id, created_by)
VALUES ($1, 'bmc_monitor', $2, 1, $3, $4);

-- name: GetBmcCredential :one
SELECT * FROM bmc_credentials WHERE secret_id = $1;

-- name: BumpBmcCredential :one
UPDATE bmc_credentials SET username = $2, current_version = current_version + 1, updated_at = now(),
  last_validated_at = NULL, last_result = NULL
WHERE secret_id = $1 RETURNING *;

-- name: InsertStagedSecretEnvelope :exec
INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext, status)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'staged');

-- BMC envelope status changes go through bmc_secret_transition (migration
-- 00008): RLS hides BMC envelopes from the API role.
-- name: TransitionBmcSecret :one
SELECT bmc_secret_transition(sqlc.arg(id)::uuid, sqlc.arg(from_status)::text, sqlc.arg(to_status)::text)::int AS changed;

-- ---- Endpoints -------------------------------------------------------------

-- name: InsertBmcEndpoint :one
INSERT INTO bmc_endpoints (device_id, site_id, host, port, tls_mode, tls_ca_pem, tls_server_name, tls_pin_sha256, credential_id, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *;

-- name: GetBmcEndpoint :one
SELECT e.*, d.name AS device_name FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id
WHERE e.id = $1 AND e.archived_at IS NULL;

-- name: GetBmcEndpointByDevice :one
SELECT e.*, d.name AS device_name FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id
WHERE e.device_id = $1 AND e.archived_at IS NULL;

-- name: LockBmcEndpoint :one
SELECT * FROM bmc_endpoints WHERE id = $1 AND archived_at IS NULL FOR UPDATE;

-- name: ListBmcEndpoints :many
SELECT e.*, d.name AS device_name, (lower(d.name) || ' ' || e.id::text)::text AS sort_key
FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id
WHERE e.archived_at IS NULL
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR e.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(status)::text IS NULL OR e.status = sqlc.narg(status))
  AND (lower(d.name), e.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(d.name), e.id
LIMIT sqlc.arg(page_limit);

-- Changing what the collector talks to, or with which credential, forgets
-- every earlier observation and review.
-- name: ResetBmcEndpoint :one
UPDATE bmc_endpoints SET host = $2, port = $3, tls_mode = $4, tls_ca_pem = $5, tls_server_name = $6, tls_pin_sha256 = $7,
  status = 'pending', monitoring_enabled = false, connectivity = NULL, identity = NULL, capabilities = NULL,
  system_uri = NULL, reviewed_job_id = NULL, row_version = row_version + 1, updated_at = now()
WHERE id = $1 AND row_version = $8 AND archived_at IS NULL RETURNING *;

-- name: SetBmcMonitoring :one
UPDATE bmc_endpoints SET monitoring_enabled = $2, row_version = row_version + 1, updated_at = now()
WHERE id = $1 AND row_version = $3 AND archived_at IS NULL RETURNING *;

-- name: ResolveBmcReview :one
UPDATE bmc_endpoints SET status = 'ready', system_uri = $2, identity = $3, reviewed_job_id = $4,
  row_version = row_version + 1, updated_at = now()
WHERE id = $1 AND status = 'needs_review' AND last_job_id = $4 AND archived_at IS NULL RETURNING *;

-- name: ArchiveBmcEndpoint :one
UPDATE bmc_endpoints SET archived_at = now(), monitoring_enabled = false, row_version = row_version + 1, updated_at = now()
WHERE id = $1 AND row_version = $2 AND archived_at IS NULL RETURNING *;

-- name: SetBmcEndpointLastJob :exec
UPDATE bmc_endpoints SET last_job_id = $2 WHERE id = $1;

-- name: CountDeviceBmcEndpoints :one
SELECT count(*)::int FROM bmc_endpoints WHERE device_id = $1 AND archived_at IS NULL;

-- ---- Jobs ------------------------------------------------------------------

-- name: EnqueueBmcJob :one
INSERT INTO bmc_jobs (endpoint_id, site_id, kind, endpoint_row_version, credential_version, requested_by)
VALUES ($1, $2, 'test', $3, $4, $5)
ON CONFLICT (endpoint_id) WHERE status IN ('queued', 'running') DO NOTHING
RETURNING *;

-- name: GetActiveBmcJob :one
SELECT * FROM bmc_jobs WHERE endpoint_id = $1 AND status IN ('queued', 'running');

-- name: GetBmcJob :one
SELECT * FROM bmc_jobs WHERE id = $1;

-- A cancelled running job can no longer finish: its fence check requires
-- status running.
-- name: CancelActiveBmcJobs :execrows
UPDATE bmc_jobs SET status = 'canceled', finished_at = now() WHERE endpoint_id = $1 AND status IN ('queued', 'running');

-- An operator adopted the identity reported by the BMC (ADR-0007 rule 6).
-- name: AdoptDeviceSerial :execrows
UPDATE devices SET serial_number = $2, serial_verified = true, row_version = row_version + 1, updated_at = now()
WHERE id = $1 AND archived_at IS NULL;

-- ---- Bulk CSV import (ADR-0007 rule 9) --------------------------------------

-- name: CreateBmcImportBatch :one
INSERT INTO bmc_import_batches (site_id, tls_mode, tls_ca_pem, created_by, expires_at)
VALUES ($1, $2, $3, $4, now() + interval '1 hour') RETURNING *;

-- name: GetBmcImportBatch :one
SELECT * FROM bmc_import_batches WHERE id = $1;

-- name: LockBmcImportBatch :one
SELECT * FROM bmc_import_batches WHERE id = $1 FOR UPDATE;

-- name: FinishBmcImportBatch :exec
UPDATE bmc_import_batches SET status = $2, finished_at = now() WHERE id = $1 AND status = 'preview';

-- name: InsertBmcImportRow :exec
INSERT INTO bmc_import_rows (batch_id, row_no, asset_tag, hostname, bmc_ip, bmc_port, username, tls_pin_sha256, secret_id, device_id, outcome, message_code)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);

-- name: ListBmcImportRows :many
SELECT * FROM bmc_import_rows WHERE batch_id = $1 ORDER BY row_no;

-- name: SetBmcImportRowResult :exec
UPDATE bmc_import_rows SET outcome = $3, message_code = $4, endpoint_id = $5 WHERE batch_id = $1 AND row_no = $2;

-- name: StagedSecretsOfBatch :many
SELECT secret_id FROM bmc_import_rows WHERE batch_id = $1 AND secret_id IS NOT NULL AND outcome = 'accepted';

-- name: ExpiredBmcImportBatches :many
SELECT id FROM bmc_import_batches WHERE status = 'preview' AND expires_at < now() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED;

-- name: SiteDevicesByAssetTag :many
SELECT id, name FROM devices WHERE site_id = $1 AND lower(asset_tag) = lower(sqlc.arg(asset_tag)::text) AND archived_at IS NULL LIMIT 2;

-- name: SiteDevicesByName :many
SELECT id, name FROM devices WHERE site_id = $1 AND lower(name) = lower(sqlc.arg(name)::text) AND archived_at IS NULL LIMIT 2;

-- name: GetBmcEndpointByHostPort :one
SELECT * FROM bmc_endpoints WHERE host = $1 AND port = $2 AND archived_at IS NULL;
