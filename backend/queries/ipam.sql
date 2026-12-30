-- M3: IPAM (ADR-0006).

-- ---- VRFs ------------------------------------------------------------------

-- name: CreateVrf :one
INSERT INTO vrfs (name, description) VALUES ($1, $2) RETURNING *;

-- name: GetDefaultVrf :one
SELECT * FROM vrfs WHERE is_default;

-- name: GetVrf :one
SELECT * FROM vrfs WHERE id = $1;

-- name: LockVrf :one
-- NO KEY UPDATE still excludes FOR SHARE holders but does not block foreign-key checks of other transactions.
SELECT * FROM vrfs WHERE id = $1 FOR NO KEY UPDATE;

-- name: LockVrfShared :one
SELECT * FROM vrfs WHERE id = $1 FOR SHARE;

-- name: ListVrfs :many
-- prefix_count only counts prefixes the caller may read.
SELECT v.id, v.name, v.description, v.is_default, v.row_version, v.created_at,
  (SELECT count(*) FROM prefixes p WHERE p.vrf_id = v.id
     AND (sqlc.arg(all_sites)::boolean OR COALESCE(p.site_id = ANY(sqlc.arg(site_ids)::uuid[]), false)))::int AS prefix_count
FROM vrfs v ORDER BY v.is_default DESC, lower(v.name) LIMIT 500;

-- name: UpdateVrf :one
UPDATE vrfs SET name = $2, description = $3, row_version = row_version + 1
WHERE id = $1 AND row_version = $4 RETURNING *;

-- name: DeleteVrf :exec
DELETE FROM vrfs WHERE id = $1;

-- name: CountVrfPrefixes :one
SELECT count(*)::int FROM prefixes WHERE vrf_id = $1;

-- ---- Prefixes --------------------------------------------------------------

-- name: CreatePrefix :one
INSERT INTO prefixes (vrf_id, network, site_id, parent_id, status, role, description)
VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *;

-- name: GetPrefix :one
SELECT * FROM prefixes WHERE id = $1;

-- name: LockPrefix :one
-- NO KEY UPDATE: a concurrent address insert checks its foreign key on this row (KEY SHARE) while
-- the allocator waits on that insert's unique entry; FOR UPDATE here would deadlock.
SELECT * FROM prefixes WHERE id = $1 FOR NO KEY UPDATE;

-- name: FindParentPrefix :one
-- The most specific prefix of the VRF that strictly contains the network.
SELECT * FROM prefixes
WHERE vrf_id = $1 AND network >> sqlc.arg(network)::cidr
ORDER BY masklen(network) DESC LIMIT 1;

-- name: CountForeignReparentChildren :one
-- Children that creating a prefix would move, and that the caller may not write.
SELECT count(*)::int FROM prefixes x
WHERE x.vrf_id = sqlc.arg(vrf_id)::uuid AND x.network << sqlc.arg(network)::cidr
  AND x.parent_id IS NOT DISTINCT FROM sqlc.narg(old_parent)::uuid
  AND NOT (sqlc.arg(all_sites)::boolean OR COALESCE(x.site_id = ANY(sqlc.arg(site_ids)::uuid[]), false));

-- name: CountForeignReparentAddresses :one
SELECT count(*)::int FROM ip_addresses x
WHERE x.vrf_id = sqlc.arg(vrf_id)::uuid AND x.prefix_id = sqlc.arg(old_prefix)::uuid AND x.address <<= sqlc.arg(network)::cidr
  AND NOT (sqlc.arg(all_sites)::boolean OR COALESCE(x.site_id = ANY(sqlc.arg(site_ids)::uuid[]), false));

-- name: ReparentChildPrefixes :execrows
-- Prefixes now inside the new prefix whose parent was the new prefix's parent.
UPDATE prefixes SET parent_id = sqlc.arg(new_parent)::uuid
WHERE vrf_id = sqlc.arg(vrf_id)::uuid AND network << sqlc.arg(network)::cidr
  AND parent_id IS NOT DISTINCT FROM sqlc.narg(old_parent)::uuid;

-- name: ReparentAddresses :execrows
-- Unassigned addresses take the site of their new prefix; assigned ones keep the device site (the trigger checks the match).
UPDATE ip_addresses SET prefix_id = sqlc.arg(new_prefix)::uuid,
  site_id = CASE WHEN device_id IS NULL THEN (SELECT site_id FROM prefixes WHERE id = sqlc.arg(new_prefix)::uuid) ELSE site_id END
WHERE vrf_id = sqlc.arg(vrf_id)::uuid AND prefix_id = sqlc.arg(old_prefix)::uuid AND address <<= sqlc.arg(network)::cidr;

-- name: FindPrefixForAddress :one
-- The most specific prefix of the VRF that contains the address.
SELECT * FROM prefixes
WHERE vrf_id = $1 AND network >>= sqlc.arg(address)::inet
ORDER BY masklen(network) DESC LIMIT 1;

-- name: UpdatePrefix :one
UPDATE prefixes SET status = $2, role = $3, description = $4, row_version = row_version + 1
WHERE id = $1 AND row_version = $5 RETURNING *;

-- name: DeletePrefix :exec
DELETE FROM prefixes WHERE id = $1;

-- name: CountPrefixChildren :one
SELECT count(*)::int FROM prefixes WHERE parent_id = $1;

-- name: CountPrefixAddresses :one
SELECT count(*)::int FROM ip_addresses WHERE prefix_id = $1;

-- name: PrefixView :one
SELECT p.id, p.vrf_id, v.name AS vrf_name, p.network, p.site_id, s.code AS site_code, p.parent_id, p.status, p.role,
  p.description, p.row_version, p.created_at,
  (SELECT count(*) FROM prefixes c WHERE c.parent_id = p.id)::int AS child_count,
  (SELECT count(*) FROM ip_addresses a WHERE a.prefix_id = p.id)::int AS address_count,
  pp.site_id AS parent_site_id
FROM prefixes p JOIN vrfs v ON v.id = p.vrf_id LEFT JOIN sites s ON s.id = p.site_id LEFT JOIN prefixes pp ON pp.id = p.parent_id
WHERE p.id = $1;

-- name: ListPrefixes :many
SELECT p.id, p.vrf_id, v.name AS vrf_name, p.network, p.site_id, s.code AS site_code, p.parent_id, p.status, p.role,
  p.description, p.row_version, p.created_at,
  (SELECT count(*) FROM prefixes c WHERE c.parent_id = p.id)::int AS child_count,
  (SELECT count(*) FROM ip_addresses a WHERE a.prefix_id = p.id)::int AS address_count,
  p.network::text AS sort_key,
  pp.site_id AS parent_site_id
FROM prefixes p JOIN vrfs v ON v.id = p.vrf_id LEFT JOIN sites s ON s.id = p.site_id LEFT JOIN prefixes pp ON pp.id = p.parent_id
WHERE (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(vrf_id)::uuid IS NULL OR p.vrf_id = sqlc.narg(vrf_id)::uuid)
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(parent_id)::uuid IS NULL OR p.parent_id = sqlc.narg(parent_id)::uuid)
  AND (sqlc.narg(family)::int IS NULL OR family(p.network) = sqlc.narg(family)::int)
  AND (sqlc.narg(status)::text IS NULL OR p.status = sqlc.narg(status)::text)
  AND (sqlc.narg(contains)::inet IS NULL OR p.network >>= sqlc.narg(contains)::inet)
  AND (sqlc.narg(q)::text IS NULL OR p.network::text LIKE sqlc.narg(q)::text || '%' OR lower(coalesce(p.description, '')) LIKE '%' || lower(sqlc.narg(q)::text) || '%')
  AND (p.network, p.id) > (COALESCE(NULLIF(sqlc.arg(after_key)::text, ''), '0.0.0.0/0')::cidr, sqlc.arg(after_id)::uuid)
ORDER BY p.network, p.id
LIMIT sqlc.arg(page_limit);

-- name: PrefixChildSizes :many
-- Count of direct children per mask length, so sizes can be summed with big integers.
SELECT masklen(network)::int AS mask, count(*)::bigint AS n FROM prefixes WHERE parent_id = $1 GROUP BY masklen(network);

-- name: PrefixAddressCounts :one
-- Every address in the range belongs to exactly one prefix, so counting by range counts once.
SELECT count(*) FILTER (WHERE a.status = 'reserved')::bigint AS reserved,
       count(*) FILTER (WHERE a.status <> 'reserved')::bigint AS used,
       count(*) FILTER (WHERE a.status = 'deprecated')::bigint AS deprecated
FROM ip_addresses a JOIN prefixes p ON p.id = sqlc.arg(prefix_id)::uuid
WHERE a.vrf_id = p.vrf_id AND a.address <<= p.network
  -- The prefix's own network/broadcast/anycast are already in "excluded"; a child /31 or /32 may sit on them.
  AND NOT (
    (family(p.network) = 4 AND masklen(p.network) <= 30 AND (host(a.address) = host(p.network) OR host(a.address) = host(broadcast(p.network))))
    OR (family(p.network) = 6 AND masklen(p.network) <= 126 AND host(a.address) = host(p.network)));

-- ---- Addresses -------------------------------------------------------------

-- name: CreateAddress :one
INSERT INTO ip_addresses (vrf_id, prefix_id, address, status, interface_id, site_id, description, device_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *;

-- name: GetAddress :one
SELECT * FROM ip_addresses WHERE id = $1;

-- name: LockAddress :one
SELECT * FROM ip_addresses WHERE id = $1 FOR UPDATE;

-- name: UpdateAddress :one
UPDATE ip_addresses SET status = $2, description = $3, interface_id = $4, site_id = $5, device_id = $7, row_version = row_version + 1
WHERE id = $1 AND row_version = $6 RETURNING *;

-- name: DeleteAddress :exec
DELETE FROM ip_addresses WHERE id = $1;

-- name: AddressView :one
SELECT a.id, a.vrf_id, v.name AS vrf_name, a.prefix_id, p.network AS prefix, host(a.address) AS address, family(a.address)::int AS family,
  a.status, a.description, a.site_id, s.code AS site_code, a.row_version, a.created_at,
  a.interface_id, i.name AS interface_name, d.id AS device_id, d.name AS device_name
FROM ip_addresses a JOIN vrfs v ON v.id = a.vrf_id JOIN prefixes p ON p.id = a.prefix_id
LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN interfaces i ON i.id = a.interface_id LEFT JOIN devices d ON d.id = a.device_id
WHERE a.id = $1;

-- name: ListAddresses :many
SELECT a.id, a.vrf_id, v.name AS vrf_name, a.prefix_id, p.network AS prefix, host(a.address) AS address, family(a.address)::int AS family,
  a.status, a.description, a.site_id, s.code AS site_code, a.row_version, a.created_at,
  a.interface_id, i.name AS interface_name, d.id AS device_id, d.name AS device_name,
  host(a.address) AS sort_key
FROM ip_addresses a JOIN vrfs v ON v.id = a.vrf_id JOIN prefixes p ON p.id = a.prefix_id
LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN interfaces i ON i.id = a.interface_id LEFT JOIN devices d ON d.id = a.device_id
WHERE (sqlc.arg(all_sites)::boolean OR a.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(vrf_id)::uuid IS NULL OR a.vrf_id = sqlc.narg(vrf_id)::uuid)
  AND (sqlc.narg(prefix_id)::uuid IS NULL OR a.prefix_id = sqlc.narg(prefix_id)::uuid)
  AND (sqlc.narg(site_id)::uuid IS NULL OR a.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(interface_id)::uuid IS NULL OR a.interface_id = sqlc.narg(interface_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR a.device_id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(status)::text IS NULL OR a.status = sqlc.narg(status)::text)
  AND (sqlc.narg(unassigned)::boolean IS NOT TRUE OR a.device_id IS NULL)
  AND (sqlc.narg(q)::text IS NULL OR host(a.address) LIKE sqlc.narg(q)::text || '%' OR host(a.address) LIKE '%.' || sqlc.narg(q)::text
    OR lower(d.name) LIKE '%' || lower(sqlc.narg(q)::text) || '%' OR lower(coalesce(a.description, '')) LIKE '%' || lower(sqlc.narg(q)::text) || '%')
  AND (a.address, a.id) > (COALESCE(NULLIF(sqlc.arg(after_key)::text, ''), '0.0.0.0')::inet, sqlc.arg(after_id)::uuid)
ORDER BY a.address, a.id
LIMIT sqlc.arg(page_limit);

-- name: NextFreeAddress :one
-- Lowest free address in [first_addr, last_addr] without enumerating the range:
-- either first_addr itself, or the successor of an allocated address that has no allocated successor.
SELECT candidate::inet AS address FROM (
  SELECT sqlc.arg(first_addr)::inet AS candidate
  WHERE NOT EXISTS (SELECT 1 FROM ip_addresses x WHERE x.vrf_id = sqlc.arg(vrf_id)::uuid AND x.address = sqlc.arg(first_addr)::inet)
  UNION ALL
  SELECT a.address + 1 AS candidate FROM ip_addresses a
  WHERE a.vrf_id = sqlc.arg(vrf_id)::uuid AND a.address >= sqlc.arg(first_addr)::inet AND a.address < sqlc.arg(last_addr)::inet
    AND NOT EXISTS (SELECT 1 FROM ip_addresses b WHERE b.vrf_id = a.vrf_id AND b.address = a.address + 1)
) c ORDER BY candidate LIMIT 1;

-- name: RecordedInRange :many
-- Recorded addresses of the VRF in [first_addr, last_addr], lowest first; the caller lists the gaps.
SELECT address FROM ip_addresses
WHERE vrf_id = sqlc.arg(vrf_id)::uuid AND address >= sqlc.arg(first_addr)::inet AND address <= sqlc.arg(last_addr)::inet
ORDER BY address LIMIT sqlc.arg(page_limit);

-- name: ListInterfaceAddresses :many
-- Addresses bound to the interfaces of one device. No LIMIT: the per-device interface cap bounds it and a silent cut would look like missing data.
SELECT a.id, a.interface_id, host(a.address) AS address, p.network AS prefix, a.status, v.name AS vrf_name
FROM ip_addresses a JOIN interfaces i ON i.id = a.interface_id JOIN prefixes p ON p.id = a.prefix_id JOIN vrfs v ON v.id = a.vrf_id
WHERE i.device_id = $1 ORDER BY a.address;

-- name: GetDeviceShared :one
-- Archiving locks the device FOR UPDATE; reading it FOR SHARE here closes the window where an
-- address or cable is attached to a device that is being archived.
SELECT * FROM devices WHERE id = $1 FOR SHARE;

-- name: CountDeviceAddresses :one
SELECT count(*)::int FROM ip_addresses WHERE device_id = sqlc.arg(device_id)::uuid;

-- name: CountInterfaceAddresses :one
SELECT count(*)::int FROM ip_addresses WHERE interface_id = $1;

-- ---- VLANs -----------------------------------------------------------------

-- name: CreateVlan :one
INSERT INTO vlans (site_id, vid, name, description) VALUES ($1, $2, $3, $4) RETURNING *;

-- name: GetVlan :one
SELECT * FROM vlans WHERE id = $1;

-- name: LockVlan :one
SELECT * FROM vlans WHERE id = $1 FOR UPDATE;

-- name: UpdateVlan :one
UPDATE vlans SET name = $2, description = $3, row_version = row_version + 1
WHERE id = $1 AND row_version = $4 RETURNING *;

-- name: DeleteVlan :exec
DELETE FROM vlans WHERE id = $1;

-- name: CountVlanInterfaces :one
SELECT count(*)::int FROM interface_vlans WHERE vlan_id = $1;

-- name: VlanView :one
-- interface_count only counts interfaces the caller may read.
SELECT v.id, v.site_id, s.code AS site_code, v.vid, v.name, v.description, v.row_version, v.created_at,
  (SELECT count(*) FROM interface_vlans iv JOIN interfaces i ON i.id = iv.interface_id WHERE iv.vlan_id = v.id
     AND (sqlc.arg(all_sites)::boolean OR COALESCE(i.site_id = ANY(sqlc.arg(site_ids)::uuid[]), false)))::int AS interface_count
FROM vlans v LEFT JOIN sites s ON s.id = v.site_id WHERE v.id = sqlc.arg(id)::uuid;

-- name: ListVlans :many
SELECT v.id, v.site_id, s.code AS site_code, v.vid, v.name, v.description, v.row_version, v.created_at,
  (SELECT count(*) FROM interface_vlans iv JOIN interfaces i ON i.id = iv.interface_id WHERE iv.vlan_id = v.id
     AND (sqlc.arg(all_sites)::boolean OR COALESCE(i.site_id = ANY(sqlc.arg(site_ids)::uuid[]), false)))::int AS interface_count,
  (lpad(v.vid::text, 5, '0') || coalesce(s.code, ''))::text AS sort_key
FROM vlans v LEFT JOIN sites s ON s.id = v.site_id
WHERE (sqlc.arg(all_sites)::boolean OR v.site_id IS NULL OR v.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR v.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(q)::text IS NULL OR v.vid::text = sqlc.narg(q)::text OR lower(v.name) LIKE '%' || lower(sqlc.narg(q)::text) || '%')
  AND (lpad(v.vid::text, 5, '0') || coalesce(s.code, ''), v.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lpad(v.vid::text, 5, '0') || coalesce(s.code, ''), v.id
LIMIT sqlc.arg(page_limit);

-- name: ListInterfaceVlans :many
SELECT iv.interface_id, iv.vlan_id, iv.mode, v.vid, v.name
FROM interface_vlans iv JOIN vlans v ON v.id = iv.vlan_id JOIN interfaces i ON i.id = iv.interface_id
WHERE i.device_id = $1 ORDER BY v.vid;

-- name: ListVlansOfInterface :many
SELECT iv.interface_id, iv.vlan_id, iv.mode, v.vid, v.name
FROM interface_vlans iv JOIN vlans v ON v.id = iv.vlan_id WHERE iv.interface_id = $1 ORDER BY v.vid;

-- name: DeleteInterfaceVlans :exec
DELETE FROM interface_vlans WHERE interface_id = $1;

-- name: AddInterfaceVlan :exec
INSERT INTO interface_vlans (interface_id, vlan_id, mode) VALUES ($1, $2, $3);
