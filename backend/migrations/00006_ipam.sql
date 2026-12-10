-- M3 / W12: VRFs, prefixes, addresses, VLANs (ADR-0006).
-- Containment, uniqueness, host-only addresses, unusable addresses, site match
-- and one untagged VLAN per interface are enforced here, not only in handlers.

-- +goose Up

CREATE TABLE vrfs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  description  text CHECK (description IS NULL OR length(description) <= 200),
  is_default   boolean NOT NULL DEFAULT false,
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vrfs_name_unique ON vrfs (lower(name));
CREATE UNIQUE INDEX vrfs_one_default ON vrfs ((true)) WHERE is_default;
-- The explicit default VRF: no NULL VRF anywhere, so uniqueness has no NULL loophole.
INSERT INTO vrfs (name, description, is_default) VALUES ('Global', 'Default VRF', true);

CREATE TABLE prefixes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vrf_id       uuid NOT NULL REFERENCES vrfs(id) ON DELETE RESTRICT,
  network      cidr NOT NULL,
  site_id      uuid REFERENCES sites(id) ON DELETE RESTRICT,
  parent_id    uuid,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reserved', 'deprecated')),
  role         text CHECK (role IS NULL OR length(role) BETWEEN 1 AND 64),
  description  text CHECK (description IS NULL OR length(description) <= 200),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prefixes_vrf_network_unique UNIQUE (vrf_id, network),
  CONSTRAINT prefixes_id_vrf_unique UNIQUE (id, vrf_id),
  CONSTRAINT prefixes_parent_fk FOREIGN KEY (parent_id, vrf_id) REFERENCES prefixes (id, vrf_id) ON DELETE RESTRICT
);
CREATE INDEX prefixes_network_gist ON prefixes USING gist (network inet_ops);
CREATE INDEX prefixes_parent ON prefixes (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX prefixes_site ON prefixes (site_id) WHERE site_id IS NOT NULL;

CREATE TABLE ip_addresses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vrf_id       uuid NOT NULL,
  prefix_id    uuid NOT NULL,
  address      inet NOT NULL CHECK (masklen(address) = CASE family(address) WHEN 4 THEN 32 ELSE 128 END),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reserved', 'deprecated')),
  interface_id uuid,
  site_id      uuid REFERENCES sites(id) ON DELETE RESTRICT,
  description  text CHECK (description IS NULL OR length(description) <= 200),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ip_addresses_vrf_address_unique UNIQUE (vrf_id, address),
  CONSTRAINT ip_addresses_prefix_fk FOREIGN KEY (prefix_id, vrf_id) REFERENCES prefixes (id, vrf_id) ON DELETE RESTRICT,
  CONSTRAINT ip_addresses_interface_fk FOREIGN KEY (interface_id, site_id) REFERENCES interfaces (id, site_id) ON DELETE RESTRICT,
  CONSTRAINT ip_addresses_interface_needs_site CHECK (interface_id IS NULL OR site_id IS NOT NULL)
);
CREATE INDEX ip_addresses_prefix ON ip_addresses (prefix_id);
CREATE INDEX ip_addresses_interface ON ip_addresses (interface_id) WHERE interface_id IS NOT NULL;
CREATE INDEX ip_addresses_site ON ip_addresses (site_id) WHERE site_id IS NOT NULL;

CREATE TABLE vlans (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid REFERENCES sites(id) ON DELETE RESTRICT,
  vid          integer NOT NULL CHECK (vid BETWEEN 1 AND 4094),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  description  text CHECK (description IS NULL OR length(description) <= 200),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vlans_site_vid_unique ON vlans (site_id, vid) WHERE site_id IS NOT NULL;
CREATE UNIQUE INDEX vlans_global_vid_unique ON vlans (vid) WHERE site_id IS NULL;

CREATE TABLE interface_vlans (
  interface_id uuid NOT NULL REFERENCES interfaces(id) ON DELETE CASCADE,
  vlan_id      uuid NOT NULL REFERENCES vlans(id) ON DELETE RESTRICT,
  mode         text NOT NULL CHECK (mode IN ('tagged', 'untagged')),
  PRIMARY KEY (interface_id, vlan_id)
);
CREATE UNIQUE INDEX interface_vlans_one_untagged ON interface_vlans (interface_id) WHERE mode = 'untagged';
CREATE INDEX interface_vlans_vlan ON interface_vlans (vlan_id);

-- +goose StatementBegin
CREATE FUNCTION vrf_default_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_default THEN
      RAISE EXCEPTION 'the default VRF cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'vrf_default_protected';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.is_default IS DISTINCT FROM OLD.is_default THEN
    RAISE EXCEPTION 'the default flag of a VRF cannot change' USING ERRCODE = '23514', CONSTRAINT = 'vrf_default_protected';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION prefix_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pnet cidr; psite uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.network <> OLD.network OR NEW.vrf_id <> OLD.vrf_id OR NEW.site_id IS DISTINCT FROM OLD.site_id) THEN
    RAISE EXCEPTION 'network, VRF and site of a prefix cannot change' USING ERRCODE = '23514', CONSTRAINT = 'prefix_identity_immutable';
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
    SELECT network, site_id INTO pnet, psite FROM prefixes WHERE id = NEW.parent_id;
    IF pnet IS NULL OR NOT (pnet >> NEW.network) THEN
      RAISE EXCEPTION 'the parent must strictly contain the prefix' USING ERRCODE = '23514', CONSTRAINT = 'prefix_parent_contains';
    END IF;
    IF psite IS NOT NULL AND NEW.site_id IS DISTINCT FROM psite THEN
      RAISE EXCEPTION 'a prefix under a site prefix must belong to the same site' USING ERRCODE = '23514', CONSTRAINT = 'prefix_site_mismatch';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION ip_address_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pnet cidr; psite uuid; plen integer;
BEGIN
  SELECT network, site_id INTO pnet, psite FROM prefixes WHERE id = NEW.prefix_id;
  IF pnet IS NULL OR NOT (pnet >>= NEW.address) THEN
    RAISE EXCEPTION 'the address is outside its prefix' USING ERRCODE = '23514', CONSTRAINT = 'address_outside_prefix';
  END IF;
  plen := masklen(pnet);
  IF family(pnet) = 4 AND plen <= 30 AND (host(NEW.address) = host(pnet) OR host(NEW.address) = host(broadcast(pnet))) THEN
    RAISE EXCEPTION 'network and broadcast addresses cannot be assigned' USING ERRCODE = '23514', CONSTRAINT = 'address_unusable';
  END IF;
  IF family(pnet) = 6 AND plen <= 126 AND host(NEW.address) = host(pnet) THEN
    RAISE EXCEPTION 'the subnet-router anycast address cannot be assigned' USING ERRCODE = '23514', CONSTRAINT = 'address_unusable';
  END IF;
  IF psite IS NOT NULL AND NEW.site_id IS DISTINCT FROM psite THEN
    RAISE EXCEPTION 'the address and its prefix belong to different sites' USING ERRCODE = '23514', CONSTRAINT = 'address_site_mismatch';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION interface_vlan_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE vsite uuid; isite uuid;
BEGIN
  SELECT site_id INTO vsite FROM vlans WHERE id = NEW.vlan_id;
  SELECT site_id INTO isite FROM interfaces WHERE id = NEW.interface_id;
  IF vsite IS NOT NULL AND vsite IS DISTINCT FROM isite THEN
    RAISE EXCEPTION 'the VLAN belongs to another site than the interface' USING ERRCODE = '23514', CONSTRAINT = 'vlan_site_mismatch';
  END IF;
  RETURN NEW;
END $$;
-- +goose StatementEnd

CREATE TRIGGER vrfs_default_guard BEFORE UPDATE OR DELETE ON vrfs FOR EACH ROW EXECUTE FUNCTION vrf_default_guard();
CREATE TRIGGER prefixes_rules BEFORE INSERT OR UPDATE ON prefixes FOR EACH ROW EXECUTE FUNCTION prefix_rules();
CREATE TRIGGER ip_addresses_rules BEFORE INSERT OR UPDATE OF address, prefix_id, site_id ON ip_addresses FOR EACH ROW EXECUTE FUNCTION ip_address_rules();
CREATE TRIGGER interface_vlans_rules BEFORE INSERT OR UPDATE ON interface_vlans FOR EACH ROW EXECUTE FUNCTION interface_vlan_rules();

CREATE TRIGGER vrfs_touch BEFORE UPDATE ON vrfs FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER prefixes_touch BEFORE UPDATE ON prefixes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER ip_addresses_touch BEFORE UPDATE ON ip_addresses FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER vlans_touch BEFORE UPDATE ON vlans FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

REVOKE ALL ON vrfs, prefixes, ip_addresses, vlans, interface_vlans FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE, DELETE ON vrfs, prefixes, ip_addresses, vlans, interface_vlans TO dcim_api;
GRANT SELECT ON vrfs, prefixes, ip_addresses, vlans, interface_vlans TO dcim_worker, dcim_collector;

-- +goose Down
DROP TABLE interface_vlans, vlans, ip_addresses, prefixes, vrfs;
DROP FUNCTION interface_vlan_rules(), ip_address_rules(), prefix_rules(), vrf_default_guard();
