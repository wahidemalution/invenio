-- name: CreateSession :one
INSERT INTO sessions (token_hash, user_id, csrf_token, mfa_verified, idle_expires_at, absolute_expires_at, ip, user_agent)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: GetActiveSessionByTokenHash :one
SELECT s.id, s.user_id, s.csrf_token, s.mfa_verified, s.reauth_at,
       s.idle_expires_at, s.absolute_expires_at, s.created_at,
       u.username, u.display_name, u.must_change_password, u.mfa_enabled, u.disabled_at
FROM sessions s
JOIN users u ON u.id = s.user_id
WHERE s.token_hash = $1 AND s.revoked_at IS NULL;

-- name: TouchSession :exec
UPDATE sessions SET last_seen_at = now(), idle_expires_at = $2
WHERE id = $1 AND revoked_at IS NULL;

-- name: MarkSessionMFAVerified :exec
UPDATE sessions SET mfa_verified = true, reauth_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: SetSessionReauth :exec
UPDATE sessions SET reauth_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: RevokeSession :exec
UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;

-- name: RevokeUserSessions :execrows
UPDATE sessions SET revoked_at = now()
WHERE user_id = $1 AND revoked_at IS NULL AND id <> sqlc.arg(except_session_id);

-- name: ListUserSessions :many
SELECT id, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip, user_agent, mfa_verified
FROM sessions
WHERE user_id = $1 AND revoked_at IS NULL AND idle_expires_at > now() AND absolute_expires_at > now()
ORDER BY last_seen_at DESC;
