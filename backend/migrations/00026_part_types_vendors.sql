-- ADR-0027: part types and vendors as records; parts point to them.

-- +goose Up
CREATE TABLE part_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL CHECK (kind IN ('disk', 'memory', 'psu', 'cpu', 'nic', 'raid', 'gpu', 'transceiver', 'other')),
  manufacturer_id  uuid NOT NULL REFERENCES manufacturers(id) ON DELETE RESTRICT,
  model            text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  part_number      text CHECK (part_number IS NULL OR length(part_number) BETWEEN 1 AND 128),
  -- As printed on the label.
  capacity_gb      integer CHECK (capacity_gb IS NULL OR capacity_gb BETWEEN 1 AND 1000000),
  media            text CHECK (media IS NULL OR media IN ('ssd', 'hdd', 'nvme')),
  speed_mts        integer CHECK (speed_mts IS NULL OR speed_mts BETWEEN 1 AND 100000),
  power_w          integer CHECK (power_w IS NULL OR power_w BETWEEN 1 AND 100000),
  notes            text CHECK (notes IS NULL OR length(notes) <= 1000),
  row_version      integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT part_types_capacity_kind CHECK (capacity_gb IS NULL OR kind IN ('disk', 'memory', 'gpu')),
  CONSTRAINT part_types_media_kind CHECK (media IS NULL OR kind = 'disk'),
  CONSTRAINT part_types_speed_kind CHECK (speed_mts IS NULL OR kind = 'memory'),
  CONSTRAINT part_types_power_kind CHECK (power_w IS NULL OR kind = 'psu'),
  CONSTRAINT part_types_identity UNIQUE (id, kind, manufacturer_id)
);
-- One model is sold in several capacities, often without a part number at hand.
CREATE UNIQUE INDEX part_types_model_unique ON part_types (kind, manufacturer_id, lower(model), lower(coalesce(part_number, '')), coalesce(capacity_gb, 0));

CREATE TABLE vendors (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  contact_name  text CHECK (contact_name IS NULL OR length(contact_name) BETWEEN 1 AND 200),
  phone         text CHECK (phone IS NULL OR length(phone) BETWEEN 1 AND 50),
  email         text CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  notes         text CHECK (notes IS NULL OR length(notes) <= 1000),
  row_version   integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vendors_name_unique ON vendors (lower(name));

-- The catalog of what is already recorded.
UPDATE parts SET manufacturer = coalesce(manufacturer, 'Unknown'), model = coalesce(model, 'Unknown')
WHERE manufacturer IS NULL OR model IS NULL;
INSERT INTO manufacturers (name) SELECT min(manufacturer) FROM parts GROUP BY lower(manufacturer) ON CONFLICT (lower(name)) DO NOTHING;
INSERT INTO part_types (kind, manufacturer_id, model, part_number, capacity_gb, media, speed_mts, power_w)
SELECT p.kind, m.id, min(p.model), min(p.part_number), p.capacity_gb, min(p.media), min(p.speed_mts), min(p.power_w)
FROM parts p JOIN manufacturers m ON lower(m.name) = lower(p.manufacturer)
GROUP BY p.kind, m.id, lower(p.model), lower(coalesce(p.part_number, '')), p.capacity_gb;
INSERT INTO vendors (name) SELECT min(vendor) FROM parts WHERE vendor IS NOT NULL GROUP BY lower(vendor);

ALTER TABLE parts ADD COLUMN type_id uuid, ADD COLUMN manufacturer_id uuid, ADD COLUMN vendor_id uuid REFERENCES vendors(id) ON DELETE RESTRICT;
UPDATE parts p SET type_id = t.id, manufacturer_id = t.manufacturer_id
FROM part_types t JOIN manufacturers m ON m.id = t.manufacturer_id
WHERE t.kind = p.kind AND lower(m.name) = lower(p.manufacturer) AND lower(t.model) = lower(p.model)
  AND lower(coalesce(t.part_number, '')) = lower(coalesce(p.part_number, '')) AND t.capacity_gb IS NOT DISTINCT FROM p.capacity_gb;
UPDATE parts p SET vendor_id = v.id FROM vendors v WHERE lower(v.name) = lower(p.vendor);

DROP INDEX parts_serial_unique;
ALTER TABLE parts ALTER COLUMN type_id SET NOT NULL, ALTER COLUMN manufacturer_id SET NOT NULL,
  DROP COLUMN manufacturer, DROP COLUMN model, DROP COLUMN part_number, DROP COLUMN capacity_gb, DROP COLUMN media,
  DROP COLUMN speed_mts, DROP COLUMN power_w, DROP COLUMN vendor,
  ADD CONSTRAINT parts_type_fk FOREIGN KEY (type_id, kind, manufacturer_id) REFERENCES part_types (id, kind, manufacturer_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX parts_serial_unique ON parts (kind, manufacturer_id, lower(serial_number)) WHERE serial_number IS NOT NULL;
CREATE INDEX parts_type ON parts (type_id);
CREATE INDEX parts_vendor ON parts (vendor_id) WHERE vendor_id IS NOT NULL;

CREATE TRIGGER part_types_touch BEFORE UPDATE ON part_types FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER vendors_touch BEFORE UPDATE ON vendors FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
REVOKE ALL ON part_types, vendors FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE, DELETE ON part_types, vendors TO dcim_api;
GRANT SELECT ON part_types, vendors TO dcim_worker, dcim_collector;

-- +goose Down
ALTER TABLE parts ADD COLUMN part_number text, ADD COLUMN manufacturer text, ADD COLUMN model text, ADD COLUMN capacity_gb integer,
  ADD COLUMN media text, ADD COLUMN speed_mts integer, ADD COLUMN power_w integer, ADD COLUMN vendor text;
UPDATE parts p SET part_number = t.part_number, manufacturer = m.name, model = t.model, capacity_gb = t.capacity_gb, media = t.media,
  speed_mts = t.speed_mts, power_w = t.power_w
FROM part_types t JOIN manufacturers m ON m.id = t.manufacturer_id WHERE t.id = p.type_id;
UPDATE parts p SET vendor = v.name FROM vendors v WHERE v.id = p.vendor_id;
DROP INDEX parts_serial_unique;
ALTER TABLE parts DROP COLUMN type_id, DROP COLUMN manufacturer_id, DROP COLUMN vendor_id;
CREATE UNIQUE INDEX parts_serial_unique ON parts (kind, lower(coalesce(manufacturer, '')), lower(serial_number)) WHERE serial_number IS NOT NULL;
DROP TABLE vendors, part_types;
