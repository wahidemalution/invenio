# Runbook: monitoring, stale data, missing hardware, collector down

Covers M5 (ADR-0008). Screenshots come from the e2e stack with the synthetic
Dell iDRAC9 mock at `192.0.2.13`; no real BMC was contacted.

## What is polled, and how often

Only endpoints with status **Siap** (`ready`) and monitoring started (**Mulai pemantauan**) are
polled. Each endpoint has four independent groups:

| Group | Interval | Contents |
|---|---|---|
| Status host (`state`) | 30 s | host power and host health |
| Telemetri (`telemetry`) | 60 s | power draw (W), input current (A) where the BMC measures it, temperatures, fans |
| Komponen (`components`) | 5 min | RAM, CPU, PSU, fans, disks, RAID volumes |
| Log event (`events`) | 60 s | system event log, last 200 entries |

Intervals have ±10 % jitter. A failed group backs off (interval × 2ⁿ, at most
10 min). A rejected password pauses **all** groups of that endpoint for 15
minutes after exactly one login attempt, so the BMC account is never locked
by retries. One Redfish session per endpoint is reused across polls.

### Ampere (ADR-0011)

| Server | BMC | Ampere over Redfish |
|---|---|---|
| R640 | iDRAC9 | Yes, per power supply, in steps of 0.1 A (seen in output from a real server) |
| R630 | iDRAC8 | Not in the Power resource (seen in output from a real server) |
| R730 | iDRAC8 | Not checked; expected to match R630 |
| R620, R720 | iDRAC7 | Not checked |

A server without a current reading shows "—". Ampere is never calculated from
watts. The server total appears only when every installed power supply was
read. A rack total adds the servers that report current and says how many.

## Reading the Kesehatan tab

![Kesehatan tab](img/m5-health-tab.png)

The strip above the tabs shows power, hardware health, BMC connection and
measured current on every tab. Hardware health is the worse of the host's own
report and its components; when they differ, the strip says so.

| View | Contents |
|---|---|
| Ikhtisar | Parts that need attention, hardware groups, *Cakupan pembacaan*, host status |
| Sensor & tren | History chart (current first) and every sensor reading |
| Komponen | Parts per group; **Detail** shows every recorded field |
| Event & riwayat | BMC event log, host power changes, component changes |

The view is part of the address, so a link opens the same view. Search and
*Tingkat* in the event log work on the events loaded so far.

- **Daya host**, **Kesehatan host** and **Koneksi BMC** are separate. A host
  that is off with a reachable BMC shows *Mati* + *Terjangkau*; that is not a
  fault.
- **Kesegaran data**: *Terbaru* while the last observation is younger than
  3 intervals + 30 s, *Basi* after that, *Belum pernah terbaca* before the
  first success. Stale data keeps its own time and a notice: "Data basi. Nilai
  di bawah berasal dari pembacaan terakhir pada …". Nothing is extrapolated.
- A reading the BMC did not report is `—`, never `0`. An explicit `0 W` from
  the BMC is shown as `0 W`. An unusable value is *Tidak valid* with `—`.
- **Sinkronkan sekarang** (permission `monitoring.sync`: NOC operator,
  inventory admin, security admin) makes all four groups due now. It is limited
  to once per 60 s per device and does not lift an authentication pause.

Fleet view: Monitoring → **Kesehatan**. Events: Monitoring → **Event Log**
(filter by site and *Tingkat*).

![Kesehatan page](img/m5-health-page.png)
![Event Log](img/m5-events.png)

## Missing hardware

A component is **Diduga hilang** only after it was absent from **two
consecutive complete** inventories of its category. A partial inventory (the
list or one member could not be read) never marks anything missing; omitted
components show *Tidak teramati* with their last values.

1. Open the device → **Kesehatan** → *Event & riwayat* →
   *Perubahan komponen*. The change row shows
   before/after evidence (health, serial, presence) and the time.
2. Check *Ikhtisar* → *Cakupan pembacaan* → Komponen: if the last result is *Sebagian* or
   *Gagal*, wait for a complete run before acting.
3. If the slot is truly empty, the next complete run keeps it *Diduga hilang*.
   A new serial in the same slot records *Dilepas* for the old part and
   *Diganti* for the new one.

## Data is stale

1. *Ikhtisar* → *Cakupan pembacaan* → *Keterangan* names the cause:
   - *BMC tidak menjawab*: network or BMC down. Host state stays the last known value.
   - *Kredensial ditolak; pemantauan dijeda 15 menit*: replace the credential
     (tab BMC → Ganti kredensial). Replacing resets the endpoint; test it,
     then enable monitoring again.
   - *Sertifikat BMC tidak cocok*: see the BMC onboarding runbook, section on
     changed certificates.
2. If every device is stale at once, the collector is probably down (below).

## Collector down

Monitoring → **Kesehatan** shows "N collector aktif" or *Collector tidak
aktif*, and how many polls are overdue.

1. `docker compose ps collector` (project `invenio-dcim`). Restart with
   `docker compose up -d collector`.
2. Logs: `docker compose logs --since 10m collector`. Logs never contain
   passwords.
3. A crashed collector leaves leases that expire after 90 s; another
   collector then takes over with a higher fence, and anything the old one
   writes late is discarded.

## Metrics storage

The worker keeps daily partitions of raw samples three days ahead, rolls them
into 5-minute and 1-hour buckets (count, min, max, average, covered time and
energy by the trapezoid rule; gaps over 2.5 intervals are not integrated),
drops raw days older than `METRICS_RAW_RETENTION_DAYS` (default 14) only once
they are rolled up, and keeps 5-minute rollups 90 days and hourly ones 365
days.
