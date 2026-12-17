-- ADR-0017: device status follows installation and hostname; hostname;
-- site change; device history.

-- +goose Up

-- Why a status, hostname or site changed, and who did it.
CREATE TABLE device_history (
  id           bigserial PRIMARY KEY,
  device_id    uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid REFERENCES users(id) ON DELETE RESTRICT,
  field        text NOT NULL CHECK (field IN ('hostname', 'status', 'site')),
  from_value   text,
  to_value     text,
  cause        text NOT NULL CHECK (cause IN ('hostname', 'status', 'site', 'install', 'release', 'migration')),
  reason       text CHECK (reason IS NULL OR length(reason) <= 500)
);
CREATE INDEX device_history_device ON device_history (device_id, occurred_at DESC, id DESC);

ALTER TABLE devices ADD COLUMN hostname text
  CONSTRAINT devices_hostname_format CHECK (hostname IS NULL OR (length(hostname) <= 253 AND hostname = lower(hostname)
    AND hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'));
CREATE UNIQUE INDEX devices_hostname_unique ON devices (hostname) WHERE hostname IS NOT NULL AND archived_at IS NULL;

ALTER TABLE devices DROP CONSTRAINT devices_lifecycle_check;

-- In service: installed and not offline. Replaced before the data changes so
-- the service periods follow the new meaning.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION track_device_service() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  was boolean := TG_OP = 'UPDATE' AND OLD.lifecycle IN ('threshold', 'active', 'maintenance') AND OLD.archived_at IS NULL;
  now_in boolean := NEW.lifecycle IN ('threshold', 'active') AND NEW.archived_at IS NULL;
BEGIN
  IF now_in AND NOT was THEN
    INSERT INTO device_service_periods (device_id, from_at) VALUES (NEW.id, now());
  ELSIF was AND NOT now_in THEN
    UPDATE device_service_periods SET to_at = GREATEST(now(), from_at) WHERE device_id = NEW.id AND to_at = 'infinity';
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd

WITH change AS (
  SELECT d.id, d.lifecycle AS old,
    CASE
      WHEN d.lifecycle = 'maintenance' THEN 'offline'
      WHEN EXISTS (SELECT 1 FROM rack_placements p WHERE p.device_id = d.id) THEN 'threshold'
      ELSE 'planned'
    END AS new
  FROM devices d
  WHERE d.archived_at IS NULL AND d.lifecycle IN ('planned', 'active', 'maintenance')
), moved AS (
  UPDATE devices d SET lifecycle = c.new, row_version = d.row_version + 1, updated_at = now()
  FROM change c WHERE c.id = d.id AND c.new <> c.old
  RETURNING d.id, c.old, c.new
)
INSERT INTO device_history (device_id, actor_id, field, from_value, to_value, cause)
SELECT id, NULL, 'status', old, new, 'migration' FROM moved;

ALTER TABLE devices ADD CONSTRAINT devices_lifecycle_check
  CHECK (lifecycle IN ('planned', 'threshold', 'active', 'offline', 'decommissioned'));
ALTER TABLE devices ADD CONSTRAINT devices_active_has_hostname CHECK (lifecycle <> 'active' OR hostname IS NOT NULL);

-- A site change carries the device's interfaces along. Placements, BMC
-- endpoints, cables and addresses still refuse it: the API checks those first.
ALTER TABLE interfaces DROP CONSTRAINT interfaces_device_site_fk;
ALTER TABLE interfaces ADD CONSTRAINT interfaces_device_site_fk FOREIGN KEY (device_id, site_id)
  REFERENCES devices (id, site_id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- +goose Down
ALTER TABLE interfaces DROP CONSTRAINT interfaces_device_site_fk;
ALTER TABLE interfaces ADD CONSTRAINT interfaces_device_site_fk FOREIGN KEY (device_id, site_id)
  REFERENCES devices (id, site_id) ON DELETE RESTRICT;
ALTER TABLE devices DROP CONSTRAINT devices_active_has_hostname;
ALTER TABLE devices DROP CONSTRAINT devices_lifecycle_check;
UPDATE devices SET lifecycle = 'active' WHERE lifecycle = 'threshold';
UPDATE devices SET lifecycle = 'maintenance' WHERE lifecycle = 'offline';
ALTER TABLE devices ADD CONSTRAINT devices_lifecycle_check CHECK (lifecycle IN ('planned', 'active', 'maintenance', 'decommissioned'));
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION track_device_service() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  was boolean := TG_OP = 'UPDATE' AND OLD.lifecycle IN ('active', 'maintenance') AND OLD.archived_at IS NULL;
  now_in boolean := NEW.lifecycle IN ('active', 'maintenance') AND NEW.archived_at IS NULL;
BEGIN
  IF now_in AND NOT was THEN
    INSERT INTO device_service_periods (device_id, from_at) VALUES (NEW.id, now());
  ELSIF was AND NOT now_in THEN
    UPDATE device_service_periods SET to_at = GREATEST(now(), from_at) WHERE device_id = NEW.id AND to_at = 'infinity';
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd
DROP INDEX devices_hostname_unique;
ALTER TABLE devices DROP COLUMN hostname;
DROP TABLE device_history;
