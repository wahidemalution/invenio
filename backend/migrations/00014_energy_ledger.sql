-- Permanent energy ledger per server, rack and day, and daily power peaks
-- (ADR-0010).

-- +goose Up

-- Where each server was, as consecutive periods. Rack NULL: not in a rack.
-- Runs with the owner's rights: readers need no access to the base tables.
CREATE VIEW server_rack_periods AS
SELECT d.id AS device_id, COALESCE(r.site_id, d.site_id) AS site_id, p.rack_id, p.from_at,
  LEAST(p.to_at, d.archived_at) AS to_at
FROM devices d
JOIN device_types t ON t.id = d.type_id AND t.category = 'server'
CROSS JOIN LATERAL (
  SELECT e.rack_id, e.at AS from_at, lead(e.at, 1, 'infinity'::timestamptz) OVER (ORDER BY e.at, e.seq) AS to_at
  FROM (
    SELECT NULL::uuid AS rack_id, LEAST(d.created_at, (SELECT min(h.occurred_at) FROM placement_history h WHERE h.device_id = d.id)) AS at, 0::bigint AS seq
    UNION ALL
    SELECT h.to_rack_id, h.occurred_at, h.id FROM placement_history h WHERE h.device_id = d.id
  ) e
) p
LEFT JOIN racks r ON r.id = p.rack_id
WHERE LEAST(p.to_at, d.archived_at) > p.from_at;

-- When each device was in service (active or in maintenance). The lifecycle
-- column only knows today; coverage of last month needs last month's answer.
CREATE TABLE device_service_periods (
  device_id  uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  from_at    timestamptz NOT NULL,
  to_at      timestamptz NOT NULL DEFAULT 'infinity',
  CHECK (to_at >= from_at)
);
CREATE INDEX device_service_periods_device ON device_service_periods (device_id);
CREATE UNIQUE INDEX device_service_periods_open ON device_service_periods (device_id) WHERE to_at = 'infinity';
-- Best knowledge for devices that exist already.
INSERT INTO device_service_periods (device_id, from_at)
SELECT id, created_at FROM devices WHERE lifecycle IN ('active', 'maintenance') AND archived_at IS NULL;

-- +goose StatementBegin
CREATE FUNCTION track_device_service() RETURNS trigger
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
REVOKE ALL ON FUNCTION track_device_service() FROM PUBLIC;
CREATE TRIGGER devices_track_service AFTER INSERT OR UPDATE OF lifecycle, archived_at ON devices
  FOR EACH ROW EXECUTE FUNCTION track_device_service();

-- The ledger looks up every endpoint a device ever had.
CREATE INDEX bmc_endpoints_device_all ON bmc_endpoints (device_id);

-- One site with a timezone PostgreSQL does not know must not stop the ledger
-- of every site.
-- +goose StatementBegin
CREATE FUNCTION known_timezone(tz text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM now() AT TIME ZONE tz;
  RETURN tz;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN 'UTC';
END $$;
-- +goose StatementEnd

-- Start and end of each local day, fixed once written. A later change of the
-- timezone starts with the next day, so no hour falls in two days or in none.
CREATE TABLE site_days (
  site_id    uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  day        date NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  PRIMARY KEY (site_id, day),
  CHECK (ends_at > starts_at)
);

-- energy_wh NULL: nothing was read that day. Never 0 for missing data.
CREATE TABLE energy_daily (
  device_id         uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  rack_id           uuid REFERENCES racks(id) ON DELETE RESTRICT,
  day               date NOT NULL,
  energy_wh         double precision CHECK (energy_wh >= 0),
  covered_seconds   double precision NOT NULL CHECK (covered_seconds >= 0),
  expected_seconds  double precision NOT NULL CHECK (expected_seconds >= 0),
  peak_w            double precision,
  peak_at           timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT energy_daily_key UNIQUE NULLS NOT DISTINCT (device_id, day, rack_id),
  CONSTRAINT energy_daily_missing CHECK ((covered_seconds = 0) = (energy_wh IS NULL)),
  CONSTRAINT energy_daily_peak CHECK ((peak_w IS NULL) = (peak_at IS NULL))
);
CREATE INDEX energy_daily_site ON energy_daily (site_id, day);
CREATE INDEX energy_daily_rack ON energy_daily (rack_id, day);
CREATE INDEX energy_daily_day ON energy_daily (day);

-- Highest simultaneous load of a rack, or of a whole site (rack NULL).
CREATE TABLE power_peaks_daily (
  site_id     uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  rack_id     uuid REFERENCES racks(id) ON DELETE RESTRICT,
  day         date NOT NULL,
  peak_w      double precision NOT NULL,
  peak_at     timestamptz NOT NULL,
  CONSTRAINT power_peaks_daily_key UNIQUE NULLS NOT DISTINCT (site_id, rack_id, day)
);

REVOKE ALL ON server_rack_periods, device_service_periods, site_days, energy_daily, power_peaks_daily FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT ON server_rack_periods, energy_daily, power_peaks_daily TO dcim_api;
GRANT SELECT ON server_rack_periods, device_service_periods TO dcim_worker;
GRANT SELECT, INSERT ON site_days TO dcim_worker;
GRANT SELECT, INSERT, UPDATE ON energy_daily, power_peaks_daily TO dcim_worker;

-- +goose Down
DROP TABLE power_peaks_daily;
DROP TABLE energy_daily;
DROP TABLE site_days;
DROP INDEX bmc_endpoints_device_all;
DROP TRIGGER devices_track_service ON devices;
DROP FUNCTION track_device_service();
DROP TABLE device_service_periods;
DROP FUNCTION known_timezone(text);
DROP VIEW server_rack_periods;
