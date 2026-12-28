-- ADR-0018: BMC passwords live in the credential vault. This database keeps
-- what the application shows and searches: the label, the address, the state
-- and the device. Nothing here opens a password.

-- +goose Up
ALTER TABLE bmc_credentials
  ADD COLUMN label           text,
  ADD COLUMN status          text,
  ADD COLUMN device_id       uuid REFERENCES devices(id) ON DELETE RESTRICT,
  ADD COLUMN host            inet,
  ADD COLUMN port            integer,
  ADD COLUMN tls_mode        text,
  ADD COLUMN tls_ca_pem      text,
  ADD COLUMN tls_server_name text,
  ADD COLUMN tls_pin_sha256  bytea,
  -- false only for passwords sealed before the vault existed, until
  -- "dcim vault import" has moved them.
  ADD COLUMN in_vault        boolean NOT NULL DEFAULT true,
  ADD COLUMN retired_at      timestamptz,
  ADD COLUMN row_version     integer NOT NULL DEFAULT 1;

UPDATE bmc_credentials c SET
  label = left(d.name, 90) || '-idrac', device_id = e.device_id,
  status = CASE WHEN e.archived_at IS NULL THEN 'in_use' ELSE 'retired' END,
  retired_at = e.archived_at, in_vault = false,
  host = e.host, port = e.port, tls_mode = e.tls_mode, tls_ca_pem = e.tls_ca_pem,
  tls_server_name = e.tls_server_name, tls_pin_sha256 = e.tls_pin_sha256
FROM bmc_endpoints e JOIN devices d ON d.id = e.device_id WHERE e.credential_id = c.secret_id;
UPDATE bmc_credentials SET label = 'unused', status = 'retired', retired_at = now(), in_vault = false WHERE status IS NULL;
-- Device names are unique per site only.
UPDATE bmc_credentials c SET label = c.label || '-' || left(c.secret_id::text, 8)
WHERE c.status = 'in_use' AND EXISTS (SELECT 1 FROM bmc_credentials o WHERE o.secret_id < c.secret_id AND o.status = 'in_use' AND lower(o.label) = lower(c.label));

ALTER TABLE bmc_credentials
  ALTER COLUMN label SET NOT NULL, ALTER COLUMN status SET NOT NULL,
  ADD CONSTRAINT bmc_credentials_label_length CHECK (length(label) BETWEEN 1 AND 100),
  ADD CONSTRAINT bmc_credentials_status CHECK (status IN ('available', 'in_use', 'retired')),
  ADD CONSTRAINT bmc_credentials_device CHECK (CASE status WHEN 'in_use' THEN device_id IS NOT NULL WHEN 'available' THEN device_id IS NULL ELSE true END),
  ADD CONSTRAINT bmc_credentials_retired CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
  ADD CONSTRAINT bmc_credentials_target CHECK (status = 'retired' OR (host IS NOT NULL AND port BETWEEN 1 AND 65535
    AND (tls_mode = 'ca') = (tls_ca_pem IS NOT NULL) AND (tls_mode = 'pin') = (tls_pin_sha256 IS NOT NULL) AND tls_mode IN ('ca', 'pin')));
-- A label may be used again once its credential is retired.
CREATE UNIQUE INDEX bmc_credentials_label_unique ON bmc_credentials (lower(label)) WHERE status <> 'retired';
CREATE UNIQUE INDEX bmc_credentials_device_unique ON bmc_credentials (device_id) WHERE status = 'in_use';
CREATE INDEX bmc_credentials_site ON bmc_credentials (site_id);

-- A credential whose password was never released may be taken back and given
-- to another device. The vault refuses that for one that was used.
DROP INDEX bmc_endpoints_credential_unique;
CREATE UNIQUE INDEX bmc_endpoints_credential_unique ON bmc_endpoints (credential_id) WHERE archived_at IS NULL;

-- What the API last learned from the vault, for the worker's alert rules.
CREATE TABLE vault_status (
  singleton          boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  checked_at         timestamptz NOT NULL,
  last_ok_at         timestamptz,
  refused_last_hour  integer NOT NULL DEFAULT 0,
  differences        integer NOT NULL DEFAULT 0,
  cert_expires_at    timestamptz,
  last_backup_at     timestamptz,
  backup_failed      boolean NOT NULL DEFAULT false,
  installed_at       timestamptz
);
REVOKE ALL ON vault_status FROM dcim_api, dcim_worker, dcim_collector;
GRANT SELECT, INSERT, UPDATE ON vault_status TO dcim_api;
GRANT SELECT ON vault_status TO dcim_worker;

ALTER TABLE alerts DROP CONSTRAINT alerts_rule_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_rule_check CHECK (rule IN ('bmc_unreachable', 'bmc_auth_failed', 'bmc_tls_failed',
  'data_stale', 'component_critical', 'component_warning', 'component_missing', 'inlet_temperature', 'collector_offline', 'poll_lag',
  'backup_overdue', 'partition_missing', 'retention_stalled', 'storage_low', 'notify_failed',
  'vault_unavailable', 'vault_refused', 'vault_mismatch', 'vault_certificate'));

-- Passwords no longer pass through this database. Previews that were open
-- hold envelopes nobody can use any more.
UPDATE bmc_import_batches SET status = 'expired', finished_at = now() WHERE status = 'preview';
DELETE FROM secret_envelopes WHERE status = 'staged';
DROP FUNCTION bmc_secret_transition(uuid, text, text);
DROP POLICY collector_read_bmc ON secret_envelopes;
REVOKE ALL ON secret_envelopes FROM dcim_collector;
DROP POLICY api_insert_any ON secret_envelopes;
CREATE POLICY api_insert_mfa ON secret_envelopes FOR INSERT TO dcim_api WITH CHECK (purpose = 'mfa_totp');
DROP POLICY api_update_status ON secret_envelopes;
CREATE POLICY api_update_mfa ON secret_envelopes FOR UPDATE TO dcim_api USING (purpose = 'mfa_totp') WITH CHECK (purpose = 'mfa_totp');

-- +goose Down
DROP POLICY api_update_mfa ON secret_envelopes;
CREATE POLICY api_update_status ON secret_envelopes FOR UPDATE TO dcim_api USING (true) WITH CHECK (true);
DROP POLICY api_insert_mfa ON secret_envelopes;
CREATE POLICY api_insert_any ON secret_envelopes FOR INSERT TO dcim_api WITH CHECK (true);
GRANT SELECT ON secret_envelopes TO dcim_collector;
CREATE POLICY collector_read_bmc ON secret_envelopes FOR SELECT TO dcim_collector
  USING (purpose IN ('bmc_monitor', 'bmc_control') AND status IN ('active', 'superseded'));
-- +goose StatementBegin
CREATE FUNCTION bmc_secret_transition(p_id uuid, p_from text, p_to text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF NOT ((p_from = 'staged' AND p_to IN ('active', 'revoked'))
       OR (p_from = 'active' AND p_to IN ('superseded', 'revoked'))) THEN
    RAISE EXCEPTION 'transition % -> % not allowed', p_from, p_to USING ERRCODE = '22023';
  END IF;
  UPDATE secret_envelopes
     SET status = p_to, revoked_at = CASE WHEN p_to = 'revoked' THEN now() ELSE revoked_at END
   WHERE id = p_id AND purpose IN ('bmc_monitor', 'bmc_control') AND status = p_from;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION bmc_secret_transition(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bmc_secret_transition(uuid, text, text) TO dcim_api;
DELETE FROM alerts WHERE rule IN ('vault_unavailable', 'vault_refused', 'vault_mismatch', 'vault_certificate');
ALTER TABLE alerts DROP CONSTRAINT alerts_rule_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_rule_check CHECK (rule IN ('bmc_unreachable', 'bmc_auth_failed', 'bmc_tls_failed',
  'data_stale', 'component_critical', 'component_warning', 'component_missing', 'inlet_temperature', 'collector_offline', 'poll_lag',
  'backup_overdue', 'partition_missing', 'retention_stalled', 'storage_low', 'notify_failed'));
DROP TABLE vault_status;
DROP INDEX bmc_endpoints_credential_unique;
CREATE UNIQUE INDEX bmc_endpoints_credential_unique ON bmc_endpoints (credential_id);
DELETE FROM bmc_credentials c WHERE NOT EXISTS (SELECT 1 FROM bmc_endpoints e WHERE e.credential_id = c.secret_id);
DROP INDEX bmc_credentials_site;
ALTER TABLE bmc_credentials DROP COLUMN label, DROP COLUMN status, DROP COLUMN device_id, DROP COLUMN host, DROP COLUMN port,
  DROP COLUMN tls_mode, DROP COLUMN tls_ca_pem, DROP COLUMN tls_server_name, DROP COLUMN tls_pin_sha256, DROP COLUMN in_vault,
  DROP COLUMN retired_at, DROP COLUMN row_version;
