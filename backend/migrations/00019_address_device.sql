-- ADR-0014: an IP address may name its device directly, without an interface.
-- device_id is filled from the interface when only the interface is given;
-- the device must be the interface's device and belong to the address's site.

-- +goose Up
ALTER TABLE ip_addresses ADD COLUMN device_id uuid REFERENCES devices(id) ON DELETE RESTRICT;
CREATE INDEX ip_addresses_device ON ip_addresses (device_id) WHERE device_id IS NOT NULL;

UPDATE ip_addresses a SET device_id = i.device_id FROM interfaces i WHERE i.id = a.interface_id;

-- +goose StatementBegin
CREATE FUNCTION ip_address_device_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE idev uuid; dsite uuid;
BEGIN
  IF NEW.interface_id IS NOT NULL THEN
    SELECT device_id INTO idev FROM interfaces WHERE id = NEW.interface_id;
    IF NEW.device_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.interface_id IS DISTINCT FROM OLD.interface_id AND NEW.device_id IS NOT DISTINCT FROM OLD.device_id) THEN
      NEW.device_id := idev;
    ELSIF NEW.device_id IS DISTINCT FROM idev THEN
      RAISE EXCEPTION 'the interface belongs to another device' USING ERRCODE = '23514', CONSTRAINT = 'ip_addresses_device_matches_interface';
    END IF;
  END IF;
  IF NEW.device_id IS NOT NULL THEN
    SELECT site_id INTO dsite FROM devices WHERE id = NEW.device_id;
    IF NEW.site_id IS DISTINCT FROM dsite THEN
      RAISE EXCEPTION 'the device belongs to another site than the address' USING ERRCODE = '23514', CONSTRAINT = 'ip_addresses_device_site';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd

-- Runs before ip_addresses_rules (triggers fire in name order).
CREATE TRIGGER ip_addresses_device BEFORE INSERT OR UPDATE OF device_id, interface_id, site_id ON ip_addresses
  FOR EACH ROW EXECUTE FUNCTION ip_address_device_rules();

-- +goose Down
DROP TRIGGER ip_addresses_device ON ip_addresses;
DROP FUNCTION ip_address_device_rules();
ALTER TABLE ip_addresses DROP COLUMN device_id;
