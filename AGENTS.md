# AGENTS.md

Instructions for coding agents working in this repository.

## Source of truth

1. `DCIM-IPAM-Greenfield-Implementation-Plan.md`: architecture, invariants, milestones, acceptance tests.
2. `docs/adr/`: decisions and deviations made during implementation. A deviation is written as an ADR **before** it is implemented.
3. `docs/progress.md`: current milestone, work items, test results, risks, next steps. Update it at every milestone gate.

`mockup/` is the approved visual design (its Indonesian text is historical; the app is English, ADR-0015). It is a reference, not part of the application. Do not edit it.

## Hard rules

- This is a new application. Do not touch, migrate or deploy to the owner's existing DCIM.
- The existing DCIM runs on this machine as Compose project `invenio` (`/home/whd/invenio`). This repo's projects are `invenio-dcim`, `invenio-dcim-test`, `invenio-dcim-e2e`, `invenio-dcim-demo`, `invenio-dcim-drill`, `invenio-dcim-prodtest`, `invenio-dcim-load` and `invenio-dcim-canary` (real data of the owner: never reset it or delete its volumes). Never run compose here with project name `invenio`, and never act on containers, volumes or networks whose names start with `invenio_` or `invenio-` but not `invenio-dcim`.
- Never contact a real BMC, scan a network, deploy, or run a power action without explicit written authorisation from the owner. Use mock Redfish servers and synthetic fixtures (`backend/testdata/redfish/`, documentation network `192.0.2.0/24`, passwords like `FAKE_PASSWORD_1`).
- Never put real credentials in code, fixtures, logs, screenshots or commits. Secrets live in `.secrets/` (gitignored) and are read from `*_FILE` paths.
- Every BMC has its own credential. Never assume a shared password, never guess passwords.
- Never automatically retry a power action POST whose outcome is uncertain. Mark it `UnknownOutcome` and reconcile with evidence (plan section 11.1).
- Never escalate graceful to force. Power control stays off unless `POWER_CONTROL_ENABLED=true`.
- Missing data is `null`/"—", never `0`. Never synthesise hardware readings.
- Do not weaken TLS validation, auth, permissions, approvals, rack occupancy constraints or secret protections to make a test pass.

## How to run things (everything is Docker)

The host needs Docker + Compose only. `make` targets wrap the scripts below.

| Task | Command |
|---|---|
| Start the stack | `scripts/dev.sh`, then open https://localhost:9443 |
| Demo with synthetic data | `scripts/demo.sh` (rebuilds from zero, prints the login), then open https://localhost:9444; `scripts/demo.sh down` removes it |
| Go checks + unit tests | `scripts/test.sh go-unit` |
| PostgreSQL integration tests | `scripts/test.sh go-integration` |
| Frontend checks + tests | `scripts/test.sh web-unit` |
| All of the above | `scripts/test.sh` |
| Full stack + Playwright | `scripts/test-e2e.sh` |
| Production package on loopback | `scripts/test-prod.sh` |
| Backup now / prove a restore | `scripts/backup.sh now` / `scripts/restore-drill.sh` |
| Load test with mock BMCs | `scripts/load-test.sh up 500`, then `measure 300` |
| Regenerate sqlc / API types | `make generate` |

Resource limits: test containers are capped at 2 CPUs and 2 GB RAM. Go tests run with `GOMAXPROCS=2`, `GOMEMLIMIT=1536MiB`, `go test -p 2`. Keep these limits; the owner's machine must not be overloaded.

## Layout

- `backend/cmd/dcim`: single binary, roles `api|worker|collector|migrate`.
- `backend/internal/*`: one package per domain (plan section 4).
- `backend/migrations`: Goose SQL, forward-only, embedded in the binary.
- `backend/queries` → `backend/internal/store/*.gen.go` via sqlc. Do not hand-edit `.gen.go`.
- `api/openapi.yaml`: contract first. Update it before adding an endpoint, then regenerate `frontend/src/api/schema.gen.ts`.
- `frontend/src/app` (shell, routes), `features/*`, `components/ui` (from mockup), `theme/styles.css` (from mockup).

## Conventions

- Go: `gofmt`, `go vet`, table-driven tests, `slog` with sanitized attributes, errors to clients via `httpapi.WriteError` with stable codes only.
- SQL: UUID keys, `timestamptz` UTC, constraints in the database, not only in code.
- Frontend: TypeScript strict, no `localStorage` for anything sensitive (lint rule), status shown as colour + text.
- UI text is English, formatted as en-GB (ADR-0015, superseding ADR-0002's UI language); API error codes are English identifiers. User data and raw BMC messages are never translated.

## Milestone report format

At each gate report: work IDs, files changed, commands run, actual results (pass/fail/skip with evidence), known issues, next milestone (plan section 15.1).

## Branches

- Work on `develop`. It holds every milestone so far and is pushed to `origin` after each completed task, so another agent can continue with `git fetch && git checkout develop`.
- `main` changes only when the owner merges a reviewed `develop`.
- Each finished milestone gets an annotated tag (`m0`, `m1`, ...) on its last commit; compare milestones with `git diff m2 m3`.
