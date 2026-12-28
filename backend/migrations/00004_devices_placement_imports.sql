-- M2 / W08, W09: devices, rack placement with database-enforced occupancy,
-- reservations, placement history and inventory import staging.
-- Deviation from the plan's logical schema: see ADR-0005.

-- +goose Up

CREATE TABLE devices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  asset_tag        text CHECK (asset_tag IS NULL OR length(asset_tag) BETWEEN 1 AND 64),
  serial_number    text CHECK (serial_number IS NULL OR length(serial_number) BETWEEN 1 AND 128),
  -- A serial is only unique per manufacturer once someone verified it. It is
  -- never invented (plan section 5).
  serial_verified  boolean NOT NULL DEFAULT false,
  type_id          uuid NOT NULL,
  manufacturer_id  uuid NOT NULL,
  site_id          uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  lifecycle        text NOT NULL DEFAULT 'planned' CHECK (lifecycle IN ('planned', 'active', 'maintenance', 'decommissioned')),
  owner_label      text CHECK (owner_label IS NULL OR length(owner_label) <= 200),
  -- Where a 0U or non-rack device is mounted. Not an occupancy.
  mounting_note    text CHECK (mounting_note IS NULL OR length(mounting_note) <= 500),
  notes            text CHECK (notes IS NULL OR length(notes) <= 2000),
  archived_at      timestamptz,
  row_version      integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_id_site_unique UNIQUE (id, site_id),
  CONSTRAINT devices_type_manufacturer_fk FOREIGN KEY (type_id, manufacturer_id)
    REFERENCES device_types (id, manufacturer_id) ON DELETE RESTRICT,
  CONSTRAINT devices_serial_verified_needs_serial CHECK (NOT serial_verified OR serial_number IS NOT NULL),
  CONSTRAINT devices_archived_is_decommissioned CHECK (archived_at IS NULL OR lifecycle = 'decommissioned')
);
CREATE UNIQUE INDEX devices_asset_tag_unique ON devices (lower(asset_tag)) WHERE asset_tag IS NOT NULL;
CREATE UNIQUE INDEX devices_serial_verified_unique ON devices (manufacturer_id, lower(serial_number)) WHERE serial_verified;
CREATE UNIQUE INDEX devices_name_site_unique ON devices (site_id, lower(name)) WHERE archived_at IS NULL;
CREATE INDEX devices_site_name ON devices (site_id, lower(name), id);
CREATE INDEX devices_type ON devices (type_id);

-- One placement per device. Releasing deletes the row; the history table
-- keeps what happened.
CREATE TABLE rack_placements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id   uuid NOT NULL,
  rack_id     uuid NOT NULL,
  site_id     uuid NOT NULL,
  -- Lowest occupied U. start_u=10, height_u=2 occupies U10 and U11, [10,12).
  start_u     integer NOT NULL CHECK (start_u >= 1),
  height_u    integer NOT NULL CHECK (height_u >= 1),
  face        text NOT NULL CHECK (face IN ('front', 'rear', 'full')),
  placed_by   uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rack_placements_one_per_device UNIQUE (device_id),
  CONSTRAINT rack_placements_device_site_fk FOREIGN KEY (device_id, site_id) REFERENCES devices (id, site_id) ON DELETE RESTRICT,
  CONSTRAINT rack_placements_rack_site_fk FOREIGN KEY (rack_id, site_id) REFERENCES racks (id, site_id) ON DELETE RESTRICT
);
CREATE INDEX rack_placements_rack ON rack_placements (rack_id);

CREATE TABLE rack_reservations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rack_id      uuid NOT NULL,
  site_id      uuid NOT NULL,
  start_u      integer NOT NULL CHECK (start_u >= 1),
  height_u     integer NOT NULL CHECK (height_u >= 1),
  face         text NOT NULL CHECK (face IN ('front', 'rear', 'full')),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  expires_at   timestamptz,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'expired')),
  created_by   uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  released_at  timestamptz,
  released_by  uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT rack_reservations_rack_site_fk FOREIGN KEY (rack_id, site_id) REFERENCES racks (id, site_id) ON DELETE RESTRICT,
  CONSTRAINT rack_reservations_released_has_time CHECK ((status = 'active') = (released_at IS NULL))
);
CREATE INDEX rack_reservations_rack ON rack_reservations (rack_id) WHERE status = 'active';

-- One row per occupied lane: a 'full' placement or reservation has two rows.
-- Only active occupancy lives here; history is in placement_history.
CREATE TABLE rack_occupancies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rack_id         uuid NOT NULL REFERENCES racks(id) ON DELETE RESTRICT,
  face            text NOT NULL CHECK (face IN ('front', 'rear')),
  occupied_u      int4range NOT NULL,
  placement_id    uuid REFERENCES rack_placements(id) ON DELETE CASCADE,
  reservation_id  uuid REFERENCES rack_reservations(id) ON DELETE CASCADE,
  CONSTRAINT rack_occupancies_range_canonical CHECK (
    NOT isempty(occupied_u) AND lower_inc(occupied_u) AND NOT upper_inc(occupied_u) AND lower(occupied_u) >= 1),
  CONSTRAINT rack_occupancies_one_owner CHECK ((placement_id IS NULL) <> (reservation_id IS NULL)),
  -- Two overlapping U ranges on the same lane can never both commit.
  CONSTRAINT rack_no_overlap EXCLUDE USING gist (rack_id WITH =, face WITH =, occupied_u WITH &&)
);
CREATE INDEX rack_occupancies_placement ON rack_occupancies (placement_id) WHERE placement_id IS NOT NULL;
CREATE INDEX rack_occupancies_reservation ON rack_occupancies (reservation_id) WHERE reservation_id IS NOT NULL;

CREATE TABLE placement_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id      uuid NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  kind           text NOT NULL CHECK (kind IN ('place', 'move', 'release')),
  from_rack_id   uuid REFERENCES racks(id) ON DELETE RESTRICT,
  from_start_u   integer,
  from_height_u  integer,
  from_face      text,
  to_rack_id     uuid REFERENCES racks(id) ON DELETE RESTRICT,
  to_start_u     integer,
  to_height_u    integer,
  to_face        text,
  reason         text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  actor_user_id  uuid REFERENCES users(id) ON DELETE RESTRICT,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT placement_history_shape CHECK (
    (kind = 'place'   AND from_rack_id IS NULL AND to_rack_id IS NOT NULL) OR
    (kind = 'move'    AND from_rack_id IS NOT NULL AND to_rack_id IS NOT NULL) OR
    (kind = 'release' AND from_rack_id IS NOT NULL AND to_rack_id IS NULL))
);
CREATE INDEX placement_history_device ON placement_history (device_id, occurred_at DESC, id DESC);
CREATE INDEX placement_history_rack_from ON placement_history (from_rack_id, occurred_at DESC) WHERE from_rack_id IS NOT NULL;
CREATE INDEX placement_history_rack_to ON placement_history (to_rack_id, occurred_at DESC) WHERE to_rack_id IS NOT NULL;

-- Staged inventory imports (W08). The preview is stored as sanitized rows;
-- the file itself is not kept.
CREATE TABLE inventory_imports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by   uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status       text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed', 'committed', 'expired')),
  rows         jsonb NOT NULL,
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb,
  result       jsonb,
  idempotency_key  text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 128),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  committed_at timestamptz
);

-- +goose StatementBegin
-- Defence in depth for the rack bounds. The service validates first, so these
-- only fire when something bypasses it.
CREATE FUNCTION rack_occupancy_within_height() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h integer;
BEGIN
  SELECT height_u INTO h FROM racks WHERE id = NEW.rack_id;
  IF upper(NEW.occupied_u) - 1 > h THEN
    RAISE EXCEPTION 'occupancy exceeds rack height' USING ERRCODE = '23514', CONSTRAINT = 'rack_occupancy_within_height';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION rack_height_covers_occupancy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.height_u < OLD.height_u AND EXISTS (
       SELECT 1 FROM rack_occupancies WHERE rack_id = NEW.id AND upper(occupied_u) - 1 > NEW.height_u) THEN
    RAISE EXCEPTION 'rack height below existing occupancy' USING ERRCODE = '23514', CONSTRAINT = 'rack_height_covers_occupancy';
  END IF;
  IF NEW.status = 'archived' AND OLD.status <> 'archived' AND EXISTS (
       SELECT 1 FROM rack_occupancies WHERE rack_id = NEW.id) THEN
    RAISE EXCEPTION 'rack still has occupancy' USING ERRCODE = '23514', CONSTRAINT = 'rack_archive_requires_empty';
  END IF;
  RETURN NEW;
END $$;

-- Occupancy must lie on the lanes the placement or reservation declares.
CREATE FUNCTION rack_occupancy_matches_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o_face text; o_start integer; o_height integer; o_rack uuid;
BEGIN
  IF NEW.placement_id IS NOT NULL THEN
    SELECT face, start_u, height_u, rack_id INTO o_face, o_start, o_height, o_rack FROM rack_placements WHERE id = NEW.placement_id;
  ELSE
    SELECT face, start_u, height_u, rack_id INTO o_face, o_start, o_height, o_rack FROM rack_reservations WHERE id = NEW.reservation_id;
  END IF;
  IF o_rack IS DISTINCT FROM NEW.rack_id
     OR lower(NEW.occupied_u) <> o_start OR upper(NEW.occupied_u) <> o_start + o_height
     OR NOT (o_face = 'full' OR o_face = NEW.face) THEN
    RAISE EXCEPTION 'occupancy does not match its placement or reservation' USING ERRCODE = '23514', CONSTRAINT = 'rack_occupancy_matches_owner';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd

CREATE TRIGGER rack_occupancies_height BEFORE INSERT OR UPDATE ON rack_occupancies
  FOR EACH ROW EXECUTE FUNCTION rack_occupancy_within_height();
CREATE TRIGGER rack_occupancies_owner BEFORE INSERT OR UPDATE ON rack_occupancies
  FOR EACH ROW EXECUTE FUNCTION rack_occupancy_matches_owner();
CREATE TRIGGER racks_height_covers BEFORE UPDATE OF height_u, status ON racks
  FOR EACH ROW EXECUTE FUNCTION rack_height_covers_occupancy();
CREATE TRIGGER devices_touch BEFORE UPDATE ON devices FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

REVOKE ALL ON devices, rack_placements, rack_reservations, rack_occupancies, placement_history, inventory_imports
  FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE ON devices, rack_reservations, inventory_imports TO dcim_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON rack_placements TO dcim_api;
GRANT SELECT, INSERT, DELETE ON rack_occupancies TO dcim_api;
-- History is append-only for every runtime role.
GRANT SELECT, INSERT ON placement_history TO dcim_api;
GRANT SELECT ON devices, rack_placements, rack_reservations, rack_occupancies, placement_history
  TO dcim_worker, dcim_collector;

-- +goose Down
DROP TRIGGER racks_height_covers ON racks;
DROP TABLE inventory_imports, placement_history, rack_occupancies, rack_reservations, rack_placements, devices;
DROP FUNCTION rack_occupancy_within_height(), rack_height_covers_occupancy(), rack_occupancy_matches_owner();
