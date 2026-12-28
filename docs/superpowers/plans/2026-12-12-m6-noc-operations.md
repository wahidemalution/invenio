# M6 NOC Operations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fault → alert → acknowledge → recovery for the NOC, maintenance windows that suppress but never stop collection, power/thermal charts with energy and coverage, site/rack power aggregates without double counting, and live updates.

**Architecture:** The worker evaluates alert rules every 30 s against the stored M5 state (no outbox); a pure `alerts` package decides open/keep/resolve per condition; the API serves alerts, maintenance windows, metrics series, power aggregates and an SSE stream fed by `LISTEN/NOTIFY`. The UI replaces the planned pages Alert, Daya & Termal and Pemeliharaan and the overview placeholders.

**Tech Stack:** Go 1.27, pgx, sqlc, Goose, chi; React/TS, TanStack Query, Vitest, Playwright. No new dependency (SVG charts, ADR-0009 §7).

**Spec:** `DCIM-IPAM-Greenfield-Implementation-Plan.md` §3.1, §3.3, §10.2, §12, §13 (SSE), tests T26, T28, T36, T40, T41; `docs/adr/0009-m6-noc-operations-scope.md`.

## Global Constraints

- Missing data is null/"—", never 0; resolve never on missing or stale data.
- No alert triggers a power action. No notification channel other than in-app.
- Permissions: read needs `monitoring.read` on the alert's site (global alerts: on any site); ack, resolve and maintenance need `alerts.ack` on the site. Hidden site → 404.
- API: JSON snake_case, cursor pagination (default 50, max 200), stable error codes; UI text Indonesian.
- Test limits: 2 CPU / 2 GB, `go test -p 2`.

## Review Focus

1. **Resolve only on fresh evidence (T41):** an alert whose input becomes stale or missing stays open; two fresh healthy observations, each newer than the last one counted, resolve it. `TestResolveNeedsTwoFreshHealthy` (unit), `TestAlertLifecycleAckRecover` (integration).
2. **Flood control:** with the collector offline, no per-device unreachable/stale alerts open. `TestCollectorOfflineSuppressesDeviceAlerts`.
3. **Maintenance (T40):** alerts inside a window open, are marked suppressed with the window, and collection continues; after the window the mark clears without new alerts. `TestMaintenanceSuppressesNotCollection`.
4. **Aggregates (T36):** a stale or unmonitored device counts in coverage and never as 0 W; one reading per device. `TestSitePowerCoverage`.
5. **SSE scope:** a client without access to a site never receives that site's events; stream ends with the session. `TestStreamSiteScoped`.

---

### Task 1: Schema and alert decision core

**Files:** Create `backend/migrations/00012_alerts_maintenance.sql`, `backend/internal/alerts/{alerts.go,alerts_test.go}`, queries in `backend/queries/alerts.sql`.

**Interfaces — Produces:**
- Tables `alerts` (rule, site_id NULL, endpoint_id NULL, device_id NULL, scope, severity critical|warning, status open|acknowledged|resolved, title, evidence jsonb, opened_at, last_seen_at, last_observed_at, healthy_streak, acknowledged_by/at, resolved_at/by, resolution auto|manual, resolve_reason, suppressed_by → maintenance_windows), unique active `(rule, endpoint_id, scope)`; `alert_history` (alert_id, at, kind opened|acknowledged|resolved|suppressed|unsuppressed|severity_changed, actor_id, note); `maintenance_windows` (site_id, device_ids uuid[] NULL = whole site, starts_at, ends_at, reason, created_by, ended_early_at); `alert_settings` (site_id NULL = default, inlet_warn_c 35, inlet_crit_c 40, inlet_hysteresis_c 2, unreachable_attempts 3, collector_offline_s 60, poll_lag_s 120). Triggers `pg_notify('dcim_events', {type,entity_id,site_id,occurred_at})` on alerts insert/update and bmc_snapshots state-group writes. Grants: worker DML on alerts/history, SELECT on monitoring tables; API SELECT + column UPDATE for ack/resolve, INSERT history, DML maintenance.
- `alerts.Condition{Key Key; State Bad|Healthy|Unknown; ObservedAt time.Time; Severity, Title string; Evidence map[string]any; SiteID, DeviceID *uuid.UUID}`, `alerts.Active{Status string; LastObservedAt *time.Time; HealthyStreak int; Severity string}`, `alerts.Decide(active *Active, c Condition) Decision{Action None|Open|Touch|Count|Resolve; HealthyStreak int}`; `ResolveAfter = 2`.

- [ ] Unit tests first: `TestOpenOnBad`, `TestTouchKeepsAckStatus`, `TestResolveNeedsTwoFreshHealthy` (same ObservedAt twice counts once; Unknown resets nothing and resolves nothing), `TestBadResetsStreak`. Run `scripts/go.sh go test ./internal/alerts/` → FAIL, implement, PASS.
- [ ] Migration with Down; `sqlc generate`; `scripts/test.sh go-unit` PASS. Commit `M6: alert schema and decision core (W24)`.

### Task 2: Alert evaluator in the worker

**Files:** Create `backend/internal/collector/alerts_eval.go`, `alerts_eval_integration_test.go`; modify `cmd/dcim/main.go` (worker role, every 30 s, advisory lock).

Rules per ADR-0009 §2: bmc_unreachable, bmc_auth_failed, bmc_tls_failed, data_stale, component_critical/warning (scope `category:slot`), component_missing, inlet_temperature (role `inlet` only, 3 fresh samples, hysteresis), collector_offline, poll_lag. Parent: while collector_offline is bad, bmc_unreachable and data_stale conditions become Unknown. Maintenance: active window covering the alert's site/device sets `suppressed_by` with history; cleared when the window ends.

- [ ] Integration tests (RED first): `TestDimmCriticalOpensAlert` (T26: slot and source URI in evidence), `TestSuspectedMissingOpensAlert` (T28), `TestAlertLifecycleAckRecover` (T41: one active alert across repeated evaluations, ack keeps evaluating, resolve after two fresh healthy polls, recurrence opens a new row, history kept), `TestStaleDoesNotResolve`, `TestCollectorOfflineSuppressesDeviceAlerts`, `TestMaintenanceSuppressesNotCollection` (T40), `TestInletNeedsThreeSamples`.
- [ ] Run via itest helper → PASS; `scripts/test.sh` PASS. Commit `M6: alert evaluator (W24)`.

### Task 3: API — alerts, maintenance, metrics, power, overview, stream

**Files:** `api/openapi.yaml`, `frontend/src/api/schema.gen.ts`, `backend/internal/httpapi/{alerts_handlers.go,noc_handlers.go,stream.go}`, router, integration tests.

Endpoints: `GET /alerts` (status active|resolved|all, severity, site_id, cursor), `GET /alerts/{id}` (+history), `POST /alerts/{id}/ack` {note?}, `POST /alerts/{id}/resolve` {reason} (422 `reason_required`, 409 `alert_resolved`); `GET/POST /maintenance-windows`, `POST /maintenance-windows/{id}/end`; `GET /devices/{id}/metrics?key&scope&range` (1h|6h raw points; 24h 5-min and 7d 1-h buckets computed from raw; 30d hourly rollups; energy for `power_consumed_w`: kwh, covered_seconds, expected_seconds, coverage); `GET /monitoring/power` (per site and rack: watts of fresh device-aggregate readings, fresh/monitored/total devices); `GET /overview` (device, health, alert and power counts); `GET /events/stream` (SSE, heartbeat 20 s, scoped, closes on session end). Audit `alert.acknowledged`, `alert.resolved`, `maintenance.created`, `maintenance.ended`.

- [ ] Tests RED first: `TestAlertAckResolvePermissions`, `TestAlertSiteIsolation`, `TestMaintenanceWindowValidation`, `TestMetricsRangeAndEnergy` (300 W constant → 7.2 kWh/24 h ±0.01; gap reduces coverage), `TestSitePowerCoverage` (T36), `TestStreamSiteScoped`.
- [ ] `scripts/test.sh` PASS. Commit `M6: NOC API and event stream (W23-W25)`.

### Task 4: UI

**Files:** `frontend/src/features/alerts/*`, `features/maintenance/*`, `features/power/*` (chart), `features/monitoring/HealthTab.tsx` (power/thermal section), `OverviewPage.tsx`, `app/router.tsx`, `app/useLiveEvents.ts`, tests.

- Alert page: filters Status/Tingkat/Site, table, detail dialog with evidence, history, **Akui** and **Selesaikan** (reason required); suppressed alerts labelled *Ditekan pemeliharaan*.
- Pemeliharaan page: list, create dialog (site, optional device, start, end, reason), end early.
- Daya & Termal page: site/rack power with coverage "n/m perangkat terbaru"; device tab section with range 1j/6j/24j/7h/30h, SVG line with breaks at gaps, min/avg/max, energy "perkiraan" with coverage, table fallback.
- Overview: real active alerts and monitored power with coverage.
- Live events: EventSource invalidates queries; polling stays.
- [ ] Vitest RED first for: gap splitting of series, energy/coverage text, ack/resolve dialog validation, suppressed label. `scripts/test.sh web-unit` PASS. Commit `M6: NOC UI (W23-W25)`.

### Task 5: E2E, runbook, review, tag

- [ ] `stage6-noc.spec.ts`: enrol mock .12 (iDRAC8, a DIMM made Critical through the mock), see alert on overview and Alert page, ack, maintenance window marks it suppressed, chart renders; mobile 375 px; dark theme screenshot.
- [ ] `scripts/test-e2e.sh`, `scripts/test.sh` PASS; runbook `docs/runbooks/alerts.md` (alert storm, maintenance); progress; final review `m5..HEAD`; fixes; tag `m6`; push.
