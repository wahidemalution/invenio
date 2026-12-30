-- name: ListParts :many
SELECT sqlc.embed(p), s.code AS site_code, d.name AS device_name
FROM parts p
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR p.device_id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(kind)::text IS NULL OR p.kind = sqlc.narg(kind)::text)
  AND (sqlc.narg(status)::text IS NULL OR p.status = sqlc.narg(status)::text)
  AND (NOT sqlc.arg(no_serial)::boolean OR p.serial_number IS NULL)
  AND (sqlc.narg(warranty)::text IS NULL
       OR (sqlc.narg(warranty)::text = 'none' AND p.warranty_until IS NULL)
       OR (sqlc.narg(warranty)::text = 'expired' AND p.warranty_until < current_date)
       OR (sqlc.narg(warranty)::text = 'soon' AND p.warranty_until BETWEEN current_date AND current_date + 90))
  AND (sqlc.narg(search)::text IS NULL
       OR p.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.part_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.manufacturer ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.model ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%')
ORDER BY s.code, lower(d.name) NULLS LAST, p.kind, lower(p.slot) NULLS LAST, lower(p.serial_number) NULLS LAST, p.id
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(skip);

-- The filters of ListParts, without its position.
-- name: CountParts :one
SELECT count(*)::int
FROM parts p
LEFT JOIN devices d ON d.id = p.device_id
WHERE (sqlc.arg(all_sites)::boolean OR p.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR p.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR p.device_id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(kind)::text IS NULL OR p.kind = sqlc.narg(kind)::text)
  AND (sqlc.narg(status)::text IS NULL OR p.status = sqlc.narg(status)::text)
  AND (NOT sqlc.arg(no_serial)::boolean OR p.serial_number IS NULL)
  AND (sqlc.narg(warranty)::text IS NULL
       OR (sqlc.narg(warranty)::text = 'none' AND p.warranty_until IS NULL)
       OR (sqlc.narg(warranty)::text = 'expired' AND p.warranty_until < current_date)
       OR (sqlc.narg(warranty)::text = 'soon' AND p.warranty_until BETWEEN current_date AND current_date + 90))
  AND (sqlc.narg(search)::text IS NULL
       OR p.serial_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.part_number ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.manufacturer ILIKE '%' || sqlc.narg(search)::text || '%'
       OR p.model ILIKE '%' || sqlc.narg(search)::text || '%'
       OR d.name ILIKE '%' || sqlc.narg(search)::text || '%');

-- name: GetPart :one
SELECT sqlc.embed(p), s.code AS site_code, d.name AS device_name
FROM parts p
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE p.id = $1;

-- name: FindPartBySerial :one
SELECT sqlc.embed(p), s.code AS site_code, d.name AS device_name
FROM parts p
JOIN sites s ON s.id = p.site_id
LEFT JOIN devices d ON d.id = p.device_id
WHERE p.kind = sqlc.arg(kind) AND lower(coalesce(p.manufacturer, '')) = lower(sqlc.arg(manufacturer)::text)
  AND lower(p.serial_number) = lower(sqlc.arg(serial_number)::text);

-- In id order, so that two people replacing parts at once cannot block each other.
-- name: LockParts :many
SELECT * FROM parts WHERE id = ANY(sqlc.arg(ids)::uuid[]) ORDER BY id FOR UPDATE;

-- name: CreatePart :one
INSERT INTO parts (kind, serial_number, part_number, manufacturer, model, capacity_gb, media, speed_mts, power_w,
  status, site_id, device_id, slot, vendor, purchased_on, warranty_until, notes)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
RETURNING *;

-- name: UpdatePart :one
UPDATE parts SET serial_number = $2, part_number = $3, manufacturer = $4, model = $5, capacity_gb = $6, media = $7,
  speed_mts = $8, power_w = $9, vendor = $10, purchased_on = $11, warranty_until = $12, notes = $13, row_version = row_version + 1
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
