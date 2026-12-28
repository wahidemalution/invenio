-- M6 / W24: alerts, alert history, maintenance windows, alert settings and
-- change notifications for the live event stream (ADR-0009).

-- +goose Up

CREATE TABLE maintenance_windows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id         uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  device_ids      uuid[] CHECK (device_ids IS NULL OR (cardinality(device_ids) BETWEEN 1 AND 500)),
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_by      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at      timestamptz NOT NULL DEFAULT now(),
  ended_early_at  timestamptz,
  ended_by        uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_windows_order CHECK (ends_at > starts_at),
  CONSTRAINT maintenance_windows_length CHECK (ends_at - starts_at <= interval '14 days')
);
CREATE INDEX maintenance_windows_active ON maintenance_windows (site_id, ends_at);

CREATE TABLE alerts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule              text NOT NULL CHECK (rule IN ('bmc_unreachable', 'bmc_auth_failed', 'bmc_tls_failed', 'data_stale',
                      'component_critical', 'component_warning', 'component_missing', 'inlet_temperature',
                      'collector_offline', 'poll_lag')),
  site_id           uuid REFERENCES sites(id) ON DELETE CASCADE,
  endpoint_id       uuid REFERENCES bmc_endpoints(id) ON DELETE CASCADE,
  device_id         uuid REFERENCES devices(id) ON DELETE CASCADE,
  scope             text NOT NULL DEFAULT '' CHECK (length(scope) <= 300),
  severity          text NOT NULL CHECK (severity IN ('critical', 'warning')),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  title             text NOT NULL CHECK (length(title) <= 300),
  evidence          jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(evidence) <= 16384),
  opened_at         timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_observed_at  timestamptz,
  healthy_streak    integer NOT NULL DEFAULT 0 CHECK (healthy_streak >= 0),
  acknowledged_by   uuid REFERENCES users(id) ON DELETE RESTRICT,
  acknowledged_at   timestamptz,
  resolved_at       timestamptz,
  resolved_by       uuid REFERENCES users(id) ON DELETE RESTRICT,
  resolution        text CHECK (resolution IN ('auto', 'manual')),
  resolve_reason    text CHECK (resolve_reason IS NULL OR length(resolve_reason) <= 500),
  suppressed_by     uuid REFERENCES maintenance_windows(id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alerts_resolved_fields CHECK ((status = 'resolved') = (resolved_at IS NOT NULL AND resolution IS NOT NULL)),
  CONSTRAINT alerts_endpoint_site CHECK (endpoint_id IS NULL OR site_id IS NOT NULL)
);
-- One active alert per (rule, endpoint, scope); a recurrence after
-- resolution is a new row.
CREATE UNIQUE INDEX alerts_one_active ON alerts (rule, coalesce(endpoint_id, '00000000-0000-0000-0000-000000000000'::uuid), scope)
  WHERE status <> 'resolved';
CREATE INDEX alerts_list ON alerts (opened_at DESC, id DESC);
CREATE INDEX alerts_site ON alerts (site_id, status);

CREATE TABLE alert_history (
  id        bigserial PRIMARY KEY,
  alert_id  uuid NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  kind      text NOT NULL CHECK (kind IN ('opened', 'acknowledged', 'resolved', 'suppressed', 'unsuppressed', 'severity_changed')),
  actor_id  uuid REFERENCES users(id) ON DELETE RESTRICT,
  note      text CHECK (note IS NULL OR length(note) <= 500)
);
CREATE INDEX alert_history_alert ON alert_history (alert_id, at);

-- Thresholds; the row with site_id NULL is the default.
CREATE TABLE alert_settings (
  site_id               uuid UNIQUE REFERENCES sites(id) ON DELETE CASCADE,
  inlet_warn_c          double precision NOT NULL DEFAULT 35 CHECK (inlet_warn_c BETWEEN 10 AND 80),
  inlet_crit_c          double precision NOT NULL DEFAULT 40 CHECK (inlet_crit_c BETWEEN 10 AND 90),
  inlet_hysteresis_c    double precision NOT NULL DEFAULT 2 CHECK (inlet_hysteresis_c BETWEEN 0 AND 20),
  unreachable_attempts  integer NOT NULL DEFAULT 3 CHECK (unreachable_attempts BETWEEN 1 AND 20),
  collector_offline_s   integer NOT NULL DEFAULT 60 CHECK (collector_offline_s BETWEEN 30 AND 3600),
  poll_lag_s            integer NOT NULL DEFAULT 120 CHECK (poll_lag_s BETWEEN 30 AND 3600),
  CONSTRAINT alert_settings_order CHECK (inlet_crit_c >= inlet_warn_c)
);
CREATE UNIQUE INDEX alert_settings_default ON alert_settings ((site_id IS NULL)) WHERE site_id IS NULL;
INSERT INTO alert_settings (site_id) VALUES (NULL);

-- Change notifications for the API's event stream: identifiers only.
-- +goose StatementBegin
CREATE FUNCTION dcim_notify_alert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('dcim_events', json_build_object('type', 'alert.changed', 'entity_id', NEW.id,
    'site_id', NEW.site_id, 'occurred_at', now())::text);
  RETURN NULL;
END $$;
CREATE FUNCTION dcim_notify_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE dev uuid; site uuid;
BEGIN
  IF NEW.grp NOT IN ('state', 'components') THEN RETURN NULL; END IF;
  SELECT e.device_id, e.site_id INTO dev, site FROM bmc_endpoints e WHERE e.id = NEW.endpoint_id;
  PERFORM pg_notify('dcim_events', json_build_object('type', 'device.snapshot.changed', 'entity_id', dev,
    'site_id', site, 'occurred_at', now())::text);
  RETURN NULL;
END $$;
-- +goose StatementEnd
-- Only changes a viewer would see notify; repeated evaluations and polls
-- with the same result stay quiet.
CREATE TRIGGER alerts_notify_insert AFTER INSERT ON alerts FOR EACH ROW EXECUTE FUNCTION dcim_notify_alert();
CREATE TRIGGER alerts_notify_update AFTER UPDATE ON alerts FOR EACH ROW
  WHEN ((OLD.status, OLD.severity, OLD.suppressed_by, OLD.title) IS DISTINCT FROM (NEW.status, NEW.severity, NEW.suppressed_by, NEW.title))
  EXECUTE FUNCTION dcim_notify_alert();
CREATE TRIGGER bmc_snapshots_notify_insert AFTER INSERT ON bmc_snapshots FOR EACH ROW EXECUTE FUNCTION dcim_notify_snapshot();
CREATE TRIGGER bmc_snapshots_notify_update AFTER UPDATE ON bmc_snapshots FOR EACH ROW
  WHEN ((OLD.data, OLD.completeness, OLD.error_code) IS DISTINCT FROM (NEW.data, NEW.completeness, NEW.error_code))
  EXECUTE FUNCTION dcim_notify_snapshot();

REVOKE ALL ON maintenance_windows, alerts, alert_history, alert_settings FROM dcim_api, dcim_worker, dcim_collector;
REVOKE ALL ON SEQUENCE alert_history_id_seq FROM dcim_api, dcim_worker, dcim_collector;

GRANT SELECT ON maintenance_windows, alerts, alert_history, alert_settings TO dcim_api;
GRANT INSERT ON maintenance_windows, alert_history TO dcim_api;
GRANT UPDATE (ended_early_at, ended_by, ends_at) ON maintenance_windows TO dcim_api;
GRANT UPDATE (status, acknowledged_by, acknowledged_at, resolved_at, resolved_by, resolution, resolve_reason, updated_at) ON alerts TO dcim_api;
GRANT USAGE ON SEQUENCE alert_history_id_seq TO dcim_api, dcim_worker;

GRANT SELECT, INSERT, UPDATE ON alerts TO dcim_worker;
GRANT SELECT, INSERT ON alert_history TO dcim_worker;
GRANT SELECT ON maintenance_windows, alert_settings TO dcim_worker;
GRANT SELECT ON bmc_snapshots, hardware_components, collector_heartbeats, sites, devices TO dcim_worker;
-- The collector writes snapshots; its trigger reads the endpoint row it
-- already may read.

-- +goose Down
DROP TRIGGER bmc_snapshots_notify_insert ON bmc_snapshots;
DROP TRIGGER bmc_snapshots_notify_update ON bmc_snapshots;
DROP TABLE alert_history, alerts, alert_settings, maintenance_windows;
DROP FUNCTION dcim_notify_alert();
DROP FUNCTION dcim_notify_snapshot();
