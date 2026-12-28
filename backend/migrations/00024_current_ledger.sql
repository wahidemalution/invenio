-- Permanent daily ampere per rack and per server (ADR-0022).

-- +goose Up

-- device_id NULL: the whole rack, servers added up in the same 5 minutes.
-- a and b NULL: the supplies could not be told apart. Never 0 for missing data.
CREATE TABLE current_daily (
  site_id     uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  rack_id     uuid REFERENCES racks(id) ON DELETE RESTRICT,
  device_id   uuid REFERENCES devices(id) ON DELETE RESTRICT,
  day         date NOT NULL,
  avg_a       double precision,
  avg_b       double precision,
  avg_total   double precision NOT NULL CHECK (avg_total >= 0),
  high_a      double precision,
  high_b      double precision,
  high_total  double precision NOT NULL CHECK (high_total >= 0),
  high_at     timestamptz NOT NULL,
  servers     integer NOT NULL CHECK (servers > 0),
  buckets     integer NOT NULL CHECK (buckets > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT current_daily_key UNIQUE NULLS NOT DISTINCT (rack_id, device_id, day, site_id),
  CONSTRAINT current_daily_subject CHECK (rack_id IS NOT NULL OR device_id IS NOT NULL)
);
CREATE INDEX current_daily_site ON current_daily (site_id, day);

REVOKE ALL ON current_daily FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT ON current_daily TO dcim_api;
GRANT SELECT, INSERT, UPDATE ON current_daily TO dcim_worker;

-- +goose Down
DROP TABLE current_daily;
