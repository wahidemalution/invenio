-- M5 / W19 to W22: monitoring engine (ADR-0008).
-- Durable poll schedules, latest snapshots per group, component inventory
-- with an append-only change log, partitioned samples with rollups,
-- hardware events, host power transitions and collector heartbeats.
-- Missing readings are absent rows or NULL values, never 0.

-- +goose Up

CREATE TABLE poll_schedules (
  endpoint_id        uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  grp                text NOT NULL CHECK (grp IN ('state', 'telemetry', 'components', 'events')),
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  next_due_at        timestamptz NOT NULL,
  lease_owner        text CHECK (lease_owner IS NULL OR length(lease_owner) <= 200),
  lease_expires_at   timestamptz,
  fence              bigint NOT NULL DEFAULT 0,
  failures           integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  paused_until       timestamptz,
  sync_requested_at  timestamptz,
  PRIMARY KEY (endpoint_id, grp)
);
CREATE INDEX poll_schedules_due ON poll_schedules (next_due_at);

CREATE TABLE bmc_snapshots (
  endpoint_id      uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  grp              text NOT NULL CHECK (grp IN ('state', 'telemetry', 'components', 'events')),
  generation       bigint NOT NULL,
  observed_at      timestamptz,
  last_attempt_at  timestamptz NOT NULL,
  last_success_at  timestamptz,
  completeness     text NOT NULL CHECK (completeness IN ('complete', 'partial', 'failed', 'unsupported')),
  error_code       text CHECK (error_code IS NULL OR length(error_code) <= 64),
  data             jsonb,
  CONSTRAINT bmc_snapshots_data_size CHECK (data IS NULL OR pg_column_size(data) <= 65536),
  PRIMARY KEY (endpoint_id, grp)
);

CREATE TABLE hardware_components (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id        uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  device_id          uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  category           text NOT NULL CHECK (category IN ('memory', 'processor', 'psu', 'fan', 'drive', 'volume')),
  slot_key           text NOT NULL CHECK (length(slot_key) BETWEEN 1 AND 256),
  resource_uri       text NOT NULL CHECK (length(resource_uri) <= 512),
  serial             text CHECK (serial IS NULL OR length(serial) <= 256),
  part_number        text CHECK (part_number IS NULL OR length(part_number) <= 256),
  model              text CHECK (model IS NULL OR length(model) <= 256),
  capacity_mib       bigint CHECK (capacity_mib IS NULL OR capacity_mib >= 0),
  health             text NOT NULL CHECK (health IN ('ok', 'warning', 'critical', 'unknown')),
  state_raw          text CHECK (state_raw IS NULL OR length(state_raw) <= 64),
  presence           text NOT NULL CHECK (presence IN ('present', 'absent', 'not_observed')),
  missing_count      integer NOT NULL DEFAULT 0 CHECK (missing_count >= 0),
  suspected_missing  boolean NOT NULL DEFAULT false,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  retired_at         timestamptz
);
CREATE UNIQUE INDEX hardware_components_active_slot ON hardware_components (endpoint_id, category, slot_key) WHERE retired_at IS NULL;
CREATE INDEX hardware_components_device ON hardware_components (device_id) WHERE retired_at IS NULL;

CREATE TABLE component_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_id  uuid NOT NULL REFERENCES hardware_components(id) ON DELETE CASCADE,
  endpoint_id   uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  site_id       uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  kind          text NOT NULL CHECK (kind IN ('appeared', 'health_changed', 'replaced', 'suspected_missing', 'returned', 'retired')),
  before        jsonb CHECK (before IS NULL OR pg_column_size(before) <= 4096),
  after         jsonb CHECK (after IS NULL OR pg_column_size(after) <= 4096),
  observed_at   timestamptz NOT NULL
);
CREATE INDEX component_changes_endpoint ON component_changes (endpoint_id, observed_at DESC);

CREATE TABLE metric_samples (
  endpoint_id  uuid NOT NULL,
  site_id      uuid NOT NULL,
  metric_key   text NOT NULL CHECK (metric_key IN ('power_consumed_w', 'temperature_c', 'fan_rpm', 'fan_percent')),
  scope        text NOT NULL DEFAULT '' CHECK (length(scope) <= 256),
  role         text CHECK (role IS NULL OR role IN ('inlet', 'exhaust', 'cpu', 'other')),
  value        double precision,
  unit         text NOT NULL CHECK (unit IN ('W', 'Cel', 'RPM', '%')),
  quality      text NOT NULL CHECK (quality IN ('ok', 'invalid')),
  source_path  text NOT NULL CHECK (length(source_path) <= 512),
  sample_at    timestamptz NOT NULL,
  generation   bigint NOT NULL,
  PRIMARY KEY (endpoint_id, metric_key, scope, sample_at)
) PARTITION BY RANGE (sample_at);

CREATE TABLE metric_rollups (
  endpoint_id      uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  site_id          uuid NOT NULL,
  metric_key       text NOT NULL,
  scope            text NOT NULL DEFAULT '',
  resolution       text NOT NULL CHECK (resolution IN ('5m', '1h')),
  bucket_start     timestamptz NOT NULL,
  count            integer NOT NULL CHECK (count >= 0),
  min              double precision,
  max              double precision,
  avg              double precision,
  covered_seconds  double precision NOT NULL CHECK (covered_seconds >= 0),
  energy_wh        double precision,
  PRIMARY KEY (endpoint_id, metric_key, scope, resolution, bucket_start)
);

CREATE TABLE hardware_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id   uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  device_id     uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  site_id       uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  log_uri       text NOT NULL CHECK (length(log_uri) <= 512),
  entry_id      text NOT NULL CHECK (length(entry_id) <= 256),
  fingerprint   bytea NOT NULL,
  severity      text NOT NULL CHECK (severity IN ('ok', 'warning', 'critical', 'unknown')),
  severity_raw  text CHECK (severity_raw IS NULL OR length(severity_raw) <= 64),
  message_id    text CHECK (message_id IS NULL OR length(message_id) <= 256),
  message       text NOT NULL CHECK (length(message) <= 1024),
  occurred_at   timestamptz,
  received_at   timestamptz NOT NULL,
  component_id  uuid REFERENCES hardware_components(id) ON DELETE SET NULL,
  CONSTRAINT hardware_events_dedup UNIQUE (endpoint_id, fingerprint)
);
CREATE INDEX hardware_events_site_time ON hardware_events (site_id, received_at DESC);
CREATE INDEX hardware_events_device_time ON hardware_events (device_id, received_at DESC);

CREATE TABLE host_power_transitions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id       uuid NOT NULL REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  device_id         uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  site_id           uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  from_state        text NOT NULL CHECK (from_state IN ('on', 'off', 'powering_on', 'powering_off', 'unknown')),
  to_state          text NOT NULL CHECK (to_state IN ('on', 'off', 'powering_on', 'powering_off', 'unknown')),
  from_observed_at  timestamptz NOT NULL,
  to_observed_at    timestamptz NOT NULL,
  CHECK (from_state <> to_state AND to_observed_at >= from_observed_at)
);
CREATE INDEX host_power_transitions_device ON host_power_transitions (device_id, to_observed_at DESC);

CREATE TABLE collector_heartbeats (
  owner         text PRIMARY KEY CHECK (length(owner) <= 200),
  role          text NOT NULL CHECK (role IN ('collector', 'worker')),
  started_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL
);

-- Daily partitions of metric_samples, named metric_samples_YYYYMMDD (UTC).
-- +goose StatementBegin
CREATE FUNCTION monitoring_ensure_partitions_for(day date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  name text := 'metric_samples_' || to_char(day, 'YYYYMMDD');
BEGIN
  IF to_regclass(name) IS NOT NULL THEN
    RETURN;
  END IF;
  EXECUTE format('CREATE TABLE %I PARTITION OF metric_samples FOR VALUES FROM (%L) TO (%L)',
    name, (day::timestamp AT TIME ZONE 'UTC'), ((day + 1)::timestamp AT TIME ZONE 'UTC'));
  -- Access only through the parent table's grants.
  EXECUTE format('REVOKE ALL ON %I FROM dcim_api, dcim_worker, dcim_collector', name);
END $$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION monitoring_ensure_partitions(days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF days < 0 OR days > 31 THEN
    RAISE EXCEPTION 'days out of range';
  END IF;
  FOR i IN 0..days LOOP
    PERFORM monitoring_ensure_partitions_for(((now() AT TIME ZONE 'UTC')::date + i));
  END LOOP;
END $$;
-- +goose StatementEnd

-- Drops day partitions older than `before`, but only days whose samples all
-- have a 5m rollup (raw is never dropped before it is summarised).
-- +goose StatementBegin
CREATE FUNCTION monitoring_drop_partitions(before date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  part record;
  day date;
  missing boolean;
  dropped integer := 0;
BEGIN
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'metric_samples'::regclass AND c.relname ~ '^metric_samples_[0-9]{8}$'
  LOOP
    day := to_date(substr(part.relname, 16), 'YYYYMMDD');
    CONTINUE WHEN day >= before;
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %I s WHERE NOT EXISTS (SELECT 1 FROM metric_rollups r
         WHERE r.endpoint_id = s.endpoint_id AND r.metric_key = s.metric_key AND r.scope = s.scope
           AND r.resolution = ''5m'' AND r.bucket_start >= %L AND r.bucket_start < %L))',
      part.relname, (day::timestamp AT TIME ZONE 'UTC'), ((day + 1)::timestamp AT TIME ZONE 'UTC'))
      INTO missing;
    CONTINUE WHEN missing;
    EXECUTE format('DROP TABLE %I', part.relname);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END $$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION monitoring_ensure_partitions_for(date), monitoring_ensure_partitions(integer), monitoring_drop_partitions(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring_ensure_partitions(integer) TO dcim_worker, dcim_collector;
GRANT EXECUTE ON FUNCTION monitoring_drop_partitions(date) TO dcim_worker;

SELECT monitoring_ensure_partitions(3);

-- Default privileges grant every runtime role full DML on new tables; start
-- from nothing and grant per role.
REVOKE ALL ON poll_schedules, bmc_snapshots, hardware_components, component_changes, metric_samples,
  metric_rollups, hardware_events, host_power_transitions, collector_heartbeats
  FROM dcim_api, dcim_worker, dcim_collector;

GRANT SELECT ON poll_schedules, bmc_snapshots, hardware_components, component_changes, metric_samples,
  metric_rollups, hardware_events, host_power_transitions, collector_heartbeats TO dcim_api;
GRANT INSERT, DELETE ON poll_schedules TO dcim_api;
GRANT UPDATE (next_due_at, sync_requested_at) ON poll_schedules TO dcim_api;

GRANT SELECT ON poll_schedules, bmc_snapshots, hardware_components, component_changes, metric_samples,
  hardware_events, host_power_transitions, collector_heartbeats TO dcim_collector;
GRANT UPDATE (next_due_at, lease_owner, lease_expires_at, fence, failures, paused_until) ON poll_schedules TO dcim_collector;
GRANT INSERT, UPDATE ON bmc_snapshots, hardware_components, collector_heartbeats TO dcim_collector;
GRANT INSERT ON component_changes, metric_samples, hardware_events, host_power_transitions TO dcim_collector;

GRANT SELECT ON metric_samples, poll_schedules, bmc_endpoints TO dcim_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON metric_rollups TO dcim_worker;
GRANT SELECT, INSERT, UPDATE ON collector_heartbeats TO dcim_worker;

INSERT INTO permissions (key, description) VALUES ('monitoring.sync', 'Request an immediate monitoring refresh');
INSERT INTO role_permissions (role_id, permission_key)
SELECT id, 'monitoring.sync' FROM roles WHERE key IN ('noc_operator', 'inventory_admin', 'security_admin');

-- +goose Down
DELETE FROM role_permissions WHERE permission_key = 'monitoring.sync';
DELETE FROM permissions WHERE key = 'monitoring.sync';
DROP FUNCTION monitoring_drop_partitions(date);
DROP FUNCTION monitoring_ensure_partitions(integer);
DROP FUNCTION monitoring_ensure_partitions_for(date);
DROP TABLE collector_heartbeats, host_power_transitions, hardware_events, metric_rollups, metric_samples,
  component_changes, hardware_components, bmc_snapshots, poll_schedules;
