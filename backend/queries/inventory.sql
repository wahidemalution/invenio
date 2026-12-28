-- M2: rooms, racks, catalogue, devices, placement, reservations.
-- Scope arguments follow ListSites: all_sites = false restricts to site_ids
-- (default deny). Lists use keyset pagination on (sort key, id).

-- ---- Sites (extends sites.sql) ---------------------------------------------

-- name: UpdateSite :one
UPDATE sites SET name = $2, timezone = $3, address = $4, status = $5, allow_half_depth = $6,
  row_version = row_version + 1
WHERE id = $1 AND row_version = $7
RETURNING *;

-- name: LockSite :one
SELECT * FROM sites WHERE id = $1 FOR UPDATE;

-- ---- Rooms ------------------------------------------------------------------

-- name: CreateRoom :one
INSERT INTO rooms (site_id, code, name) VALUES ($1, $2, $3) RETURNING *;

-- name: GetRoom :one
SELECT * FROM rooms WHERE id = $1;

-- name: UpdateRoom :one
UPDATE rooms SET name = $2, row_version = row_version + 1
WHERE id = $1 AND row_version = $3
RETURNING *;

-- name: ListRooms :many
SELECT * FROM rooms
WHERE (sqlc.arg(all_sites)::boolean OR site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR site_id = sqlc.narg(site_id)::uuid)
  AND (code, id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY code, id
LIMIT sqlc.arg(page_limit);

-- ---- Racks ------------------------------------------------------------------

-- name: CreateRack :one
INSERT INTO racks (room_id, site_id, code, name, height_u, rated_power_w, width_mm, depth_mm, numbering, rated_current_a)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
RETURNING *;

-- name: GetRack :one
SELECT * FROM racks WHERE id = $1;

-- name: LockRacks :many
-- Locks racks in id order so concurrent moves cannot deadlock.
SELECT * FROM racks WHERE id = ANY(sqlc.arg(rack_ids)::uuid[]) ORDER BY id FOR UPDATE;

-- name: UpdateRack :one
UPDATE racks SET name = $2, height_u = $3, rated_power_w = $4, width_mm = $5, depth_mm = $6,
  numbering = $7, status = $8, rated_current_a = $10, row_version = row_version + 1
WHERE id = $1 AND row_version = $9
RETURNING *;

-- name: ListRacks :many
SELECT r.id, r.room_id, r.site_id, r.code, r.name, r.height_u, r.rated_power_w, r.width_mm, r.depth_mm,
  r.numbering, r.status, r.row_version, r.created_at, r.updated_at, r.rated_current_a,
  ro.code AS room_code, ro.name AS room_name,
  COALESCE((SELECT count(DISTINCT u)::int FROM rack_occupancies o,
      LATERAL generate_series(lower(o.occupied_u), upper(o.occupied_u) - 1) AS u
    WHERE o.rack_id = r.id AND o.placement_id IS NOT NULL), 0)::int AS used_u,
  COALESCE((SELECT count(DISTINCT u)::int FROM rack_occupancies o,
      LATERAL generate_series(lower(o.occupied_u), upper(o.occupied_u) - 1) AS u
    WHERE o.rack_id = r.id AND o.reservation_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM rack_reservations rr WHERE rr.id = o.reservation_id AND (rr.expires_at IS NULL OR rr.expires_at > now()))), 0)::int AS reserved_u,
  (SELECT count(*)::int FROM rack_placements p WHERE p.rack_id = r.id) AS device_count
FROM racks r JOIN rooms ro ON ro.id = r.room_id
WHERE (sqlc.arg(all_sites)::boolean OR r.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR r.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(room_id)::uuid IS NULL OR r.room_id = sqlc.narg(room_id)::uuid)
  AND (sqlc.arg(include_archived)::boolean OR r.status = 'active')
  AND (r.code, r.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY r.code, r.id
LIMIT sqlc.arg(page_limit);

-- name: GetRackSummary :one
SELECT r.id, r.room_id, r.site_id, r.code, r.name, r.height_u, r.rated_power_w, r.width_mm, r.depth_mm,
  r.numbering, r.status, r.row_version, r.created_at, r.updated_at, r.rated_current_a,
  ro.code AS room_code, ro.name AS room_name,
  COALESCE((SELECT count(DISTINCT u)::int FROM rack_occupancies o,
      LATERAL generate_series(lower(o.occupied_u), upper(o.occupied_u) - 1) AS u
    WHERE o.rack_id = r.id AND o.placement_id IS NOT NULL), 0)::int AS used_u,
  COALESCE((SELECT count(DISTINCT u)::int FROM rack_occupancies o,
      LATERAL generate_series(lower(o.occupied_u), upper(o.occupied_u) - 1) AS u
    WHERE o.rack_id = r.id AND o.reservation_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM rack_reservations rr WHERE rr.id = o.reservation_id AND (rr.expires_at IS NULL OR rr.expires_at > now()))), 0)::int AS reserved_u,
  (SELECT count(*)::int FROM rack_placements p WHERE p.rack_id = r.id) AS device_count
FROM racks r JOIN rooms ro ON ro.id = r.room_id
WHERE r.id = $1;

-- ---- Catalogue --------------------------------------------------------------

-- name: UpsertManufacturer :one
INSERT INTO manufacturers (name) VALUES ($1)
ON CONFLICT (lower(name)) DO UPDATE SET name = manufacturers.name
RETURNING *;

-- name: GetManufacturerByName :one
SELECT * FROM manufacturers WHERE lower(name) = lower($1);

-- name: ListManufacturers :many
SELECT * FROM manufacturers ORDER BY lower(name), id;

-- name: CreateDeviceType :one
INSERT INTO device_types (manufacturer_id, model, category, height_u, depth, notes)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;

-- name: GetDeviceType :one
SELECT * FROM device_types WHERE id = $1;

-- name: GetDeviceTypeByModel :one
SELECT * FROM device_types WHERE manufacturer_id = $1 AND lower(model) = lower($2);

-- name: LockDeviceType :one
SELECT * FROM device_types WHERE id = $1 FOR UPDATE;

-- name: UpdateDeviceType :one
UPDATE device_types SET model = $2, category = $3, height_u = $4, depth = $5, notes = $6,
  row_version = row_version + 1
WHERE id = $1 AND row_version = $7
RETURNING *;

-- name: ListDeviceTypes :many
SELECT t.id, t.manufacturer_id, t.model, t.category, t.height_u, t.depth, t.notes, t.row_version,
  t.created_at, t.updated_at, m.name AS manufacturer_name,
  (SELECT count(*)::int FROM devices d WHERE d.type_id = t.id AND d.archived_at IS NULL) AS device_count,
  (SELECT count(*)::int FROM device_type_interface_templates x WHERE x.device_type_id = t.id) AS template_count,
  lower(m.name || ' ' || t.model) AS sort_key
FROM device_types t JOIN manufacturers m ON m.id = t.manufacturer_id
WHERE (lower(m.name || ' ' || t.model), t.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(m.name || ' ' || t.model), t.id
LIMIT sqlc.arg(page_limit);

-- name: GetDeviceTypeSummary :one
SELECT t.id, t.manufacturer_id, t.model, t.category, t.height_u, t.depth, t.notes, t.row_version,
  t.created_at, t.updated_at, m.name AS manufacturer_name,
  (SELECT count(*)::int FROM devices d WHERE d.type_id = t.id AND d.archived_at IS NULL) AS device_count,
  (SELECT count(*)::int FROM device_type_interface_templates x WHERE x.device_type_id = t.id) AS template_count
FROM device_types t JOIN manufacturers m ON m.id = t.manufacturer_id
WHERE t.id = $1;

-- name: ListInterfaceTemplates :many
SELECT * FROM device_type_interface_templates WHERE device_type_id = $1 ORDER BY lower(name), id;

-- name: CreateInterfaceTemplate :one
INSERT INTO device_type_interface_templates (device_type_id, name, kind, speed_mbps)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: DeleteInterfaceTemplates :exec
DELETE FROM device_type_interface_templates WHERE device_type_id = $1;

-- ---- Devices ----------------------------------------------------------------

-- name: CreateDevice :one
INSERT INTO devices (name, asset_tag, serial_number, serial_verified, type_id, manufacturer_id, site_id,
  lifecycle, owner_label, mounting_note, notes)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
RETURNING *;

-- name: GetDevice :one
SELECT * FROM devices WHERE id = $1;

-- name: LockDevice :one
SELECT * FROM devices WHERE id = $1 FOR UPDATE;

-- name: UpdateDevice :one
UPDATE devices SET name = $2, asset_tag = $3, serial_number = $4, serial_verified = $5,
  owner_label = $6, mounting_note = $7, notes = $8, row_version = row_version + 1
WHERE id = $1 AND row_version = $9
RETURNING *;

-- name: SetDeviceStatus :one
-- Hostname and status change together; the caller derives the status.
UPDATE devices SET hostname = sqlc.narg(hostname), lifecycle = sqlc.arg(lifecycle), row_version = row_version + 1, updated_at = now()
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: SetDeviceSite :one
UPDATE devices SET site_id = sqlc.arg(site_id), row_version = row_version + 1, updated_at = now()
WHERE id = sqlc.arg(id) AND row_version = sqlc.arg(row_version)
RETURNING *;

-- name: DeviceSiteBlockers :one
-- What ties a device to its site. A site change waits until all are zero.
SELECT
  (SELECT count(*) FROM rack_placements p WHERE p.device_id = sqlc.arg(device_id))::int AS placements,
  (SELECT count(*) FROM bmc_endpoints b WHERE b.device_id = sqlc.arg(device_id))::int AS bmc_endpoints,
  (SELECT count(*) FROM cable_endpoints ce JOIN interfaces i ON i.id = ce.interface_id WHERE i.device_id = sqlc.arg(device_id))::int AS cables,
  (SELECT count(*) FROM ip_addresses a WHERE a.device_id = sqlc.arg(device_id)
     OR a.interface_id IN (SELECT i.id FROM interfaces i WHERE i.device_id = sqlc.arg(device_id)))::int AS addresses,
  (SELECT count(*) FROM interface_vlans iv JOIN interfaces i ON i.id = iv.interface_id JOIN vlans v ON v.id = iv.vlan_id
     WHERE i.device_id = sqlc.arg(device_id) AND v.site_id IS NOT NULL)::int AS site_vlans;

-- name: InsertDeviceHistory :exec
INSERT INTO device_history (device_id, actor_id, field, from_value, to_value, cause, reason)
VALUES ($1, $2, $3, $4, $5, $6, $7);

-- name: ListDeviceHistory :many
SELECT h.id, h.occurred_at, h.field, h.from_value, h.to_value, h.cause, h.reason, u.username AS actor_username
FROM device_history h
LEFT JOIN users u ON u.id = h.actor_id
WHERE h.device_id = $1 AND h.id < sqlc.arg(before_id)::bigint
ORDER BY h.id DESC
LIMIT sqlc.arg(page_limit);

-- name: BumpDeviceVersion :one
UPDATE devices SET row_version = row_version + 1 WHERE id = $1 AND row_version = $2 RETURNING *;

-- name: ArchiveDevice :one
UPDATE devices SET lifecycle = 'decommissioned', archived_at = now(), row_version = row_version + 1
WHERE id = $1 AND row_version = $2 AND archived_at IS NULL
RETURNING *;

-- name: DeviceView :one
SELECT d.id, d.name, d.hostname, d.asset_tag, d.serial_number, d.serial_verified, d.type_id, d.manufacturer_id, d.site_id,
  d.lifecycle, d.owner_label, d.mounting_note, d.notes, d.archived_at, d.row_version, d.created_at, d.updated_at,
  m.name AS manufacturer_name, t.model AS type_model, t.category, t.height_u AS type_height_u, t.depth AS type_depth,
  s.code AS site_code,
  p.id AS placement_id, p.rack_id, p.start_u, p.height_u AS placed_height_u, p.face,
  rk.code AS rack_code, rk.name AS rack_name, ro.code AS room_code
FROM devices d
JOIN device_types t ON t.id = d.type_id
JOIN manufacturers m ON m.id = d.manufacturer_id
JOIN sites s ON s.id = d.site_id
LEFT JOIN rack_placements p ON p.device_id = d.id
LEFT JOIN racks rk ON rk.id = p.rack_id
LEFT JOIN rooms ro ON ro.id = rk.room_id
WHERE d.id = $1;

-- name: ListDevices :many
SELECT d.id, d.name, d.hostname, d.asset_tag, d.serial_number, d.serial_verified, d.type_id, d.manufacturer_id, d.site_id,
  d.lifecycle, d.owner_label, d.mounting_note, d.notes, d.archived_at, d.row_version, d.created_at, d.updated_at,
  m.name AS manufacturer_name, t.model AS type_model, t.category, t.height_u AS type_height_u, t.depth AS type_depth,
  s.code AS site_code,
  p.id AS placement_id, p.rack_id, p.start_u, p.height_u AS placed_height_u, p.face,
  rk.code AS rack_code, rk.name AS rack_name, ro.code AS room_code,
  lower(d.name) AS sort_key
FROM devices d
JOIN device_types t ON t.id = d.type_id
JOIN manufacturers m ON m.id = d.manufacturer_id
JOIN sites s ON s.id = d.site_id
LEFT JOIN rack_placements p ON p.device_id = d.id
LEFT JOIN racks rk ON rk.id = p.rack_id
LEFT JOIN rooms ro ON ro.id = rk.room_id
WHERE (sqlc.arg(all_sites)::boolean OR d.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR d.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(category)::text IS NULL OR t.category = sqlc.narg(category)::text)
  AND (sqlc.narg(lifecycle)::text IS NULL OR d.lifecycle = sqlc.narg(lifecycle)::text)
  AND (sqlc.narg(rack_id)::uuid IS NULL OR p.rack_id = sqlc.narg(rack_id)::uuid)
  AND (NOT sqlc.arg(unplaced_only)::boolean OR p.id IS NULL)
  AND (sqlc.arg(include_archived)::boolean OR d.archived_at IS NULL)
  AND (sqlc.narg(search)::text IS NULL
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.asset_tag ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.hostname ILIKE '%' || sqlc.narg(search)::text || '%')
  AND (lower(d.name), d.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(d.name), d.id
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- The filters of ListDevices, without its position.
-- name: CountDevices :one
SELECT count(*)::int FROM devices d
JOIN device_types t ON t.id = d.type_id
LEFT JOIN rack_placements p ON p.device_id = d.id
WHERE (sqlc.arg(all_sites)::boolean OR d.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR d.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(category)::text IS NULL OR t.category = sqlc.narg(category)::text)
  AND (sqlc.narg(lifecycle)::text IS NULL OR d.lifecycle = sqlc.narg(lifecycle)::text)
  AND (sqlc.narg(rack_id)::uuid IS NULL OR p.rack_id = sqlc.narg(rack_id)::uuid)
  AND (NOT sqlc.arg(unplaced_only)::boolean OR p.id IS NULL)
  AND (sqlc.arg(include_archived)::boolean OR d.archived_at IS NULL)
  AND (sqlc.narg(search)::text IS NULL
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.asset_tag ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.hostname ILIKE '%' || sqlc.narg(search)::text || '%');

-- name: FindDeviceForImport :many
-- Candidates by the identities an import row can carry. The caller decides
-- whether more than one distinct match is an ambiguity.
SELECT * FROM devices
WHERE (sqlc.narg(asset_tag)::text IS NOT NULL AND lower(asset_tag) = lower(sqlc.narg(asset_tag)::text))
   OR (sqlc.narg(serial_number)::text IS NOT NULL AND serial_verified AND manufacturer_id = sqlc.arg(manufacturer_id)::uuid
       AND lower(serial_number) = lower(sqlc.narg(serial_number)::text))
   OR (archived_at IS NULL AND site_id = sqlc.arg(site_id)::uuid AND lower(name) = lower(sqlc.arg(name)::text))
LIMIT 5;

-- ---- Placement and occupancy ------------------------------------------------

-- name: GetPlacementByDevice :one
SELECT * FROM rack_placements WHERE device_id = $1;

-- name: GetPlacementByDeviceForUpdate :one
SELECT * FROM rack_placements WHERE device_id = $1 FOR UPDATE;

-- name: CreatePlacement :one
INSERT INTO rack_placements (device_id, rack_id, site_id, start_u, height_u, face, placed_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: DeletePlacement :exec
DELETE FROM rack_placements WHERE id = $1;

-- name: InsertOccupancyForPlacement :exec
INSERT INTO rack_occupancies (rack_id, face, occupied_u, placement_id)
VALUES ($1, $2, int4range(sqlc.arg(start_u)::int, sqlc.arg(end_u)::int, '[)'), $3);

-- name: InsertOccupancyForReservation :exec
INSERT INTO rack_occupancies (rack_id, face, occupied_u, reservation_id)
VALUES ($1, $2, int4range(sqlc.arg(start_u)::int, sqlc.arg(end_u)::int, '[)'), $3);

-- name: ListConflicts :many
-- What already sits on the requested lanes and U range. Used for the 409
-- details and the move-dialog preview. exclude_placement lets a device move
-- within the same rack without conflicting with itself.
SELECT o.face, lower(o.occupied_u)::int AS start_u, (upper(o.occupied_u) - 1)::int AS end_u,
  o.placement_id, o.reservation_id,
  d.id AS device_id, d.name AS device_name, r.reason AS reservation_reason
FROM rack_occupancies o
LEFT JOIN rack_placements p ON p.id = o.placement_id
LEFT JOIN devices d ON d.id = p.device_id
LEFT JOIN rack_reservations r ON r.id = o.reservation_id
WHERE o.rack_id = sqlc.arg(rack_id)::uuid
  AND o.face = ANY(sqlc.arg(faces)::text[])
  AND o.occupied_u && int4range(sqlc.arg(start_u)::int, sqlc.arg(end_u)::int, '[)')
  AND (sqlc.narg(exclude_placement)::uuid IS NULL OR o.placement_id IS DISTINCT FROM sqlc.narg(exclude_placement)::uuid)
ORDER BY lower(o.occupied_u), o.face;

-- name: DeleteOccupancyForPlacement :exec
DELETE FROM rack_occupancies WHERE placement_id = $1;

-- name: ExpireReservations :many
-- Lazy expiry inside the placement transaction: an expired reservation stops
-- blocking in the same transaction that wants its units.
UPDATE rack_reservations SET status = 'expired', released_at = now()
WHERE rack_id = $1 AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= now()
RETURNING id;

-- name: DeleteOccupancyForReservation :exec
DELETE FROM rack_occupancies WHERE reservation_id = $1;

-- name: CreateReservation :one
INSERT INTO rack_reservations (rack_id, site_id, start_u, height_u, face, reason, expires_at, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: GetReservation :one
SELECT * FROM rack_reservations WHERE id = $1;

-- name: LockReservation :one
SELECT * FROM rack_reservations WHERE id = $1 FOR UPDATE;

-- name: ReleaseReservation :one
UPDATE rack_reservations SET status = 'released', released_at = now(), released_by = $2
WHERE id = $1 AND status = 'active'
RETURNING *;

-- name: ListActiveReservations :many
SELECT * FROM rack_reservations
WHERE rack_id = $1 AND status = 'active' AND (expires_at IS NULL OR expires_at > now())
ORDER BY start_u, id;

-- name: ListRackPlacements :many
-- Devices in a rack with what the elevation needs.
SELECT p.id AS placement_id, p.start_u, p.height_u, p.face, p.created_at AS placed_at,
  d.id AS device_id, d.name AS device_name, d.lifecycle, d.asset_tag,
  m.name AS manufacturer_name, t.model AS type_model, t.category, t.depth AS type_depth
FROM rack_placements p
JOIN devices d ON d.id = p.device_id
JOIN device_types t ON t.id = d.type_id
JOIN manufacturers m ON m.id = d.manufacturer_id
WHERE p.rack_id = $1
ORDER BY p.start_u, p.face, d.id;

-- name: ListRackUnplacedDevices :many
-- Non-rack and 0U devices of the rack's site that are mounted without U
-- occupancy; shown in a separate list on the rack page.
SELECT d.id, d.name, d.lifecycle, d.mounting_note, t.model AS type_model, t.category, m.name AS manufacturer_name
FROM devices d
JOIN device_types t ON t.id = d.type_id
JOIN manufacturers m ON m.id = d.manufacturer_id
WHERE d.site_id = $1 AND t.height_u = 0 AND d.archived_at IS NULL
  AND d.mounting_note IS NOT NULL AND d.mounting_note <> ''
ORDER BY lower(d.name), d.id
LIMIT 200;

-- name: InsertPlacementHistory :exec
INSERT INTO placement_history (device_id, kind, from_rack_id, from_start_u, from_height_u, from_face,
  to_rack_id, to_start_u, to_height_u, to_face, reason, actor_user_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);

-- name: ListPlacementHistoryByDevice :many
SELECT h.id, h.kind, h.from_rack_id, h.from_start_u, h.from_height_u, h.from_face,
  h.to_rack_id, h.to_start_u, h.to_height_u, h.to_face, h.reason, h.occurred_at,
  h.actor_user_id, u.username AS actor_username,
  fr.code AS from_rack_code, tr.code AS to_rack_code
FROM placement_history h
LEFT JOIN users u ON u.id = h.actor_user_id
LEFT JOIN racks fr ON fr.id = h.from_rack_id
LEFT JOIN racks tr ON tr.id = h.to_rack_id
WHERE h.device_id = $1 AND h.id < sqlc.arg(before_id)::bigint
ORDER BY h.id DESC
LIMIT sqlc.arg(page_limit);

-- name: ListPlacementHistoryByRack :many
SELECT h.id, h.device_id, h.kind, h.from_rack_id, h.from_start_u, h.from_height_u, h.from_face,
  h.to_rack_id, h.to_start_u, h.to_height_u, h.to_face, h.reason, h.occurred_at,
  h.actor_user_id, u.username AS actor_username, d.name AS device_name,
  fr.code AS from_rack_code, tr.code AS to_rack_code
FROM placement_history h
JOIN devices d ON d.id = h.device_id
LEFT JOIN users u ON u.id = h.actor_user_id
LEFT JOIN racks fr ON fr.id = h.from_rack_id
LEFT JOIN racks tr ON tr.id = h.to_rack_id
WHERE (h.from_rack_id = sqlc.arg(rack_id)::uuid OR h.to_rack_id = sqlc.arg(rack_id)::uuid)
  AND h.id < sqlc.arg(before_id)::bigint
ORDER BY h.id DESC
LIMIT sqlc.arg(page_limit);

-- ---- Imports ----------------------------------------------------------------

-- name: CreateInventoryImport :one
INSERT INTO inventory_imports (created_by, rows, summary, expires_at)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetInventoryImport :one
SELECT * FROM inventory_imports WHERE id = $1;

-- name: LockInventoryImport :one
SELECT * FROM inventory_imports WHERE id = $1 FOR UPDATE;

-- name: MarkInventoryImportCommitted :one
UPDATE inventory_imports SET status = 'committed', result = $2, idempotency_key = $3, committed_at = now()
WHERE id = $1
RETURNING *;

-- name: RackOccupancyExtent :one
-- Highest occupied U (0 when empty) and the number of lanes in use.
SELECT COALESCE(max(upper(occupied_u) - 1), 0)::int AS max_u, count(*)::int AS lane_count
FROM rack_occupancies WHERE rack_id = $1;

-- name: DeleteOccupancyForReservations :exec
DELETE FROM rack_occupancies WHERE reservation_id = ANY(sqlc.arg(reservation_ids)::uuid[]);

-- name: GetSiteByCode :one
SELECT * FROM sites WHERE code = $1;

-- name: GetRackByCodes :one
SELECT r.* FROM racks r JOIN rooms ro ON ro.id = r.room_id
WHERE r.site_id = $1 AND ro.code = $2 AND r.code = $3;
