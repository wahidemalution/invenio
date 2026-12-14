# Load report, milestone M8

Date 2026-12-14. Mock BMCs only; this is **not** a statement about real iDRACs.
The plan's goals (section 14) are provisional: 95 % of polls start within 15 s,
API p95 below 300 ms, with 500 devices.

## Setup

- Host: AMD Ryzen 7 7730U (16 threads), 7.6 GB RAM for WSL2, SSD. PostgreSQL
  limited to 2 cores and 1 GB, every application container to 1 core. Other
  projects and, for part of the time, our own test suites ran beside it.
- One container answers as up to 1,000 BMCs in 198.18.0.0/17 (RFC 2544), over
  real TLS with pinned certificates, 100 to 500 ms per answer.
- Two sites. Intervals: state 30 s, telemetry 60 s, events 60 s, components
  5 min. API requests run one after another during each measurement.
- Repeat: `scripts/load-test.sh up 500`, `measure 300`, `faults 10 5`,
  `failures`, `down`.

## Results

| Devices | Workers / per site | Polls within 15 s | Start delay p95 | Slowest API p95 | PostgreSQL |
|---|---|---|---|---|---|
| 40 | 20 / 10 | 100 % | under 15 s | 99 ms | not limiting |
| 500 | 20 / 10 (default) | **0 %** | 206 s | 96 ms | 0.5 core |
| 500 | 80 / 40 | **100 %** | 1.0 s | 231 ms | 0.8 core |
| 1,000 before the fix | 160 / 80 | 23.7 % | 179 s | 907 ms | 2.0 cores, at its limit |
| 1,000 after the fix | 160 / 80 | 95.7 %, see below | 12 s | 309 ms | 1.1 cores |
| 1,000, 10 % hang, 5 % wrong password | 160 / 80 | **100 %** | 0.8 s | 293 ms | 1.1 cores |

- The 95.7 % includes the backlog left by the restart that installed the fix.
  Once it was gone, every full minute of that window was at 100 %.
- With 150 faulty BMCs all 850 healthy ones stayed fresh. There were exactly
  100 `bmc_unreachable` and 50 `bmc_auth_failed` alerts, nothing else.
- The overview page with 1,000 devices is at the edge of the 300 ms goal
  (p95 293 to 309 ms, p50 about 60 ms). The goal is set for 500, where it holds.
- The collector used at most 85 MB RAM.

## What the test found

1. **Defaults are too small for 500 servers.** Each poll holds a worker for as
   long as the BMC needs. The alert `poll_lag` opened by itself.
2. **The query that hands out polls counted all running polls again for every
   candidate.** Harmless at 500, it used up the database at 1,000. Now it reads
   them once, with an index (migration 00018): 91 ms became 3 ms.

## Settings

| Servers | `COLLECTOR_WORKERS` | `COLLECTOR_POLL_SITE_CAP` |
|---|---|---|
| up to 150 | 20 (default) | 10, or 20 with a single site |
| 500 | 80 | 40, or 80 with a single site |
| 1,000 | 160 | 80, or 160 with a single site |

The first row is calculated (defaults suffice for about 190 at this answer
time), the others are measured with two sites. Real iDRACs may answer more
slowly than the mocks: raise the workers when **Sistem → Proses** shows late
polls.

## Disk

About 3.1 MB per server and day, 274 bytes per reading including its index.
With raw readings kept for 14 days that is roughly 4 GB for 100 servers, 22 GB
for 500 and 44 GB for 1,000, plus rollups and backups. The mocks report 10
readings per server. A real server reports more sensors, so plan for several
times that and look at the figure on the Sistem page after the first week.

## Failures, with 1,000 devices and the faults still on

| Event | Result |
|---|---|
| PostgreSQL stopped for 45 s | API reports "not ready"; polling back at half its normal rate 8 s after the start |
| PostgreSQL killed and started | polling back after 36 s |
| Collector killed for 2 min | API stays ready, `poll_lag` and `collector_offline` open; polling back 7 s after the start |
| Worker killed for 60 s | all 850 healthy servers fresh afterwards |

Afterwards: no lease left behind, no duplicate sample, no container restarted by
itself, and the alerts of these events resolved on their own (including 16
`data_stale`).

## Not measured

- Real iDRACs, their answer times and their tolerance for being asked.
- Full retention (14 days of raw data for 1,000 devices) and weeks of running.
- Many people using the pages at the same time.
