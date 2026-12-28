-- M2 / W11: device interfaces and cables.
-- Cable completeness (exactly two distinct endpoints) and the one-cable-per-
-- interface rule live in the database. A cable and both of its interfaces
-- must belong to the same site (composite foreign keys, ADR-0005 item 5).

-- +goose Up

CREATE TABLE interfaces (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id    uuid NOT NULL,
  site_id      uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  kind         text NOT NULL CHECK (kind IN ('rj45', 'sfp', 'sfp_plus', 'sfp28', 'qsfp_plus', 'qsfp28', 'bmc', 'console', 'other')),
  -- Intended state set by an operator. Observed operational state is a
  -- separate fact that M5 will record; it is never inferred here.
  enabled      boolean NOT NULL DEFAULT true,
  mac_address  text CHECK (mac_address IS NULL OR mac_address ~ '^([0-9a-f]{2}:){5}[0-9a-f]{2}$'),
  speed_mbps   integer CHECK (speed_mbps IS NULL OR speed_mbps > 0),
  description  text CHECK (description IS NULL OR length(description) <= 200),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interfaces_id_site_unique UNIQUE (id, site_id),
  CONSTRAINT interfaces_device_site_fk FOREIGN KEY (device_id, site_id) REFERENCES devices (id, site_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX interfaces_name_unique ON interfaces (device_id, lower(name));

CREATE TABLE cables (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  label        text CHECK (label IS NULL OR length(label) BETWEEN 1 AND 100),
  status       text NOT NULL DEFAULT 'connected' CHECK (status IN ('planned', 'connected')),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cables_id_site_unique UNIQUE (id, site_id)
);
CREATE UNIQUE INDEX cables_label_unique ON cables (site_id, lower(label)) WHERE label IS NOT NULL;

CREATE TABLE cable_endpoints (
  cable_id      uuid NOT NULL,
  side          text NOT NULL CHECK (side IN ('a', 'b')),
  interface_id  uuid NOT NULL,
  site_id       uuid NOT NULL,
  PRIMARY KEY (cable_id, side),
  -- An interface has at most one cable, which also keeps the two ends of a
  -- cable on different interfaces.
  CONSTRAINT cable_endpoints_interface_unique UNIQUE (interface_id),
  CONSTRAINT cable_endpoints_cable_fk FOREIGN KEY (cable_id, site_id) REFERENCES cables (id, site_id) ON DELETE CASCADE,
  CONSTRAINT cable_endpoints_interface_fk FOREIGN KEY (interface_id, site_id) REFERENCES interfaces (id, site_id) ON DELETE RESTRICT
);

-- +goose StatementBegin
-- Checked at commit so a cable and its two endpoints can be inserted in any
-- order inside one transaction.
CREATE FUNCTION cable_must_be_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid uuid; n integer;
BEGIN
  IF TG_TABLE_NAME = 'cables' THEN
    cid := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    cid := OLD.cable_id;
  ELSE
    cid := NEW.cable_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cables WHERE id = cid) THEN
    RETURN NULL; -- the cable itself was deleted
  END IF;
  SELECT count(*) INTO n FROM cable_endpoints WHERE cable_id = cid;
  IF n <> 2 THEN
    RAISE EXCEPTION 'a cable needs exactly two endpoints' USING ERRCODE = '23514', CONSTRAINT = 'cable_two_endpoints';
  END IF;
  RETURN NULL;
END $$;
-- +goose StatementEnd

CREATE CONSTRAINT TRIGGER cables_complete AFTER INSERT ON cables
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cable_must_be_complete();
CREATE CONSTRAINT TRIGGER cable_endpoints_complete AFTER INSERT OR UPDATE OR DELETE ON cable_endpoints
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cable_must_be_complete();

CREATE TRIGGER interfaces_touch BEFORE UPDATE ON interfaces FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER cables_touch BEFORE UPDATE ON cables FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

REVOKE ALL ON interfaces, cables, cable_endpoints FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE, DELETE ON interfaces, cables, cable_endpoints TO dcim_api;
GRANT SELECT ON interfaces, cables, cable_endpoints TO dcim_worker, dcim_collector;

-- +goose Down
DROP TABLE cable_endpoints, cables, interfaces;
DROP FUNCTION cable_must_be_complete();
