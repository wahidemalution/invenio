-- M1 (W04, W05, W06): identity, sessions, MFA, RBAC with site scopes,
-- append-only audit, and the secret envelope store.

-- +goose Up

-- Sites are needed now for site-scoped grants. M2 adds rooms, racks and
-- the rest of the inventory around this table.
CREATE TABLE sites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,31}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  timezone     text NOT NULL DEFAULT 'Asia/Jakarta',
  address      text,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'decommissioned')),
  row_version  integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sites_code_unique UNIQUE (code)
);

CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username              text NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  display_name          text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  password_hash         text NOT NULL,
  must_change_password  boolean NOT NULL DEFAULT true,
  mfa_enabled           boolean NOT NULL DEFAULT false,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  disabled_at           timestamptz,
  row_version           integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_username_unique UNIQUE (username)
);

CREATE TABLE permissions (
  key          text PRIMARY KEY,
  description  text NOT NULL
);

CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          text NOT NULL UNIQUE CHECK (key ~ '^[a-z_]{2,40}$'),
  name         text NOT NULL,
  description  text NOT NULL DEFAULT ''
);

CREATE TABLE role_permissions (
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key  text NOT NULL REFERENCES permissions(key) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_key)
);

-- A grant applies globally (site_id NULL) or to exactly one site.
-- A site-scoped grant is never a global grant.
CREATE TABLE user_role_grants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role_id     uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  site_id     uuid REFERENCES sites(id) ON DELETE RESTRICT,
  granted_by  uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_role_grants_global_unique ON user_role_grants (user_id, role_id) WHERE site_id IS NULL;
CREATE UNIQUE INDEX user_role_grants_site_unique ON user_role_grants (user_id, role_id, site_id) WHERE site_id IS NOT NULL;

CREATE TABLE sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash           bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  csrf_token           text NOT NULL,
  mfa_verified         boolean NOT NULL DEFAULT false,
  reauth_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  ip                   inet,
  user_agent           text CHECK (length(user_agent) <= 200)
);
CREATE INDEX sessions_user_active ON sessions (user_id) WHERE revoked_at IS NULL;

-- Encrypted secret envelopes (W06). Plaintext is never stored.
-- id + version identify one immutable encrypted value.
CREATE TABLE secret_envelopes (
  id           uuid NOT NULL,
  version      integer NOT NULL CHECK (version > 0),
  purpose      text NOT NULL CHECK (purpose IN ('bmc_monitor', 'bmc_control', 'mfa_totp')),
  alg          text NOT NULL,
  key_id       text NOT NULL,
  wrapped_dek  bytea NOT NULL,
  nonce        bytea NOT NULL,
  ciphertext   bytea NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'revoked')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  PRIMARY KEY (id, version)
);
CREATE UNIQUE INDEX secret_envelopes_one_active ON secret_envelopes (id) WHERE status = 'active';

CREATE TABLE mfa_totp (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  secret_id        uuid NOT NULL,
  secret_version   integer NOT NULL,
  confirmed_at     timestamptz,
  last_used_step   bigint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (secret_id, secret_version) REFERENCES secret_envelopes (id, version)
);

CREATE TABLE mfa_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  code_hash  bytea NOT NULL UNIQUE CHECK (length(code_hash) = 32),
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_user_id   uuid REFERENCES users(id) ON DELETE RESTRICT,
  actor_username  text,
  action          text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  entity_type     text,
  entity_id       text,
  site_id         uuid REFERENCES sites(id) ON DELETE RESTRICT,
  result          text NOT NULL CHECK (result IN ('success', 'denied', 'failure')),
  request_id      text,
  ip              inet,
  details         jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_events_time ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_site ON audit_events (site_id, occurred_at DESC) WHERE site_id IS NOT NULL;
CREATE INDEX audit_events_actor ON audit_events (actor_user_id, occurred_at DESC);

-- Permission catalogue (plan section 6). Roles map to permissions; code
-- checks permissions, never role names.
INSERT INTO permissions (key, description) VALUES
  ('inventory.read',          'Read sites, racks, devices and IPAM'),
  ('monitoring.read',         'Read health, telemetry and events'),
  ('inventory.write',         'Create and edit assets, IPAM and placement'),
  ('alerts.ack',              'Acknowledge alerts and request maintenance'),
  ('credentials.manage',      'Enrol and replace BMC credentials and TLS trust'),
  ('power.request',           'Request graceful power actions'),
  ('power.request_force',     'Request force power actions'),
  ('power.approve',           'Approve power actions requested by someone else'),
  ('users.manage',            'Manage users, roles and grants'),
  ('audit.read',              'Read the full audit trail'),
  ('audit.read_site',         'Read audit history for granted sites');

INSERT INTO roles (key, name, description) VALUES
  ('viewer',          'Viewer',          'Read-only inventory and monitoring'),
  ('noc_operator',    'NOC operator',    'Monitoring plus alert acknowledgement'),
  ('inventory_admin', 'Inventory admin', 'Asset, IPAM and placement changes'),
  ('power_operator',  'Power operator',  'Requests graceful power actions'),
  ('approver',        'Approver',        'Approves power actions of others'),
  ('security_admin',  'Security admin',  'Users, roles, credentials and audit');

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.key FROM roles r JOIN (VALUES
  ('viewer', 'inventory.read'), ('viewer', 'monitoring.read'),
  ('noc_operator', 'inventory.read'), ('noc_operator', 'monitoring.read'),
  ('noc_operator', 'alerts.ack'), ('noc_operator', 'audit.read_site'),
  ('inventory_admin', 'inventory.read'), ('inventory_admin', 'monitoring.read'),
  ('inventory_admin', 'inventory.write'), ('inventory_admin', 'audit.read_site'),
  ('power_operator', 'inventory.read'), ('power_operator', 'monitoring.read'),
  ('power_operator', 'power.request'),
  ('approver', 'inventory.read'), ('approver', 'monitoring.read'),
  ('approver', 'power.approve'), ('approver', 'audit.read_site'),
  ('security_admin', 'inventory.read'), ('security_admin', 'monitoring.read'),
  ('security_admin', 'credentials.manage'), ('security_admin', 'users.manage'),
  ('security_admin', 'audit.read')
) AS m(role_key, perm) ON m.role_key = r.key
JOIN permissions p ON p.key = m.perm;
-- power.request_force is intentionally in no role: it needs an explicit
-- extra grant through a dedicated role created by a security admin (M7).

-- Least privilege per table. The M0 default privileges gave every runtime
-- role full DML; narrow it here.
REVOKE ALL ON users, sessions, roles, permissions, role_permissions, user_role_grants,
  mfa_totp, mfa_recovery_codes, secret_envelopes, audit_events, sites
  FROM dcim_api, dcim_worker, dcim_collector;

GRANT SELECT, INSERT, UPDATE ON users, sessions, user_role_grants, mfa_totp, mfa_recovery_codes, sites TO dcim_api;
GRANT DELETE ON user_role_grants, mfa_recovery_codes TO dcim_api;
GRANT SELECT ON roles, permissions, role_permissions TO dcim_api;
GRANT SELECT ON sites TO dcim_worker, dcim_collector;

-- Audit is append-only for every runtime role.
GRANT INSERT, SELECT ON audit_events TO dcim_api;
GRANT INSERT ON audit_events TO dcim_worker, dcim_collector;

-- Secret envelopes: the API may insert ciphertext and read metadata, but it
-- holds no BMC private key. Only the collector reads BMC envelopes; the API
-- reads MFA envelopes (it owns the MFA key). Row-level security enforces the
-- purpose split.
GRANT INSERT, SELECT ON secret_envelopes TO dcim_api;
GRANT UPDATE (status, revoked_at) ON secret_envelopes TO dcim_api;
GRANT SELECT ON secret_envelopes TO dcim_collector;
ALTER TABLE secret_envelopes ENABLE ROW LEVEL SECURITY;
CREATE POLICY api_insert_any ON secret_envelopes FOR INSERT TO dcim_api WITH CHECK (true);
CREATE POLICY api_read_mfa ON secret_envelopes FOR SELECT TO dcim_api USING (purpose = 'mfa_totp');
CREATE POLICY api_update_status ON secret_envelopes FOR UPDATE TO dcim_api USING (true) WITH CHECK (true);
CREATE POLICY collector_read_bmc ON secret_envelopes FOR SELECT TO dcim_collector USING (purpose IN ('bmc_monitor', 'bmc_control'));

-- +goose Down
DROP TABLE audit_events, mfa_recovery_codes, mfa_totp, secret_envelopes, sessions,
  user_role_grants, role_permissions, roles, permissions, users, sites;
