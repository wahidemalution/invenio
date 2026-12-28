# ADR-0020: Power & Thermal and Energy Reports on one page

- Status: Accepted (changes the Monitoring group of ADR-0019)
- Date: 2026-12-23

## Context

The owner could not tell the two menu items apart. Both come from the same
server readings: one shows the load now (W, A, temperature), the other the
energy used over days to years (kWh).

## Options

1. **One menu item "Power & Energy" with the tabs Live and Energy report
   (chosen by the owner).**
2. Keep two items and explain them better. Rejected: the choice stays.
3. Everything below each other without tabs. Rejected: a long page, and the
   watt and kWh charts are easily mixed up.

## Decision

- `/monitoring/power` shows Live; `?tab=energy` shows the report. The old
  address `/monitoring/energy` redirects there and keeps its query.
- The site applies to both tabs. The other filters are kept in the address too,
  so changing tabs or going back does not lose them.
- Data, calculations, API, permissions and the Excel file do not change.

## Consequences

- Temperature is no longer in the menu name; the page's description and the
  menu search name it.
