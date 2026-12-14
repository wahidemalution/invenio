# ADR-0010: Energy ledger, usage reports and fleet power history

Status: Accepted (extends ADR-0008 and ADR-0009, written before implementation)

## Context

The owner asked for the power history chart of the approved mockup on the
overview, and for complete usage records per rack, per day, week, month and
year, usable in reports. ADR-0009 had replaced that chart with a table; this
reverses it. Rollups cannot serve yearly reports: 5-minute rows live 90 days,
hourly rows 365 days, and neither says which rack a server was in.

## Decisions

1. **`energy_daily` is a permanent ledger**: one row per server, rack and local
   day of the site's timezone with energy (Wh), covered seconds, expected
   seconds, and the highest 5-minute average with its time. No retention.
   Weeks (Monday start), months and years are sums of days, so every report
   adds up to the same total.
2. **Servers without readings are in the ledger** with energy `null` and
   covered 0. Coverage is covered over expected time of every server in the
   group, so a rack with one of five servers monitored cannot look complete.
   Time counts as expected only while the server was in service (active or in
   maintenance), from `device_service_periods`, which a trigger keeps. Planned
   servers are left out until they have a reading.
3. **The rack is the one the server was in at that time**, from the append-only
   placement history. A move splits the day between both racks. Time outside
   any rack is kept under "no rack".
4. **`power_peaks_daily`** keeps the highest simultaneous 5-minute load per rack
   and per site, with its time. Peaks of single servers at different times are
   never added up.
5. **The worker writes both every 5 minutes** from 5-minute rollups: today and
   the two days before. At start and once a day it also walks, four days per
   minute, over all days still covered by retention (backfill after an outage
   or upgrade). A rewrite never replaces a row with one that covers less time,
   so retention cannot erode the ledger. A failing ledger keeps the 5-minute
   rollups it has not recorded, and does not stop other retention.
6. **`GET /monitoring/power/history`** returns the summed power of the servers in
   scope per bucket, each bucket with the number of servers read. The UI shows
   that number, because a drop can mean "fewer servers answered".
7. **`GET /reports/energy`** groups by site, rack or server and by day, week,
   month or year. The range is widened to whole periods. `format=xlsx` returns
   the same rows as an Excel file, written with the standard library: CSV
   decimals are misread by Excel in Indonesian locale. At most 10,000 rows.
8. Permission is `monitoring.read` with site scope, as for every power view.

## Consequences

- Energy is an estimate from BMC readings of servers. Switches, storage, PDU
  losses and cooling are not in it; it is not a utility meter. Report and file
  say so.
- Records start when monitoring started. Nothing earlier is invented.
- `site_days` fixes the start and end of each day once. A change of a site's
  timezone starts with the next day, which is then longer or shorter, so no
  hour is counted twice or lost.
- For devices that existed before this migration, service is assumed since they
  were registered.
- Cost in rupiah needs a tariff from the owner and is not included.
