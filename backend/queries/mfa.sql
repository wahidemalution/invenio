-- name: UpsertPendingTOTP :exec
INSERT INTO mfa_totp (user_id, secret_id, secret_version)
VALUES ($1, $2, $3)
ON CONFLICT (user_id) DO UPDATE
SET secret_id = EXCLUDED.secret_id, secret_version = EXCLUDED.secret_version,
    confirmed_at = NULL, last_used_step = 0, created_at = now()
WHERE mfa_totp.confirmed_at IS NULL;

-- name: GetTOTP :one
SELECT * FROM mfa_totp WHERE user_id = $1;

-- name: ConfirmTOTP :execrows
UPDATE mfa_totp SET confirmed_at = now(), last_used_step = $2
WHERE user_id = $1 AND confirmed_at IS NULL;

-- name: AdvanceTOTPStep :execrows
UPDATE mfa_totp SET last_used_step = $2
WHERE user_id = $1 AND confirmed_at IS NOT NULL AND last_used_step < $2;

-- name: DeleteRecoveryCodes :exec
DELETE FROM mfa_recovery_codes WHERE user_id = $1;

-- name: InsertRecoveryCode :exec
INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2);

-- name: UseRecoveryCode :execrows
UPDATE mfa_recovery_codes SET used_at = now()
WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL;

-- name: CountUnusedRecoveryCodes :one
SELECT count(*) FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL;
