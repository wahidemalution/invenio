-- M8 / W29: backup status, storage, notification outbox and platform alert
-- rules (ADR-0013).

-- +goose Up
CREATE TABLE backup_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  status          text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed')),
  file_name       text CHECK (file_name IS NULL OR length(file_name) <= 200),
  size_bytes      bigint CHECK (size_bytes IS NULL OR size_bytes > 0),
  sha256          text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  schema_version  bigint,
  error_code      text CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,64}$'),
  removed_at      timestamptz,
  CONSTRAINT backup_runs_ok CHECK (status <> 'ok' OR (finished_at IS NOT NULL AND file_name IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL))
);
CREATE INDEX backup_runs_started ON backup_runs (started_at DESC);

-- Free space as seen by the backup container.
CREATE TABLE storage_status (
  volume       text PRIMARY KEY CHECK (volume IN ('database', 'backup')),
  total_bytes  bigint NOT NULL CHECK (total_bytes > 0),
  free_bytes   bigint NOT NULL CHECK (free_bytes >= 0),
  checked_at   timestamptz NOT NULL
);

-- What the worker is configured to use. Never a URL, token or password.
CREATE TABLE notify_channels (
  channel          text PRIMARY KEY CHECK (channel IN ('webhook', 'email')),
  enabled          boolean NOT NULL,
  target           text CHECK (target IS NULL OR length(target) <= 300),
  min_severity     text NOT NULL DEFAULT 'warning' CHECK (min_severity IN ('warning', 'critical')),
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  last_error       text CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_]{1,64}$'),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notify_outbox (
  id               bigserial PRIMARY KEY,
  channel          text NOT NULL CHECK (channel IN ('webhook', 'email')),
  kind             text NOT NULL CHECK (kind IN ('opened', 'resolved', 'test')),
  alert_id         uuid REFERENCES alerts(id) ON DELETE CASCADE,
  severity         text CHECK (severity IS NULL OR severity IN ('critical', 'warning')),
  requested_by     uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  last_error       text CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT notify_outbox_alert CHECK ((kind = 'test') = (alert_id IS NULL)),
  CONSTRAINT notify_outbox_once UNIQUE (channel, alert_id, kind, severity)
);
CREATE INDEX notify_outbox_pending ON notify_outbox (channel, next_attempt_at) WHERE status = 'pending';

ALTER TABLE alerts DROP CONSTRAINT alerts_rule_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_rule_check CHECK (rule IN ('bmc_unreachable', 'bmc_auth_failed', 'bmc_tls_failed',
  'data_stale', 'component_critical', 'component_warning', 'component_missing', 'inlet_temperature', 'collector_offline', 'poll_lag',
  'backup_overdue', 'partition_missing', 'retention_stalled', 'storage_low', 'notify_failed'));

-- First and last day with a raw sample partition, and whether today and
-- tomorrow (UTC) exist. Readable by roles that cannot see the catalog names.
-- +goose StatementBegin
CREATE FUNCTION monitoring_partition_status(OUT oldest date, OUT newest date, OUT today_ok boolean, OUT tomorrow_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH p AS (
    SELECT to_date(substr(c.relname, 16), 'YYYYMMDD') AS day
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'metric_samples'::regclass AND c.relname ~ '^metric_samples_[0-9]{8}$'
  ), t AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today)
  SELECT min(p.day), max(p.day), COALESCE(bool_or(p.day = t.today), false), COALESCE(bool_or(p.day = t.today + 1), false)
  FROM t LEFT JOIN p ON true
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION monitoring_partition_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring_partition_status() TO dcim_api, dcim_worker;

REVOKE ALL ON backup_runs, storage_status, notify_channels, notify_outbox FROM dcim_api, dcim_worker, dcim_collector;
REVOKE ALL ON SEQUENCE notify_outbox_id_seq FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT ON backup_runs, storage_status, notify_channels, notify_outbox TO dcim_api, dcim_worker;
GRANT INSERT (channel, kind, requested_by) ON notify_outbox TO dcim_api;
GRANT INSERT, UPDATE ON notify_channels TO dcim_worker;
GRANT INSERT, UPDATE, DELETE ON notify_outbox TO dcim_worker;
GRANT USAGE ON SEQUENCE notify_outbox_id_seq TO dcim_api, dcim_worker;
GRANT SELECT ON schema_identity TO dcim_worker;
-- Only dcim_backup is a member of pg_read_all_data. The predefined role
-- always exists, dcim_backup may be added later on an older installation.
GRANT INSERT, UPDATE ON backup_runs, storage_status TO pg_read_all_data;

INSERT INTO permissions (key, description) VALUES
  ('system.read', 'Read backup, storage, process and notification status'),
  ('system.manage', 'Send a test notification');
INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.key FROM roles r JOIN (VALUES
  ('security_admin', 'system.read'), ('security_admin', 'system.manage'), ('noc_operator', 'system.read')) AS p(role, key) ON p.role = r.key;

-- +goose Down
DELETE FROM role_permissions WHERE permission_key IN ('system.read', 'system.manage');
DELETE FROM permissions WHERE key IN ('system.read', 'system.manage');
DROP FUNCTION monitoring_partition_status();
DROP TABLE notify_outbox, notify_channels, storage_status, backup_runs;
DELETE FROM alerts WHERE rule IN ('backup_overdue', 'partition_missing', 'retention_stalled', 'storage_low', 'notify_failed');
ALTER TABLE alerts DROP CONSTRAINT alerts_rule_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_rule_check CHECK (rule IN ('bmc_unreachable', 'bmc_auth_failed', 'bmc_tls_failed',
  'data_stale', 'component_critical', 'component_warning', 'component_missing', 'inlet_temperature', 'collector_offline', 'poll_lag'));
