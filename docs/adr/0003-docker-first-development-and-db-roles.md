# ADR-0003: Docker-first development, secret files and database roles

- Status: Accepted
- Date: 2026-12-09
- Milestone: M0 (W01, W02)

## Context

The owner runs the application with Docker Compose and wants tests in Docker
too. Plan section 4 requires no default credentials, secrets as protected
mounts, separate DB roles for migration/API/worker/collector, non-root images
and loopback-only exposure in development.

## Decision

- `scripts/bootstrap.sh` generates random secrets into `.secrets/` (gitignored,
  directory mode 700). Nothing secret is in `.env.example`, compose files or
  the image. Test runs use separate throwaway directories (`.secrets-test`,
  `.secrets-e2e`).
- Processes read the database URL from `DATABASE_URL_FILE`. A plain
  `DATABASE_URL` environment variable is rejected at startup so the secret
  does not appear in `docker inspect` output.
- PostgreSQL init (`deploy/postgres/10-roles.sh`) creates four login roles:
  `dcim_migrator` (database owner, runs DDL), `dcim_api`, `dcim_worker`,
  `dcim_collector`. Runtime roles get DML through default privileges and cannot
  create objects. Later migrations narrow table grants (audit insert-only,
  secret tables collector-only). Migrations may reference these role names.
- Only the collector container receives the KEK file.
- The `backend` network is `internal: true` (no outbound route). Only Caddy is
  published, on `127.0.0.1`. The collector will get a separate management
  network attachment in M4, behind the allowlist.
- Containers run read-only, non-root, `cap_drop: ALL`,
  `no-new-privileges`, with CPU/memory limits.

## Consequences

- Within the internal Docker network the database connection uses
  `sslmode=disable`. Production on a single host keeps PostgreSQL on the
  internal network only; a remote database would require TLS (M8 review item).
- Secret files are mode 644 inside the 700 directory because containers run as
  different non-root UIDs. The directory permission is the host-side control.
