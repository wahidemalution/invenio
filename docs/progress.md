# Progress

Current milestone: **M8 complete** (2026-12-14), awaiting owner review. M7 (controlled power) is dropped by the owner's decision (ADR-0012). Nothing is deployed. One R640 is read by the canary since 2026-12-14.

## Milestones

| Milestone | Status |
|---|---|
| M0 Bootstrap | Done, committed `a028a7f` |
| M1 Auth and security | Done, committed `7a6991b` |
| M2 DCIM inventory | Done (2026-12-10), awaiting owner review |
| M3 IPAM | Done (2026-12-10), awaiting owner review |
| M4 Redfish onboarding | Done (2026-12-11), awaiting owner review |
| M5 Monitoring engine | Done (2026-12-12), awaiting owner review |
| M6 NOC operations | Done (2026-12-14), awaiting owner review |
| M7 Controlled power | Dropped by the owner (2026-12-14, ADR-0012) |
| M8 Production readiness | Done (2026-12-14), awaiting owner review; canary and deployment need the owner |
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

## M2 work items

| ID | Item | Status |
|---|---|---|
| W07 | Sites, rooms, racks, device types and interface templates (API and UI) | Done |
| W08 | Device CRUD, keyset pagination, CSV import (staged preview, commit, idempotency) | Done |
| W09 | Placement, move, release, reservations; overlap enforced by a GiST exclusion constraint | Done |
| W10 | SVG rack elevation, placement history | Done |
| W11 | Interfaces and cables (migration 00005, API, UI) | Done |

## M2 test results (2026-12-10, actual)

| Command | Result |
|---|---|
| `scripts/test.sh go-unit` | exit 0: mod verify, gofmt, vet, `sqlc diff` clean, race unit tests ok, govulncheck no vulnerabilities |
| `scripts/test.sh go-integration` | exit 0, run twice in a row: store, auth, inventory, httpapi all `ok` |
| `scripts/test.sh web-unit` | exit 0: 7 files, 109 tests passed (tsc, eslint, build included) |
| `scripts/test-e2e.sh` | exit 0: 28 passed (12 smoke, 8 cables, 8 inventory) |

Covered by integration tests: overlap rejection, 4-way concurrent placement and cable races (exactly one wins), move rollback, tenant/site isolation (T03), rack shrink and archive guards, reservations and lazy expiry, import idempotency (T13/T18), dry run, audit coverage, database constraints with the service bypassed, cable completeness enforced by a deferred trigger, and migration from the M1 schema with existing rows (`TestMigrateFromPriorSchemaKeepsData`).

Found while running e2e (fixed): the move dialog said "dipasang" instead of "dipindahkan" in the preview because the dry run returns `kind: null`; the unit-test mock had hidden it. The e2e specs now grant `e2e.admin` the `inventory_admin` role first, because the bootstrap administrator is a security admin only (separation of duties).

Not done or not verified:

- Dark mode of the new pages was not inspected; contrast checker was not run on the new CSS.
- Playwright has run only at 375px for overflow, with no screenshots reviewed for the connections page.
- The migration-from-prior-schema test covers 2 to 5, not a production-sized dataset.

## M2 decisions and deviations

[ADR-0005](adr/0005-m2-schema-simplifications-and-sync-import.md): no `active` flag on placements, constrained site copies, synchronous import commit, device types writable only with global permission, cables within one site.

## M2 risks and open items

- Device types and manufacturers are global, so only a global `inventory.write` holder can edit them. A site-scoped inventory admin cannot.
- Import commit is synchronous (max 500 rows, 1 MiB). Larger imports need the worker in a later milestone.
- The rack list computes free units as height minus used minus reserved, which can be understated when a half-depth device and a reservation share a unit on different lanes. The rack detail page uses the exact `free_u` from the API. Add `free_u` to the list endpoint if exact numbers matter.
- Interface `enabled` is intended state set by an operator. Observed link state is not recorded until M5.
- Device picker in the cable dialog shows the first 50 matches without paging.
- No GitHub remote CI run yet (still true from M0).

## M3 work items

| ID | Item | Status |
|---|---|---|
| W12 | VRF (explicit default row), prefix, address, VLAN schema and API; interface VLAN membership | Done |
| W13 | Allocator, address binding to interfaces (BMC IP linked to inventory), utilization, UI | Done |

## M3 test results (2026-12-10, actual)

| Command | Result |
|---|---|
| `scripts/test.sh go-unit` | exit 0: gofmt, vet, `sqlc diff` clean, race unit tests ok (incl. `internal/ipam`), govulncheck no vulnerabilities |
| `scripts/test.sh go-integration` | exit 0 (store, auth, inventory, httpapi ok); the IPAM suite ran green on repeated runs |
| `scripts/test.sh web-unit` | exit 0: 9 files, 159 tests passed |
| `scripts/test-e2e.sh` | exit 0: 37 passed (12 smoke, 8 cables, 8 inventory, 9 IPAM) |

Covered: T10 (unique per VRF, duplicate allowed across VRFs, canonical input, parent containment), T11 (24 concurrent allocations without duplicates; allocation racing manual creates), T12 (IPv6 /32 utilization exact as decimal strings, no enumeration), hierarchy re-parenting when an intermediate prefix is created, network/broadcast/anycast and /31 /32 /127 /128 rules, database constraints with the handlers bypassed, BMC address bound to the device's `bmc` interface and visible in the interface list, site isolation including global objects, VLAN uniqueness and one untagged VLAN per interface, migration from the M2 schema with the default VRF.

Independent review: a separate agent read the first M3 commit and reported 11 defects. All were traced and fixed in the follow-up commit, each with a regression test: a site writer could take over global addresses by carving a prefix out of a global one (now 403); several answers leaked other sites' prefixes (parent ids, address creation, counts); an address could be bound to a device being archived (race, now closed with a shared device lock); interface lists silently cut VLANs and addresses at a fixed limit (limit removed); parent utilization could exceed 100%; crafted cursors gave 500; unbinding an address of a global prefix gave a misleading 404. One bug found by my own run: a deadlock between the allocator and manual creates (prefix row lock mode changed to `FOR NO KEY UPDATE`).

Also fixed earlier in the milestone from e2e: the spec assumption that templates are applied by hand (they are copied when the device is created).

Not done or not verified:

- Dark mode of the IPAM pages was not inspected; screenshots at 1280px and 375px of prefixes, addresses and VLANs were reviewed and looked correct.
- The archive-versus-bind race test is probabilistic (12 rounds); it passes but cannot prove absence of the race. The fix follows from the lock order (device `FOR SHARE` versus archive `FOR UPDATE`).
- No IPAM CSV import and no DHCP/DNS/route integration (out of MVP scope, plan section 5.2).

## M3 risks and open items

- One accepted oracle (ADR-0006): VRFs are shared, so creating a prefix that collides with an unreadable one answers 409. Tenants that must not learn about each other need separate VRFs.
- Site-scoped users cannot allocate from global prefixes; use site prefixes for self-service.
- Prefix and address deletion is refused while children or addresses exist (no cascade), so reorganising a tree means deleting leaves first.
- `row_version` of prefixes and addresses is not bumped when creating an intermediate prefix re-points them.

## M4 work items

| ID | Item | Status |
|---|---|---|
| W14 | Endpoint and trust policy: approved management CIDRs per site, IP-only targets, CA or SPKI pin (no TOFU, no skip-verify), states and monitoring gate | Done |
| W15 | Unique credential per BMC (HPKE envelope, API encrypt-only), replace/supersede, CSV preview and commit with staged envelopes | Done |
| W16 | Scope-checked TLS transport (dial-time recheck, no proxy, no redirects, timeouts, body cap), Redfish session manager | Done |
| W17 | Capability and identity discovery, identity rule, review flow; collector job runner with lease and fence | Done |
| W18 | Generic and Dell (iDRAC 8/9) adapters, synthetic fixtures, mock BMC (tests and e2e only) | Done |

Plan and decisions: [M4 plan](superpowers/plans/2026-12-11-m4-redfish-onboarding.md), [ADR-0007](adr/0007-m4-redfish-onboarding-scope.md) (Accepted). Runbook: [BMC onboarding](runbooks/bmc-onboarding.md).

## M4 test results (2026-12-11, actual)

| Command | Result |
|---|---|
| `scripts/test.sh` (go-unit, go-integration, web-unit) | exit 0: gofmt, vet, `sqlc diff`, race unit tests, govulncheck no vulnerabilities; integration store, auth, inventory, httpapi, collector ok; web 10 files, 172 tests |
| `scripts/test-e2e.sh` | exit 0: 45 passed (37 earlier + 8 BMC against three mock BMCs on 192.0.2.0/24) |

Covered: T14 (three BMCs, three credentials, each login with its own), T15 (one wrong password fails only that endpoint, one login attempt, no retry), T16 (no plaintext in any table, response or log after enrol and replace), T17 (tampered envelope fails closed before any request), T18 (CSV preview/commit, reimport without duplicates, cancel and expiry revoke staged envelopes), T20 (changed pin fails closed and turns monitoring off), T23 (multi-system needs review), stale job discarded after an edit, expired lease reclaimed once and the old owner fenced out, malicious Redfish links refused, site isolation (404) for endpoints, jobs, CIDRs and imports.

Independent review: a separate agent (most capable model) reviewed the whole milestone and reported 3 Important and 3 Minor findings. Fixed, each with a test that failed first: an import upload could name a second site after the permission check and preview another site's devices and CIDRs (fields after the file are now refused); a test result was dropped when monitoring was toggled during the test, leaving a failed BMC `ready` (the target fence is now the endpoint's last job; an unapplied result ends the job `stale`); an oversized BMC answer left the job running until a second discovery (now fails at once with `result_invalid`); an expired job reported `elapsed_ms` 0 instead of null (re-graded to Important under the missing-data rule). Deferred minors: lock order between edits and the collector can deadlock (one side is aborted); some plaintext password copies cannot be zeroed; two parallel previews of the same file report the second as `endpoint_exists`.

Skipped: **T61 (read-only lab test against a real BMC)**. No written authorisation from the owner; no real BMC was contacted.

## M4 decisions and deviations

- ADR-0007 (written before implementation): CIDR allowlist instead of discovery, IP-only targets, CA or pin trust, one test-job queue with fencing, CSV staging with `staged` envelopes.
- Migration 00008 adds `bmc_secret_transition`, a narrow `SECURITY DEFINER` function: RLS hides BMC envelopes from the API role, so the API changes their status only through it (staged→active/revoked, active→superseded/revoked).
- Expired CSV previews are swept by the API process (every minute and on access), not the collector, which has no write access to envelopes.
- Every other ruling is listed in the milestone report.

## M4 risks and open items

- A 5,000-row CSV preview takes about 20 s in one transaction (each row seals a password and runs several lookups).
- Polling of health, sensors and logs is M5; M4 only tests, discovers and records capabilities.
- Control credentials (`bmc_control`) and power actions were planned for M7, which is dropped (ADR-0012).
- DNS names as BMC targets are not supported (IP only).

## M5 work items

| ID | Item | Status |
|---|---|---|
| W19 | Durable poll schedules per endpoint and group, lease and fence, per-site cap, backoff, 15 min auth pause, one session per endpoint, heartbeats | Done |
| W20 | Component inventory with append-only change log, partial-inventory rule, suspected missing after two complete runs, replacement by serial | Done |
| W21 | Partitioned raw samples, 5m/1h rollups with covered time and trapezoid energy, retention 14/90/365 days | Done |
| W22 | Event log ingestion with fingerprint dedup, host power transitions only between fresh known states, read API, Kesehatan tab and pages | Done |

Plan and decisions: [M5 plan](superpowers/plans/2026-12-12-m5-monitoring-engine.md), [ADR-0008](adr/0008-m5-monitoring-engine-scope.md). Runbook: [monitoring](runbooks/monitoring.md).

## M5 test results (2026-12-12, actual)

| Command | Result |
|---|---|
| `scripts/test.sh` (go-unit, go-integration, web-unit) | exit 0 after the review fixes: gofmt, vet, `sqlc diff`, race unit tests, govulncheck no vulnerabilities; integration store, auth, inventory, httpapi, collector ok; web 11 files |
| `scripts/test-e2e.sh` | exit 0 after the review fixes: 51 passed (45 earlier + 6 monitoring against the iDRAC9 mock, including dark theme) |

| Test | Status |
|---|---|
| T24 fenced writer, T25 timeout isolation, T31 host off/BMC reachable, T32 unreachable keeps last known, T33 missing reading is null / explicit 0 stored, T34 300 W × 24 h = 7.2 kWh, T35 gaps not integrated, T37 event dedup and id reuse, T38 power transition with both times, T39 no reboot inferred | Pass (collector, monitoring and httpapi tests) |
| T26 DIMM critical with evidence, T27 partial inventory, T28 suspected missing, T29/T30 replacement and drive/volume separation | Pass for detection and storage; the alert halves of T26 and T28 passed in M6 |

Independent review: a separate agent (most capable model) reviewed the whole milestone: 1 Critical, 5 Important, 6 Minor. Fixed, each with a test that failed first: switching monitoring off and on reset the poll fence, so every later snapshot write was refused as older and host state froze as stale (fences now come from one global sequence, migration 00011); a BMC that stopped answering while its chassis was read was recorded as a fresh "unsupported" telemetry success; an unreadable second chassis marked PSUs and fans complete (would lead to false "suspected missing"); newest-first event logs over 200 entries lost the newest events; the rollup grace (2 min) was shorter than the energy gap plus poll deadline (now 4 min); the collector did not wait for the poller to log out of BMC sessions before shutdown. Deferred minors are listed in the milestone report.

## M5 decisions and deviations

- ADR-0008 (written before implementation): four groups with fixed intervals, freshness computed on read, per-category completeness, daily partitions with SECURITY DEFINER partition functions, sync limited to once per 60 s.
- Migration 00010 replaces `monitoring_drop_partitions`: samples of a deleted endpoint no longer keep their day (found while gating, with a regression test).
- Migration 00011 adds `poll_fence_seq`: poll fences are global, so recreated schedules never reuse a fence (review fix).
- Poll concurrency reuses `COLLECTOR_WORKERS`; new setting `COLLECTOR_POLL_SITE_CAP` (default 10).
- Every other ruling is listed in the milestone report.

## M5 risks and open items

- Rollups run one query per (series, bucket); fine for hundreds of endpoints, to be batched before thousands.
- NIC, PCIe and firmware inventory are out of scope (ADR-0008).

## M6 work items

| ID | Item | Status |
|---|---|---|
| W23 | Overview with active alerts, host health (stale shown apart) and monitored power with coverage; alert and power pages; live updates over SSE with 15 s polling as fallback | Done |
| W24 | Alert engine in the worker (10 rules, evaluated every 30 s), acknowledge and resolve with history and audit, maintenance windows that label alerts and never stop collection, per-site thresholds | Done |
| W25 | Power and thermal history for 1 h to 30 days, energy estimate with coverage, site and rack totals | Done |

Plan and decisions: [M6 plan](superpowers/plans/2026-12-12-m6-noc-operations.md), [ADR-0009](adr/0009-m6-noc-operations-scope.md). Runbook: [alerts](runbooks/alerts.md).

## M6 test results (2026-12-14, actual)

| Command | Result |
|---|---|
| `scripts/test.sh` (go-unit, go-integration, web-unit) | exit 0 after the review fixes: all Go unit and integration packages ok; web 13 files, 210 tests |
| `scripts/test-e2e.sh` | exit 0 on the review fixes: 58 passed (51 earlier + 7 NOC against the mock BMCs), including dark theme and 375 px |

| Test | Status |
|---|---|
| T26 DIMM critical opens one alert with slot, serial and URI; T28 suspected missing opens a warning without an invented cause | Pass (alert halves) |
| T36 site power sums one fresh reading per device and shows coverage, never 0 W for a missing one | Pass (`TestSitePowerCoverage`) |
| T40 maintenance suppresses the label, not collection | Pass (`TestMaintenanceSuppressesNotCollection`) |
| T41 alert lifecycle: no duplicates, acknowledge keeps evaluating, stale data never resolves, two fresh healthy reads do, recurrence is a new alert | Pass (`TestAlertLifecycleAckRecover`) |

Independent review: a separate agent (most capable model) reviewed the whole milestone: 0 Critical, 7 Important, 9 Minor. All 7 Important findings were fixed, each with a test that failed first: one `data_stale` alert per device after a collector outage; alerts of removed parts that nobody could close; empty slots reported as missing; one alert with a long title stopping every evaluation; alerts of unmonitored or archived BMCs staying active for ever; per-site thresholds ignored; sensor history hidden once a BMC had been silent for 24 hours. Deferred minors are listed in the milestone report.

## M6 decisions and deviations

- ADR-0009 (written before implementation, refined by the review): state-based evaluation instead of an outbox, in-app notification only, SVG charts instead of ECharts, SSE fed by PostgreSQL LISTEN/NOTIFY.
- Migration 00012 adds alerts, history, maintenance windows and settings; 00013 stores the time of the last finished evaluation, so the UI can say that evaluation stopped.
- `partition_missing` and SMTP/webhook delivery moved to M8.
- Every other ruling is listed in the milestone report.

## M6 risks and open items

- Nobody is notified outside the application; the owner must choose a mail relay or webhook (M8).
- Thresholds have no screen; they are changed in `alert_settings`.
- A BMC that never answered usefully (always a protocol error) opens no alert; the device's Kesehatan tab shows the error.
- The live stream was tested through this repository's Caddy only, not through another reverse proxy.

## After M6, at the owner's request (2026-12-14)

| Item | Status |
|---|---|
| Energy ledger per server, rack and day; reports per day, week, month and year with Excel; power history on the overview; recent activity; site filter (ADR-0010) | Done |
| Rack page redesign from `redesign-advice/racks-page`: summary strip, elevation beside the device list, one shared selection, placing a device from the rack page | Done |
| Measured input current (ampere) per power supply, server and rack (ADR-0011) | Done for BMCs that report it over Redfish |

Results on the final code:

| Command | Result |
|---|---|
| `scripts/test.sh` | exit 0: Go unit and PostgreSQL integration pass, 228 frontend tests |
| `scripts/test-e2e.sh` | exit 0: 65 passed in 17.9 minutes (the energy report test alone waits about 14 minutes for real 5-minute buckets) |

Deviations from the redesign brief: ampere leads only where the BMC measures
it, otherwise watts lead; UI text is Indonesian (ADR-0002); the primary button
is "Pasang perangkat" because it places an existing device.

Open items:

- R630 (iDRAC8) has no current reading in its Redfish Power resource. SNMP may
  have it; adding SNMP needs the owner's decision and an ADR.
- R620, R720 (iDRAC7) and R730 have not been checked. The plan names only
  iDRAC8 and iDRAC9.
- The standard `InputCurrentAmps` path is tested with synthetic data only.
- Energy of a server counts from the first whole 5-minute bucket after it is
  placed in a rack, so up to 5 minutes are missing at each placement.
- The Excel file is checked for valid structure, not opened in Excel itself.

## Decisions

- [ADR-0001](adr/0001-stack-and-pinned-versions.md): pinned versions; Go 1.27.5; TypeScript 5.9.3.
- [ADR-0002](adr/0002-ui-kit-from-mockup-instead-of-mantine.md): **deviation**, Tailwind + Radix from the mockup instead of Mantine; Indonesian UI text.
- [ADR-0003](adr/0003-docker-first-development-and-db-roles.md): Docker-first, secret files, four DB roles.
- [ADR-0004](adr/0004-hpke-envelope-for-bmc-credentials.md): **deviation**, HPKE-wrapped BMC envelopes (API encrypt-only), separate MFA key.
- [ADR-0007](adr/0007-m4-redfish-onboarding-scope.md): **deviation**, M4 onboarding scope (CIDR allowlist, IP-only, CA or pin, job queue, CSV staging).
- [ADR-0008](adr/0008-m5-monitoring-engine-scope.md): M5 monitoring engine scope.
- [ADR-0009](adr/0009-m6-noc-operations-scope.md): **deviation**, M6 NOC operations (no outbox, in-app notification, SVG charts).

## Incident during M0

On 2026-12-09 at 13:42 WIB the first `scripts/dev.sh` run used Compose project name `invenio`, which is also the owner's existing DCIM (`/home/whd/invenio`). Compose replaced the existing app's `postgres` container with this repo's container, which mounted a leftover volume (`invenio_pgdata`, not the live data). The existing database shut down cleanly; its data in `/home/whd/invenio/data/postgres` was not modified. With the owner's approval it was restarted at 14:30 WIB using `docker compose up -d --no-deps postgres` from `/home/whd/invenio`, and the app connected again (about 48 minutes of database downtime).

Corrective actions:

- Project names changed to `invenio-dcim`, `invenio-dcim-test`, `invenio-dcim-e2e`; image names prefixed `invenio-dcim`.
- Default host port changed from 8443 to **9443** (the existing app publishes 8443).
- AGENTS.md now forbids the `invenio` project name and acting on the existing app's resources.
- The leftover volume `invenio_pgdata` (created 2026-10-16, not used by the current existing app) was mounted by this repo's postgres for about 3 minutes. It was left in place for the owner to inspect.

## Risks and open items

- `make` is not installed on the development host; scripts in `scripts/` work without it.
- CI has not run on GitHub yet (remote `origin` exists; `develop` is pushed there).
- Docker DNS inside builds on this WSL host times out intermittently; builds may need a retry.
- Production compose is exercised on loopback only (`scripts/test-prod.sh`), never on a real host.
- Owner decisions from plan "Open decisions" remain open; none block M2.
- Login rate limit and MFA attempt counters are in memory: they reset when the API restarts and do not span several API instances (single instance in the MVP).
- Re-authentication endpoint exists but no action requires it. Owner's decision: ask for the password again before credential, role and password changes? ([security review](security-review.md), finding 10)
- No QR code for TOTP enrolment (manual key and otpauth URI only), to avoid a new dependency; can be added if the owner wants it.

## M8 work items

| ID | Item | Status |
|---|---|---|
| W29 | Encrypted daily backup, restore into an empty database, restore drill, platform alerts, notifications by webhook and email (off until configured), page **Sistem**, runbooks (ADR-0013) | Done |
| W30 | Load test with 500 and 1,000 mock BMCs, faults and failure injection: [load report](load-report.md) | Done: 500 and 1,000 mock BMCs polled on time; defaults fit about 150 servers |
| W31 | [Security review](security-review.md), [permission matrix](permission-matrix.md), [compatibility matrix](compatibility-matrix.md) | Done; no hardware verified |
| W32 | [Release and canary checklist](release-checklist.md), [deployment runbook](runbooks/deployment.md) | Written; the canary needs the owner |

## M8 test results (2026-12-14, actual)

| Command | Result |
|---|---|
| `scripts/test.sh` | pass: 171 top-level Go tests (0 skipped), 237 frontend tests, `govulncheck` and `npm audit` without findings |
| `scripts/test-e2e.sh` | 67 of 67 passed in 18 min. Its images were built just before migration 00018; the changed query is covered by the integration tests, the load test and the demo |
| `scripts/test-prod.sh` | 12 of 12 checks |
| `scripts/restore-drill.sh` | passed in 32 s, also with the keys from a separate directory. Refused as intended: missing key, wrong SHA-256, live stack (left untouched) |
| `scripts/load-test.sh` | [load report](load-report.md) |
| Demo | rebuilt; 20 pages opened without console errors or overflow at 390 px |

## Device page redesign (2026-12-14)

Status strip on every tab (power, hardware health, BMC, measured current), compact facts, tabs and health views in the address. Kesehatan is split into Ikhtisar, Sensor & tren, Komponen, Event & riwayat. Frontend only: no API, permission or collector change.

| Command | Result |
|---|---|
| `scripts/test.sh web-unit` | pass: 253 tests, lint, types, build, `npm audit` |
| `scripts/test-e2e.sh` | first run 63 passed, 1 failed, 3 not run: the test looked for a renamed link. After correcting the test, smoke, stage 2 and stage 3 passed 37 of 37, so each of the 67 tests passed once, not in one run |

## Simple records, ampere first (2026-12-16, ADR-0014)

The owner wants a simple record: devices per rack, issues and measured ampere per device, total ampere per rack, and IPAM as IPMI/Internet/Lokal networks with the IPs each device uses. Plan: `docs/superpowers/plans/2026-12-16-simple-ampere-first.md`.

| Work | Result |
|---|---|
| Menu | Ikhtisar, Rack, Perangkat, Jaringan IP, Alert, Pengaturan. Ten screens hidden, still reachable by URL |
| Power summary | `open_alerts` per rack, site, total and server |
| Ikhtisar | "Ampere per rack" table first (A, "x dari y server terbaca", issues); headline stat is measured current, watts as foot; the power chart stays on Daya & Termal |
| IPAM | migration 00019: `ip_addresses.device_id`, kept in step with the interface and site by a trigger; API `device_id` on create/update; prefix "Jenis jaringan"; "Lihat IP" shows the used IPs with their device, add and edit there |

| Command | Result |
|---|---|
| `scripts/test.sh go-unit` + `go-integration` | pass (new: open alerts, address device constraints, address bound to device) |
| `scripts/test.sh web-unit` | pass |
| `scripts/test-e2e.sh` | see below |

Known limit: R630/R620/R720/R730 report no current over Redfish, so rack totals count only servers that do, and say how many.

### Monitoring menu restored (2026-12-17, ADR-0014 amendment)

The owner asked for the monitoring screens back. Kesehatan, Daya & Termal,
Laporan Energi and Event Log are in the Monitoring menu again; the overview
stays ampere-first. Test: `src/app/app.test.tsx` menu order (RED, then GREEN).

### Ampere chart on the overview (2026-12-17, ADR-0014 amendment)

"Ampere dari waktu ke waktu" on the overview: summed `current_a` per bucket for
all racks or one rack, with the servers read per point.
`GET /api/v1/monitoring/current/history` (same ranges and scope rules as power
history). Tests: `TestCurrentHistory` (RED 404, then GREEN),
`overview.test.tsx` chart, rack filter and empty state (RED, then GREEN).
Fix found in the demo click-through: a line that differs only by float
rounding (1.82 vs 1.8200000000000003) gave the axis no height and drew NaN;
`niceTicks` now treats it as flat (test in `power.test.tsx`, RED then GREEN).
This also affected the power and device charts.

### Demo with five datacenters (2026-12-17)

`scripts/demo.sh` now seeds TVI Biznet, DCI, NEX, EDGE2 and DTP (all marked
"(demo)"), five racks each, a PDU, a switch and five Dell servers per rack
(175 devices). Each DC has an IPMI (/27 of 198.51.100.0/24), Internet (/27 of
203.0.113.0/24) and local (10.N.10.0/24) network; every server has its IPs
bound to it. One server per rack has a mock BMC (25 mocks, about 4 MB each):
R640/iDRAC9 in racks 1-4 (ampere), R630/iDRAC8 in rack 5 (no ampere; DCI's
reports a critical DIMM). The new mock flag `-load` scales only the mock's
power and current readings, so racks differ (`TestScaleLoad`, RED then GREEN).
Checked: 25 endpoints ready, ampere from 20, whole demo about 370 MB RAM.

Changed 2026-12-28: racks per datacenter now match production (DCI 5, DTP 2,
EDGE2 2, NEX 7, TVI 7: 23 racks, 161 devices, 26 monitored servers). Every rack
has an R640 mock that reports ampere, so every rack is in the ampere report;
rack 5 of DCI, NEX and TVI also has an R630 mock without ampere. TVI and NEX
use a /26 IPMI network. Known limit: a mock BMC makes a new certificate on
every start, so after a computer restart the demo must be rebuilt.

### Rack ampere limit (2026-12-17, ADR-0014 amendment)

Migration 00021 adds `racks.rated_current_a` (check: above 0, at most 1000).
Rack API create/update/list and the power summary per rack carry it. The rack
form has "Batas arus (A)" (comma or dot) instead of watts. The rack list gains
an "Arus" column (measured ampere, share of the limit, servers read); the
overview and the rack page show the share too, warning from 80%, critical
from 100%. Tests: `TestRackCurrentLimit`, `TestSitePowerCoverage` limit
assertions, `forms.test.ts`, `power.test.tsx`, `overview.test.tsx`,
`pages.test.tsx` (each RED, then GREEN).

### English user interface (2026-12-17, ADR-0015)

The app is English only, following the owner's handoff
(`redesign-advice/invenio-english-translation-handoff.md`). ADR-0015 replaces
ADR-0002's UI language; AGENTS.md says so. What changed:

- Frontend: every screen, dialog, error message (`auth/messages.ts`, values
  only), accessible name and chart text, hidden screens included. `lang="en"`,
  numbers and dates in en-GB ("19.08 A", "1 Dec 2026"); the time zone stays
  and prints as "GMT+7". Real singular/plural ("1 of 1 server reporting").
  CSS selectors that named tables by their old labels follow the new ones.
- Backend: collector alert titles and the automatic resolve reasons,
  notifications ("2 new alerts, 1 resolved alert"), the Excel energy report
  (sheet "Energy", file `energy-...xlsx`), the notification-channel resolve
  text in `operations.sql` (sqlc regenerated). Alerts already stored in
  Indonesian are shown in English on read by `alerts.DisplayTitle` (exact old
  templates per rule; unknown text unchanged; the database is not rewritten).
- Demo seed and `scripts/canary-add-server.py` prompts (not run).

Indonesian left on purpose: user data (names, reasons, notes), raw BMC
messages, the legacy template table in `backend/internal/alerts/legacy.go`,
CSV import still accepting `ya`/`tidak`, the URL `/ganti-password`,
`mockup/` and historical docs.

Checks: `scripts/test.sh go-unit` and `go-integration` pass (new
`TestLegacyAlertTextShownInEnglish`, legacy formatter unit tests, Excel sheet
test); `web-unit` 278/278, build, 0 vulnerabilities; e2e 68/68 (first run 6
failed: three locators matched two English names, fixed with `exact`; the
logout test raced the logout request and now waits for it, which also made the
two viewer tests run). Demo rebuilt; all 20 screens checked in a browser:
English headings, no Indonesian app text, no horizontal overflow, no console
errors.

### Split editor (2026-12-17, ADR-0016)

- Create/edit dialogs open as a wide split editor: read-only preview left, form right, fixed header and footer. Below 900 px the panes stack (form first); below 640 px the editor fills the screen with 44 px footer buttons.
- One close guard: Cancel, Close, Escape and outside click ask "Discard your changes?" when the form is dirty; busy blocks closing.
- Migrated: device, rack, install/move (real rack drawing, confirm still waits for the server dry run), site, room, device type, interface, interface VLANs, prefix, allocate, IP address, VRF, VLAN, cable create/edit, BMC enrol/edit/rotate, management network, BMC identity review, maintenance window, create user. Confirmations, password/MFA, alert ack/resolve and imports stay compact.
- Previews use only the draft and data already loaded: no invented counts or readings, "—" when missing. BMC and user previews never contain passwords, usernames, PEM or fingerprints; dirty state uses only a "secret field has text" flag.
- Fixed on the way: unticking "Release from device now" on an IP address no longer sends a device picked before the release (test written first, seen failing).
- Evidence: `scripts/test.sh web-unit` 327/327 (24 files), build OK, 0 vulnerabilities; `scripts/test-e2e.sh` 68/68 (15.0 min); demo click-through of 11 editors in light and dark at 1440 and 390 px: all open, page and editor overflow 0, console clean.

### Device status, hostname and site change (2026-12-17, ADR-0017)

- Status follows installation and hostname: Planned (not in a rack), Threshold (installed, no hostname), Active (hostname assigned), Offline (set by an operator with a reason). Archive stays Decommissioned.
- Hostname: assigned after installation (0U types any time), fully qualified, unique among live devices; releasing a device from its rack clears it. Devices list shows a Hostname column ("—" when empty) and searches it.
- Change site: allowed while the device has no rack placement, BMC, cable, IP address or site VLAN; otherwise 409 `device_site_locked` names the blockers. Interfaces move along (FK `ON UPDATE CASCADE`).
- Device history (new table `device_history`) records hostname, status and site changes with actor, reason and cause; shown on the Location & history tab.
- Migration 00022 converts existing rows: maintenance → offline, active/planned in a rack → threshold, active not in a rack → planned; each change logged with cause `migration`. Energy coverage counts threshold and active as in service.
- Lifecycle is no longer accepted on create/edit; CSV import accepts only empty or `planned`.

### Credential vault (2026-12-23, ADR-0018, branch `feature/credential-vault`)

- BMC passwords moved out of the application's database into a separate container `vault` with its own database, key, networks and backup. No port of it is published.
- Settings → Credential Vault: store a credential by label (e.g. `DL-RW121`), see which device and serial uses it, its last login and the vault's own log. Choose it in Add device or Register BMC. One credential works for one device only, enforced in both databases.
- The API can store a password but not read one. The collector gets one password per login over mutual TLS, and only for the address and certificate it was stored with.
- Production: Caddy cuts off addresses outside `ALLOWED_CLIENT_CIDRS`, which is now required.
- Four new alert rules; key change, certificate renewal and import of existing passwords are scripts ([runbook](runbooks/credential-vault.md)).
- The canary is untouched. It needs the import when the owner upgrades it.
- Evidence (2026-12-23): `go-unit` pass; `go-integration` all 7 packages pass (one run before it failed 3 tests because the shared test server ran out of 100 connections; it now allows 300); Vitest 361/361; `scripts/test-e2e.sh` 74/74 (18.2 min), then smoke and stage 4 again 26/26 after the last page changes; `scripts/test-prod.sh` pass, run before those page changes.
- Proven once on a throwaway stack: upgrade from `develop` with two mock BMCs (2 of 2 passwords moved, old copies deleted), key change, certificate renewal, vault stopped (test waits, change refused with 503) and back, restore drill of both databases, no password in any log.
- List and form (2026-12-23): one form edits label, address, certificate and login; the same three icons on every row; numbered pages of 20. The add form no longer asks for a site: it follows from the approved network that contains the address (ADR-0018, decision 3). Results: go-unit pass, httpapi integration pass, Vitest 373/373, Playwright smoke + stage4 27/27. The full browser suite was not repeated after this change.
- Sidebar by work (2026-12-23, [ADR-0019](adr/0019-sidebar-by-workflow.md)): four groups that can be collapsed, My Account in the account menu, Audit shown as Audit Log; routes and permissions unchanged. Results: Vitest 378/378, Playwright smoke + stage4 + stage8 29/29, all 16 menu items clicked on the demo, light and dark, 390 to 1920 px. One unexplained Vitest failure in an earlier run did not come back in the next full run.
- The full browser suite passed after the sidebar change: 75/75 (18.1 min).
- BMC Connections in two tabs (2026-12-23): Endpoints (numbered pages of 15, continuous row numbers, search, site and connectivity filters) and Management Networks (search, site filter, revoke behind a confirmation). `GET /bmc/endpoints` gained `page`, `q`, `connectivity`, `total` and `registered`; cursors still work. Results: go-unit pass, httpapi integration pass, Vitest 389/389, Playwright smoke + stage4 28/28, clicked through on the demo in light and dark, 390 to 1920 px.
- Audit Log (2026-12-23): numbered pages of 20, search (actor, action, IP address, names in details) and From/To dates as whole days of the display timezone. `GET /audit` gained `page`, `q`, `q_action`, `from`, `to` and `total`; the caller's scope applies before search and count. Results: go-unit pass, httpapi integration pass, Vitest 393/393, Playwright smoke + stage4 28/28, clicked through on the demo, 390 to 1920 px. The full browser suite was not repeated after this and the BMC Connections change.
- Event Log (2026-12-23): severity buttons with real counts, search (device, message, code), site, device, date range on event or received time, explicit sort, numbered pages of 15 and a read-only detail panel; font sizes unchanged. The page now sorts by event time (before: by arrival, while showing the event time); an unknown event time comes last. `GET /monitoring/events` gained `page`, `device_id`, `q`, `time`, `from`, `to`, `last_hours`, `sort`, `total` and `counts`; without `page` it answers as before. Page 1 refreshes by itself, later pages stand still. Limits: pages use OFFSET, so new events can shift later pages until a refresh, and no index was added for the event-time order. Results: httpapi and store integration pass, Vitest 403/403, every control clicked on the demo, light and dark, 390 to 1920 px, contrast at least 5.51, go-unit pass, full browser suite 76/76 (18.1 min; the phone pager line break came after its build and was measured on the demo). This run also covers the BMC Connections and Audit Log changes.
- Energy Reports (2026-12-23): Excel button beside the title, filters in one row, a line chart that switches between reported energy and time coverage, totals and details with their own search, order and numbered pages of 15; the rack page shares it. No API change: the report already returns every row (at most 10,000), so search and pages work on complete data. Periods without records are gaps, never 0; the chart is the project's own SVG, no Recharts was added. Font sizes measured the same before and after at 1440 and 390 px. The demo has one recorded day, so the multi-day line was checked with synthetic data in the test browser only. Results: Vitest 410/410 (one earlier run had two failures while the browser suite ran beside it: a wait in the Event Log test and one not identified; both passed on the repeat), Playwright smoke + stage4 + stage6 36/36, clicked through on the demo, light and dark, 390 to 1920 px. No Go code changed; the full browser suite was not repeated.
- Power & Energy (2026-12-23, ADR-0020): Power & Thermal and Energy Reports are one menu item with the tabs Live and
  Energy report. The site applies to both tabs, filters are kept in the address, `/monitoring/energy` redirects. API,
  calculations and the Excel file are unchanged. Results: Vitest 416/416, full browser suite 76/76, tsc and lint clean,
  clicked through on the demo, 390 to 1920 px, light and dark. No Go code changed.
- Ampere per PSU on the Live tab (2026-12-23, ADR-0021): each rack shows PSU A, PSU B, A+B, its limit and how many servers
  report current, and opens to its servers. One chart in the style of the energy report switches
  between current and power; range, site, rack and device filter the whole tab. `GET /monitoring/power` gained `amps_a` and `amps_b`. The device chart starts
  with ampere. Open: a limit shared by two racks, and the ampere source for servers
  whose iDRAC reports none (the R630 seen so far) and for switches; reading PDUs needs the owner's decision.
  API, 421 frontend and 76 browser tests pass.
- Ampere report (2026-12-23, ADR-0022): Power & Energy → Reports opens on Current (A): dates down, racks across with A, B, A+B
  and the limit, one table per site, highest or average, coloured from 80% and 100% of the limit, with an Excel file in the same
  layout. One rack also shows its servers. `current_daily` (migration 00024) keeps the record permanently and is filled from
  the stored 5-minute readings. The kWh report uses the same layout instead of one long list.
  Results 2026-12-28: Go unit and integration exit 0, no known vulnerabilities, Vitest 428/428, browser suite 76/76. The Excel
  file is checked as well-formed XML, not opened in Excel.
- Power & Energy redesign (2026-12-28, ADR-0023): Live shows current, power, racks at or over the limit and servers reporting
  current above one history and a rack table with search, status, order and page size. Reports has one filter panel, four figures
  about its completeness, a notice for running or missing periods, and foldable tables per site or the same records as rows.
  A failed refresh keeps the last values and says so; a failed Excel download is shown. No API or Go change. The API gives no
  sample time for the latest total, so the page shows when it last asked.
  An independent code review found 7 defects, all fixed.
  Results 2026-12-28: Vitest 448/448, no known vulnerabilities, browser suite 76/76 for the page itself. The rack header of the
  ampere tables (limit above A+B, name centred, full width) came after that run; it was clicked through on the demo at six sizes.
- Infrastructure lists (2026-12-28, ADR-0024): Sites & Rooms, Racks, Devices, IP Networks and Device Types share one layout with a
  filter row, a count and one table. Rooms open under their site, racks show an occupancy bar and current against the limit,
  prefixes keep Edit and Delete in a menu. Font sizes are unchanged. Devices has numbered pages of 20: `GET /api/v1/devices` takes
  `page` and returns `total`. Results 2026-12-28: Go unit tests pass, 218 Go integration tests, Vitest 464/464, no known
  vulnerabilities, browser suite 76/76.
- Parts (branch `feature/parts`, ADR-0026), stage 1 of 3: disks, memory, PSUs and other parts with serial numbers; Parts tab on
  a device and a Parts page; add several, install, replace, remove, history (2026-12-30). New tables `parts` and `part_history`
  (migration 25). Part types and vendors as lists of their own (migration 26), and several devices of one type at once
  (`POST /devices/bulk`, ADR-0027). Next: compare with what the BMC reports, then CSV import and Excel export.
- View IPs opens a popup with the available, active and reserved addresses; an available one is assigned to a device from
  there (2026-12-30, ADR-0025). New read endpoint for available addresses; no schema change. Allocate address left the table.
- Alerts in the menu shows the number of active alerts (2026-12-30, ADR-0019), from the Overview's own request.
- View IPs (2026-12-28, ADR-0024): utilization as one bar with its counts and the IP addresses in one inset section, with Load more
  for networks of more than 50 addresses. Font sizes are unchanged. No API or Go change.
- Demo data (2026-12-28): all 23 racks follow the layout of one of the owner's rack sheets (3 switches, 15 servers, patch panel and
  cable management as reservations, one removed server), with invented names, labels, serials and addresses. One server per rack
  has a mock BMC, so the ampere of a rack is that of one server.
- Not done: an independent penetration test, and any test against a real BMC with this branch.

## Next

The owner allowed reading one R640 (2026-12-14) and adds it with `scripts/canary-add-server.py`. The stack for it is up and empty: `scripts/canary.sh`, https://localhost:9445. The R640 is being read since 2026-12-14 09:43 UTC; comparing its values with the iDRAC page and the 24 hours are open.

Decisions for the owner: webhook or email for alerts; whether to update the stack at 9443; how long to keep audit records; asking the password again before sensitive settings. Then the canary of the [release checklist](release-checklist.md), which needs a host and written permission per device. M9 is optional.
