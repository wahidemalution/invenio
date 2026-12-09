# Progress

Current milestone: **M0 complete** (2026-12-09). Next: **M1, auth and security**.

## Milestones

| Milestone | Status |
|---|---|
| M0 Bootstrap | Done, uncommitted (awaiting owner review) |
| M1 Auth and security | Next |
| M2 DCIM inventory | Not started |
| M3 IPAM | Not started |
| M4 Redfish onboarding | Not started |
| M5 Monitoring engine | Not started |
| M6 NOC operations | Not started |
| M7 Controlled power | Not started |
| M8 Production readiness | Not started |
| M9 Later enhancements | Optional, post-MVP |

## M0 work items

| Work ID | Item | Status |
|---|---|---|
| W01 | Monorepo, pinned dependencies, Docker Compose, CI | Done |
| W02 | Migration infrastructure (Goose, embedded), sqlc, OpenAPI 3.1, fixture rules | Done |
| W03 | App shell from mockup, theme (light/dark), health endpoints, structured logging | Done |

Gate (plan section 15): "Fresh clone boots with one documented command; CI green; no hardcoded real secrets."

- One command: `scripts/dev.sh` boots postgres, migrate, api, worker, collector, caddy; all reach `healthy`.
- CI: workflow written (`.github/workflows/ci.yml`) and every job's script passes locally. It has **not run on GitHub** yet because the repository has no remote.
- Secrets: generated at runtime into gitignored `.secrets*/` directories; none in the repository.

## M0 test results (2026-12-09, actual)

All runs in Docker. Test containers are capped at 2 CPUs and 2 GB RAM. Go tests use `GOMAXPROCS=2`, `GOMEMLIMIT=1536MiB`, `-p 2`.

| Suite | Command | Result |
|---|---|---|
| Go static checks | `scripts/test.sh go-unit` | Pass: go mod verify, gofmt, go vet, `sqlc diff` |
| Go unit tests (race) | same | Pass: config, httpapi, logging, process |
| govulncheck | same | Pass: no vulnerabilities (after moving to Go 1.27.5) |
| PostgreSQL integration | `scripts/test.sh go-integration` | Pass: 2/2 (clean migrate + idempotent rerun; API role cannot modify `schema_identity` or create tables) |
| Frontend | `scripts/test.sh web-unit` | Pass: API types current, tsc, eslint, Vitest 9/9, build, `npm audit` 0 high |
| End-to-end | `scripts/test-e2e.sh` | Pass: Playwright 5/5 against the full stack through Caddy |

Plan acceptance tests touched in M0: **T01** partial (fresh install and migrations healthy; bootstrap admin arrives in M1).

## Decisions

- [ADR-0001](adr/0001-stack-and-pinned-versions.md): pinned versions; Go 1.27.5; TypeScript 5.9.3.
- [ADR-0002](adr/0002-ui-kit-from-mockup-instead-of-mantine.md): **deviation**, Tailwind + Radix from the mockup instead of Mantine; Indonesian UI text.
- [ADR-0003](adr/0003-docker-first-development-and-db-roles.md): Docker-first, secret files, four DB roles.

## Incident during M0

On 2026-12-09 at 13:42 WIB the first `scripts/dev.sh` run used Compose project name `invenio`, which is also the owner's existing DCIM (`/home/whd/invenio`). Compose replaced the existing app's `postgres` container with this repo's container, which mounted a leftover volume (`invenio_pgdata`, not the live data). The existing database shut down cleanly; its data in `/home/whd/invenio/data/postgres` was not modified. With the owner's approval it was restarted at 14:30 WIB using `docker compose up -d --no-deps postgres` from `/home/whd/invenio`, and the app connected again (about 48 minutes of database downtime).

Corrective actions:

- Project names changed to `invenio-dcim`, `invenio-dcim-test`, `invenio-dcim-e2e`; image names prefixed `invenio-dcim`.
- Default host port changed from 8443 to **9443** (the existing app publishes 8443).
- AGENTS.md now forbids the `invenio` project name and acting on the existing app's resources.
- The leftover volume `invenio_pgdata` (created 2026-10-16, not used by the current existing app) was mounted by this repo's postgres for about 3 minutes. It was left in place for the owner to inspect.

## Risks and open items

- `make` is not installed on the development host; scripts in `scripts/` work without it.
- CI has not run on GitHub (no remote configured).
- Docker DNS inside builds on this WSL host times out intermittently; builds may need a retry.
- Production compose (`compose.prod.yaml`) is written but not exercised; M8 gate.
- Owner decisions from plan "Open decisions" remain open; none block M1.

## Next: M1 (auth and security)

- W04: users, Argon2id passwords, sessions (hashed tokens, HttpOnly/Secure cookies), CSRF, login rate limiting, TOTP MFA, one-time admin bootstrap CLI.
- W05: roles, permissions, site scopes, default deny, audit_events (insert-only for runtime roles).
- W06: SecretProvider with AES-256-GCM envelope encryption, KEK from file, key restore test.
- Gate: site isolation verified, secret redaction at runtime, key restore test, authenticated UI.
