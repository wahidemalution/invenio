# ADR-0023: Power & Energy as a monitoring console

- Status: Accepted (changes the layout of ADR-0021 and ADR-0022, not their data)
- Date: 2026-12-28

## Context

The owner supplied a redesign (handoff and HTML prototype) for both tabs of
Power & Energy: the current values and the history were mixed in one chart
header, the rack table had no status filter, and the report opened every site
at once.

## Options

1. **Follow the prototype with the existing API and components (chosen).**
2. Also add API fields such as the sample time of the latest total. Rejected
   for now: the owner asked for no unneeded backend change.

## Decision

- **Live**: one filter row; four figures (current with A and B, power, racks at
  or over the limit, servers reporting current); the history with its average
  and highest beside it; the rack table with search, status, order and page
  size. The history range changes only the history.
- **Reports**: one panel for measurement, period, value, site, rack and dates;
  four figures about the report itself; a notice when a period is running or
  days are missing; one foldable table per site, or the same records as rows.
  Sites with a rack at or over its limit are open, otherwise the first one.
- **Rack header of the ampere tables** (owner's handoff, Option C, which
  replaced Option B): the rack name is centred over A and B (owner), the limit stands above A+B,
  and values are centred. Racks share the full width of the panel; a column is
  at least 48 px, so two-digit ampere and the alert fit and seven racks fit at
  1440 px. The kWh tables are unchanged.
- **Statuses**: below 80%, near the limit (from 80%), at or over the limit (from
  100%), no limit set, no reading. The unrounded value decides, and the shown
  percentage never crosses 80% or 100% by rounding.
- Site and rack stay shared by both tabs (ADR-0020), unlike the prototype.
- The Excel file, its address, the report rules and the permissions are
  unchanged. The file is now fetched by the page, so a failure is shown.

## Consequences

- The API gives no sample time for the latest total. The page shows when it
  last asked, and that only fresh readings count.
- Rack names in the table still open the rack page. The prototype used them as a
  filter; the Rack field does that.
