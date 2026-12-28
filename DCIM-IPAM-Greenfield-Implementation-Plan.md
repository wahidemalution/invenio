# DCIM & IPAM — Infrastructure Operations Platform
## Greenfield architecture, engineering specification and coding-agent handoff

Version 1.0 · 9 December 2026 · Proposed specification, not implemented software

**Audience:** implementation agent, engineers, infrastructure administrators and NOC operators.  
**Scope:** new application from an empty repository through inventory, IPAM, Redfish collection, alerting and controlled host power operations.  
**Language:** technical specification in English for coding agents; UI English initially, with locale/timezone preferences.  
**Relationship to prior plan:** this replaces the incremental-upgrade assumption of `DCIM-Redfish-Collector-Implementation-Plan.md`. It is standalone. The earlier plan can be consulted for additional collector detail, but this document governs greenfield scope and power control.

## 0. Agent contract — read before coding

You are the implementation engineer. This document is the architectural source of truth. Implement one milestone at a time; deliver runnable software, migrations, tests and documentation at each gate. Do not generate the entire project as an untested code dump.

- Inspect the repository; if empty, initialize it per section 4. If existing code is present, identify conflicts before replacing it. Do not overwrite the user's existing DCIM; this is a new application unless explicitly told otherwise.
- Pin supported stable dependency versions, commit lockfiles, use reproducible builds, and record versions in the initial ADR. Do not use alpha packages without approval. Use a single monorepo and modular monolith, not microservices by default.
- Do not silently relax invariants, authentication, TLS validation, permissions, action approvals, rack occupancy checks or secret protections to make tests pass.
- Use fake devices and fixtures for development; all live BMC connection tests, live imports, external scans, production deployment and host power operations require explicit operator authorization. Never put actual credentials in fixtures, screenshots, logs or commits.
- All capabilities must be evidence-based; unsupported, not observed, and stale are not healthy. Never synthesize hardware measurements to make an attractive dashboard.
- Create `AGENTS.md`, `docs/architecture.md`, `docs/adr/`, `docs/runbooks/`, `docs/compatibility-matrix.md`, and `docs/progress.md`. Track milestone, work item, status, tests, decisions, risks and next tasks. Record any deviation from this plan in an ADR before proceeding.
- At each milestone: implement, lint, test, run migration against clean and prior schema, exercise UI/API, update docs, and commit a reviewable change. Stop at production approval gates; report actual results, not claimed success.

## 1. Product and scope

### 1.1 Confirmed requirements

- Record datacenters, racks and each installed device, including servers and switches, with physical placement.
- Monitor server hardware via Redfish: RAM/DIMMs, CPU, disks, RAID, NIC, fans, PSU, temperature and other peripherals when the BMC exposes them.
- Collect electricity/power readings and historical consumption when hardware reports the relevant measurement.
- Monitor power state and support operator-initiated power on, graceful reboot and shutdown, with separately controlled force actions.
- Every existing BMC can have a different username/password. No assumption of common passwords; no password recovery or guessing.
- Provide a clean, compact operations UI. Include IPAM as previously requested; inventory and Redfish have priority over advanced IPAM.

### 1.2 Design assumptions (not confirmed deployment facts)

Internal NOC application, one organization, multiple sites, roles scoped by site; initial design target 500 BMCs, test scalability to 1,000 synthetic devices. Dell iDRAC8 (e.g. R630/R730) and iDRAC9 (e.g. R640/R740) are initial compatibility targets, not a claim that particular devices are present or verified. Other vendors can be added via adapters. Actual firmware, BMC licensing, network access, site count, existing credential source and energy tariff are unknown. Use UTC for storage and display Asia/Jakarta by default. Metrics retention and performance targets below are provisional.

### 1.3 Release boundaries

| Scope | MVP | Later |
|---|---|---|
| DCIM | Sites, rooms, racks, device types, devices, rack elevation front/rear, search, CSV inventory import, placement history | Floor map, cable path visualization, capacity forecasting |
| IPAM | VRFs, prefixes, IPv4/IPv6 addresses, interface assignment, VLANs, utilization | DHCP/DNS integration, automated IP discovery |
| Server monitoring | BMC onboarding, per-device credentials, components, health, power, temperature, event log, alert lifecycle, metrics history | Event subscriptions, more vendors, advanced telemetry |
| Power operations | On, graceful shutdown, graceful restart if supported; force operations restricted and disabled by default | Maintenance orchestration, bulk actions only with separate design review |
| Switches | Inventory, rack placement, interfaces/cables, management IP | SNMPv3 polling, LLDP, interface utilization, port state, config backups |
| Infrastructure | Local collector, Docker Compose, backups, audit, RBAC | Distributed site collectors, OIDC/SSO, external vault, HA |

Do not implement automatic power cycling on hardware failure, unattended credential rotation, switch configuration changes, firmware updates, OS management, billing, multi-tenancy, Kubernetes or full NetBox parity in the MVP. Redfish is not a universal switch monitoring protocol. OS RAM utilization, CPU utilization, filesystem space and OS process uptime are not guaranteed from a BMC; separate OS exporter/agent may be needed later.

## 2. Architecture decisions

| ADR | Decision |
|---|---|
| 001 | Go modular monolith with separate process roles (`api`, `worker`, `collector`, `migrate`), single source tree. No direct browser-to-BMC requests. |
| 002 | PostgreSQL is authoritative for inventory, IPAM, jobs, normalized snapshots, history and audit. Native partitioning for telemetry initially; no mandatory Redis/Prometheus time-series service. Prometheus-compatible app metrics are exposed separately. |
| 003 | React + Vite + TypeScript + Mantine (MIT); TanStack Query/Table, Lucide, ECharts, custom SVG rack elevation. No Next.js SSR required for internal SPA. |
| 004 | Chi, pgx, sqlc, Goose, OpenAPI 3.1 contracts; API version `/api/v1`. Use SQL transactions and DB constraints, not only UI checks. |
| 005 | Central inventory is authoritative for asset name, placement and lifecycle. Collector owns observed properties only; never silently overwrite operator-defined data. |
| 006 | Read and control credential bindings separated; unique password per device supported. Control disabled by default and unavailable without explicit credential/permissions. |
| 007 | Polling is baseline; optional events accelerate detection but cannot replace reconciliation. Capabilities are discovered per endpoint and firmware. |
| 008 | Power action delivery is conservative: durable intent, explicit confirmation, immutable audit, no blind POST replay on uncertain outcomes. |
| 009 | Site-aware authorization and credential/management-network allowlists apply to every query and action. |
| 010 | Start with one local collector. Define a boundary now; add outbound authenticated distributed agents later only if needed. |
| 011 | TLS verified by default; private CA or independently verified pinned cert for legacy BMCs, no blanket insecure bypass. |
| 012 | User-facing timestamps distinguish observed_at, last_attempt_at, last_success_at and staleness. Missing data is null, not zero. |

### 2.1 Architecture

```mermaid
flowchart TD
  UI[React SPA / Mantine] --> C[Caddy HTTPS]
  C --> A[Go API: auth, inventory, IPAM, commands, SSE]
  A --> DB[(PostgreSQL)]
  W[Go worker: jobs, alerts, retention] --> DB
  R[Go Redfish collector: scheduler, client, adapters] --> DB
  R --> S[Secret provider: encrypted storage]
  R --> B1[Dell iDRAC8]
  R --> B2[Dell iDRAC9]
  R --> B3[Other Redfish BMCs]
  W --> N[Notification outbox / email or webhook]
```

All processes use least-privilege DB roles. The API can write secret ciphertext through a restricted enrollment path but cannot export plaintext. Only the collector/control execution path can decrypt assigned credentials; use separate process identities and keys scoped by purpose where feasible. Worker evaluates alerts from committed observations. In MVP, collector has local database access; remote agents later must use an authenticated narrow ingestion/job API, not direct DB exposure. API reads snapshots and history without live BMC dependency. Caddy serves static SPA and API same-origin, routes `/api/*` before SPA fallback, supports unbuffered SSE, and terminates TLS. No public PostgreSQL/BMC ports.

## 3. UX and product design

Design style: compact, border-first neutral enterprise console. Use Mantine AppShell, CSS variables for themes, light and dark mode, Inter/system sans for UI and monospace for IP/MAC/serial/metrics. Font 13–14 px, row height 36–42 px, radius 4–6 px, 220 px sidebar, 48 px header. No gradients or excessive cards. Use color + text/icon for healthy/warning/critical/unknown/stale, not color alone. Accessible keyboard navigation, focus, contrast and labeled inputs. Use consistent loading, error, empty and stale states.

### 3.1 Navigation and route inventory

| Route | Screen / features |
|---|---|
| `/login` | Auth, password change for initial user |
| `/overview` | Site filter, asset counts, health counts, open alerts, rack utilization, monitored power and data coverage, recent actions |
| `/infrastructure/sites` | Site/room list and detail |
| `/infrastructure/racks` | Rack list, utilization, capacity, rack detail |
| `/infrastructure/racks/:id` | Front/rear elevation, device placement, empty U, reservation, device list, monitored power and unknown count, move history |
| `/infrastructure/devices` | Searchable/filterable inventory (server, switch, PDU, storage, other), lifecycle, location, health, power, BMC state |
| `/infrastructure/devices/:id` | Overview, components, power/thermal, interfaces, events, monitoring configuration, action history, change history |
| `/infrastructure/device-types` | Vendor/model, height U, depth, interface templates |
| `/infrastructure/connections` | Cable list, endpoints, label, status |
| `/ipam/vrfs`, `/ipam/prefixes`, `/ipam/addresses`, `/ipam/vlans` | Hierarchical prefixes, allocation, assignment, utilization |
| `/monitoring/health`, `/monitoring/power`, `/monitoring/alerts`, `/monitoring/events` | Health drilldown, charts, alert queue, log search |
| `/operations/power-actions` | Requests, approval, execution, evidence, uncertainty |
| `/operations/maintenance` | Planned maintenance windows, affected device/site, alert suppression visibility |
| `/settings/credentials`, `/settings/collectors`, `/settings/polling` | Masked credentials, BMC status, collector status, intervals, management networks |
| `/settings/users`, `/settings/roles`, `/settings/audit` | Access scope, role matrix, audit trail |

### 3.2 Rack UI acceptance

Render U labels from top (e.g. 42) to bottom (1), with front/rear toggle and optional side-by-side view. Show occupying device height, name, model, health indicator and lifecycle; blank slot distinct from reserved. Device selected opens drawer/detail. Move dialog validates destination and previews conflicts; drag-and-drop optional and never commits without backend validation. Show physical occupancy separately for front/rear, with full-depth occupying both. Non-rack devices and 0U devices appear in a separate list. Power card shows monitored watts, coverage (e.g. 18/24 servers fresh), rated capacity as manually entered, not rack/PDU measured draw unless sensor exists.

### 3.3 Server detail and operation UX

Header: hostname, location, asset tag, health, BMC reachability, host power, last success, maintenance and connection status. Tabs:
- Overview: vendor/model, serial, BMC IP (authorized only), firmware, CPU count, installed RAM, disks, PSU redundancy (if reported), last observed.
- Hardware: component tables grouped by DIMM/CPU/storage/NIC/PSU/fan/PCIe; columns slot, identity, capacity, state, health, change, last observed. Click for event evidence and inventory diff.
- Power & thermal: actual W, average/max by range, estimated/actual kWh distinctly labeled, inlet temperature and available sensors; gaps, no fake lines through gaps; distinguish chassis aggregate vs PSU readings.
- Events: severity, source, message ID, timestamp, component, message; escape vendor-supplied content. Alerts show acknowledgment and resolution history.
- Operations: power menu only for authorized role; action support loaded from fresh capability state; show effects, exact hostname/service tag/site/rack, reason, ticket, confirmation, approval status and result. Do not expose a raw Redfish POST console.
- Settings: management address, credential references, assigned collector, TLS trust, polling profile. Save/test connectivity separately; never return stored password to UI.

Overview shows BMC unreachable vs host off independently; critical RAM can coexist with power on and BMC reachable. A reboot history entry is an observed/reported or user-requested operation, not a claim all OS reboots are detectable. Use server-side paginated lists, column visibility and filters, stable sort, virtualized tables when necessary; no unbounded client data load.

## 4. Repository, toolchain and local bootstrap

```text
/
  AGENTS.md
  README.md
  Makefile
  compose.yaml
  compose.prod.yaml
  .env.example
  .gitignore
  Caddyfile
  api/openapi.yaml
  backend/
    go.mod
    cmd/dcim/main.go             # subcommands api, worker, collector, migrate
    internal/config/
    internal/auth/               # users, sessions, RBAC, site scope
    internal/inventory/          # sites, rack, devices, interfaces, cables
    internal/ipam/
    internal/secrets/            # envelope encryption, secret refs
    internal/redfish/            # transport, sessions, discovery, capabilities
    internal/redfish/adapters/   # standard, Dell legacy/modern
    internal/collector/          # leases, scheduler, polling, normalization
    internal/monitoring/         # snapshots, telemetry queries, freshness
    internal/alerts/             # rules, incidents, outbox, maintenance
    internal/operations/         # power request/approval/execution
    internal/audit/
    internal/httpapi/
    internal/store/              # sqlc generated code, transactions
    migrations/
    queries/
    testdata/redfish/            # sanitized or synthetic only
  frontend/
    package.json
    src/app/
    src/features/{inventory,ipam,monitoring,operations,settings,auth}/
    src/components/{rack,table,charts,status,layout}/
    src/api/                     # generated OpenAPI types/client
    src/theme/
    tests/
  deploy/
  docs/{adr,runbooks}/
  .github/workflows/ci.yml
```

Use supported stable Go, Node LTS and PostgreSQL stable major; pin exact versions at bootstrap. Frontend packages: React, TypeScript, Vite, @mantine/core/hooks/notifications/form, TanStack Router or React Router (choose React Router initially), @tanstack/react-query, @tanstack/react-table, Lucide React, ECharts. Choose compatible versions, no duplicate styling framework. Backend: chi, pgx, sqlc, Goose, standard net/http, crypto packages, structured slog, OpenAPI generation. Use `net/netip` for address validation. PostgreSQL native inet/cidr and `btree_gist`. Use password hashing Argon2id with reviewed parameters, not reversible encryption for human login passwords.

Make targets: `make bootstrap`, `make dev`, `make migrate`, `make seed-demo`, `make generate`, `make lint`, `make test`, `make test-integration`, `make test-e2e`, `make build`, `make backup`, `make restore-test`. Demo fixtures are explicitly tagged synthetic and not installed by production boot. Compose services: postgres, migrate (one-shot), api, worker, collector, caddy; healthchecks and startup dependency checks, volumes for DB/caddy; key material injected as protected mounted secrets, no default credentials. Multi-stage non-root builds, restart policies, graceful shutdown. `make dev` may expose local UI on loopback only. CI runs gofmt/vet/test/race (relevant packages), SQL migrations, sqlc generation check, TypeScript check, lint, Vitest, Playwright smoke tests, dependency/security scans, reproducible image build. Never require production secrets in CI.

## 5. Data model and invariants

Use UUID primary keys, `timestamptz` UTC, created_at/updated_at, row version for editable assets, normalized relational keys. Site scope derived from authoritative device/rack/site linkage; use FK and service-level scope checks; avoid redundant mutable site fields unless constrained. Soft archive assets, not silent cascading deletion of operational history. Use explicit deletion rules. Foreign keys on all relations. SQL migrations are authoritative; this logical schema is the required baseline, not a complete executable migration.

| Table | Essential columns and rules |
|---|---|
| users, roles, permissions, user_roles, user_site_scopes | normalized identities and scoped role grants; unique login; password hash, disabled_at, session revocation |
| sessions | hashed random token, user, expiry, last activity, revoked_at; never store raw session cookies |
| sites | code unique, name, timezone, address optional, status |
| rooms | site_id, code/name, unique site/code |
| racks | room_id, code, height_u > 0, optional rated_power_w, width/depth, numbering preference; unique room/code |
| manufacturers, device_types | vendor/model unique, default height_u, depth classification, device category, templates |
| devices | name, unique asset_tag when set, serial + manufacturer when verified, type_id, site_id, lifecycle, owner/tenant label optional, notes, row_version; rack location derived from active placement; no invented serial |
| rack_placements | device_id, rack_id, start_u (lowest occupied U), height_u, face `front/rear/full`, active, version, actor/time; one active placement/device |
| rack_occupancies | placement_id or reservation_id, rack_id, face front/rear, occupied_u int4range; exclusion constraint below |
| rack_reservations | rack, U range, face, reason, expiry, status; same conflict invariant as devices |
| placement_history | device, before/after location snapshot, reason, actor, timestamps |
| interfaces | device, name unique per device, kind, admin/operational state (observed separate), MAC, speed, description |
| cables, cable_endpoints | exactly two distinct endpoints per complete cable; unique active endpoint assignment; status and label |
| vrfs, prefixes, ip_addresses | VRF (explicit global row), cidr/inet, status, scope, optional parent, role; unique VRF + network/address; assigned interface or BMC binding |
| vlans, interface_vlans | site or group scope + VID unique, 1..4094, tagged/untagged with max one untagged per interface |
| bmc_endpoints | device, management IP reference, port, adapter preference, collector_id, TLS trust policy, capabilities, lifecycle; one active endpoint/device for MVP; one enrolled address+port per management network scope |
| bmc_credentials | encrypted secret envelope, key_id/version, purpose, username stored protected, version, status, last_validated_at; never plaintext |
| bmc_credential_bindings | bmc_id, purpose `monitor/control`, credential_id, active, unique active purpose per endpoint; default unique secret per device; no implicit control fallback |
| collectors, management_networks, polling_profiles | collector/site scope, heartbeat, allowed CIDRs/ports, health; profile intervals and concurrency controls |
| poll_jobs, poll_runs | endpoint, group, due_at, status, attempts, lease owner/token/expiry, result, sanitized error; unique scheduled key; run history |
| bmc_snapshots | one latest snapshot per endpoint/group with observed_at, attempt/success times, normalized state, completeness, firmware and capability version |
| hardware_components | stable ID, endpoint, category, slot/location key, resource URI, vendor IDs, observed fields, health/state, presence, first/last seen, inventory generation |
| component_observations, inventory_changes | status transitions, evidence, old/new identity, observation times; append-only |
| metric_samples | partitioned by sample_at, endpoint, metric_key, component scope (non-null sentinel for device aggregate), value float8, unit, quality, source, sample_at, observed_at, run_id; uniqueness includes partition key |
| metric_rollups | bucket_start, resolution, source scope, count, min/max/avg, covered_seconds, estimated energy where applicable; unique bucket key |
| hardware_events | endpoint, source log, external event identity/generation, severity, message_id, text, occurred_at nullable, received_at, origin reference, normalized component; dedup fingerprint |
| alert_rules, alerts, alert_transitions | type, severity, endpoint/component, fingerprint, status, opened/last_seen/resolved, acknowledged_by, evidence, suppression metadata; one active alert per fingerprint |
| maintenance_windows | scope, starts/ends, reason, operator; suppression only; collection continues |
| power_actions, power_action_transitions | request ID, idempotency key, endpoint/system identity, intent, actor, approver, reason, ticket, capability version, pre-state, status, expiry, dispatch time, task URI safe metadata, evidence, result |
| outbox | durable event type, aggregate id/version, safe payload, delivery attempt state; idempotent subscribers |
| audit_events | actor, role, action, entity, site, timestamp, result, request correlation ID, sanitized diff; insert-only for runtime roles |

### 5.1 Rack occupancy — transaction and database guarantees

`start_u=10,height_u=2` occupies U10 and U11, display as `[10,12)`. Full-depth devices occupy both front and rear lanes; half-depth coexist only if site policy permits and dimensions compatible. Conservative default: full-depth unless explicitly configured. 0U/non-rack uses no U occupancy, independent mounting location/notes. Rack height limits must be validated in a transaction with rack row lock; cannot shrink below existing occupancy. Reservations block placement until released/expired by transaction.

Illustrative invariant migration:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- rack_occupancies rows represent active lanes only; historical records separate.
ALTER TABLE rack_occupancies ADD CONSTRAINT rack_no_overlap
  EXCLUDE USING gist (rack_id WITH =, face WITH =, occupied_u WITH &&);
-- face is only front/rear, range nonempty and canonical [lower,upper).
```

Move: lock device and both racks in stable order, check row version, delete old active occupancy, validate destination, insert placement and lanes, update site consistently, append history/audit in same transaction. On conflict rollback retains old position. API returns 409. Two concurrent attempts for overlapping U must never both commit. Decommission releases placement after explicit confirmation; monitoring disabled; preserve historical records. Inventory sync cannot alter placement.

### 5.2 IPAM rules

Explicit default/global VRF row avoids NULL uniqueness loopholes. Prefixes canonical `cidr`; addresses use host-only `/32` or `/128` `inet`, unique VRF + host. Hierarchical overlaps allowed for containment; disallow duplicate prefix, enforce parent strictly contains child in same VRF; siblings that are not proper hierarchy cannot conflict. Allocation under a designated prefix locks allocation scope transactionally, verifies containment and availability, and handles unique-conflict retries. Do not iterate entire IPv6 address space; use cursor/gap algorithm or bounded allocation strategy. IPv4 network/broadcast exclusions configurable for traditional subnets; /31 and /32 have different semantics; IPv6 no broadcast. Interface/BMC assignment explicit; disallow incompatible duplicate binding unless future shared-IP policy. Network management allowlists are security configuration, never automatically opened because a prefix exists in IPAM. Show used/reserved/available and precise denominator; for IPv6 use arbitrary precision or string counts, not JS floating point. Parent utilization accounts for child reservations without double-counting. IPAM MVP has no external route/DNS/DHCP mutation.

## 6. Identity, access control and audit

Same-origin HTTPS cookie sessions (`Secure`, `HttpOnly`, `SameSite=Lax` or stricter), CSRF token for mutation, origin validation, rate-limited login and sensitive actions, no localStorage access tokens. Initial administrator created by one-time CLI bootstrap with securely supplied password; require change and recommend MFA before production control enablement. Implement TOTP MFA with encrypted seeds and hashed recovery codes, recent reauthentication for control, revocable sessions and lockout/backoff that does not expose whether username exists. OIDC later, not a blocking dependency. No shared NOC login. Site scope enforced at service and query level, including nested lookups, search/export, SSE streams, audit, approvals and background jobs. Default deny. Separate permissions from role names; never trust frontend role checks.

| Permission group | Viewer | NOC operator | Inventory admin | Power operator | Approver | Security admin |
|---|---|---|---|---|---|---|
| Inventory and monitoring read | Yes | Yes | Yes | Yes | Yes | Scoped |
| Asset/IPAM write, placement | No | No | Yes | No | No | No by default |
| Ack alerts, maintenance request | No | Yes | Optional | Optional | Optional | No |
| Credential enroll/replace, trust policy | No | No | No | No | No | Yes |
| Request graceful power action | No | No | No | Yes | No unless separately granted | No |
| Request force action | No | No | No | Explicit extra grant | No | No |
| Approve power request | No | No | No | No unless separately granted | Yes (not self) | No |
| User/roles, audit access | No | Limited site history | Limited site history | Own/scoped history | Scoped | Yes |

A site-scoped grant is not a global grant. An administrator does not implicitly have power permission. Break-glass policy must be documented and separately configured; no bypass of audit. Destructive actions use reauthentication and optionally MFA enforcement, required for production force controls. Audit every asset change, credential enrollment/test/rotation, session revocation, action transition and permission change, including denied requests at appropriate severity. Audit logs append-only for application runtime, sanitized, retention configurable; export to protected storage later. No password, session token, raw BMC auth header, encryption key, or full secret-bearing body in audit, telemetry, tracing, crash dumps or error reports.

## 7. Credential vault and onboarding

### 7.1 Storage and keys

Implement `SecretProvider` with `Put`, `Resolve`, `ReplaceVersion`, `Revoke` methods; `Resolve` available only in collector/control process, not generic API/UI. Use envelope encryption: random per-secret DEK, AES-256-GCM with unique nonce per encryption and authenticated associated data binding secret ID, purpose and version; KEK delivered via Docker secret/protected file, separate from DB backup. Use standard vetted crypto, not custom cryptographic algorithms. Store algorithm, key ID, wrapped DEK, nonce, ciphertext, version. If using a single KEK in MVP, document blast radius and migration to KMS; preferably separate monitor/control keys. Never log secret content or pass via command-line args. Clear references after use where practical; Go cannot promise full memory erasure. Restrict process access and disable core dumps in production. Human user passwords use Argon2id, not this vault. BMC passwords need reversible protection for authentication, not hashing.

Rotation of encryption KEK is different from changing a BMC password. KEK rotation rewraps DEKs transactionally, keeps previous key until verified complete and tested restore; credential replacement increments version, invalidates session, validates new secret before active binding switch. Backups must include separately protected key recovery process. Lost KEK can mean unrecoverable ciphertext; document recovery, do not claim decryption without key. No plaintext export or password reveal in MVP; allow masked metadata, owner, purpose and last validation. Audit credential usage in aggregate or meaningful events without noisy logs per GET.

### 7.2 Onboarding workflows

1. Create or import inventory device first (or stage candidate), assign site and rack or mark unracked.
2. Add BMC endpoint using explicit management IP and network, choose collector and TLS trust, bind unique monitor credential. Optional separate control credential stays inactive until verified and authorized. Use least privilege; existing administrator credentials may be used for authorized enrollment only, not routine monitoring if alternatives available.
3. Test connection asynchronously, displaying TLS/network/auth/capability result and elapsed time. Discover service root, resources, system identity, service tag/serial and capabilities. Show mismatch if inventory identity differs; do not activate until operator resolves. Duplicate IP or serial is a review conflict, not a merge rule.
4. Commit endpoint and credential association, enqueue immediate baseline poll; show progress and partial resource errors. Enabling monitoring is independent from enabling control.
5. Optionally upload a bulk CSV with one unique credential per BMC, or use secret reference import. Preview inventory matches by verified asset ID/tag/serial and scoped management address; require operator review before commit. File upload bounded (e.g. 10 MB, 5,000 rows, configurable), streaming parse, no persistent plaintext or browser storage, no raw row in logs; temp data encrypted or memory-only with bounded lifetime. Clear staging on cancel/expiry, no duplicate active endpoint on reimport. Credentials submitted only over HTTPS. CSV export never includes secrets, and escape spreadsheet formula cells for any export.

```csv
asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password
ASSET-001,LAB,R01,server-01,192.0.2.11,443,dcim-monitor,FAKE_PASSWORD_1
ASSET-002,LAB,R01,server-02,192.0.2.12,443,dcim-monitor,FAKE_PASSWORD_2
```

This is documentation-only test data; 192.0.2.0/24 is a documentation network, not a production scan target. Never request users paste real CSV into coding-agent chat. Row outcomes: accepted, already imported, invalid, identity mismatch, TLS failed, auth failed, unreachable, unsupported. One row failure must not undo all accepted rows. Dry run may validate structure only; any live test requires explicit permission. For unknown passwords, show `credential_required`; no automated guessing. Auto-discovery optional and restricted to explicitly approved management CIDRs with rate caps; not necessary to onboard known IPs.

Future integration: external vault/KMS provider and controlled provisioning of unique read-only `dcim-monitor` accounts using already-authorized administrative credential, with per-device privilege checks and explicit approval. Do not change root passwords or auto-create accounts in MVP. Existing separate DCIM migration, if requested later, uses authorized export and re-encryption without plaintext logs; no assumed access to its repository/database.

## 8. Redfish collector specification

### 8.1 Network security and transport

Collector runs in management network with egress allowlist per site: approved CIDR, port and endpoint; default port 443. API never proxies arbitrary URL to BMC. Construct HTTPS base URL from validated enrolled host/IP only. Prefer IP or controlled DNS; if DNS allowed, validate every resolved address against scope and pin the connection to validated address while preserving expected TLS hostname. Reject loopback, link-local, metadata, multicast, unspecified and out-of-scope targets unless a clearly documented lab exception is approved. RFC1918 is intentionally permitted only within configured management CIDRs. Do not follow redirects by default; validate resource links as same-origin relative or exact approved origin, reject userinfo, unexpected ports/schemes and traversal/encoded bypass. Bound response body, pagination, depth, resource counts, connect/read/request timeouts. Never fetch arbitrary external OEM links. Disable ambient proxy env for BMC transport unless explicitly configured and vetted. Validate cert via trusted CA or independent out-of-band verified pinned certificate; no silent trust on first use; pin change requires re-approval. Browser never sees BMC token. TLS and auth errors must not be presented as hardware failure.

Suggested starting timeouts: connect 3s, TLS 5s, GET total 10s, group deadline 90s; tune per hardware. Use persistent HTTP transport with bounded connections (1–2 concurrent requests per BMC to start), max body 8 MiB/resource, bounded log pages (e.g. 20 per run); don't assume legacy BMC supports expansion or modern fields. Rate limit globally, per site and per BMC; back off on 429/503 and respect Retry-After within bounds. Never downgrade to HTTP.

### 8.2 Redfish discovery and capability negotiation

Start `GET /redfish/v1/`; follow returned links, not hardcoded vendor IDs. Resource paths below are conceptual; actual IDs and available resources differ. Store selected ComputerSystem URI, Chassis URI(s), Manager URI(s), service version, model/firmware, supported groups, action target and allowed reset values. Resolve single physical server automatically only if unambiguous; multi-system/chassis endpoints require explicit mapping review. Revalidate identity after BMC replacement or management IP change and block power actions on mismatch. Cache capability results by endpoint/firmware with TTL and invalidate on changes. Follow `Members@odata.nextLink` safely, distinguish partial traversal from successful full enumeration.

| Group | Standard discovery targets / fallback |
|---|---|
| Host | `Systems` collection → chosen system; `Status`, `PowerState`, model, serial, UUID, total memory, processor summary |
| CPU | System `Processors`; socket, model, cores, `Status` |
| Memory | System `Memory`; DIMM locator/slot, manufacturer, serial, capacity, state/health |
| Storage | System `Storage` → controllers, Drives and Volumes; legacy `SimpleStorage` or tested OEM fallback when needed |
| Network | System/Chassis interfaces, NetworkInterfaces/NetworkAdapters, EthernetInterfaces; Manager interfaces for BMC only; distinguish host NIC from BMC NIC |
| PCIe | Linked PCIeDevices/PCIeFunctions if exposed; vendor extensions only behind adapter |
| PSU/power | Chassis `PowerSubsystem`, `PowerSupplies`, sensors or legacy `Power` / `PowerControl` |
| Thermal | Chassis `ThermalSubsystem`, fans and sensors or legacy `Thermal` Temperatures/Fans |
| Logs | System/Manager/Chassis `LogServices` → Entries, with per-log cursor and dedup |
| Firmware | `UpdateService/FirmwareInventory` or known linked/OEM resources, read-only |
| Actions | ComputerSystem `Actions`, `#ComputerSystem.Reset`, `@Redfish.ActionInfo` or `ResetType@Redfish.AllowableValues` |
| Events | `EventService` optional later; no assumption of push support |

Implement generic adapter first and explicit Dell legacy/modern adapters with sanitized fixtures. Prefer standard fields and fallbacks with tests; no hardcoded `System.Embedded.1` as universal system ID. Unsupported endpoint/field is a capability gap, not failure; 404 of previously supported endpoint triggers rediscovery. Collect capability `supported/unsupported/unknown/permission_denied` separately. Use adapter interface `Discover`, `Collect(group)`, `Normalize`, `GetResetCapabilities`, `DispatchReset`, `ObserveAction`; transport/security centralized, do not duplicate auth in each adapter. Normalize OEM data only with documented mapping. Record source path and adapter revision for troubleshooting. Feature compatibility matrix must list exact hardware model/firmware, exposed resources, successful tests, unsupported and skipped features; lab verification gates vendor claims.

### 8.3 Authentication/session lifecycle

Discover SessionService and session creation URL, create session using unique credential if supported. Capture `X-Auth-Token` and session resource Location; keep in process memory keyed by endpoint, purpose, credential version. Reuse valid session, singleflight login per key, session TTL respecting BMC behavior, close on credential change/shutdown where possible. If session expires, refresh once for safe GET; bounded retries; repeated 401/403 triggers credential/permission problem, no repeated login storm. Use Basic Auth only if explicitly allowed for tested legacy endpoint over verified TLS. Never auto-fallback on invalid password. Control sessions separate, short-lived, reauthenticate as required; no read account elevated by fallback. Handle max sessions, BMC reset, expired auth and stale tokens. Redfish session logout via DELETE on validated session resource; avoid accidentally deleting another session. Log only sanitized error codes.

### 8.4 Scheduling and durability

Dedicated collector loop independent of browser and API. DB jobs use `SELECT ... FOR UPDATE SKIP LOCKED` for claiming, lease owner/token and expiration, heartbeat for long jobs, bounded worker pool and graceful stop. Unique scheduled key `(endpoint, group, scheduled_bucket)` prevents double enqueue. One poll in flight per endpoint by default, bundle groups when efficient to avoid duplicate GETs. Global concurrency start 20 (tunable), site cap 10–20, per-endpoint group 1; ensure fairness and limit old BMCs. Jitter interval ±10% to avoid synchronized bursts; next due based on schedule, skip missed ticks rather than pile up, prioritize freshness and control queue (separate bounded executor). Reclaim expired GET jobs safely with fencing token; commit observations and job completion in a transaction only if lease current. Control POST jobs use different recovery rules (section 11). Credential failure pause for e.g. 15 minutes until revalidation/backoff; timeout retries exponential + jitter (max two attempts per run for GET); circuit breaker isolates repeated failures. Store classified error, no raw payload. On overload shed low-priority inventory scans, do not send uncontrolled requests. Observe queue lag and poll duration percentiles.

| Poll group | Starting interval | Notes |
|---|---:|---|
| Host state / reachability / overall health | 30 s | Separate BMC connectivity vs host power |
| Power & temperature / fan speed | 60 s | Actual readings only, null if missing |
| Component health (RAM, CPU, PSU, disk, NIC, RAID) | 5 min | Configurable to 1–2 min for critical supported resources after lab load test |
| Hardware event log | 60 s | Incremental read when possible, bounded pagination |
| Static hardware inventory | 30 min | Reconcile component identities; manual refresh after maintenance |
| Firmware & capability refresh | 6 h | Immediately on identity/firmware change or unknown supported action |
| Collector heartbeat | 15 s | Alert after 3–4 missed intervals, configurable |

Poll groups may overlap; reuse fetched resources within same poll when safe. Set freshness deadline initially 3× interval plus bounded scheduling grace. Use timeouts and durations, not fixed sleeps between every request. `Sync now` enqueues coalesced priority refresh with permission and rate limit; never performs direct live BMC call in browser request. Example load: 500 devices × 10 requests/60 s ≈ 83.3 requests/s, at 0.5 s average ≈ 42 concurrent HTTP slots, excluding retries. Actual mixed-group workload differs; measure with synthetic fixtures before increasing worker pool. With 20 workers a heavy workload may miss SLA: expose lag, increase gradually or split collectors, never promise capacity without testing.

### 8.5 Normalized observation contract

```json
{
  "endpoint_id": "demo-endpoint",
  "group": "components",
  "run_id": "demo-run",
  "observed_at": "2026-12-09T03:00:00Z",
  "completeness": "complete",
  "source": "redfish",
  "components": [
    {"category":"memory","slot_key":"DIMM_A1","serial":"DEMO-123","capacity_mib":32768,"health":"OK","state":"Enabled","presence":"present"}
  ],
  "errors": []
}
```

IDs above synthetic. Normalized fields: `health=ok/warning/critical/unknown`, `presence=present/absent/not_observed`, `state` preserves standardized and raw vendor state; normalize independently. Connectivity `reachable/unreachable/auth_failed/tls_failed/disabled/unknown`; power `on/off/powering_on/powering_off/unknown` (preserve raw vendor values); freshness `fresh/stale/never_observed`. Full group completeness `complete/partial/failed/unsupported`. Do not collapse these axes into one green/red indicator. Snapshot update uses monotonically newer observed/run generation; late jobs cannot overwrite newer observations. On failed/partial group preserve previous successful fields with timestamp and stale indicators, not blanket delete. Store sanitized bounded diagnostic metadata; raw payload retention disabled by default; if authorized debug capture, redact and TTL with strict access.

## 9. Hardware monitoring, component changes and event processing

### 9.1 Component inventory and failure detection

Stable component identity: endpoint + category + physical slot/location where available; serial/part number distinguishes replacement at same slot; resource URI fallback if no physical locator, confidence flag. Record historical identity and transitions. Seed baseline from first successful full enumeration; baseline is not proof every physically installed component is detected. Do not flag every empty DIMM slot as failed. Use `Status.Health`, `Status.State`, `HealthRollup`, vendor events, presence and inventory diff independently. Examples:

| Scenario | Required behavior |
|---|---|
| DIMM A1 reports Critical | Open deduplicated critical component alert on first fresh explicit report; record status/source/event evidence |
| DIMM absent from prior complete inventory | Mark suspected missing only after 2 consecutive complete successful inventories (threshold configurable); alert missing, not definitive dead RAM |
| Collection timeout/partial list | Preserve prior DIMM record and mark data stale/partial; do not infer missing hardware |
| Healthy replacement appears in same slot | Record serial change and old component retirement/new observation; resolve condition only after configured fresh healthy confirmations |
| RAM total falls without component detail | Alert inventory/capacity change, label cause unknown; don't invent failed slot |
| PSU 1 fails and PSU 2 healthy | Report PSU and available redundancy state; don't infer redundancy from count alone |
| Disk failure/RAID degraded | Separate physical disk health from logical volume/controller health; preserve device/slot identity |
| Host intentionally off | Power off is not inherently critical; inaccessible telemetry is unknown or stale; maintenance policy controls notification, not data |
| BMC auth fails | Credential alert, preserve host health/power last known; not host off |
| NIC link down | Operational state only; alert if interface policy expects link up, not automatically faulty NIC |

Use explicit transition records and inventory diff to surface DIMM, disks, fans, PSU, CPU, NIC, RAID, PCIe/peripherals when supported. Threshold monitoring uses hysteresis/debounce; do not clear a warning because an endpoint stopped responding. Track hardware status from BMC; some failures are not visible or only reported after boot/diagnostics. Do not assert exact cause without evidence. Manual asset inventory and component observations remain separate.

### 9.2 Event log and reboot/shutdown observation

Read available system/manager/chassis logs incrementally, deduplicate on stable event ID plus log/source/generation; fallback normalized fingerprint including timestamp/message ID/origin/text as needed. Handle wrap, clear and ID reuse, timezone/clock drift, missing timestamp; store BMC event time and collector receive time separately. Normalize severity and preserve raw severity/message ID. Do not clear device logs in MVP. Link event to component where origin mapping reliable; otherwise device-level. Bound event ingestion and handle pagination. Generate notification only once per incident fingerprint, but retain event history. Optional Redfish EventService later: authenticated receiver, source validation, bounded payload, subscription reconciliation, duplicate/out-of-order handling and polling fallback. Do not depend on BMC being able to reach public webhooks.

Host power transitions: compare fresh ComputerSystem `PowerState` snapshots; report observed on→off, off→on, transitional state and timestamps (poll resolution, not exact event time). Ingest vendor lifecycle/SEL boot or shutdown events when available, correlate with action request, and distinguish observed external events from operator initiated. A reboot can occur between polls while both show On; unless vendor reports boot progress/last reset/OS uptime evidence, label reboot unverified. Redfish cannot reliably detect every OS-level restart/shutdown cause. Future OS exporter integration may add boot_id/uptime evidence; do not conflate BMC reboot with host reboot. Do not turn polling gaps into invented downtime or reboot events.

## 10. Electricity, thermal telemetry and historical storage

### 10.1 Measurement semantics

Prefer one canonical actual consumption reading per physical scope from Redfish `PowerConsumedWatts` / equivalent sensor metric if available. Modern schema may expose power through PowerSubsystem/PowerSupplies/sensors; legacy iDRAC `Chassis/.../Power` includes PowerControl. Identify actual system/chassis consumption vs PSU output/input vs power capacity/limit/rated watts. Never sum redundant/overlapping measurements; if only multiple PSU input values represent complete disjoint source loads, sum only with explicit adapter validation and metadata. No mixing input and output power. Rack aggregate equals sum of fresh non-overlapping monitored device readings, not actual rack/PDU draw; show coverage and sample ages. Missing wattage null; 0 only when explicitly measured. Use device identity to prevent double counting across chassis/system mappings. BMC standby consumption may be nonzero when host off.

Metrics keys: `power_consumed_w`, `temperature_c`, `fan_rpm`, `fan_percent` (separate units), `psu_input_w`, `psu_output_w`, `energy_counter_kwh` when actual counter available; not all devices report all. Store source resource path, unit, quality, observed time, sampling time, scope, adapter revision. Convert units explicitly; reject NaN/Infinity and physically invalid values with quality flag (not fabricated correction). Temperature source labels distinguish inlet, exhaust, CPU sensor; never use arbitrary sensor as inlet. Store event log separately from metrics. Energy estimates are not utility-grade measurements.

### 10.2 Energy estimation and charts

For adjacent fresh samples with same power scope and a gap <= 2.5 × intended interval, use trapezoidal integration: `energy_kWh = ((P0_W + P1_W)/2) * elapsed_seconds / 3_600_000`. Example constant 300 W for 24 hours = 7.2 kWh. Split segments across rollup bucket and local day boundaries in query/aggregation; do not integrate over offline/stale gaps or extrapolate silently. Show estimated energy, known covered seconds, expected period and coverage percentage. If device exposes cumulative energy counter, prefer delta only within valid same-counter monotonic segment; detect reset/rollover and mark gap. Do not add estimated and counter values for same scope/time. Cost optional: configurable Rp/kWh × estimated/actual kWh, display as estimate, tariff/version and time range; no hardcoded tariff. Rack total cost only for covered devices. Do not equate server power to total datacenter electricity or PUE without independent facility meters.

Charts: 1h, 6h, 24h, 7d, 30d; show actual sample time, min/max/avg, gaps, no interpolation across unavailable periods. Return bounded buckets (e.g. <= 1,000 per series) and quality/coverage. Rollups aggregate weighted average by coverage for energy, not average of averages; include count/min/max and seconds. Use raw samples for short ranges, minute/hour rollups as appropriate. Chart API validates range, metric and device scope. Grafana optional; built-in ECharts used for product UI.

### 10.3 Storage and sizing

PostgreSQL daily or monthly range partitions (choose daily for high volume initially, automate future creation, indexes `(endpoint_id, metric_key, component_scope, sample_at DESC)`), batch inserts, idempotent sample identity, rollup worker. Partition management and retention jobs must be monitored. Provisional retention: raw 14 days, 5-minute rollup 90 days, hourly rollup 365 days; inventory/events/audit retention separate policy, default audit 365 days subject to org requirements. Retention job verifies rollup completeness before dropping raw partitions; never drop evidence needed by unresolved incident unless retained separately. Example 500 devices × 10 scalar series at 60s = 7.2 million samples/day, ~100.8 million in 14 days; actual sensor count can be higher. Benchmark disk, indexes, write amplification, WAL, backup/restore and query latency; if budget not met, tune intervals/retention, downsample low-priority series, or ADR for TimescaleDB/other TSDB. No unbounded metric label dimensions (serial/message/body). Prometheus endpoint tracks application health only; not required to persist hardware history.

## 11. Host power control — safety-critical operation

Power controls target enrolled physical host via discovered ComputerSystem reset action, never Redfish Manager.Reset (BMC restart) or arbitrary action. Disable globally until operator sets `POWER_CONTROL_ENABLED=true` and device/site policy permits. Require separate control credential, supported action capability, authorized power role, recent reauthentication, fresh identity and host state. Production default requires different approver for every state-changing power action; lab policy may permit single operator with explicit setting and audit. Force actions disabled by default and require distinct privilege plus second approver and stronger confirmation. No bulk or auto remediation in MVP. No implicit escalation from graceful to force. User sees explicit impact: workload interruption, possible data loss for force, and no guarantee of OS graceful behavior. Require reason and change/ticket reference for production; confirm exact hostname and asset identity. Expiring approval, no scheduled execution beyond MVP, cancel possible only before dispatch. Rate limit per device and actor; prevent two active power intents for same endpoint.

| UI intent | Redfish ResetType if advertised | Precondition / verification |
|---|---|---|
| Power on | `On` | Expected Off; verify fresh On |
| Graceful shutdown | `GracefulShutdown` | Expected On; verify fresh Off; if timeout, show unverified/timeout, no force fallback |
| Graceful reboot | `GracefulRestart` | Expected On; require transition or explicit boot/reset evidence; On alone insufficient |
| Force power off | `ForceOff` | Explicit extra permission and approval; verify Off |
| Force reboot | `ForceRestart` | Explicit extra permission and approval; verify reset/boot evidence |
| Power cycle | `PowerCycle` | Only if separately enabled, advertised and reviewed; default not exposed in MVP |

Do not infer supported values from vendor/model. Use action target and allowed values discovered from current system or ActionInfo; if unavailable, mark unsupported/unknown and disable until documented tested adapter capability. Some older iDRAC firmware exposes `ForceRestart` but not `GracefulRestart`; UI must not mislabel force reboot as graceful. Never send `Nmi`, firmware/reset BIOS, factory reset or Manager.Reset. Do not assume HTTP 200/204 equals host action completed. 202 may provide task monitor/Location; safely follow validated same-origin task links, bound timeouts, parse TaskState/Status and messages. Verify observed effect after accepted response, using fresh poll and vendor event/boot evidence. No repeat POST to force success.

### 11.1 State machine and execution guarantee

```mermaid
stateDiagram-v2
  [*] --> Requested
  Requested --> PendingApproval
  PendingApproval --> Approved
  PendingApproval --> Rejected
  PendingApproval --> Expired
  Requested --> Cancelled
  PendingApproval --> Cancelled
  Approved --> Cancelled
  Approved --> Expired
  Approved --> Dispatching
  Dispatching --> Accepted
  Dispatching --> Failed
  Dispatching --> UnknownOutcome
  Accepted --> Verifying
  Verifying --> Verified
  Verifying --> Unverified
  Verifying --> Failed
  UnknownOutcome --> Reconciled
```

Transitions: persist immutable request + audit in API transaction; idempotency key scoped to actor/action/device with canonical payload digest (same key different payload = 409); use partial unique index on active states per endpoint. Approval binds exact intent, device/system identity, capability version, actor, expiry and reason, not mutable UI selection. Revalidate authorization (actor + approval grant + policy), identity, fresh power precondition, credential version and supported action immediately before dispatch. If any change invalidates intent, fail precondition and require new approval. Use dedicated action executor with DB lease. Atomically claim and persist `dispatching` with attempt ID before issuing POST. If worker crashes after claiming, request may or may not have reached BMC; after lease expires mark UnknownOutcome and reconcile with GET/log/task evidence, **never automatically requeue the POST**. HTTP client automatic retries/redirects disabled for action POST. This is conservative at-most-one application dispatch attempt per intent, not exactly-once remote operation; manual reconciliation required before a new intent. If BMC explicitly rejects action, store safe failure; on timeout, transport disconnect or ambiguous server response treat outcome unknown. Auth failure does not trigger automatic replay; a newly approved intent required. Pause conflicting control operations while outcome unresolved; allow authorized human reconciliation based on evidence, record reason. Verification timeout default 5 min (configurable); extend for documented long tasks. `Verified` means observed desired effect, not guarantee OS/application healthy. `Unverified` is accepted but insufficient effect evidence. Distinguish task result, desired state, and observation confidence. UI displays exact chronology, operator, approver, evidence and last observation. Send audit/outbox on every transition; no cancellation claim after dispatch. No automatic retry of any mutating account/control action.

### 11.2 Illustrative internal action payload

```http
POST /api/v1/devices/{device_id}/power-actions
Idempotency-Key: demo-unique-request-id
Content-Type: application/json

{"intent":"graceful_shutdown","reason":"Approved maintenance","ticket":"CHG-DEMO-001","confirm_hostname":"server-01","expected_version":7}
```

The API returns 202 and request ID/status, not success of host shutdown. Approval API separate; executor reads resolved target and constructs `{"ResetType":"GracefulShutdown"}` only after preconditions. Never accept arbitrary reset URI/type from browser; use enum and mapped server-side capability. If operator lacks privilege return 403 without touching BMC. Wrong or stale identity/state/capability returns 409. Provide cancellation and manual reconciliation endpoints with appropriate permissions and audit. Test all action types against mocks first; real lab power test only with explicit owner confirmation and non-production hardware.

## 12. Alerts, maintenance and notifications

Alert engine reads normalized observations and events from durable outbox. Rules v1: BMC unreachable (e.g. 3 consecutive attempts), authentication/TLS failure, stale data, explicit critical/warning component health, confirmed inventory removal/change, power transition outside expected policy, inlet temp threshold where actual sensor available, collector offline, queue lag, storage/partition errors. Severity and threshold configurable per site/profile. Do not create per-device unreachable flood if collector/network outage is known; group/suppress notification with parent incident while retain affected devices. No auto shutdown or reboot from alerts.

Alert fingerprint `(rule, endpoint, component/scope)` deduplicates active incident. Status lifecycle open→acknowledged→resolved; acknowledge records actor/time but does not stop evaluation. Critical explicit status opens immediately; threshold rules use 2–3 consecutive fresh samples and hysteresis; resolve after e.g. 2 fresh healthy observations, never resolve on missing data. Reopen after verified recurrence with new incident or explicit transition history. Maintenance window has start/end, scope, reason/owner; suppress notifications for expected conditions, collection continues, UI clearly shows suppressed alerts and coverage. Reevaluate unresolved conditions on expiry, no notification storm. Use DB transaction to update alert + outbox. Notification channels initially in-app and optional SMTP or fixed admin-configured webhook; sanitize data, bounded retries, dedup idempotency where receiver supports, no secrets. Webhook destination allowlist and SSRF controls. Do not expose user-supplied arbitrary URL. Notification success != alert resolved. Audit ack/resolution/manual suppression. Manual resolution requires role/reason and does not prevent active fault reopening.

## 13. REST API and real-time contracts

OpenAPI-first: define request/response types, pagination, permissions, enums, examples, validation and error schema. Generate TypeScript client/types and validate backend behavior against contract. JSON snake_case, UTC RFC3339 timestamps, IDs opaque UUID, values numeric except precise IPv6 counts as strings. Cursor pagination for large inventories/events; stable `(sort_key,id)` ordering. Default page 50, max 200. Allowlist sort/filter fields. Use optimistic version or If-Match for asset edits; idempotency key for job/control/import commit. API standard error:

```json
{"error":{"code":"rack_occupied","message":"The requested rack units are occupied.","request_id":"demo-request","details":{"rack_id":"demo-rack","start_u":10,"height_u":2}}}
```

Never include password, token, target URL containing credentials, database exception text or raw upstream response. 401 unauthenticated, 403 forbidden, 404 hidden/nonexistent scoped resource, 409 conflict/stale version, 422 invalid business input, 429 rate limited, 202 asynchronous request. Error codes stable and UI-localizable. All action/job requests return identifiers and state.

| Method & path (under `/api/v1`) | Contract |
|---|---|
| POST `/auth/login`, `/auth/logout`, `/auth/reauth` | Session lifecycle, CSRF, MFA as configured |
| GET `/auth/me` | User, permissions, allowed site scope, session metadata |
| GET/POST `/sites`, `/rooms`, `/racks`, `/device-types`, `/devices` | Scoped inventory lists/create |
| GET/PATCH `/devices/{id}`, `/racks/{id}` | Detail and versioned updates |
| POST `/devices/{id}/archive` | Explicit lifecycle transition, preserve history |
| GET `/racks/{id}/elevation` | Physical lanes, reservations, U range and device summaries |
| POST `/devices/{id}/placements` | Transactional move with expected version, reason |
| POST `/racks/{id}/reservations` | Validate range and occupancy |
| GET/POST `/devices/{id}/interfaces`, `/cables` | Interface and cable CRUD scoped |
| GET/POST `/ipam/vrfs`, `/ipam/prefixes`, `/ipam/addresses`, `/ipam/vlans` | IPAM objects |
| GET `/ipam/prefixes/{id}/utilization` | Counts, coverage, child usage rules |
| POST `/ipam/prefixes/{id}/allocate` | Transactional address allocation |
| POST `/imports/inventory`, `/imports/bmc` | Stage file with preview ID; secret-safe preview |
| POST `/imports/{id}/commit` | Confirm selected valid rows; async job |
| GET `/imports/{id}` | Progress and safe per-row result |
| POST `/devices/{id}/bmc` | Enroll endpoint and credential (write only) |
| PATCH `/devices/{id}/bmc` | Versioned endpoint settings; changed identity requires revalidation |
| POST `/devices/{id}/bmc/test`, `/devices/{id}/bmc/sync` | Async validation and coalesced refresh |
| GET `/devices/{id}/bmc/status`, `/devices/{id}/capabilities` | Connectivity, freshness, supported groups/actions, safe diagnostic |
| POST `/devices/{id}/bmc/credentials` | Bind/replace per purpose; restricted role |
| GET `/credentials` | Masked metadata only; no reveal endpoint |
| GET `/devices/{id}/components`, `/devices/{id}/components/history` | Normalized component state and changes |
| GET `/devices/{id}/metrics?key=&from=&to=&step=` | Bounded series with source/quality/coverage |
| GET `/devices/{id}/events`, `/monitoring/events` | Cursor-paginated events |
| GET `/overview`, `/monitoring/power`, `/monitoring/health` | Scope-filtered aggregates with freshness/coverage |
| GET `/alerts`, `/alerts/{id}` | Filters, evidence, status |
| POST `/alerts/{id}/ack`, `/alerts/{id}/resolve` | Scoped incident operations |
| GET/POST `/maintenance-windows` | Maintenance policy and history |
| POST `/devices/{id}/power-actions` | Request with idempotency key and typed confirmation |
| GET `/power-actions`, `/power-actions/{id}` | Scoped status, evidence, audit timeline |
| POST `/power-actions/{id}/approve`, `/reject`, `/cancel`, `/reconcile` | Expand as separate full paths; explicit state/role validation |
| GET `/collectors`, `/jobs/{id}`, `/audit` | Safe status and audit |
| GET/POST/PATCH `/settings/polling-profiles`, `/settings/management-networks` | Restricted, versioned configuration |
| GET `/events/stream` | Authenticated site-scoped SSE, event ID/version |

SSE is advisory invalidation, not source of truth. Event types: `device.snapshot.changed`, `component.changed`, `alert.changed`, `job.changed`, `power_action.changed`, `collector.changed`; payload `{event_id,type,entity_id,site_id,version,occurred_at}` only. Filter at server by current permission; revoke/close stream on session expiry or permission changes. Heartbeat comment 15–30s. Use replay cursor bounded retention or instruct client to refetch if gap; disconnect/reconnect with jitter, no unbounded per-client queue. TanStack Query invalidates relevant keys and refetches; fall back to periodic refresh. Never stream raw credentials or BMC responses. UI can render from REST without SSE.

## 14. Operations, deployment and reliability

### 14.1 Configuration and rollout

Config schema validated at boot; fail closed if missing production key, trusted origin or secret configuration. Document all keys, defaults and precedence. Example safe settings (not secrets): `APP_ENV`, `APP_PUBLIC_URL`, `DISPLAY_TIMEZONE=Asia/Jakarta`, `DATABASE_URL_FILE`, `SECRET_KEK_FILE`, `POWER_CONTROL_ENABLED=false`, `FORCE_ACTIONS_ENABLED=false`, `COLLECTOR_SITE_ID`, `COLLECTOR_WORKERS=20`, `METRICS_RAW_RETENTION_DAYS=14`, `TRUSTED_PROXY_CIDRS`. Use separate DB roles for migrations, API and worker/collector. Caddy HTTPS with organization's trust/public cert, network isolation and management egress firewall. Separate application and management network routes. No BMC reachable by user/browser through application. Container images pinned, run non-root, read-only FS where possible, resource limits and protected secret mounts; DB on persistent volume. Protect host access and patch regularly. Do not mount Docker socket to app. Document backup of DB + separately encrypted KEK recovery, TLS config and deployment manifests.

Health endpoints `/health/live` (process liveness), `/health/ready` (critical DB/schema availability), authenticated detailed internal diagnostics. Collector liveness does not depend on every BMC being reachable. API works when collector down; stale data visible. Export protected Prometheus-compatible app metrics: queue depth/oldest age, due lag, poll duration/status by group/vendor/site (bounded cardinality), HTTP errors, auth failures, session creation, DB latency, worker utilization, alert/outbox lag, collector heartbeat, action result counts; no secrets or unbounded serial/IP/message labels. Structured logs contain correlation/job IDs and sanitized error code, not secret-bearing request/response. Alert on queue lag, disk, partition creation, backup failure, collector offline and unresolved control ambiguity.

Provisional operational goals (measure, don't guarantee): 500 simulated devices with configured mixed poll groups; >=95% due host polls start within 15s of schedule; read API p95 <300ms on reference hardware for common 50-row list/detail, excluding client network; charts p95 <1s at bounded 1,000 buckets; no cross-device failure propagation; control jobs isolated from poll backlog. Define benchmark host specs in report (starting example 4–8 vCPU, 16 GB RAM, SSD; not sizing guarantee). Load test 1,000 synthetic devices including 10% timeouts and auth errors. Tune job limits, retention and indexes based on actual measurements. Start with one local collector, avoid claiming 1,000 hardware device support until lab/canary measured.

### 14.2 Backup and recovery

Daily encrypted PostgreSQL backups initially; define RPO 24h/RTO 4h as provisional, evaluate WAL/PITR for tighter target. Restore to isolated environment and prove credential decryption using separately controlled recovery key, placement consistency and audit history. Backup scope includes jobs/action records; after restore, disable control and pause stale actions, require explicit reconciliation of pending/dispatching records before reenabling. Never execute historical queued power actions on restore. Create runbooks: DB full, collector down, BMC credential invalid, TLS certificate changed, missing hardware, power action unknown outcome, alert storm, rollback. Schema migrations forward-only preferred; destructive changes require backup, expand/contract and review. Rollback app only if schema compatible; do not blindly revert production migrations.

Deployment stages: local mocks → test database → lab BMC read-only → authorized production canary monitoring (small known set) → gradual enrollment → operator-approved control enablement on lab and later production devices. Keep existing DCIM separate; no simultaneous conflicting automation/control. If polling load degrades BMC, pause collector and lower concurrency/interval. If identity mapping wrong, disable endpoint and control immediately, preserve evidence and correct mapping with review. Monitoring/control kill switches independent; disable control does not stop read-only monitoring. Any production outage response remains operator-owned.

### 14.3 Distributed collector (post-MVP)

When central host cannot reach management VLANs, deploy one collector per site in local management network. Agents initiate outbound mTLS to central HTTPS, enroll with single-use bootstrap token and rotate identity; site-bound scopes and signed/authorized job assignment. Avoid central DB credentials across sites. Use narrow endpoints for claim/heartbeat/observations/action status; encrypted scoped credential retrieval or site-local secret provider. No generic remote shell or raw URL fetch. Enforce site fencing/assignment epoch, observation idempotency and stale lease rejection. Buffer bounded encrypted telemetry locally with disk quota/TTL, retry safe upload; never buffer destructive commands for offline execution. Power action requires fresh online lease, identity, authorization and expiry; never execute after reconnect without valid intent and no previous dispatch. If collector disconnected during action, central marks unknown and reconciles; no failover dispatch. Show collector status and lag. Pilot one remote site; test disconnection, replay, duplicates, cross-site secret access and certificate revoke. Do not design automatic cross-site failover without proving network reachability and fencing. This milestone is explicitly optional for MVP.

## 15. Work breakdown and milestone gates

Implement in dependency order. A milestone is complete only with runnable features, tests and documented actual results. Estimates intentionally omitted: repository, team speed and hardware availability unknown. Use work IDs in commits and progress reports.

| Milestone | Work items | Gate / deliverable |
|---|---|---|
| M0 — Bootstrap | W01 initialize monorepo, dependencies, Compose, CI; W02 schema migration infrastructure, OpenAPI, demo fixtures; W03 app shell/theme, health/logging | Fresh clone boots with one documented command; CI green; no hardcoded real secrets |
| M1 — Auth and security | W04 user/session/CSRF/MFA; W05 RBAC/site scopes/audit; W06 secret provider/key lifecycle | Site isolation verified; runtime secret redaction, key restore test; authenticated UI |
| M2 — DCIM inventory | W07 sites/rooms/racks/types; W08 device CRUD/import; W09 placement/reservation constraints; W10 SVG rack detail/history; W11 interfaces/cables | Server + switch rack inventory fully usable; overlap/race/move rollback tests pass |
| M3 — IPAM | W12 VRF/prefix/address/VLAN schema/API; W13 allocator, assignments, UI utilization | IPv4/IPv6 containment and race tests; BMC IP linked to inventory |
| M4 — Redfish onboarding | W14 endpoint/trust policy; W15 unique credential enrollment/CSV preview; W16 secure transport/session manager; W17 capability/identity discovery; W18 generic and Dell fixture adapters | Synthetic BMC end-to-end enrollment; wrong credentials/identity handled; lab read-only if authorized |
| M5 — Monitoring engine | W19 durable jobs/lease/fairness; W20 snapshot + component reconciliation; W21 power/thermal sample store/rollups; W22 event logs and host state timeline | UI shows fresh/stale state independently; component fault/absence scenarios pass; no fake readings |
| M6 — NOC operations | W23 dashboard and detailed monitoring tabs; W24 alert rule engine/ack/maintenance; W25 charts/energy/coverage/SSE | Fault to alert to acknowledgment to recovery works; energy tests and permissions pass |
| M7 — Controlled power | W26 power intent/approval/RBAC; W27 durable execution/reconciliation; W28 action UI/history, kill switches | Mock ambiguity/no replay tests pass; lab control only authorized; production control off by default |
| M8 — Production readiness | W29 backup/restore, retention and runbooks; W30 load and failure injection; W31 security review and compatibility matrix; W32 canary checklist | Release package ready; known gaps documented; operator approval required before deployment |
| M9 — Later enhancements | W33 distributed collector; W34 optional EventService; W35 SNMPv3 switch monitoring; W36 external secret provider/account provisioning; W37 OIDC/SSO | Separate ADR and acceptance gates per feature; not required for initial launch |

**Vertical slice order:** M0–M2 first gives a usable inventory product. M3 links addressing. M4–M6 gives read-only hardware monitoring without power risk. M7 adds control only after monitoring/identity/audit are stable. M8 hardens MVP. M9 is not part of MVP. If hardware access is unavailable, ship mock-verified feature behind disabled production flags and mark hardware validation pending; never substitute a fabricated compatibility report.

### 15.1 Agent task format

For each work item, report:

```text
Work ID / milestone:
Goal and dependency:
Files to create or modify:
Schema/API/UI changes:
Security and failure modes:
Tests added and commands run:
Actual results (pass/fail/skipped, evidence):
Remaining risks / deviation ADR:
Commit / next work item:
```

Do not start M7 while M4/M5 identity and collector tests are failing. Do not broaden to full NetBox parity. If a library or implementation decision conflicts with this spec, write ADR with alternatives, risk and migration; do not silently substitute. Provide user-facing release notes in Indonesian or English and operator runbooks with screenshots from running application only.

## 16. Acceptance test matrix — release blockers

Test levels: pure Go domain/unit tests; PostgreSQL integration against real DB; HTTP mock Redfish (httptest TLS with generated CA), fixture-based adapter tests; frontend Vitest and Playwright; fault injection and controlled lab tests. No real credentials or production BMC in CI. Tests explicitly assert no unauthorized BMC HTTP call for denied power actions. Use deterministic clock for scheduler and energy, race tests and transaction conflict tests. Include negative cases; below is minimum acceptance matrix.

| ID | Scenario | Expected result |
|---|---|---|
| T01 | Fresh install + migrations | All services healthy, bootstrap admin secure; no demo secrets in prod |
| T02 | Login, CSRF, session expiration/revoke | Unauthorized mutation denied; expired streams closed |
| T03 | User in Site A requests Site B device, nested event or metrics | No data leak or action; 403/404 as appropriate |
| T04 | Add 42U rack, 2U server and 1U switch | Correct U display and placement |
| T05 | Overlap U or outside rack bounds | Rejected transactionally; no inconsistent rows |
| T06 | Concurrent overlapping placement requests | One succeeds; other 409 |
| T07 | Half-depth lanes vs full-depth conflict | Valid coexistence only when policy allows; full blocks both |
| T08 | Move to occupied rack | Entire move rolled back; original placement preserved |
| T09 | Rack shrink/archive with devices | Invalid transition blocked; explicit workflow required |
| T10 | IPv4/IPv6 unique IP in VRF and valid parent | Constraints enforced; duplicate different VRF allowed |
| T11 | Concurrent address allocation | No duplicate assignment |
| T12 | IPv6 large prefix utilization | Precise count; no full range enumeration |
| T13 | Import inventory same asset twice | Review/update or idempotent result, no duplicate |
| T14 | 3 BMCs with distinct passwords | Correct binding and authentication per device |
| T15 | Wrong password for one BMC | Only that endpoint auth_failed; no retry storm |
| T16 | Read DB, UI/API/logs after credential enrollment | No plaintext password/token; masked metadata only |
| T17 | Wrong KEK or tampered ciphertext | Decryption fails closed; no secret fallback |
| T18 | Bulk import duplicate or invalid row | Preview safe, per-row result, no secret returned |
| T19 | URL outside management scope/redirect or malicious resource URI | Request blocked before egress; no token forwarded |
| T20 | Invalid TLS certificate/pin change | Fail closed; operator review required |
| T21 | Session expired + simultaneous safe GET | One refresh, bounded retries, no token leak |
| T22 | Legacy and modern Redfish fixture discovery | Correct capability mapping; no hardcoded IDs |
| T23 | Multi-system or mismatched serial | Manual mapping/review required; controls disabled |
| T24 | Worker crash during GET poll | Lease recovered; stale writer fenced; no duplicate observations |
| T25 | 10% endpoints timeout | Others continue within measured capacity; lag surfaced |
| T26 | DIMM Critical reported | Critical component alert with slot and source evidence |
| T27 | Previously present DIMM omitted in partial poll | Not flagged as absent; stale/partial shown |
| T28 | DIMM missing in two complete enumerations | Suspected missing alert and diff, no invented cause |
| T29 | DIMM replacement same slot | Identity history preserved, recovery confirmed |
| T30 | Disk failed and RAID degraded | Separate component and volume state |
| T31 | Host Off with BMC reachable | Correct independent states; no blanket offline error |
| T32 | BMC unreachable while last host On | Host last-known On/stale, not inferred Off |
| T33 | Unsupported sensor or zero measurement | Unsupported null; explicit zero retained |
| T34 | 300 W constant, 24h full coverage | Energy 7.2 kWh ± numeric tolerance |
| T35 | Telemetry gap or counter reset | No fabricated kWh; coverage reduced |
| T36 | Rack aggregate with missing devices / duplicate chassis scope | No double counting, coverage shown |
| T37 | Duplicate event ID, log clear and ID reuse | Proper dedup and generation; no dropped new event |
| T38 | External host Off→On observed | Timeline with observation precision; no false exact reboot time |
| T39 | Reboot between polls without evidence | Not claimed verified merely from On→On |
| T40 | Maintenance window active | Alerts visible and suppression recorded; collection continues |
| T41 | Repeated same alert + acknowledge + recovery | Single active alert, history, resolve only fresh evidence |
| T42 | Power control feature flag disabled | No BMC POST, even for privileged API caller |
| T43 | Viewer/NOC lacking power grant submits action | Denied; zero BMC POST |
| T44 | Requester self-approves or expired approval | Denied; zero BMC POST |
| T45 | Identity, capability, policy or host state changes after approval | Block dispatch; require new request |
| T46 | GracefulRestart unsupported, ForceRestart supported | Graceful option disabled, no fallback |
| T47 | Approved graceful shutdown, BMC 204, fresh Off | Accepted then verified; audit evidence |
| T48 | BMC 202 with task monitor, then task complete | Task status and observed host effect tracked separately |
| T49 | POST times out after BMC receives request | Unknown outcome, no replay, reconcile with GET |
| T50 | Executor crashes after dispatch intent persisted | Unknown outcome after lease, zero automatic POST replay |
| T51 | Duplicate action API idempotency key | Same intent returned; payload mismatch conflict |
| T52 | Two simultaneous power intents same endpoint | At most one active; unresolved outcome blocks conflict |
| T53 | Graceful shutdown does not complete | Unverified/timeout, no ForceOff escalation |
| T54 | Force action without extra privilege or second approval | Denied; no BMC POST |
| T55 | Authorized user cancels after dispatch | Cannot claim canceled; execution/evidence continues |
| T56 | SSE reconnect, scoped events and session revoke | Bounded replay/refetch; no cross-site exposure |
| T57 | DB backup and isolated restore | Asset, history, keys recover; restored power queue disabled |
| T58 | Retention and rollup job fails | Raw partitions preserved; alert, recoverable job |
| T59 | Collector offline and API running | Dashboard works from snapshots, freshness visible |
| T60 | Load benchmark mixed 500/1,000 synthetic devices | Actual latency, lag, DB growth and constraints documented |
| T61 | Authorized lab Dell generations | Exact firmware/feature matrix; unsupported explicitly stated |
| T62 | Lab power operation with approval | Correct target, observed evidence and audit; no production action |

Tests T61/T62 cannot be declared passed without real authorized lab evidence. They are gates for asserting hardware compatibility or enabling production power, not for running local mock-only development. Document skips and reason. Security regressions, unauthorized action paths, data corruption or automatic replay are release blockers regardless of feature count.

## 17. Reference documentation and engineering notes

Use official standards and actual device discovery as implementation inputs. References below were verified during planning on 9 December 2026; actual firmware may implement older versions. Do not blindly target the most recent schema on legacy hardware. These links support architecture decisions; the application, measurements and compatibility have not been tested or implemented by the plan author.

- DMTF Redfish specification (DSP0266, HTML reference): https://redfish.dmtf.org/schemas/DSP0266_1.20.1.html — protocol, authentication/session lifecycle, HTTP semantics and links.
- DMTF Redfish data model specification (2026.1): https://redfish.dmtf.org/schemas/DSP0268_2026.1.html — resource semantics and reset values; discover what is advertised, do not assume all options exist.
- DMTF Redfish resource/schema guide: https://redfish.dmtf.org/schemas/v1/DSP2046_2025.3.html — resource descriptions and versioned capabilities.
- Dell iDRAC Redfish documentation hub: https://www.dell.com/support/kbdoc/en-us/000178045/redfish-api-with-dell-integrated-remote-access-controller — choose exact iDRAC generation and firmware guide.
- Dell iDRAC8 Power resource example: https://www.dell.com/support/manuals/en-uk/poweredge-t130/idrac8_redfishapiguide_2.70.70.70/power?guid=f7cd656b-7062-4070-8d9f-2b1497ee0bce&lang=en-us — legacy power model example, not universal endpoint.
- OWASP Secrets Management: https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html — secret lifecycle and least privilege.
- OWASP SSRF Prevention: https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html — secure outbound request design; private management networks require explicit policy.
- PostgreSQL range types and exclusion constraints: https://www.postgresql.org/docs/current/rangetypes.html — database occupancy constraints; use docs for pinned stable version.
- Mantine getting started: https://mantine.dev/getting-started/ — component library and MIT licensing; Vite integration.

## 18. Definition of done and handoff prompt

Deliver full source, lockfiles, migration history, Compose development/production profiles, `.env.example` without secrets, OpenAPI specification, generated client, fixture simulator, demo seeds, automated tests, CI workflow, documented permission matrix, backup/restore scripts and runbooks, lab compatibility matrix, load report, release checklist and known limitations. Include screenshots only after real UI is built. Include setup instructions from a clean clone and operator workflow for creating rack, adding a server/switch, onboarding unique BMC credential, investigating DIMM fault, viewing power chart, and requesting/approving a power action. Record all decisions and deviations. Do not claim production-ready before operator security review, restore drill and authorized canary/lab test.

### Ready-to-use coding agent prompt

```text
Act as the implementation engineer for a new internal DCIM/IPAM platform.
Read DCIM-IPAM-Greenfield-Implementation-Plan.md fully. It is the architectural source of truth.
This is a GREENFIELD application, not an upgrade of the existing DCIM. Do not overwrite or deploy to the existing system.

Use the selected stack (Go modular monolith, PostgreSQL, React/Vite/TypeScript/Mantine, Caddy, Docker Compose). Follow the repository layout, database invariants, API contracts, security policies and milestone gates.

First inspect the repository. If empty, implement M0 only: initialize the monorepo, local Compose, schema migration tooling, OpenAPI, UI shell and CI. Write AGENTS.md, architecture ADRs, and docs/progress.md. Run tests and report actual results before proceeding to M1. Continue milestone by milestone in dependency order; keep the project runnable.

Essential product behavior: physical rack inventory for servers and switches, IPAM, unique BMC credentials per device, secure Redfish polling, hardware fault and inventory-change alerts, power/thermal history with coverage, and separately authorized host power operations. Distinguish stale/unknown data from real hardware failure. Never assume a reset action is supported or repeat a mutating POST after an uncertain result. Never auto-force a graceful action. All production power controls disabled by default.

Use mocks and synthetic credentials only unless a human explicitly authorizes lab access. Do not contact or mutate production BMCs, scan networks, deploy, migrate a production database or rotate credentials. Report real test outcomes and hardware gaps. If a deviation is necessary, record an ADR before implementing it. Do not ask the architectural author to re-decide minor implementation details already covered by this spec.

At each gate provide work IDs, changed files, commands/tests, actual results, known issues and next milestone. Start with M0 now.
```

### Open decisions for the owner before production (do not block mock-based development)

1. Exact device count, sites, BMC firmware and network routes; select local vs remote collector deployment.
2. Authorized source of each BMC credential; service account privileges and control credential policy.
3. Actual server sizing, telemetry retention, backup/RPO/RTO and energy tariff.
4. Internal domain/TLS trust, identity provider and MFA requirements; production approval roles.
5. Which non-Dell devices and switch monitoring requirements matter beyond inventory.
6. Whether to migrate historical data from existing DCIM; this plan does not assume access or migration.

End of specification.
