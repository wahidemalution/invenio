# ADR-0001: Stack and pinned versions

- Status: Accepted
- Date: 2026-12-09
- Milestone: M0 (W01)

## Context

The plan (section 2, ADR 001–004) selects a Go modular monolith, PostgreSQL,
React/Vite/TypeScript, Caddy and Docker Compose. Section 4 asks for exact
version pins recorded at bootstrap. The owner also asked that the project be
built, run and tested in Docker Compose, with Go tests CPU- and RAM-limited so
a test run cannot exhaust the development machine.

## Decision

Pinned versions at bootstrap (all stable, no alpha or beta):

| Component | Version | Where pinned |
|---|---|---|
| Go | 1.27.5 | `backend/go.mod`, `backend/Dockerfile`, `deploy/docker/tools.Dockerfile` |
| chi | v5.5.0 | `backend/go.mod` |
| pgx | v5.13.0 | `backend/go.mod` |
| Goose (library and CLI) | v3.30.2 | `backend/go.mod`, tools image |
| sqlc | v1.31.1 | tools image |
| govulncheck | v1.10.0 | tools image |
| PostgreSQL | 18.7 (alpine image) | `compose.yaml`, `compose.test.yaml` |
| Caddy | 2.11.9 (alpine image) | `deploy/docker/caddy.Dockerfile` |
| Node.js | 24.21.0 (LTS) | Dockerfiles, compose, CI |
| React / React DOM | 19.3.1 | `frontend/package.json` (exact) |
| Vite | 8.4.2 | same |
| TypeScript | 5.9.3 | same |
| React Router | 8.5.3 | same |
| TanStack Query | 5.108.7 | same |
| Tailwind CSS | 4.3.5 | same |
| radix-ui | 1.8.4 | same |
| lucide-react | 1.89.0 | same |
| Vitest | 5.1.2 | same |
| Playwright | 1.65.2 | `package.json` + `mcr.microsoft.com/playwright:v1.65.2-noble` |
| ESLint / typescript-eslint | 10.16.0 / 8.75.0 | same |
| openapi-typescript | 7.13.0 | same |

Lockfiles: `backend/go.sum`, `frontend/package-lock.json`.

Runtime base image for Go processes: `gcr.io/distroless/static-debian12:nonroot`.
Health probes use the `dcim healthcheck` subcommand because distroless has no
shell or curl.

All builds and tests run in containers. Test containers have `cpus: 2`,
`mem_limit: 2g` and `pids_limit`; Go tests also set `GOMAXPROCS=2`,
`GOMEMLIMIT=1536MiB` and `go test -p 2`.

## Version notes

- **Go 1.27.5, not 1.26.x.** Bootstrap started on 1.26.9. `govulncheck`
  reported standard-library vulnerabilities fixed only in later patches
  (GO-2026-6809, GO-2026-6859). 1.27.5 is the newest stable release and scans
  clean.
- **TypeScript 5.9.3, not 6.x or 7.x.** typescript-eslint 8.75.0 supports
  `<6.1.0` and openapi-typescript 7.13.0 requires `^5.x`. Revisit when both
  support TypeScript 7.

## Consequences

- Upgrades are explicit edits plus a passing CI run, recorded in this ADR or
  a successor.
- The host needs only Docker and Compose. `make` is optional because every
  target is a script in `scripts/`.
