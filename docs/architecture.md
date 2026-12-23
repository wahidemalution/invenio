# Architecture

Source of truth: `DCIM-IPAM-Greenfield-Implementation-Plan.md` (the plan).
This document describes what is **implemented**, and links to ADRs for
decisions made during implementation.

## Processes

One Go binary, `dcim`, runs in different roles (plan ADR 001):

| Role | Command | Does |
|---|---|---|
| API | `dcim api` | REST API, sessions, live events, health endpoints |
| Worker | `dcim worker` | Rollups, retention, energy ledger, alert rules, notifications (ADR-0008, 0009, 0010, 0013) |
| Collector | `dcim collector` | BMC tests and polling, read-only Redfish (ADR-0007, 0008) |
| Vault | `dcim vault` | Keeps BMC passwords, releases one per login to the collector (ADR-0018) |
| Restore check | `dcim restore-check` | Run by the restore scripts: schema, row counts, every secret opens |
| Backup | separate image | Daily encrypted dump, free disk space (ADR-0013) |
| Migrate | `dcim migrate up\|status` | Goose migrations embedded in the binary, forward-only |

```mermaid
flowchart LR
  B[Browser] -->|https 127.0.0.1:9443| C[Caddy]
  C -->|/api/*, /health/*| A[dcim api]
  C -->|other paths| S[SPA static files]
  A -->|store, bind; mTLS| V[dcim vault]
  R -->|one password per login; mTLS| V
  V --> Q[(vault database)]
  O[vault-backup] --> Q
  A --> P[(PostgreSQL 18)]
  W[dcim worker] --> P
  R[dcim collector] --> P
  M[dcim migrate] --> P
  K[backup] --> P
  K --> F[(encrypted files)]
  R -->|Redfish GET| D[BMC]
  W -.->|only with compose.notify.yaml| N[webhook, mail relay]
```

## Networks

- `backend` (`internal: true`): postgres, api, worker, collector, migrate,
  backup, caddy. No route to the outside world.
- `vault-app` (api, vault), `vault-collector` (collector, vault) and
  `vault-data` (vault, its database, migration and backup): all internal. The
  vault cannot reach the BMCs or the application's database.
- `edge`: caddy only, published on `127.0.0.1`. In production Caddy cuts off
  addresses outside `ALLOWED_CLIENT_CIDRS`.
- `management` (production only): the collector's way to the BMCs. Limit it on
  the host firewall ([deployment](runbooks/deployment.md)).
- `egress` (only with `compose.notify.yaml`): the worker's way to a webhook or
  mail relay.

## Data

- PostgreSQL 18. Migrations in `backend/migrations` (Goose SQL format),
  embedded into the binary.
- Migration 00001 installs `btree_gist` (for rack occupancy exclusion in M2)
  and a `schema_identity` marker table.
- sqlc generates typed queries from `backend/queries` into `backend/internal/store/*.gen.go`.
- DB roles: see [ADR-0003](adr/0003-docker-first-development-and-db-roles.md).

## API contract

`api/openapi.yaml` (OpenAPI 3.1) is written before endpoints. The frontend
generates TypeScript types from it (`frontend/src/api/schema.gen.ts`); CI
fails if the generated file is stale.

Errors use the plan section 13 envelope:

```json
{"error":{"code":"not_found","message":"…","request_id":"…","details":{}}}
```

Every response carries `X-Request-ID`. A caller-supplied ID is kept only if it
matches `[A-Za-z0-9._-]{8,64}`.

## Configuration

Environment variables, validated at startup (`internal/config`). Secrets are
read only from files (`*_FILE`). Production refuses to start without an
`https` `APP_PUBLIC_URL` and `DATABASE_URL_FILE`. In every environment the API
refuses to start without `MFA_KEK_FILE`, and the API, the collector and the
vault without their vault settings (ADR-0018). `POWER_CONTROL_ENABLED` and
`FORCE_ACTIONS_ENABLED` default to `false`; force cannot be enabled without
power control.

| Variable | Default | Notes |
|---|---|---|
| `APP_ENV` | `development` | `development`, `test`, `production` |
| `APP_PUBLIC_URL` | none | Required (https) in production |
| `DISPLAY_TIMEZONE` | `Asia/Jakarta` | Storage is always UTC |
| `LOG_LEVEL` | `info` | |
| `DATABASE_URL_FILE` | none | Plain `DATABASE_URL` is rejected |
| `MFA_KEK_FILE` | none | API only; TOTP seed key (ADR-0004) |
| `VAULT_URL` | none | API and collector; each has its own listener |
| `VAULT_TLS_CERT_FILE`, `VAULT_TLS_KEY_FILE`, `VAULT_TLS_CA_FILE` | none | API, collector, vault; one certificate each |
| `VAULT_PUBLIC_KEY_FILE` | none | API; can seal a password, not open one |
| `VAULT_PRIVATE_KEY_FILE`, `VAULT_PREVIOUS_KEY_FILE` | none | Vault only; the second is empty except during a key change |
| `BMC_PRIVATE_KEY_FILE` | none | Only for the one-off import from before the vault |
| `ALLOWED_CLIENT_CIDRS` | none | Caddy in production; required |
| `SESSION_IDLE_TIMEOUT` / `SESSION_ABSOLUTE_TIMEOUT` | `30m` / `12h` | |
| `EXTRA_ALLOWED_ORIGINS` | empty | Origins besides `APP_PUBLIC_URL` allowed to send mutations |
| `HTTP_ADDR` / `HEALTH_ADDR` | `:8080` / `:8081` | |
| `POWER_CONTROL_ENABLED` | `false` | Unused, enables nothing (ADR-0012) |
| `FORCE_ACTIONS_ENABLED` | `false` | Unused (ADR-0012) |
| `COLLECTOR_WORKERS` | `20` | 1–500 (concurrent monitoring polls, ADR-0008) |
| `COLLECTOR_ONBOARDING_WORKERS` | `4` | 1–50 (concurrent BMC test jobs, ADR-0007) |
| `COLLECTOR_POLL_SITE_CAP` | `10` | 1–200 (monitoring polls in flight per site, ADR-0008) |
| `METRICS_RAW_RETENTION_DAYS` | `14` | 1–3650 |
| `NOTIFY_*` | empty | Outgoing alerts ([guide](runbooks/notifications.md)) |
| `BACKUP_INTERVAL_HOURS` / `BACKUP_KEEP_DAYS` | `24` / `30` | Backup container only |
| `TRUSTED_PROXY_CIDRS` | empty | Comma-separated prefixes |
| `SHUTDOWN_GRACE_PERIOD` | `15s` | |

## Authentication and authorization (M1)

- Local accounts, Argon2id (m=64 MiB, t=3, p=2, at most two hashes at once).
  Unknown usernames run a dummy hash so timing does not reveal them.
- Session cookie `__Host-dcim_session` (Secure, HttpOnly, SameSite=Strict).
  Only the SHA-256 of the token is stored. Idle 30 min, absolute 12 h.
- Mutations require a matching `Origin` and the per-session `X-CSRF-Token`
  returned by `GET /api/v1/auth/me`.
- Optional TOTP (RFC 6238) with single-use steps and ten hashed recovery
  codes. A session with MFA pending, or a user who must change their password,
  reaches only `/auth/*`.
- Lockout: after 5 failures, 1 min doubling up to 1 h. Per-IP limit 10 login
  attempts/min. Wrong MFA codes: 5 per session, then the session ends, and 10
  per user in 15 minutes.
- RBAC: roles grant permissions globally or per site. Default deny. Sites out
  of scope return 404. Denials are audited (`authz.denied`).
- First admin: `dcim admin bootstrap -username NAME` with the password on
  stdin; refused once any user exists; password change forced at first login.

## Logging

`log/slog` JSON to stdout with a `process` attribute. Attribute keys that
contain `password`, `secret`, `token`, `authorization`, `cookie`, `session`,
`credential`, `kek`, `dek`, `private_key`, `database_url` or `dsn` are
replaced with `[REDACTED]`. The access log records method, path, status and
duration only, never query strings, headers or bodies.

## Frontend

React 19 + Vite 8 + TypeScript, Tailwind 4 and Radix components taken from
the approved mockup ([ADR-0002](adr/0002-ui-kit-from-mockup-instead-of-mantine.md)).
React Router for routes, TanStack Query for server state. Every route from
plan section 3.1 that has a menu entry exists; screens whose milestone has
not shipped show an honest "built in Mx" empty state, never demo numbers.

## Edge (Caddy)

Same-origin SPA and API, `/api/*` and `/health/*` matched before the SPA
fallback, `flush_interval -1` for SSE, HSTS, CSP, `X-Frame-Options: DENY`.
Development uses Caddy's internal CA; production uses
`deploy/caddy/Caddyfile.prod` with the organisation's certificate.
