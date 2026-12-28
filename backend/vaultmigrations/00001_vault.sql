-- Credential vault (ADR-0018). This database is separate from the
-- application's: only the vault process and its backup connect to it.

-- +goose Up
CREATE TABLE credentials (
  id                 uuid PRIMARY KEY,
  label              text NOT NULL DEFAULT '' CHECK (length(label) <= 100),
  site_id            uuid NOT NULL,
  username           text NOT NULL CHECK (length(username) BETWEEN 1 AND 128),
  host               inet NOT NULL CHECK (masklen(host) = CASE WHEN family(host) = 4 THEN 32 ELSE 128 END),
  port               integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  tls_mode           text NOT NULL CHECK (tls_mode IN ('ca', 'pin')),
  tls_ca_pem         text CHECK (tls_ca_pem IS NULL OR length(tls_ca_pem) BETWEEN 1 AND 65536),
  tls_server_name    text CHECK (tls_server_name IS NULL OR length(tls_server_name) BETWEEN 1 AND 253),
  tls_pin_sha256     text CHECK (tls_pin_sha256 IS NULL OR tls_pin_sha256 ~ '^[0-9a-f]{64}$'),
  version            integer NOT NULL CHECK (version > 0),
  alg                text,
  key_id             text,
  wrapped_dek        bytea,
  nonce              bytea,
  ciphertext         bytea,
  status             text NOT NULL CHECK (status IN ('staged', 'available', 'in_use', 'retired')),
  device_id          uuid,
  first_released_at  timestamptz,
  released_version   integer,
  expires_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  retired_at         timestamptz,
  CONSTRAINT credentials_ca CHECK ((tls_mode = 'ca') = (tls_ca_pem IS NOT NULL)),
  CONSTRAINT credentials_pin CHECK ((tls_mode = 'pin') = (tls_pin_sha256 IS NOT NULL)),
  CONSTRAINT credentials_device CHECK (CASE status WHEN 'in_use' THEN device_id IS NOT NULL WHEN 'retired' THEN true ELSE device_id IS NULL END),
  CONSTRAINT credentials_staged CHECK ((status = 'staged') = (expires_at IS NOT NULL)),
  -- A retired credential keeps no way to recover its password.
  CONSTRAINT credentials_erased CHECK (CASE WHEN status = 'retired'
    THEN num_nonnulls(alg, key_id, wrapped_dek, nonce, ciphertext) = 0
    ELSE num_nonnulls(alg, key_id, wrapped_dek, nonce, ciphertext) = 5 END)
);
CREATE UNIQUE INDEX credentials_device_unique ON credentials (device_id) WHERE status = 'in_use';
CREATE INDEX credentials_staged_expiry ON credentials (expires_at) WHERE status = 'staged';

-- One credential, one server: after the first release the device is final,
-- and nothing leaves the retired state.
-- +goose StatementBegin
CREATE FUNCTION credentials_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'retired' THEN
    RAISE EXCEPTION 'credential is retired' USING ERRCODE = '23514', CONSTRAINT = 'credentials_retired_final';
  END IF;
  IF OLD.first_released_at IS NOT NULL AND (NEW.device_id IS DISTINCT FROM OLD.device_id OR NEW.first_released_at IS NULL) THEN
    RAISE EXCEPTION 'credential was already used by its device' USING ERRCODE = '23514', CONSTRAINT = 'credentials_device_final';
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER credentials_guard BEFORE UPDATE ON credentials FOR EACH ROW EXECUTE FUNCTION credentials_guard();

CREATE TABLE access_log (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  caller         text NOT NULL CHECK (caller IN ('api', 'collector', 'operator')),
  action         text NOT NULL CHECK (action IN ('create', 'replace', 'rename', 'bind', 'detach', 'retire', 'release', 'import')),
  result         text NOT NULL CHECK (result ~ '^[a-z_]{1,64}$'),
  credential_id  uuid NOT NULL,
  label          text,
  device_id      uuid,
  version        integer,
  purpose        text CHECK (purpose IS NULL OR purpose IN ('test', 'poll')),
  actor          uuid
);
CREATE INDEX access_log_credential ON access_log (credential_id, id DESC);
CREATE INDEX access_log_release ON access_log (at) WHERE action = 'release';

-- Same shape as the application's tables: the backup container writes them.
CREATE TABLE backup_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  status          text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed')),
  file_name       text,
  size_bytes      bigint,
  sha256          text,
  schema_version  bigint,
  error_code      text,
  removed_at      timestamptz
);
CREATE TABLE storage_status (
  volume       text PRIMARY KEY,
  total_bytes  bigint NOT NULL,
  free_bytes   bigint NOT NULL,
  checked_at   timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE ON credentials TO vault_app;
GRANT DELETE ON credentials TO vault_app;
-- +goose StatementBegin
-- Only an unused upload may be deleted; everything else is retired.
CREATE FUNCTION credentials_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'staged' THEN
    RAISE EXCEPTION 'only staged credentials can be deleted' USING ERRCODE = '23514', CONSTRAINT = 'credentials_no_delete';
  END IF;
  RETURN OLD;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER credentials_delete_guard BEFORE DELETE ON credentials FOR EACH ROW EXECUTE FUNCTION credentials_delete_guard();

-- Append-only: the vault itself cannot change or remove an entry.
GRANT SELECT, INSERT ON access_log TO vault_app;
GRANT USAGE ON SEQUENCE access_log_id_seq TO vault_app;
GRANT SELECT ON backup_runs, storage_status, goose_db_version TO vault_app;
GRANT INSERT, UPDATE ON backup_runs, storage_status TO pg_read_all_data;

-- +goose Down
DROP TABLE storage_status, backup_runs, access_log, credentials;
DROP FUNCTION credentials_guard(), credentials_delete_guard();
