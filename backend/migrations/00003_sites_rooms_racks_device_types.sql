-- M2 / W07: rooms, racks, manufacturers, device types.
-- Site scope is derived from rooms and racks. Racks carry site_id only as a
-- constrained copy (composite foreign key), so it can never disagree with the
-- room's site.

-- +goose Up

-- Site policy for half-depth equipment (plan section 5.1). Default is the
-- conservative one: every device occupies both lanes.
ALTER TABLE sites ADD COLUMN allow_half_depth boolean NOT NULL DEFAULT false;

CREATE TABLE rooms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,31}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rooms_site_code_unique UNIQUE (site_id, code),
  CONSTRAINT rooms_id_site_unique UNIQUE (id, site_id)
);

CREATE TABLE racks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id          uuid NOT NULL,
  site_id          uuid NOT NULL,
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9._-]{0,31}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  height_u         integer NOT NULL CHECK (height_u BETWEEN 1 AND 100),
  rated_power_w    integer CHECK (rated_power_w IS NULL OR rated_power_w > 0),
  width_mm         integer CHECK (width_mm IS NULL OR width_mm BETWEEN 100 AND 2000),
  depth_mm         integer CHECK (depth_mm IS NULL OR depth_mm BETWEEN 100 AND 3000),
  numbering        text NOT NULL DEFAULT 'bottom_up' CHECK (numbering IN ('bottom_up', 'top_down')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  row_version      integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT racks_room_code_unique UNIQUE (room_id, code),
  CONSTRAINT racks_id_site_unique UNIQUE (id, site_id),
  CONSTRAINT racks_room_site_fk FOREIGN KEY (room_id, site_id) REFERENCES rooms (id, site_id) ON DELETE RESTRICT
);
CREATE INDEX racks_site ON racks (site_id);

CREATE TABLE manufacturers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX manufacturers_name_unique ON manufacturers (lower(name));

-- Device types are a shared catalogue, not site data.
CREATE TABLE device_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manufacturer_id  uuid NOT NULL REFERENCES manufacturers(id) ON DELETE RESTRICT,
  model            text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  category         text NOT NULL CHECK (category IN ('server', 'switch', 'pdu', 'storage', 'other')),
  -- 0 means a 0U or non-rack device: it never occupies rack units.
  height_u         integer NOT NULL CHECK (height_u BETWEEN 0 AND 100),
  depth            text NOT NULL DEFAULT 'full' CHECK (depth IN ('full', 'half')),
  notes            text CHECK (notes IS NULL OR length(notes) <= 1000),
  row_version      integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_types_id_manufacturer_unique UNIQUE (id, manufacturer_id)
);
CREATE UNIQUE INDEX device_types_model_unique ON device_types (manufacturer_id, lower(model));

-- Interface templates are copied onto a device when it is created (W11).
CREATE TABLE device_type_interface_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_type_id  uuid NOT NULL REFERENCES device_types(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  kind            text NOT NULL CHECK (kind IN ('rj45', 'sfp', 'sfp_plus', 'sfp28', 'qsfp_plus', 'qsfp28', 'bmc', 'console', 'other')),
  speed_mbps      integer CHECK (speed_mbps IS NULL OR speed_mbps > 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX interface_templates_name_unique ON device_type_interface_templates (device_type_id, lower(name));

-- +goose StatementBegin
-- Shared trigger keeping updated_at honest on every UPDATE.
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
-- +goose StatementEnd

CREATE TRIGGER sites_touch BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER rooms_touch BEFORE UPDATE ON rooms FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER racks_touch BEFORE UPDATE ON racks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER device_types_touch BEFORE UPDATE ON device_types FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Least privilege. The default privileges from M0 would grant full DML.
REVOKE ALL ON rooms, racks, manufacturers, device_types, device_type_interface_templates
  FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE ON rooms, racks, manufacturers, device_types TO dcim_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON device_type_interface_templates TO dcim_api;
GRANT SELECT ON rooms, racks, manufacturers, device_types, device_type_interface_templates
  TO dcim_worker, dcim_collector;

-- +goose Down
DROP TABLE device_type_interface_templates, device_types, manufacturers, racks, rooms;
DROP TRIGGER sites_touch ON sites;
DROP FUNCTION touch_updated_at();
ALTER TABLE sites DROP COLUMN allow_half_depth;
