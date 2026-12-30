# ADR-0025: View IPs is a popup with the available addresses

- Status: Accepted (replaces the View IPs section and Allocate address of ADR-0024)
- Date: 2026-12-30

## Context

View IPs opened under its row and listed recorded addresses only. To give a
device an address, the user had to know a free one and type it, or let the
server pick one unseen. The owner asked for a popup that lists every address of
a network, split into available, active and reserved, where an available address
is assigned to a device directly.

## Options

1. **A popup with one tab per state, on a new read-only endpoint (chosen).**
2. Work out the free addresses in the browser. Rejected: it has to load every
   recorded address first, and cannot see those outside the user's sites.
3. Store a row for every address. Rejected: impossible for IPv6, and "recorded"
   would no longer mean that somebody recorded it.

## Decision

- `GET /api/v1/ipam/prefixes/{id}/available` lists usable addresses with no
  record in the VRF, lowest first, in pages. It walks from the start and skips
  recorded addresses, so an IPv6 /32 is never enumerated. A partial search works
  for IPv4 networks up to a /16; larger ones and IPv6 take a complete address.
  A parent prefix answers `prefix_not_leaf`, as allocation does.
- Available means "not recorded here". Nothing is pinged or scanned, and the
  popup says so.
- Assign creates the address as active with the chosen device, through the
  existing create endpoint; the database's unique constraint settles a race.
  Reserve does the same without a device. A reserved address is assigned by
  updating its record. Edit and Delete work on recorded addresses.
- The tabs carry the counts and are the legend of the bar. Deprecated is shown
  only when there are such addresses; `utilization` returns that count.
- The address search also matches a device name and the last part of an IPv4
  address.
- Allocate address leaves the table: it is the same as Assign on the first
  available address. The `allocate` endpoint stays in the API.
- Only an active prefix offers Assign and Reserve, as allocation did.

## Consequences

- No schema or permission change. Font sizes stay as they are.
- An address in use on the network but never recorded is shown as available.
