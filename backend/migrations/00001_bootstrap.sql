-- W02: migration infrastructure baseline.
-- Domain tables arrive with their milestones (M1 auth, M2 inventory, ...).

-- +goose Up
-- btree_gist backs the rack occupancy exclusion constraint (plan section 5.1).
-- It is a trusted extension, so the database owner can create it.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Single-row marker so readiness checks and restore tests can confirm which
-- deployment initialised this database. Contains no secrets.
CREATE TABLE schema_identity (
  singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  app_name    text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO schema_identity (app_name) VALUES ('invenio-dcim');
REVOKE INSERT, UPDATE, DELETE ON schema_identity FROM dcim_api, dcim_worker, dcim_collector;

-- +goose Down
DROP TABLE schema_identity;
-- btree_gist is left installed; dropping extensions is not reversible-safe.
