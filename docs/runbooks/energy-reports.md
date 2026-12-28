# Runbook: energy records and reports

Covers ADR-0010. Screenshots come from the e2e stack with a synthetic BMC.

## Make a report

1. Open Monitoring → **Laporan Energi**.
2. Choose **Harian**, **Mingguan**, **Bulanan** or **Tahunan**.
3. Choose *Kelompok* (rack, site or server), then site, rack and dates.
4. Press **Unduh Excel**. The file holds exactly the selected rows.

One rack only: open the rack → tab **Daya & energi**.

![Laporan Energi](img/m6-energy.png)
![Rack](img/m6-rack-power.png)

## Read the numbers

- **Energi** is an estimate from BMC readings of servers. Switches, storage,
  PDU losses and cooling are not in it, so it does not match a utility bill.
- **Cakupan** is the share of the time that was read, over all active servers
  of the group, including servers without a BMC. At 50% the real use was
  higher than shown. Hatched bars have less than 95%.
- **Puncak** of a rack or site is the highest load of one 5-minute moment, not
  the sum of separate peaks.
- `—` means nothing was read. It never means 0.
- *Berjalan* marks a period that is not over yet.
- Days follow the site's timezone; weeks start on Monday. A server that moved
  is split between both racks at the time of the move.

## How records are made

The worker writes them every 5 minutes from stored readings. At start and once
a day it also checks the last 88 days (about 20 minutes), so an outage of the
worker heals itself.
Records are never deleted. An outage of the collector or a BMC cannot be
repaired afterwards: that time stays as missing coverage.

## A day is missing or incomplete

1. *Server terbaca* lower than expected: open Monitoring → **Kesehatan** for
   the server without recent data ([monitoring runbook](monitoring.md)).
2. No rows for today after 10 minutes: check that the worker runs
   (`docker compose ps worker`, `docker compose logs worker`).
3. No rows for an earlier time: records start when the server was registered;
   energy starts when its BMC monitoring was switched on.
