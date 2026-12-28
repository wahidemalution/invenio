-- M4 / W14, W15: BMC onboarding (ADR-0007).
-- Management CIDRs are the collector's egress allowlist. Endpoints bind one
-- device to one BMC address, one TLS trust anchor and one unique monitor
-- credential. Passwords stay in secret_envelopes (ADR-0004); this schema only
-- holds metadata the API may read.

-- +goose Up

-- Envelopes sealed during a bulk import preview are 'staged' until commit.
ALTER TABLE secret_envelopes DROP CONSTRAINT secret_envelopes_status_check;
ALTER TABLE secret_envelopes ADD CONSTRAINT secret_envelopes_status_check
  CHECK (status IN ('staged', 'active', 'superseded', 'revoked'));
DROP POLICY collector_read_bmc ON secret_envelopes;
CREATE POLICY collector_read_bmc ON secret_envelopes FOR SELECT TO dcim_collector
  USING (purpose IN ('bmc_monitor', 'bmc_control') AND status IN ('active', 'superseded'));

CREATE TABLE management_cidrs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  cidr         cidr NOT NULL,
  port         integer NOT NULL DEFAULT 443 CHECK (port BETWEEN 1 AND 65535),
  description  text CHECK (description IS NULL OR length(description) <= 200),
  created_by   uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT management_cidrs_unique UNIQUE (site_id, cidr, port)
);

-- Metadata of a BMC credential. The password lives only in the envelope
-- with the same id; the username is not secret.
CREATE TABLE bmc_credentials (
  secret_id          uuid PRIMARY KEY,
  purpose            text NOT NULL CHECK (purpose = 'bmc_monitor'),
  username           text NOT NULL CHECK (length(username) BETWEEN 1 AND 128),
  current_version    integer NOT NULL CHECK (current_version > 0),
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  created_by         uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  last_validated_at  timestamptz,
  last_result        text CHECK (last_result IS NULL OR last_result IN ('ok', 'auth_failed', 'permission_denied', 'unreadable'))
);

CREATE TABLE bmc_endpoints (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id           uuid NOT NULL,
  site_id             uuid NOT NULL,
  host                inet NOT NULL,
  port                integer NOT NULL DEFAULT 443 CHECK (port BETWEEN 1 AND 65535),
  tls_mode            text NOT NULL CHECK (tls_mode IN ('ca', 'pin')),
  tls_ca_pem          text CHECK (tls_ca_pem IS NULL OR length(tls_ca_pem) BETWEEN 1 AND 65536),
  tls_server_name     text CHECK (tls_server_name IS NULL OR length(tls_server_name) BETWEEN 1 AND 253),
  tls_pin_sha256      bytea CHECK (tls_pin_sha256 IS NULL OR length(tls_pin_sha256) = 32),
  credential_id       uuid NOT NULL REFERENCES bmc_credentials(secret_id) ON DELETE RESTRICT,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'testing', 'failed', 'needs_review', 'ready')),
  monitoring_enabled  boolean NOT NULL DEFAULT false,
  connectivity        text CHECK (connectivity IS NULL OR connectivity IN ('reachable', 'unreachable', 'auth_failed', 'tls_failed', 'unknown')),
  identity            jsonb,
  capabilities        jsonb,
  system_uri          text CHECK (system_uri IS NULL OR length(system_uri) <= 512),
  last_job_id         uuid,
  reviewed_job_id     uuid,
  archived_at         timestamptz,
  row_version         integer NOT NULL DEFAULT 1,
  created_by          uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bmc_endpoints_device_fk FOREIGN KEY (device_id, site_id) REFERENCES devices (id, site_id) ON DELETE RESTRICT,
  CONSTRAINT bmc_endpoints_host_only CHECK (masklen(host) = CASE WHEN family(host) = 4 THEN 32 ELSE 128 END),
  CONSTRAINT bmc_endpoints_ca_needs_bundle CHECK ((tls_mode = 'ca') = (tls_ca_pem IS NOT NULL)),
  CONSTRAINT bmc_endpoints_pin_needs_hash CHECK ((tls_mode = 'pin') = (tls_pin_sha256 IS NOT NULL)),
  CONSTRAINT bmc_endpoints_server_name_ca_only CHECK (tls_server_name IS NULL OR tls_mode = 'ca'),
  CONSTRAINT bmc_endpoints_monitoring_needs_ready CHECK (NOT monitoring_enabled OR status = 'ready'),
  CONSTRAINT bmc_endpoints_archived_not_monitored CHECK (archived_at IS NULL OR NOT monitoring_enabled)
);
CREATE UNIQUE INDEX bmc_endpoints_device_unique ON bmc_endpoints (device_id) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX bmc_endpoints_host_port_unique ON bmc_endpoints (host, port) WHERE archived_at IS NULL;
-- Every BMC has its own credential: one credential never serves two endpoints.
CREATE UNIQUE INDEX bmc_endpoints_credential_unique ON bmc_endpoints (credential_id);
CREATE INDEX bmc_endpoints_site ON bmc_endpoints (site_id) WHERE archived_at IS NULL;

-- Onboarding jobs run by the collector. A job writes its result only while
-- its fence still matches (lease takeover increments it).
CREATE TABLE bmc_jobs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id           uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE RESTRICT,
  site_id               uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  kind                  text NOT NULL CHECK (kind = 'test'),
  status                text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  fence                 bigint NOT NULL DEFAULT 0,
  lease_owner           text CHECK (lease_owner IS NULL OR length(lease_owner) <= 128),
  lease_expires_at      timestamptz,
  attempts              integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  endpoint_row_version  integer NOT NULL,
  credential_version    integer NOT NULL,
  result                jsonb,
  requested_by          uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at            timestamptz NOT NULL DEFAULT now(),
  started_at            timestamptz,
  finished_at           timestamptz,
  CONSTRAINT bmc_jobs_running_has_lease CHECK (status <> 'running' OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CONSTRAINT bmc_jobs_result_size CHECK (result IS NULL OR pg_column_size(result) <= 65536)
);
CREATE UNIQUE INDEX bmc_jobs_one_active ON bmc_jobs (endpoint_id) WHERE status IN ('queued', 'running');
CREATE INDEX bmc_jobs_claim ON bmc_jobs (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX bmc_jobs_endpoint ON bmc_jobs (endpoint_id, created_at DESC);

-- Bulk CSV staging. No plaintext: a row keeps only the staged envelope id.
CREATE TABLE bmc_import_batches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  tls_mode    text NOT NULL CHECK (tls_mode IN ('ca', 'pin')),
  tls_ca_pem  text CHECK (tls_ca_pem IS NULL OR length(tls_ca_pem) BETWEEN 1 AND 65536),
  status      text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'committed', 'canceled', 'expired')),
  created_by  uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  finished_at timestamptz,
  CONSTRAINT bmc_import_batches_ca CHECK ((tls_mode = 'ca') = (tls_ca_pem IS NOT NULL))
);

CREATE TABLE bmc_import_rows (
  batch_id      uuid NOT NULL REFERENCES bmc_import_batches(id) ON DELETE CASCADE,
  row_no        integer NOT NULL CHECK (row_no > 0),
  asset_tag     text CHECK (asset_tag IS NULL OR length(asset_tag) <= 64),
  hostname      text CHECK (hostname IS NULL OR length(hostname) <= 200),
  bmc_ip        inet,
  bmc_port      integer CHECK (bmc_port IS NULL OR bmc_port BETWEEN 1 AND 65535),
  username      text CHECK (username IS NULL OR length(username) <= 128),
  tls_pin_sha256 bytea CHECK (tls_pin_sha256 IS NULL OR length(tls_pin_sha256) = 32),
  secret_id     uuid,
  device_id     uuid,
  endpoint_id   uuid,
  outcome       text NOT NULL CHECK (outcome IN ('accepted', 'already_imported', 'invalid', 'identity_mismatch', 'credential_required', 'committed')),
  message_code  text CHECK (message_code IS NULL OR length(message_code) <= 64),
  PRIMARY KEY (batch_id, row_no)
);

-- Default privileges grant every runtime role full DML on new tables; start
-- from nothing and grant per role.
REVOKE ALL ON management_cidrs, bmc_credentials, bmc_endpoints, bmc_jobs, bmc_import_batches, bmc_import_rows
  FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, DELETE ON management_cidrs TO dcim_api;
GRANT SELECT, INSERT, UPDATE ON bmc_credentials, bmc_endpoints, bmc_jobs, bmc_import_batches, bmc_import_rows TO dcim_api;

-- The collector reads what it needs to connect and writes only results.
GRANT SELECT ON management_cidrs, bmc_credentials, bmc_endpoints, bmc_jobs TO dcim_collector;
GRANT UPDATE (status, fence, lease_owner, lease_expires_at, attempts, result, started_at, finished_at) ON bmc_jobs TO dcim_collector;
GRANT UPDATE (status, connectivity, identity, capabilities, system_uri, last_job_id, monitoring_enabled, updated_at) ON bmc_endpoints TO dcim_collector;
GRANT UPDATE (last_validated_at, last_result) ON bmc_credentials TO dcim_collector;
GRANT SELECT ON management_cidrs, bmc_credentials, bmc_endpoints, bmc_jobs TO dcim_worker;

-- +goose Down
DROP TABLE bmc_import_rows, bmc_import_batches, bmc_jobs, bmc_endpoints, bmc_credentials, management_cidrs;
DROP POLICY collector_read_bmc ON secret_envelopes;
CREATE POLICY collector_read_bmc ON secret_envelopes FOR SELECT TO dcim_collector USING (purpose IN ('bmc_monitor', 'bmc_control'));
DELETE FROM secret_envelopes WHERE status = 'staged';
ALTER TABLE secret_envelopes DROP CONSTRAINT secret_envelopes_status_check;
ALTER TABLE secret_envelopes ADD CONSTRAINT secret_envelopes_status_check CHECK (status IN ('active', 'superseded', 'revoked'));
