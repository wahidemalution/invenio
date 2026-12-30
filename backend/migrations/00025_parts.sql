-- ADR-0026: parts with serial numbers, their place and their history.

-- +goose Up
CREATE TABLE parts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('disk', 'memory', 'psu', 'cpu', 'nic', 'raid', 'gpu', 'transceiver', 'other')),
  serial_number   text CHECK (serial_number IS NULL OR (length(serial_number) BETWEEN 1 AND 128 AND serial_number = btrim(serial_number))),
  part_number     text CHECK (part_number IS NULL OR length(part_number) BETWEEN 1 AND 128),
  manufacturer    text CHECK (manufacturer IS NULL OR length(manufacturer) BETWEEN 1 AND 100),
  model           text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  -- As printed on the label.
  capacity_gb     integer CHECK (capacity_gb IS NULL OR capacity_gb BETWEEN 1 AND 1000000),
  media           text CHECK (media IS NULL OR media IN ('ssd', 'hdd', 'nvme')),
  speed_mts       integer CHECK (speed_mts IS NULL OR speed_mts BETWEEN 1 AND 100000),
  power_w         integer CHECK (power_w IS NULL OR power_w BETWEEN 1 AND 100000),
  status          text NOT NULL CHECK (status IN ('installed', 'spare', 'repair', 'retired')),
  site_id         uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  device_id       uuid,
  slot            text CHECK (slot IS NULL OR (length(slot) BETWEEN 1 AND 100 AND slot = btrim(slot))),
  vendor          text CHECK (vendor IS NULL OR length(vendor) BETWEEN 1 AND 200),
  purchased_on    date,
  warranty_until  date,
  notes           text CHECK (notes IS NULL OR length(notes) <= 2000),
  row_version     integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parts_installed_has_device CHECK ((status = 'installed') = (device_id IS NOT NULL)),
  CONSTRAINT parts_slot_needs_device CHECK (slot IS NULL OR device_id IS NOT NULL),
  CONSTRAINT parts_capacity_kind CHECK (capacity_gb IS NULL OR kind IN ('disk', 'memory', 'gpu')),
  CONSTRAINT parts_media_kind CHECK (media IS NULL OR kind = 'disk'),
  CONSTRAINT parts_speed_kind CHECK (speed_mts IS NULL OR kind = 'memory'),
  CONSTRAINT parts_power_kind CHECK (power_w IS NULL OR kind = 'psu'),
  -- An installed part follows its device to another site.
  CONSTRAINT parts_device_site_fk FOREIGN KEY (device_id, site_id)
    REFERENCES devices (id, site_id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX parts_serial_unique ON parts (kind, lower(coalesce(manufacturer, '')), lower(serial_number)) WHERE serial_number IS NOT NULL;
CREATE UNIQUE INDEX parts_slot_unique ON parts (device_id, kind, lower(slot)) WHERE slot IS NOT NULL;
CREATE INDEX parts_device ON parts (device_id) WHERE device_id IS NOT NULL;
CREATE INDEX parts_site ON parts (site_id, kind);

CREATE TABLE part_history (
  id              bigserial PRIMARY KEY,
  part_id         uuid NOT NULL REFERENCES parts(id) ON DELETE RESTRICT,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_id        uuid REFERENCES users(id) ON DELETE RESTRICT,
  -- Empty on the first row: the part was recorded.
  from_status     text,
  from_site_id    uuid REFERENCES sites(id) ON DELETE RESTRICT,
  from_device_id  uuid REFERENCES devices(id) ON DELETE RESTRICT,
  from_slot       text,
  to_status       text NOT NULL,
  to_site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  to_device_id    uuid REFERENCES devices(id) ON DELETE RESTRICT,
  to_slot         text,
  reason          text CHECK (reason IS NULL OR length(reason) <= 500)
);
CREATE INDEX part_history_part ON part_history (part_id, id DESC);

CREATE TRIGGER parts_touch BEFORE UPDATE ON parts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

REVOKE ALL ON parts, part_history FROM dcim_api, dcim_worker, dcim_collector;
-- Parts are retired, not deleted, and history is append-only.
GRANT SELECT, INSERT, UPDATE ON parts TO dcim_api;
GRANT SELECT, INSERT ON part_history TO dcim_api;
GRANT USAGE ON SEQUENCE part_history_id_seq TO dcim_api;
GRANT SELECT ON parts, part_history TO dcim_worker, dcim_collector;

-- +goose Down
DROP TABLE part_history;
DROP TABLE parts;
