# ADR-0008: M5 monitoring engine: schedules, snapshots, components, samples

Status: Accepted (deviation from plan sections 5, 8.4 and 10.3 wording, written before implementation)

## Context

M5 (W19 to W22) turns an onboarded BMC with monitoring enabled into
periodic, evidence-based observations: host state, power and temperature
samples, component health and inventory changes, hardware event logs and a
host power timeline. Plan sections 8.4, 8.5, 9 and 10 describe the target.
Some table names and mechanisms in plan section 5 are written for a larger
system than one collector on one machine; the choices below keep the plan's
guarantees with fewer moving parts. Alerts, dashboards, charts, energy
reports and SSE are M6 and build on these tables.

## Decisions

1. **Durable schedule instead of a job table.** One row per
   `(endpoint, group)` in `poll_schedules` holds `next_due_at`, lease owner,
   lease expiry, fencing token, attempts, backoff and pause state. The
   primary key is the plan's "unique scheduled key": a group can never be
   queued twice. A claim takes due rows with `FOR UPDATE SKIP LOCKED`, at
   most one in flight per endpoint and at most `COLLECTOR_POLL_SITE_CAP`
   (default 10) per site, ordered by `next_due_at` (oldest first, so no
   endpoint starves). After a run the next due time is `now + interval ±10 %
   jitter`; missed ticks are skipped, never piled up. Per-run history
   (`poll_runs`) is not stored: each group's latest attempt, success, error
   and completeness live in its snapshot. M8 load tests decide whether run
   history is needed.
2. **Poll groups and intervals.** `state` 30 s (system power state, health
   rollup, BMC reachability), `telemetry` 60 s (power, temperatures, fans),
   `components` 5 min (memory, processors, power supplies, fans, drives and
   storage volumes, kept as separate categories so a failed disk and a
   degraded RAID volume stay distinct:
   health and inventory together, which also covers the 30 min static
   inventory), `events` 60 s (system event log). The 6 h firmware and
   capability refresh is not a separate group in M5; capabilities come from
   onboarding and a re-test refreshes them. NICs and PCIe devices are not
   collected in M5.
3. **Freshness is computed at read time** from `last_success_at`:
   `fresh` if within 3 × interval + 30 s, `stale` otherwise,
   `never_observed` if null. It is never stored, so it cannot go stale
   itself.
4. **Late results cannot overwrite newer ones.** Every claim increments the
   schedule's fence; a result is written only while the lease and fence are
   current, in the same transaction as the schedule update. Snapshots keep
   a monotonically increasing generation.
5. **Failures.** `auth_failed` pauses all groups of the endpoint for
   15 minutes and records connectivity `auth_failed` on the endpoint; host
   data keeps its last value with its own timestamp. Timeouts and
   unreachable BMCs back off exponentially (interval × 2^n, max 10 min, with
   jitter). No retry inside a run: the next run is the retry. A partial
   group keeps previous values and marks the group `partial`.
6. **One session per endpoint across polls.** The collector keeps an HTTP
   client and Redfish session per endpoint, keyed by endpoint, credential
   version and target (host, port, TLS settings). Any change of those drops
   the cached session (logout) and starts a new one. Login storms are
   impossible: a session marked `auth_failed` never logs in again.
7. **Components.** Identity is `(endpoint, category, slot_key)`; serial
   distinguishes a replacement in the same slot. A component missing from a
   complete inventory is `suspected_missing` only after 2 consecutive
   complete inventories; a partial or failed inventory never marks anything
   missing. Every change is an append-only `component_changes` row.
8. **Samples.** `metric_samples` is range-partitioned by day. Partitions are
   created 3 days ahead and dropped after 14 days by the worker through
   `SECURITY DEFINER` functions (the worker role does not own tables).
   Rollups (`5m` kept 90 days, `1h` kept 365 days) store count, min, max,
   avg, covered seconds and, for `power_consumed_w`, trapezoidal energy over
   gaps of at most 2.5 × interval. Raw partitions are dropped only after
   their rollups exist. Keys in M5: `power_consumed_w`, `temperature_c`
   (scope = sensor name, with a role `inlet|exhaust|cpu|other` taken only
   from explicit Redfish fields), `fan_rpm`, `fan_percent`. NaN, infinity
   and physically impossible values are stored as quality `invalid`, never
   corrected.
9. **Events.** System event log entries are deduplicated per endpoint by a
   fingerprint of log, entry id, created time and message id; at most 200
   new entries per run. BMC time (`occurred_at`, nullable) and collector
   receive time are both kept. Logs are never cleared.
10. **Power timeline.** A transition is recorded only between two fresh
    `state` snapshots whose power state differs. A reboot between polls is
    not inferred.
11. **Sync now.** `POST /devices/{id}/monitoring/sync` sets all due times of
    that endpoint to now, at most once per 60 s per endpoint; the browser
    never calls a BMC. New permission `monitoring.sync`, granted to
    `noc_operator`, `inventory_admin` and `security_admin`.
12. **Collector heartbeat.** Each collector process upserts
    `collector_heartbeats` every 15 s; M6 alerts on it.

## Consequences

- A single collector process serves the MVP target (500 BMCs). The
  schedule table works with several collectors unchanged.
- Without run history, "why did the 03:00 poll fail" is answered only for
  the latest attempt per group.
- NIC, PCIe and firmware inventory need a later milestone or ADR.
- Queue lag (oldest overdue schedule) and collector heartbeats are exposed
  read-only in M5; alerting on them is M6.
