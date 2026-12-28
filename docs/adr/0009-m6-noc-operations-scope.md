# ADR-0009: M6 NOC operations: alert engine, maintenance, charts, live updates

Status: Accepted (deviation from plan sections 12 and 13 wording, written before implementation)

## Context

M6 (W23 to W25) turns the M5 observations into NOC work: an overview with
health, alerts and monitored power with coverage; an alert queue with
acknowledge and resolve; maintenance windows that suppress notification
but not collection; power and thermal charts with energy and coverage; and
live updates. Plan section 12 describes an alert engine reading a durable
outbox and sending notifications by SMTP or webhook. This deployment has one
worker process, no mail relay and no webhook receiver decided by the owner
(plan "Open decisions"). The choices below keep the plan's guarantees with
less machinery.

## Decisions

1. **State-based evaluation in the worker instead of an outbox.** Every
   30 s the worker evaluates each rule against the durable M5 state
   (snapshots, poll schedules, components, samples, heartbeats). Evaluation
   is idempotent: running it twice gives the same alerts. A crash loses no
   input because the input is the stored state, not a message. One worker
   evaluates at a time (advisory lock).
2. **Rules v1** (severity per rule, thresholds configurable per site in
   `alert_settings`; defaults in brackets):
   - `bmc_unreachable`: the state group failed with `unreachable` on
     [3] consecutive attempts; critical.
   - `bmc_auth_failed`, `bmc_tls_failed`: from the endpoint connectivity;
     critical. Opens immediately (explicit status).
   - `data_stale`: state group stale while the BMC is reachable (an
     unreachable BMC already has its own alert, so no second alert for the
     same cause) and only after a recent poll attempt, so a recovering
     collector or newly enabled monitoring does not open one per device;
     warning.
   - `component_critical`, `component_warning`: explicit component health;
     scope is the component slot; evidence carries slot, serial, URI and the
     observation time. The last health of a component that is no longer
     present is neither bad nor healthy.
   - `component_missing`: component suspected missing (two complete
     inventories without it); warning; evidence is the M5 change record.
     A slot that was empty from the start is never missing.
   - `inlet_temperature`: only from a sensor whose role is `inlet`, after
     [3] consecutive fresh samples above [35 °C warning / 40 °C critical],
     resolving only after values fall [2 °C] below the threshold.
   - `collector_offline`: no live collector heartbeat for [60 s]; critical;
     site-less (global).
   - `poll_lag`: oldest overdue poll older than [120 s]; warning; global.
   `partition_missing` was planned and is not implemented: worker and
   collector create partitions three days ahead and log every failure. It
   moves to the M8 operations work.
   "Power transition outside expected policy" needs a policy model that
   does not exist yet; deferred.
3. **Fingerprint and lifecycle.** Active alerts are unique on
   `(rule, endpoint, scope)`. States: `open` → `acknowledged` → `resolved`.
   Acknowledge records actor and time and does not stop evaluation. An
   alert resolves automatically only after [2] consecutive fresh healthy
   observations; missing or stale data never resolves anything. A
   recurrence after resolution opens a new alert row; history is kept.
   Manual resolve needs `alerts.ack` and a reason and does not stop the
   condition from reopening at the next evaluation. One exception:
   resolving `component_missing` by hand accepts that removal, and only a
   new disappearance opens it again. An acknowledged warning that becomes
   critical returns to `open`. Alerts of a BMC whose monitoring was
   switched off or that was archived are closed with the reason
   *Pemantauan BMC dihentikan*, because no observation can close them.
   An alert the database rejects is logged and does not stop the others;
   the time of the last finished evaluation is stored, and the UI warns
   when it is older than 2 minutes.
4. **Parent incident for collector outage.** While `collector_offline` is
   active, per-device `bmc_unreachable` and `data_stale` alerts are not
   opened (they would be a flood with one cause); the parent alert lists the
   number of monitored endpoints affected.
5. **Maintenance windows.** A window has start, end, scope (one site, or a
   set of devices), reason and owner; it needs `alerts.ack` for the scope.
   Alerts that open or are active inside a window are marked suppressed
   with the window id. They stay visible in the queue with the label
   *Ditekan pemeliharaan*. Collection continues. When the window ends, the
   flag clears on the next evaluation; there is no batch of notifications.
6. **Notifications: in-app only in M6.** The alert queue, overview and
   live updates are the notification channel. SMTP and webhook delivery
   need owner decisions (relay, allowlist); they are deferred to M8 behind
   an ADR. No alert ever triggers a power action.
7. **Charts without a chart library.** Plan section 10.2 names ECharts. The
   mockup draws its power chart itself, and ADR-0002 keeps the UI kit
   small. Charts are SVG drawn from server buckets, with a data table
   fallback for screen readers, gaps drawn as breaks (never a line across
   missing data), and min/avg/max per bucket.
8. **Metrics API.** `GET /devices/{id}/metrics?key&scope&range` with range
   `1h|6h|24h|7d|30d`. Raw samples are kept 14 days, so 1 h and 6 h return
   raw points, 24 h and 7 d return 5-minute and 1-hour buckets computed from
   raw samples (at most 289 and 169 buckets; the current bucket is always
   included), and 30 d returns the stored hourly rollups (ending at the last
   closed hour). The list of series covers the stored 30 days, so a BMC that
   went silent keeps its history. Each bucket carries count, min, max, avg and covered
   seconds. For `power_consumed_w` the response carries energy: estimated
   kWh, covered seconds, expected seconds and coverage %.
9. **Aggregates (T36).** Site and rack power is the sum of the latest fresh
   `power_consumed_w` device-aggregate reading (scope `''`) of each device,
   one reading per device, with coverage `fresh / monitored / total`.
   Stale or missing devices are counted in coverage, never as 0 W.
10. **Live updates via SSE with LISTEN/NOTIFY.** Triggers on `alerts` and
    `bmc_snapshots` send `pg_notify` with `{type, entity_id, site_id,
    occurred_at}` only. The API holds one listening connection and fans
    events out to `GET /events/stream` clients, filtered by the session's
    `monitoring.read` scope; heartbeat every 20 s; the stream closes when
    the session expires. The UI invalidates queries on events and keeps its
    15 s polling as fallback.

## Consequences

- No outbox table, no notification retries, no webhook SSRF surface in M6.
- An alert can open up to one evaluation interval (30 s) after its cause
  is stored.
- SMTP/webhook delivery and policy-based power-transition alerts are later
  work.
- Thresholds live in `alert_settings` (one global default row, optional
  per-site rows). M6 has no editing screen for them; an administrator
  changes them in the database. A settings screen follows with polling
  profiles (plan `/settings/polling`).
