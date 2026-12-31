-- name: ListParts :many
SELECT sqlc.embed(p), sqlc.embed(t), m.name AS manufacturer_name, v.name AS vendor_name, s.code AS site_code, d.name AS device_name
FROM parts p
JOIN part_types t ON t.id = p.type_id
JOIN manufacturers m ON m.id = p.manufacturer_id
LEFT JOIN vendors v ON v.id = p.vendor_id
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR p.device_id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(type_id)::uuid IS NULL OR p.type_id = sqlc.narg(type_id)::uuid)
  AND (sqlc.narg(vendor_id)::uuid IS NULL OR p.vendor_id = sqlc.narg(vendor_id)::uuid)
  AND (sqlc.narg(kind)::text IS NULL OR p.kind = sqlc.narg(kind)::text)
  AND (sqlc.narg(status)::text IS NULL OR p.status = sqlc.narg(status)::text)
  AND (NOT sqlc.arg(no_serial)::boolean OR p.serial_number IS NULL)
  AND (sqlc.narg(warranty)::text IS NULL
       OR (sqlc.narg(warranty)::text = 'none' AND p.warranty_until IS NULL)
       OR (sqlc.narg(warranty)::text = 'expired' AND p.warranty_until < current_date)
       OR (sqlc.narg(warranty)::text = 'soon' AND p.warranty_until BETWEEN current_date AND current_date + 90))
  AND (sqlc.narg(search)::text IS NULL
       OR p.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR t.part_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR m.name ILIKE '%' || sqlc.narg(search)::text || '%'
       OR t.model ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%')
ORDER BY s.code, lower(d.name) NULLS LAST, p.kind, lower(p.slot) NULLS LAST, lower(p.serial_number) NULLS LAST, p.id
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- The filters of ListParts, without its position.
-- name: CountParts :one
SELECT count(*)::int
FROM parts p
JOIN part_types t ON t.id = p.type_id
JOIN manufacturers m ON m.id = p.manufacturer_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR p.device_id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(type_id)::uuid IS NULL OR p.type_id = sqlc.narg(type_id)::uuid)
  AND (sqlc.narg(vendor_id)::uuid IS NULL OR p.vendor_id = sqlc.narg(vendor_id)::uuid)
  AND (sqlc.narg(kind)::text IS NULL OR p.kind = sqlc.narg(kind)::text)
  AND (sqlc.narg(status)::text IS NULL OR p.status = sqlc.narg(status)::text)
  AND (NOT sqlc.arg(no_serial)::boolean OR p.serial_number IS NULL)
  AND (sqlc.narg(warranty)::text IS NULL
       OR (sqlc.narg(warranty)::text = 'none' AND p.warranty_until IS NULL)
       OR (sqlc.narg(warranty)::text = 'expired' AND p.warranty_until < current_date)
       OR (sqlc.narg(warranty)::text = 'soon' AND p.warranty_until BETWEEN current_date AND current_date + 90))
  AND (sqlc.narg(search)::text IS NULL
       OR p.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR t.part_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR m.name ILIKE '%' || sqlc.narg(search)::text || '%'
       OR t.model ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%');

-- name: GetPart :one
SELECT sqlc.embed(p), sqlc.embed(t), m.name AS manufacturer_name, v.name AS vendor_name, s.code AS site_code, d.name AS device_name
FROM parts p
JOIN part_types t ON t.id = p.type_id
JOIN manufacturers m ON m.id = p.manufacturer_id
LEFT JOIN vendors v ON v.id = p.vendor_id
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE p.id = $1;

-- name: FindPartBySerial :one
SELECT sqlc.embed(p), sqlc.embed(t), m.name AS manufacturer_name, v.name AS vendor_name, s.code AS site_code, d.name AS device_name
FROM parts p
JOIN part_types t ON t.id = p.type_id
JOIN manufacturers m ON m.id = p.manufacturer_id
LEFT JOIN vendors v ON v.id = p.vendor_id
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE p.kind = sqlc.arg(kind) AND p.manufacturer_id = sqlc.arg(manufacturer_id)
  AND lower(p.serial_number) = lower(sqlc.arg(serial_number)::text);

-- In id order, so that two people replacing parts at once cannot block each other.
-- name: LockParts :many
SELECT * FROM parts WHERE id = ANY(sqlc.arg(ids)::uuid[]) ORDER BY id FOR UPDATE;

-- name: CreatePart :one
INSERT INTO parts (kind, type_id, manufacturer_id, serial_number, status, site_id, device_id, slot, vendor_id, purchased_on, warranty_until, notes)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
RETURNING *;

-- name: UpdatePart :one
UPDATE parts SET type_id = $2, manufacturer_id = $3, serial_number = $4, vendor_id = $5, purchased_on = $6, warranty_until = $7, notes = $8,
  row_version = row_version + 1
WHERE id = $1
RETURNING *;

-- name: MovePart :one
UPDATE parts SET status = $2, site_id = $3, device_id = $4, slot = $5, row_version = row_version + 1
WHERE id = $1
RETURNING *;

-- name: InsertPartHistory :exec
INSERT INTO part_history (part_id, actor_id, from_status, from_site_id, from_device_id, from_slot,
  to_status, to_site_id, to_device_id, to_slot, reason)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);

-- name: ListPartHistory :many
SELECT h.id, h.occurred_at, h.from_status, h.from_slot, h.to_status, h.to_slot, h.reason,
  h.from_site_id, h.to_site_id, h.from_device_id, h.to_device_id,
  fs.code AS from_site_code, ts.code AS to_site_code, fd.name AS from_device_name, td.name AS to_device_name,
  u.username AS actor_username
FROM part_history h
LEFT JOIN sites fs ON fs.id = h.from_site_id
JOIN sites ts ON ts.id = h.to_site_id
LEFT JOIN devices fd ON fd.id = h.from_device_id
LEFT JOIN devices td ON td.id = h.to_device_id
LEFT JOIN users u ON u.id = h.actor_id
WHERE h.part_id = $1 AND h.id < sqlc.arg(before_id)::bigint
ORDER BY h.id DESC
LIMIT sqlc.arg(page_limit);

-- name: CountDeviceParts :one
SELECT count(*)::int FROM parts WHERE device_id = sqlc.arg(device_id)::uuid;

-- ---- Catalogs (ADR-0027) ----------------------------------------------------

-- name: ListPartTypes :many
SELECT sqlc.embed(t), m.name AS manufacturer_name,
  (SELECT count(*)::int FROM parts p WHERE p.type_id = t.id) AS part_count,
  lower(m.name || ' ' || t.model || ' ' || coalesce(t.part_number, '')) AS sort_key
FROM part_types t JOIN manufacturers m ON m.id = t.manufacturer_id
WHERE (lower(m.name || ' ' || t.model || ' ' || coalesce(t.part_number, '')), t.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(m.name || ' ' || t.model || ' ' || coalesce(t.part_number, '')), t.id
LIMIT sqlc.arg(page_limit);

-- name: GetPartType :one
SELECT sqlc.embed(t), m.name AS manufacturer_name, (SELECT count(*)::int FROM parts p WHERE p.type_id = t.id) AS part_count
FROM part_types t JOIN manufacturers m ON m.id = t.manufacturer_id
WHERE t.id = $1;

-- name: CreatePartType :one
INSERT INTO part_types (kind, manufacturer_id, model, part_number, capacity_gb, media, speed_mts, power_w, notes)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
RETURNING *;

-- name: UpdatePartType :one
UPDATE part_types SET model = $2, part_number = $3, capacity_gb = $4, media = $5, speed_mts = $6, power_w = $7, notes = $8, row_version = row_version + 1
WHERE id = $1 AND row_version = sqlc.arg(expected_version)
RETURNING *;

-- name: DeletePartType :execrows
DELETE FROM part_types WHERE id = $1;

-- name: ListVendors :many
SELECT sqlc.embed(v), (SELECT count(*)::int FROM parts p WHERE p.vendor_id = v.id) AS part_count, lower(v.name) AS sort_key
FROM vendors v
WHERE (lower(v.name), v.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(v.name), v.id
LIMIT sqlc.arg(page_limit);

-- name: GetVendor :one
SELECT sqlc.embed(v), (SELECT count(*)::int FROM parts p WHERE p.vendor_id = v.id) AS part_count FROM vendors v WHERE v.id = $1;

-- name: CreateVendor :one
INSERT INTO vendors (name, contact_name, phone, email, notes) VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: UpdateVendor :one
UPDATE vendors SET name = $2, contact_name = $3, phone = $4, email = $5, notes = $6, row_version = row_version + 1
WHERE id = $1 AND row_version = sqlc.arg(expected_version)
RETURNING *;

-- name: DeleteVendor :execrows
DELETE FROM vendors WHERE id = $1;
