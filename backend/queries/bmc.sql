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

-- ---- Credentials (metadata; the password is in the vault, ADR-0018) ---------

-- name: InsertBmcCredential :one
INSERT INTO bmc_credentials (secret_id, purpose, username, current_version, site_id, created_by, label, status, device_id,
  host, port, tls_mode, tls_ca_pem, tls_server_name, tls_pin_sha256)
VALUES ($1, 'bmc_monitor', $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *;

-- name: GetBmcCredential :one
SELECT * FROM bmc_credentials WHERE secret_id = $1;

-- name: LockBmcCredential :one
SELECT * FROM bmc_credentials WHERE secret_id = $1 FOR UPDATE;

-- name: BmcCredentialLabelUsed :one
SELECT EXISTS (SELECT 1 FROM bmc_credentials WHERE lower(label) = lower(sqlc.arg(label)::text) AND status <> 'retired')::boolean;

-- name: CredentialView :one
SELECT c.*, s.code AS site_code, d.name AS device_name, d.serial_number AS device_serial
FROM bmc_credentials c JOIN sites s ON s.id = c.site_id LEFT JOIN devices d ON d.id = c.device_id
WHERE c.secret_id = $1;

-- name: ListBmcCredentials :many
SELECT c.*, s.code AS site_code, d.name AS device_name, d.serial_number AS device_serial
FROM bmc_credentials c JOIN sites s ON s.id = c.site_id LEFT JOIN devices d ON d.id = c.device_id
WHERE (sqlc.arg(all_sites)::boolean OR c.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR c.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(status)::text IS NULL OR c.status = sqlc.narg(status))
  AND (sqlc.narg(q)::text IS NULL OR c.label ILIKE '%' || sqlc.narg(q) || '%' OR d.name ILIKE '%' || sqlc.narg(q) || '%'
    OR d.serial_number ILIKE '%' || sqlc.narg(q) || '%' OR host(c.host) LIKE sqlc.narg(q) || '%')
  AND (lower(c.label), c.secret_id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(c.label), c.secret_id
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- name: CountListedBmcCredentials :one
SELECT count(*)::int FROM bmc_credentials c LEFT JOIN devices d ON d.id = c.device_id
WHERE (sqlc.arg(all_sites)::boolean OR c.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR c.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(status)::text IS NULL OR c.status = sqlc.narg(status))
  AND (sqlc.narg(q)::text IS NULL OR c.label ILIKE '%' || sqlc.narg(q) || '%' OR d.name ILIKE '%' || sqlc.narg(q) || '%'
    OR d.serial_number ILIKE '%' || sqlc.narg(q) || '%' OR host(c.host) LIKE sqlc.narg(q) || '%');

-- name: CountBmcCredentials :many
SELECT status, count(*)::int AS n FROM bmc_credentials c
WHERE (sqlc.arg(all_sites)::boolean OR c.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR c.site_id = sqlc.narg(site_id))
GROUP BY status;

-- name: ReplaceBmcCredential :one
UPDATE bmc_credentials SET username = $2, host = $3, port = $4, tls_mode = $5, tls_ca_pem = $6, tls_server_name = $7, tls_pin_sha256 = $8,
  current_version = current_version + 1, row_version = row_version + 1, updated_at = now(), last_validated_at = NULL, last_result = NULL
WHERE secret_id = $1 RETURNING *;

-- name: RenameBmcCredential :one
UPDATE bmc_credentials SET label = $2, row_version = row_version + 1, updated_at = now() WHERE secret_id = $1 RETURNING *;

-- name: AttachBmcCredential :one
UPDATE bmc_credentials SET status = 'in_use', device_id = $2, row_version = row_version + 1, updated_at = now()
WHERE secret_id = $1 AND status = 'available' RETURNING *;

-- A retired credential keeps its last device for the record.
-- name: SetBmcCredentialStatus :exec
UPDATE bmc_credentials SET status = sqlc.arg(status)::text,
  device_id = CASE WHEN sqlc.arg(status)::text = 'available' THEN NULL ELSE device_id END,
  retired_at = CASE WHEN sqlc.arg(status)::text = 'retired' THEN now() END,
  row_version = row_version + 1, updated_at = now()
WHERE secret_id = sqlc.arg(secret_id);

-- name: AllBmcCredentials :many
SELECT * FROM bmc_credentials WHERE in_vault AND (status <> 'retired' OR retired_at > now() - interval '7 days');

-- The address an endpoint polls must be the one its credential is sealed for.
-- name: BmcTargetDifferences :many
SELECT c.secret_id FROM bmc_endpoints e JOIN bmc_credentials c ON c.secret_id = e.credential_id
WHERE e.archived_at IS NULL AND c.in_vault
  AND (e.device_id, e.host, e.port, e.tls_mode, e.tls_ca_pem, e.tls_server_name, e.tls_pin_sha256)
    IS DISTINCT FROM (c.device_id, c.host, c.port, c.tls_mode, c.tls_ca_pem, c.tls_server_name, c.tls_pin_sha256);

-- name: UpsertVaultStatus :exec
INSERT INTO vault_status (singleton, checked_at, last_ok_at, refused_last_hour, differences, cert_expires_at, last_backup_at, backup_failed, installed_at)
VALUES (true, now(), now(), $1, $2, $3, $4, $5, $6)
ON CONFLICT (singleton) DO UPDATE SET checked_at = now(), last_ok_at = now(), refused_last_hour = $1, differences = $2,
  cert_expires_at = $3, last_backup_at = $4, backup_failed = $5, installed_at = $6;

-- name: VaultUnreachable :exec
INSERT INTO vault_status (singleton, checked_at) VALUES (true, now()) ON CONFLICT (singleton) DO UPDATE SET checked_at = now();

-- name: GetVaultStatus :one
SELECT * FROM vault_status;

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
  AND (sqlc.narg(connectivity)::text IS NULL OR coalesce(e.connectivity, 'not_checked') = sqlc.narg(connectivity))
  AND (sqlc.narg(q)::text IS NULL OR d.name ILIKE '%' || sqlc.narg(q) || '%' OR (host(e.host) || ':' || e.port) ILIKE '%' || sqlc.narg(q) || '%')
  AND (lower(d.name), e.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(d.name), e.id
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- name: CountBmcEndpoints :one
SELECT count(*)::int FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id
WHERE e.archived_at IS NULL
  AND (sqlc.arg(all_sites)::boolean OR e.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR e.site_id = sqlc.narg(site_id))
  AND (sqlc.narg(status)::text IS NULL OR e.status = sqlc.narg(status))
  AND (sqlc.narg(connectivity)::text IS NULL OR coalesce(e.connectivity, 'not_checked') = sqlc.narg(connectivity))
  AND (sqlc.narg(q)::text IS NULL OR d.name ILIKE '%' || sqlc.narg(q) || '%' OR (host(e.host) || ':' || e.port) ILIKE '%' || sqlc.narg(q) || '%');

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
