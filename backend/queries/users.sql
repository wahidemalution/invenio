-- name: CountUsers :one
SELECT count(*) FROM users;

-- name: CreateUser :one
INSERT INTO users (username, display_name, password_hash, must_change_password)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetUserByUsername :one
SELECT * FROM users WHERE username = $1;

-- name: GetUserByID :one
SELECT * FROM users WHERE id = $1;

-- name: ListUsers :many
SELECT * FROM users
WHERE username > sqlc.arg(after_username)
ORDER BY username
LIMIT sqlc.arg(page_limit);

-- name: RecordLoginFailure :one
UPDATE users
SET failed_login_count = failed_login_count + 1,
    locked_until = sqlc.narg(locked_until),
    updated_at = now()
WHERE id = $1
RETURNING failed_login_count;

-- name: RecordLoginSuccess :exec
UPDATE users
SET failed_login_count = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
WHERE id = $1;

-- name: UpdatePassword :exec
UPDATE users
SET password_hash = $2, must_change_password = $3,
    row_version = row_version + 1, updated_at = now()
WHERE id = $1;

-- name: SetUserDisabled :one
UPDATE users
SET disabled_at = sqlc.narg(disabled_at), row_version = row_version + 1, updated_at = now()
WHERE id = $1
RETURNING *;

-- name: SetMFAEnabled :exec
UPDATE users SET mfa_enabled = $2, row_version = row_version + 1, updated_at = now() WHERE id = $1;

-- name: ListRoles :many
SELECT r.id, r.key, r.name, r.description,
       array_agg(rp.permission_key ORDER BY rp.permission_key)::text[] AS permissions
FROM roles r
LEFT JOIN role_permissions rp ON rp.role_id = r.id
GROUP BY r.id
ORDER BY r.key;

-- name: ListPermissionGrantsForUser :many
SELECT DISTINCT rp.permission_key, g.site_id
FROM user_role_grants g
JOIN role_permissions rp ON rp.role_id = g.role_id
WHERE g.user_id = $1;

-- name: ListRoleGrantsForUser :many
SELECT g.id, g.site_id, g.created_at, r.key AS role_key, r.name AS role_name, s.code AS site_code
FROM user_role_grants g
JOIN roles r ON r.id = g.role_id
LEFT JOIN sites s ON s.id = g.site_id
WHERE g.user_id = $1
ORDER BY r.key, s.code NULLS FIRST;

-- name: CreateRoleGrant :one
INSERT INTO user_role_grants (user_id, role_id, site_id, granted_by)
SELECT sqlc.arg(user_id), r.id, sqlc.narg(site_id), sqlc.arg(granted_by)
FROM roles r WHERE r.key = sqlc.arg(role_key)
RETURNING id;

-- name: DeleteRoleGrant :one
DELETE FROM user_role_grants WHERE id = $1 AND user_id = $2
RETURNING id, site_id;

-- name: LockBootstrap :exec
-- Transaction-scoped lock that serialises first-admin creation.
SELECT pg_advisory_xact_lock(724501);
