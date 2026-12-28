-- name: InsertSecretEnvelope :exec
INSERT INTO secret_envelopes (id, version, purpose, alg, key_id, wrapped_dek, nonce, ciphertext, status)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active');

-- name: GetActiveSecretEnvelope :one
SELECT * FROM secret_envelopes WHERE id = $1 AND status = 'active';

-- name: GetSecretEnvelope :one
SELECT * FROM secret_envelopes WHERE id = $1 AND version = $2;

-- name: SupersedeActiveSecret :execrows
UPDATE secret_envelopes SET status = 'superseded' WHERE id = $1 AND status = 'active';

-- name: RevokeSecret :execrows
UPDATE secret_envelopes SET status = 'revoked', revoked_at = now()
WHERE id = $1 AND status <> 'revoked';
