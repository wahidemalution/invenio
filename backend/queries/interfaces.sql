-- M2 / W11: interfaces and cables.

-- name: CreateInterface :one
INSERT INTO interfaces (device_id, site_id, name, kind, enabled, mac_address, speed_mbps, description)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: InstantiateInterfaceTemplates :many
-- Copies the device type's templates onto a device; names already present
-- are left alone, so it is safe to repeat.
INSERT INTO interfaces (device_id, site_id, name, kind, speed_mbps)
SELECT sqlc.arg(device_id)::uuid, sqlc.arg(site_id)::uuid, t.name, t.kind, t.speed_mbps
FROM device_type_interface_templates t WHERE t.device_type_id = sqlc.arg(type_id)::uuid
ON CONFLICT DO NOTHING
RETURNING id;

-- name: GetInterface :one
SELECT * FROM interfaces WHERE id = $1;

-- name: LockInterface :one
SELECT * FROM interfaces WHERE id = $1 FOR UPDATE;

-- name: UpdateInterface :one
UPDATE interfaces SET name = $2, kind = $3, enabled = $4, mac_address = $5, speed_mbps = $6, description = $7,
  row_version = row_version + 1
WHERE id = $1 AND row_version = $8
RETURNING *;

-- name: DeleteInterface :exec
DELETE FROM interfaces WHERE id = $1;

-- name: CountDeviceInterfaces :one
SELECT count(*)::int FROM interfaces WHERE device_id = $1;

-- name: ListDeviceInterfaces :many
SELECT i.id, i.device_id, i.site_id, i.name, i.kind, i.enabled, i.mac_address, i.speed_mbps, i.description, i.row_version,
  i.created_at, i.updated_at,
  c.id AS cable_id, c.label AS cable_label, c.status AS cable_status,
  pi.id AS peer_interface_id, pi.name AS peer_interface_name, pd.id AS peer_device_id, pd.name AS peer_device_name
FROM interfaces i
LEFT JOIN cable_endpoints e ON e.interface_id = i.id
LEFT JOIN cables c ON c.id = e.cable_id
LEFT JOIN cable_endpoints pe ON pe.cable_id = e.cable_id AND pe.side <> e.side
LEFT JOIN interfaces pi ON pi.id = pe.interface_id
LEFT JOIN devices pd ON pd.id = pi.device_id
WHERE i.device_id = $1
LIMIT 600;

-- name: GetInterfaceView :one
SELECT i.id, i.device_id, i.site_id, i.name, i.kind, i.enabled, i.mac_address, i.speed_mbps, i.description, i.row_version,
  i.created_at, i.updated_at,
  c.id AS cable_id, c.label AS cable_label, c.status AS cable_status,
  pi.id AS peer_interface_id, pi.name AS peer_interface_name, pd.id AS peer_device_id, pd.name AS peer_device_name
FROM interfaces i
LEFT JOIN cable_endpoints e ON e.interface_id = i.id
LEFT JOIN cables c ON c.id = e.cable_id
LEFT JOIN cable_endpoints pe ON pe.cable_id = e.cable_id AND pe.side <> e.side
LEFT JOIN interfaces pi ON pi.id = pe.interface_id
LEFT JOIN devices pd ON pd.id = pi.device_id
WHERE i.id = $1;

-- name: CreateCable :one
INSERT INTO cables (site_id, label, status) VALUES ($1, $2, $3) RETURNING *;

-- name: CreateCableEndpoint :exec
INSERT INTO cable_endpoints (cable_id, side, interface_id, site_id) VALUES ($1, $2, $3, $4);

-- name: GetCable :one
SELECT * FROM cables WHERE id = $1;

-- name: LockCable :one
SELECT * FROM cables WHERE id = $1 FOR UPDATE;

-- name: UpdateCable :one
UPDATE cables SET label = $2, status = $3, row_version = row_version + 1
WHERE id = $1 AND row_version = $4
RETURNING *;

-- name: DeleteCable :exec
DELETE FROM cables WHERE id = $1;

-- name: CableView :one
SELECT c.id, c.site_id, c.label, c.status, c.row_version, c.created_at,
  ea.interface_id AS a_interface_id, ia.name AS a_interface_name, da.id AS a_device_id, da.name AS a_device_name,
  eb.interface_id AS b_interface_id, ib.name AS b_interface_name, db.id AS b_device_id, db.name AS b_device_name,
  lower(coalesce(c.label, '')) AS sort_key
FROM cables c
JOIN cable_endpoints ea ON ea.cable_id = c.id AND ea.side = 'a'
JOIN interfaces ia ON ia.id = ea.interface_id
JOIN devices da ON da.id = ia.device_id
JOIN cable_endpoints eb ON eb.cable_id = c.id AND eb.side = 'b'
JOIN interfaces ib ON ib.id = eb.interface_id
JOIN devices db ON db.id = ib.device_id
WHERE c.id = $1;

-- name: ListCables :many
SELECT c.id, c.site_id, c.label, c.status, c.row_version, c.created_at,
  ea.interface_id AS a_interface_id, ia.name AS a_interface_name, da.id AS a_device_id, da.name AS a_device_name,
  eb.interface_id AS b_interface_id, ib.name AS b_interface_name, db.id AS b_device_id, db.name AS b_device_name,
  lower(coalesce(c.label, '')) AS sort_key
FROM cables c
JOIN cable_endpoints ea ON ea.cable_id = c.id AND ea.side = 'a'
JOIN interfaces ia ON ia.id = ea.interface_id
JOIN devices da ON da.id = ia.device_id
JOIN cable_endpoints eb ON eb.cable_id = c.id AND eb.side = 'b'
JOIN interfaces ib ON ib.id = eb.interface_id
JOIN devices db ON db.id = ib.device_id
WHERE (sqlc.arg(all_sites)::boolean OR c.site_id = ANY(sqlc.arg(site_ids)::uuid[]))
  AND (sqlc.narg(site_id)::uuid IS NULL OR c.site_id = sqlc.narg(site_id)::uuid)
  AND (sqlc.narg(device_id)::uuid IS NULL OR da.id = sqlc.narg(device_id)::uuid OR db.id = sqlc.narg(device_id)::uuid)
  AND (sqlc.narg(status)::text IS NULL OR c.status = sqlc.narg(status)::text)
  AND (lower(coalesce(c.label, '')), c.id) > (sqlc.arg(after_key)::text, sqlc.arg(after_id)::uuid)
ORDER BY lower(coalesce(c.label, '')), c.id
LIMIT sqlc.arg(page_limit);

-- name: CountDeviceCables :one
SELECT count(*)::int FROM cable_endpoints e JOIN interfaces i ON i.id = e.interface_id WHERE i.device_id = $1;
