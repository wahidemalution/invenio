# ADR-0022: Ampere report with a permanent daily record

- Status: Accepted (extends ADR-0010 and ADR-0021)
- Date: 2026-12-23

## Context

The owner keeps a sheet by hand: one row per date, and per rack the ampere on
source A, on source B and A+B, next to the limit, in colour when it gets close.
The report tab only knew kWh, as one long list with a row per rack per day,
which is hard to read. Ampere itself is kept 90 days (5 minutes) and 365 days
(1 hour), and neither says which rack a server was in.

## Options

1. **A permanent daily ampere record, shown as dates by racks (chosen).**
2. Compute the report from the hourly rollups. Rejected: it ends after a year,
   loses the highest 5 minutes and is slow for many racks.
3. Derive ampere from the kWh ledger. Rejected by ADR-0011.

## Decision

- **`current_daily`** keeps per rack and per server, for each local day of the
  site: the average and the highest 5-minute A, B and A+B, the time of the
  highest, the servers read and the number of 5-minute buckets read. No
  retention. The worker writes it with the energy ledger, with the same
  backfill, and never replaces a row with one that covers less time.
- The rack value adds up servers in the same 5 minutes. A and B of the highest
  value are those of that same moment, so they add up to A+B. A and B follow
  ADR-0021; a bucket in which a server cannot be split has no A and B.
- **`GET /reports/current`** groups by rack, or by server within one rack, and by
  day, week, month or year. `format=xlsx` returns the owner's layout: dates down,
  racks across with A, B, A+B and the limit, and coloured cells.
- **The tab is called Reports** and has two reports: Current (A), shown first,
  and Energy (kWh). Both show dates down and racks across, one table per site.
  The kWh list per row stays for servers and for one rack, where it also shows
  peak and coverage.
- Colours are those of the Live tab: warning from 80% of the limit, critical
  from 100%. The limit is today's; its history is not kept.
- A period without a reading is not listed. Nothing is filled in.

## Consequences

- The record starts with the oldest 5-minute reading still stored.
- It covers servers whose BMC reports current, not switches, so it can be lower
  than a PDU reading.
