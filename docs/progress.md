# Progress

Current milestone: **M1 complete** (2026-12-09), awaiting owner review. Next: **M2, DCIM inventory**.

## Milestones

| Milestone | Status |
|---|---|
| M0 Bootstrap | Done, committed `a028a7f` |
| M1 Auth and security | Done, uncommitted (awaiting owner review) |
| M2 DCIM inventory | Next |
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

## M1 work items

| Work ID | Item | Status |
|---|---|---|
| W04 | Local users, Argon2id, sessions (`__Host-` cookie, hashed token), CSRF + Origin check, lockout and per-IP limit, TOTP MFA with recovery codes, forced password change, `dcim admin bootstrap` | Done |
| W05 | Roles, permissions, site-scoped grants, default deny, 404 for out-of-scope sites, append-only `audit_events`, denied requests audited; users, roles, sites (minimal) and audit endpoints | Done |
| W06 | Envelope encryption (AES-256-GCM DEK; HPKE X25519 wrap for BMC, AES key wrap for MFA), RLS on `secret_envelopes`, key files per process, restore test | Done |
| UI | Login, MFA step, forced password page, account menu with logout, Akun saya (password, TOTP), Pengguna (list, create, grants, disable, temporary password), Audit | Done |

Gate (plan section 15): "site isolation verified, secret redaction at runtime, key restore test, authenticated UI".

- Site isolation: `TestSiteIsolationAndDeniedAudit` (viewer with one site sees one site; other site 404; admin endpoints 403 and audited).
- Secret redaction: `TestMFAEnrollVerifyAndRecovery` scans every auth table and the API log for the password, TOTP seed, recovery code and session token (T16). Audit details pass through the logger's sensitive-key redaction.
- Key restore: `TestBMCEnvelopeRoleSeparationAndRestore` (T17 included: wrong key, tampered ciphertext, purpose swap fail closed).
- Authenticated UI: Playwright suite runs entirely behind login.

Deviation: [ADR-0004](adr/0004-hpke-envelope-for-bmc-credentials.md), the API can encrypt BMC credentials but not decrypt them. `SECRET_KEK_FILE` is replaced by `MFA_KEK_FILE`, `BMC_PUBLIC_KEY_FILE`, `BMC_PRIVATE_KEY_FILE`.

## M1 test results (2026-12-09, actual)

| Suite | Command | Result |
|---|---|---|
| Go unit (race) + gofmt + vet + sqlc diff | `scripts/test.sh go-unit` | Pass: auth, config, httpapi, logging, process, secrets |
| govulncheck | same | No vulnerabilities |
| PostgreSQL integration | `scripts/test.sh go-integration` | Pass, 12 tests: 3 store (incl. RLS/restore), 7 HTTP auth (CSRF/Origin, generic errors + lockout, per-IP limit, MFA + recovery + T16, site isolation + denied audit + disable, idle/absolute expiry, audit append-only), plus earlier health tests |
| Frontend typecheck, lint, Vitest | `scripts/test.sh web-unit` | Pass, 16/16 (7 new auth tests) |
| OpenAPI types current, build, npm audit | same | Pass; 0 vulnerabilities |
| Playwright (full stack via Caddy) | `scripts/test-e2e.sh` | Pass, 12/12, three consecutive runs after the logout fix |

Visual check: screenshots of login, Akun saya, TOTP setup, Pengguna, user detail and Audit in light, dark and 375 px mobile. Four issues found and fixed (login error colour, mobile table columns, TOTP key wrapping, revoke button affordance).

Bugs found by the tests and fixed:

- Logout sometimes landed on `/login?next=/overview`: the session query refetched while the route guard was still mounted. The UI now leaves the workspace before calling logout.
- A login request cancelled by the browser was logged as a 500 error; now logged at info and not answered.

## Decisions

- [ADR-0001](adr/0001-stack-and-pinned-versions.md): pinned versions; Go 1.27.5; TypeScript 5.9.3.
- [ADR-0002](adr/0002-ui-kit-from-mockup-instead-of-mantine.md): **deviation**, Tailwind + Radix from the mockup instead of Mantine; Indonesian UI text.
- [ADR-0003](adr/0003-docker-first-development-and-db-roles.md): Docker-first, secret files, four DB roles.
- [ADR-0004](adr/0004-hpke-envelope-for-bmc-credentials.md): **deviation**, HPKE-wrapped BMC envelopes (API encrypt-only), separate MFA key.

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
- Owner decisions from plan "Open decisions" remain open; none block M2.
- Login rate limit and MFA attempt counters are in memory: they reset when the API restarts and do not span several API instances (single instance in the MVP).
- Re-authentication endpoint exists but no action requires it yet; M4 (credentials) and M7 (power) will.
- The API cannot list BMC credential metadata because RLS hides those rows; M4 adds a metadata table or view without ciphertext.
- No QR code for TOTP enrolment (manual key and otpauth URI only), to avoid a new dependency; can be added if the owner wants it.

## Next: M2 (DCIM inventory)

Plan section 15.1:

- W07: sites, rooms, racks, device types.
- W08: device CRUD and import.
- W09: placement and reservation constraints (no overlapping U, enforced in the database).
- W10: SVG rack detail and history, following the mockup.
- W11: interfaces and cables.
- Gate: server and switch rack inventory fully usable; overlap, race and move-rollback tests pass.
