# ADR-0024: Infrastructure lists as one compact table layout

- Status: Accepted (layout; one addition to the device list API, no schema or permission change)
- Date: 2026-12-28

## Context

The owner supplied a redesign (handoff and HTML preview) for Sites & Rooms,
Racks, Devices, IP Networks and Device Types. Each page had its own rhythm:
stacked cards, a sentence for occupancy, a table header per VRF and three
buttons per prefix.

## Options

1. **One shared list layout on the existing API (chosen).**
2. Also add totals and page numbers for devices and a rack search to the API.
   The handoff excludes backend changes. The owner then asked for numbered
   pages on Devices (2026-12-28), so only that part was added.

## Decision

- **Shared**: title with its action, then one panel with a filter row, the
  result count, and one table. Clear filters appears only while a filter is
  active. "Nothing recorded" and "nothing matches" are different messages.
- **Sites & Rooms**: one row per site; rooms open under it, each site on its
  own, all closed at first. A search also finds a site by its rooms.
- **Racks**: all racks in scope are loaded, as the rack selectors already do,
  so the search and the count cover every rack. The occupancy bar is left out
  when the counters do not fit the rack height. Current shows the measured
  value, the limit, the share with the statuses of ADR-0023, and how many
  servers report. No reading is never shown as zero.
- **Devices**: numbered pages of 20. `GET /api/v1/devices` also takes `page`
  and returns `total`, the devices that match every filter, as the BMC endpoint
  list does. The cursor keeps working for the selectors that read a whole list.
  Search, filters and page are kept in the address.
- **IP Networks**: one table for all VRFs with a heading row per VRF. Allocate
  address stays visible; Edit and Delete move to a menu.
  View IPs opens one inset section: a summary (occupied of usable, one bar for
  used, reserved and available, then prefix size, usable and excluded) and the
  IP addresses, which load further on request. The bar is drawn only when the
  counts add up to the usable addresses; the numbers stay as reported.
- **Device Types**: search and filters run in the page, on the complete list.

- **Font sizes**: the sizes in the handoff are not used. The owner asked to keep
  the sizes the application already had (2026-12-28).

## Consequences

- Lists that are read completely stop after 50 API pages (`fetchAll`): 2,500
  racks at the page size of 50. Beyond that, the rack search and count would
  no longer cover everything.
- On a phone every column stays available and the table scrolls sideways,
  where two rack columns used to be hidden.
