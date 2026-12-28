# M5 Monitoring Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every BMC with status `ready` and monitoring on is polled on a durable schedule. Host state, power and temperature samples, component health and inventory changes, hardware events and host power transitions are stored as evidence. The UI shows connectivity, host power, health and freshness as separate axes.

**Architecture:** The collector claims due `(endpoint, group)` schedule rows with lease and fence. It reuses one Redfish session per endpoint, runs a group collector (`redfish.Collect`) that returns a normalised observation, and writes snapshot, components, samples, events and transitions in one fenced transaction. The worker maintains sample partitions, rollups and retention. The API serves read models; freshness is computed at read time. The UI adds a device `Kesehatan` tab plus the `/monitoring/health` and `/monitoring/events` pages.

**Tech Stack:** Go stdlib, pgx + sqlc + Goose (declarative partitioning), React + TypeScript + TanStack Query + Vitest + Playwright (existing).

**Spec:** `DCIM-IPAM-Greenfield-Implementation-Plan.md` sections 8.2, 8.4, 8.5, 9, 10.1, 10.3, 15 (M5 row), 16 (T24 to T39, except the alert half of T26/T28 and T36, which are M6). Decisions: `docs/adr/0008-m5-monitoring-engine-scope.md`; M4 base: `docs/adr/0007-m4-redfish-onboarding-scope.md`.

## Global Constraints

- Mock Redfish and documentation addresses only. No real BMC, no scan, no POST to a BMC other than session login and logout.
- Missing data is `null`, never `0`. An explicit measured `0` is kept. Never synthesise readings. NaN, infinity and impossible values are stored with quality `invalid`, never corrected.
- Axes stay separate: connectivity `reachable|unreachable|auth_failed|tls_failed|disabled|unknown`; host power `on|off|powering_on|powering_off|unknown` (raw kept); health `ok|warning|critical|unknown`; presence `present|absent|not_observed`; freshness `fresh|stale|never_observed`; completeness `complete|partial|failed|unsupported`.
- Intervals: state 30 s, telemetry 60 s, components 300 s, events 60 s; jitter ±10 %; freshness deadline 3 × interval + 30 s.
- Concurrency: `COLLECTOR_POLL_WORKERS` default 20 (1..200), `COLLECTOR_POLL_SITE_CAP` default 10 (1..200), one poll in flight per endpoint. Lease 90 s; per-request timeouts from M4 transport; group deadline 60 s.
- Auth failure pauses the endpoint for 15 min. Backoff for unreachable or timeout is interval × 2^n, capped at 10 min. No in-run retries.
- Retention: raw samples 14 days, `5m` rollups 90 days, `1h` rollups 365 days. At most 200 new events per run. Event message is capped at 1,024 characters and strings at 256.
- No secrets or raw payloads in DB, logs or API. Site-scoped reads return 404 for other sites.
- UI text Indonesian, API codes English, status shown as colour plus text, missing value `—`, mockup components.
- Test containers capped at 2 CPU / 2 GB; Go tests use `-p 2`. Compose projects `invenio-dcim*` only.
- OpenAPI first, then regenerate `schema.gen.ts`; sqlc generated code is never edited by hand.

## Review Focus

1. **Late or duplicate writer after lease loss (T24):** a runner whose lease expired and was reclaimed must not write a snapshot, samples, events or components. Task 3 `TestFencedWriterDiscarded`.
2. **Partial or failed component collection (T27):** no component is marked absent; existing records keep values and are marked not observed in this run, with the group `partial`. Task 4 `TestPartialInventoryKeepsComponents`.
3. **BMC unreachable or auth failure after host was On (T32, plan 9.1):** host power stays last-known `on` with its observed time and becomes stale; never inferred `off`; auth failure pauses polling, with no login storm. Task 3 `TestUnreachableKeepsLastKnown`, `TestAuthFailurePausesEndpoint`.
4. **Missing, zero or invalid readings (T33):** an absent sensor gives no sample; `0` W measured is stored as 0; NaN or negative RPM is quality `invalid`; the UI shows `—` for missing. Task 2 `TestTelemetryNullZeroInvalid`, Task 7 test.
5. **Event log wrap, clear and id reuse (T37):** a reused id with a different created time or message is a new event; the same entry twice is one row; a cleared log does not drop later entries. Task 4 `TestEventDedupAndReuse`.

---

## File Structure

| Path | Responsibility |
|---|---|
| `backend/migrations/00009_monitoring.sql` | schedules, snapshots, components, changes, samples (partitioned), rollups, events, power transitions, heartbeats, partition functions, grants, permission `monitoring.sync` |
| `backend/queries/monitoring.sql` | collector and worker writes |
| `backend/queries/monitoring_read.sql` | API read models |
| `backend/internal/redfish/collect*.go` | per-group collection and normalisation (generic modern, legacy Power/Thermal) |
| `backend/internal/redfish/mock/` | mutable mock (`Set`, `Delete`), richer fixtures |
| `backend/internal/monitoring/` | pure logic: freshness, component reconcile, event fingerprint, energy and rollup maths, backoff |
| `backend/internal/collector/poller.go` | schedule claim loop, session cache, fenced writer |
| `backend/internal/collector/maintain.go` | partitions, rollups, retention (worker role) |
| `backend/internal/httpapi/monitoring_handlers.go` | read API, sync now |
| `frontend/src/features/monitoring/` | device tab, health page, events page |

---

### Task 1: Schema, permission and queries (W19 to W22 data)

**Files:** Create `backend/migrations/00009_monitoring.sql`, `backend/queries/monitoring.sql`, `backend/queries/monitoring_read.sql`; modify `docs/adr/README.md`; Test `backend/internal/store/monitoring_integration_test.go`.

**Interfaces (tables):**
- `poll_schedules(endpoint_id → bmc_endpoints, grp CHECK IN ('state','telemetry','components','events'), site_id, next_due_at, lease_owner, lease_expires_at, fence bigint DEFAULT 0, failures int DEFAULT 0, paused_until, sync_requested_at, PK(endpoint_id, grp))`.
- `bmc_snapshots(endpoint_id, grp, PK both, generation bigint, observed_at, last_attempt_at, last_success_at, completeness CHECK set, error_code text NULL, data jsonb CHECK size ≤ 64 KiB)`.
- `hardware_components(id, endpoint_id, device_id, site_id, category CHECK IN ('memory','processor','psu','fan','drive','volume'), slot_key text ≤ 256, resource_uri, serial, part_number, model, capacity_mib bigint NULL, health CHECK, state_raw, presence CHECK, missing_count int DEFAULT 0, suspected_missing bool, first_seen_at, last_seen_at, retired_at NULL)`; partial unique `(endpoint_id, category, slot_key) WHERE retired_at IS NULL`.
- `component_changes(id, component_id, endpoint_id, site_id, kind CHECK IN ('appeared','health_changed','replaced','suspected_missing','returned','retired'), before jsonb, after jsonb, observed_at)` append-only (no UPDATE/DELETE grants).
- `metric_samples(endpoint_id, site_id, metric_key CHECK set, scope text NOT NULL DEFAULT '', role text NULL, value float8 NULL, unit, quality CHECK IN ('ok','invalid'), source_path, sample_at, generation) PARTITION BY RANGE (sample_at)`, PK `(endpoint_id, metric_key, scope, sample_at)`.
- `metric_rollups(endpoint_id, site_id, metric_key, scope, resolution CHECK IN ('5m','1h'), bucket_start, count, min, max, avg, covered_seconds, energy_wh NULL, PK(endpoint_id, metric_key, scope, resolution, bucket_start))`.
- `hardware_events(id, endpoint_id, device_id, site_id, log_uri, entry_id, fingerprint bytea, severity CHECK IN ('ok','warning','critical','unknown'), severity_raw, message_id, message ≤ 1024, occurred_at NULL, received_at, component_id NULL)`; unique `(endpoint_id, fingerprint)`.
- `host_power_transitions(id, endpoint_id, device_id, site_id, from_state, to_state, from_observed_at, to_observed_at)`.
- `collector_heartbeats(owner PK, role, started_at, last_seen_at)`.
- Functions `monitoring_ensure_partitions(days int)` and `monitoring_drop_partitions(before date)` as `SECURITY DEFINER`, EXECUTE for `dcim_worker` only; drop refuses a day without `5m` rollups for each endpoint that had samples.
- Grants: collector INSERT/UPDATE on schedules, snapshots, components, events, transitions, samples and heartbeats, INSERT only on changes; worker SELECT samples, INSERT/UPDATE rollups and DELETE old rollups; API SELECT all, UPDATE `poll_schedules(next_due_at, sync_requested_at)`, INSERT/DELETE schedules.
- Permission `monitoring.sync` granted to `noc_operator`, `inventory_admin`, `security_admin`.

- [ ] **Step 1:** `TestMonitoringSchema` (table-driven): duplicate schedule row → unique violation; two active components in the same slot → unique; sample with an unknown key → check violation; collector cannot UPDATE `component_changes`; API cannot INSERT samples; `monitoring_ensure_partitions(3)` creates today+3 partitions and is idempotent; `monitoring_drop_partitions` keeps a day whose rollups are missing; the migration applies on top of the M4 schema with data.
- [ ] **Step 2:** `scripts/test.sh go-integration` → FAIL.
- [ ] **Step 3:** Migration, queries, `sqlc generate`.
- [ ] **Step 4:** go-integration and go-unit (`sqlc diff` clean) → PASS.
- [ ] **Step 5:** Commit `M5: monitoring schema (W19-W22)`.

### Task 2: Group collection and mock (W20, W21, W22 Redfish side)

**Files:** Create `backend/internal/redfish/collect.go`, `collect_test.go`; modify `mock/mock.go` (`func (s *Server) Set(path string, res map[string]any)`, `Delete(path)`, `SetDown(bool)` to refuse connections), `mock/fixtures/generate.py` and the regenerated fixtures.

**Interfaces:**
```go
type Group string // "state","telemetry","components","events"
type Observation struct {
  Group Group; ObservedAt time.Time; Completeness string; Errors []PartialError
  State *HostState; Samples []Sample; Components []Component; Events []Event
}
type HostState struct { Power string; PowerRaw *string; Health string; HealthRaw *string }
type Sample struct { Key, Scope string; Role *string; Value *float64; Unit, Quality, Source string }
type Component struct { Category, SlotKey, URI string; Serial, PartNumber, Model *string; CapacityMiB *int64; Health string; StateRaw *string; Presence string }
type Event struct { LogURI, EntryID string; Created *time.Time; Severity string; SeverityRaw, MessageID *string; Message string }
func Collect(ctx context.Context, c *Client, systemURI string, d *Discovery, g Group, sinceEntry string) (*Observation, error)
```
Fixtures: every fixture gets two DIMMs (`DIMM_A1` OK, `DIMM_A2` OK), two PSUs, two fans with readings, an inlet and a CPU temperature, power consumed (`EnvironmentMetrics.PowerWatts` modern, `PowerControl[0].PowerConsumedWatts` legacy), drives plus one volume (modern `Storage`), and SEL entries for dell fixtures (3 entries, one Critical).

- [ ] **Step 1:** Tests against the mock: `TestCollectStateGenericAndLegacy` (power `on`, health `ok`; `PowerState: "PoweringOn"` → `powering_on`, raw kept); `TestTelemetryNullZeroInvalid` (Review Focus 4: no fan reading → no sample; `PowerConsumedWatts: 0` → value 0 quality ok; NaN string or `-5` RPM → quality invalid; temperature role `inlet` only when `PhysicalContext: "Intake"` or name says Inlet); `TestComponentsModernAndLegacy` (categories, slot keys `DIMM_A1`, PSU `0`, drive and volume separate, volume `Degraded` → health warning); `TestComponentsPartial` (403 on Memory → completeness `partial`, memory not present in output, other categories present); `TestEventsIncremental` (since entry id returns only newer; message capped at 1,024); `TestCollectStringCaps` (300-char model → 256).
- [ ] **Step 2:** `scripts/test.sh go-unit` → FAIL. **Step 3:** implement (generic first; legacy paths `Power`/`Thermal` arrays; no hard-coded system id). **Step 4:** PASS.
- [ ] **Step 5:** Commit `M5: Redfish group collection and mock fixtures (W20-W22)`.

### Task 3: Poller: schedule, lease, fence, session reuse (W19, T24, T25, T31, T32)

**Files:** Create `backend/internal/monitoring/{freshness.go, backoff.go}` with tests, `backend/internal/collector/poller.go`, `poller_integration_test.go`; modify `cmd/dcim/main.go`, `internal/config` (`COLLECTOR_POLL_WORKERS`, `COLLECTOR_POLL_SITE_CAP`), `compose.yaml`, `.env.example`, `docs/architecture.md`.

**Interfaces:**
- `func Freshness(lastSuccess *time.Time, interval, now) string`; `Interval(group) time.Duration`; `func NextDue(now, interval, failures int, rnd func() float64) time.Time`.
- `type Poller struct`; `func NewPoller(pool, keys, log, PollOptions) *Poller`; `Run(ctx)`; `RunOnce(ctx) (bool, error)`; `PollOptions{Owner string; Workers, SiteCap int; Lease time.Duration; Transport redfish.TransportOptions; Now func() time.Time}`.
- Query `ClaimPollSchedule(owner, lease_seconds, site_cap)` joins endpoints with `status='ready' AND monitoring_enabled AND archived_at IS NULL`, `next_due_at <= now()`, `paused_until` past, lease free or expired, no other active lease for the endpoint, site active leases < cap; bumps fence.
- Heartbeat upsert every 15 s.

- [ ] **Step 1:** Unit: `TestFreshness` table (never → never_observed; 89 s for 30 s group → fresh; 121 s → stale); `TestNextDueJitterAndBackoff` (within ±10 %; failures 3 → ×8; cap 10 min). Integration: `TestPollsAllGroupsAndWritesSnapshots`; `TestFencedWriterDiscarded` (Review Focus 1: claim, expire, reclaim, old writer writes nothing); `TestOnePollPerEndpointAndSiteCap`; `TestUnreachableKeepsLastKnown` (Review Focus 3: mock down → state group failed, snapshot keeps power `on` and old observed_at, connectivity `unreachable`, failures++); `TestAuthFailurePausesEndpoint` (password changed on mock → exactly one login attempt across 3 polls, paused 15 min, endpoint connectivity `auth_failed`); `TestHostOffBMCReachable` (T31: power `off`, connectivity reachable, health keeps its own value); `TestSessionReusedAcrossPolls` (two polls → one login); `TestTimeoutOthersContinue` (T25: one slow mock does not delay another endpoint's poll).
- [ ] **Step 2-4:** fail, implement, pass. The writer for components, samples and events is a stub returning nil here; Task 4 and 5 fill it.
- [ ] **Step 5:** Commit `M5: collector poller with lease and fence (W19)`.

### Task 4: Components, events and power timeline (W20, W22; T26 to T30, T37 to T39)

**Files:** Create `backend/internal/monitoring/{components.go, events.go}` with tests; modify `collector/poller.go` (writer), `poller_integration_test.go`.

**Interfaces:**
- `func Reconcile(prev []StoredComponent, obs []redfish.Component, complete bool, missingThreshold int) Plan` → `Plan{Inserts, Updates, Changes []Change}`; threshold 2.
- `func Fingerprint(e redfish.Event) [32]byte` over log URI, entry id, created, message id, message.
- Power transition rule: insert when previous `state` snapshot was fresh, the new one is complete, and power differs.

- [ ] **Step 1:** Unit `TestReconcile` table: first inventory → all `appeared`; DIMM_A1 health Critical → `health_changed` with before/after; omitted in partial → nothing (Review Focus 2); omitted in one complete run → `missing_count 1`, no change; omitted twice → `suspected_missing`; back → `returned`; same slot new serial → old `retired`, new `replaced`; drive Failed and volume Degraded stay separate rows. `TestEventDedupAndReuse` (Review Focus 5). Integration: `TestPartialInventoryKeepsComponents`, `TestDimmCriticalRecordedWithEvidence` (T26), `TestPowerTransitionOffOn` (T38: from/to observed_at both set) and `TestNoRebootInferred` (T39: On→On gives no transition).
- [ ] **Step 2-4:** fail, implement, pass.
- [ ] **Step 5:** Commit `M5: component reconciliation, events, power timeline (W20, W22)`.

### Task 5: Samples, rollups, energy and retention (W21; T33 to T35)

**Files:** Create `backend/internal/monitoring/energy.go` with test, `backend/internal/collector/maintain.go`, `maintain_integration_test.go`; modify `cmd/dcim/main.go` (worker runs `collector.NewMaintainer(pool, log).Run(ctx)` every minute).

**Interfaces:**
- `func EnergyWh(samples []Point, maxGap time.Duration, from, to time.Time) (wh float64, covered time.Duration)`; trapezoid only for adjacent ok points with gap ≤ maxGap (2.5 × 60 s), segments split at bucket edges; no extrapolation.
- `Maintainer.RunOnce(ctx)`: ensure partitions (3 days), compute `5m` rollups for closed buckets not yet rolled up, `1h` from raw, then retention (raw 14 d, `5m` 90 d, `1h` 365 d).

- [ ] **Step 1:** Unit `TestEnergyConstant300W24h` (T34: 7.2 kWh ±0.001); `TestEnergyGapNotIntegrated` (T35: 10 min gap → covered excludes it); `TestEnergyInvalidSkipped`. Integration `TestRollupsAndRetention` (samples across two buckets → correct count/min/max/avg/covered; second run idempotent; day older than 14 d dropped only after its rollups exist); `TestSamplesWrittenByPoller` (telemetry poll stores samples; missing fan → no row; explicit 0 W → row with 0).
- [ ] **Step 2-4:** fail, implement, pass.
- [ ] **Step 5:** Commit `M5: samples, rollups, energy, retention (W21)`.

### Task 6: Monitoring API (read models, sync now)

**Files:** Modify `api/openapi.yaml`, `internal/httpapi/router.go`; create `internal/httpapi/monitoring_handlers.go`, `monitoring_integration_test.go`; regenerate TS.

**Interfaces:**
- `GET /devices/{id}/monitoring` → `{endpoint_id|null, monitoring_enabled, connectivity, host: {power, power_raw, health, observed_at, freshness}, groups: [{group, freshness, completeness|null, last_attempt_at, last_success_at, error_code}], readings: [{key, scope, role, value|null, unit, quality, sample_at, freshness}], paused_until|null}`; 404 `not_found` across sites.
- `GET /devices/{id}/components` → items grouped by category with health, presence, suspected_missing, serial, last_seen_at; `GET /devices/{id}/component-changes?cursor`.
- `GET /devices/{id}/events?cursor&severity`, `GET /monitoring/events?site_id&severity&cursor` (site-filtered).
- `GET /devices/{id}/power-transitions?cursor`.
- `GET /monitoring/health?site_id&cursor` → per monitored device: name, site, connectivity, power, health, worst component health, freshness of `state`, last_success_at.
- `GET /monitoring/collector` → heartbeats and `lag_seconds` (oldest overdue due time), needs `monitoring.read`.
- `POST /devices/{id}/monitoring/sync` → 202; needs `monitoring.sync`; 429 `sync_rate_limited` within 60 s; 409 `monitoring_disabled`.
- Enabling monitoring (M4 endpoint) inserts the four schedule rows due now; disabling deletes them.

- [ ] **Step 1:** Integration: `TestDeviceMonitoringAxes` (state written directly to snapshots → response axes independent; stale computed); `TestMonitoringSiteIsolation` (404 for other site on every route, global events list filtered); `TestSyncNowRateLimitAndPermission` (viewer 403, noc 202, second 429); `TestEnableMonitoringCreatesSchedules`; `TestMissingReadingIsNull`.
- [ ] **Step 2-4:** fail, implement (OpenAPI first), pass.
- [ ] **Step 5:** Commit `M5: monitoring read API and sync now`.

### Task 7: Frontend: Kesehatan tab, health and events pages

**Files:** Create `frontend/src/features/monitoring/{monitoring.ts, HealthTab.tsx, HealthPage.tsx, EventsPage.tsx, monitoring.test.tsx}`; modify device detail tabs, router, navigation (`/monitoring/health`, `/monitoring/events` built), `api/client.ts`, styles.

**Interfaces:** Indonesian labels: health `Sehat`, `Peringatan`, `Kritis`, `Tidak diketahui`; power `Menyala`, `Mati`, `Sedang menyala`, `Sedang mati`, `Tidak diketahui`; freshness `Terbaru`, `Basi`, `Belum pernah terbaca`; presence `Terpasang`, `Tidak ada`, `Tidak teramati`, `Diduga hilang`. Missing value `—`; times with "diamati" label. Stale notice: "Data basi. Nilai di bawah berasal dari pembacaan terakhir pada <waktu>." Button `Sinkronkan sekarang` (needs `monitoring.sync`). Polling every 15 s while the tab is visible.

- [ ] **Step 1:** Vitest: `axes render independently` (power Menyala + connectivity Tidak terjangkau + Basi); `missing reading shows dash not 0`, `explicit 0 W shows 0 W`; `stale notice with last observed time`; `components grouped with suspected missing label`; `sync button hidden without permission, shows rate limit message`; `health page lists devices with freshness`; `events page filters severity`; empty, loading, error states.
- [ ] **Step 2-4:** `scripts/test.sh web-unit` fail, implement with mockup sections (`hardware-grid`), pass.
- [ ] **Step 5:** Commit `M5: monitoring UI (Kesehatan, Event Log)`.

### Task 8: E2E, docs, review, tag

**Files:** Modify `frontend/tests/e2e/stage5-monitoring.spec.ts` (new), fixtures if needed, `docs/runbooks/monitoring.md`, `docs/runbooks/README.md`, `docs/progress.md`, `backend/testdata/redfish/README.md`.

- [ ] **Step 1:** Playwright `stage5`: enrol `.13` (dell-idrac9), enable monitoring, `Sinkronkan sekarang`, Kesehatan tab shows Menyala, Sehat, power W reading, two DIMMs and the SEL critical event; health page lists it; events page filters Kritis; mobile 375 px has no overflow; no console errors.
- [ ] **Step 2:** `scripts/test-e2e.sh` and `scripts/test.sh` → PASS.
- [ ] **Step 3:** Runbook with screenshots from the e2e stack; progress update (T24 to T39 status, alert halves deferred to M6).
- [ ] **Step 4:** Independent review over `m4..HEAD`; fix Critical and Important findings with RED→GREEN tests.
- [ ] **Step 5:** Commit `M5: e2e, runbook, progress (W19-W22)`; tag `m5`; push.
