# ADR-0021: The Live tab shows ampere per PSU, server and rack

- Status: Accepted (extends ADR-0011 and ADR-0020)
- Date: 2026-12-23

## Context

The owner keeps a sheet by hand: for each rack the ampere on source A, on
source B and A+B, next to the rack's limit. The Live tab put watts first and
hid the per-PSU ampere in one device's chart, although it is already recorded.

## Options

1. **A rack table with PSU A, PSU B, A+B and limit; a rack opens to show its
   servers (chosen by the owner).**
2. Only add an ampere chart. Rejected: it does not answer "how much per rack".
3. Fill the missing servers from watts. Rejected by ADR-0011.

## Decision

- **PSU 1 is A and PSU 2 is B**, from the first number in the name the BMC
  gives the supply. Any other supply has no letter. This is a cabling
  convention; the BMC does not know which feed a supply is plugged into.
- A server row shows every fresh supply reading. A+B stays the server total of
  ADR-0011: it exists only when every installed supply was read.
- A rack's A and B add up only the servers counted in its A+B. When one of
  those servers cannot be split (A and B differ from its total), the rack's A
  and B are "—" and A+B stays, so the columns never contradict each other.
- `GET /monitoring/power` gains `amps_a` and `amps_b` on groups and servers,
  and the server name on servers.
- **One set of filters, one chart, one table** (amended the same day: the owner
  found the first version, with two charts and two tables, confusing). Range,
  site, rack and device are in the address. The chart has the style of the
  energy report and switches between current and power. Racks closest to their
  limit come first; servers without a reading are named in one row with the
  reason. The table per site is gone: choosing a site shows its totals.
- All reading charts share that style. Watts and ampere start at 0, so a small
  change does not look large.

## Consequences

- The total covers servers whose BMC reports current. Servers without it and
  equipment without a BMC (switches) are missing, so it can be lower than a PDU
  reading. The page says so and shows how many servers were read.
- A limit shared by two racks and a dated A / B / A+B report are not part of
  this step. Reading PDUs needs the owner's decision and its own ADR.
