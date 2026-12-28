# ADR-0014: Simple records, ampere first

Status: Accepted (deviation: screens are hidden and IPAM gains a direct device link)

## Context

On 2026-12-16 the owner said the application has more than they need. What
they need is:

- devices recorded per rack;
- per device: open issues and measured input current (ampere);
- per rack: total ampere;
- IPAM as a simple record: networks per datacenter typed as IPMI, Internet or
  Local, and which device uses which address in them.

The overview page leads with an energy chart (watts and kWh), which is not what
they look at. The current look is fine; it should be clearer and simpler, not
redesigned.

Measured current is read for iDRAC9 (R640). The R630 exposes no current over
Redfish, and R620/R720/R730 probably do not either (ADR-0011).

## Options

1. Remove the extra features from code and schema.
2. Hide the extra screens from the menu, keep code, data and API; make the
   overview ampere-first; let an IP address point at a device directly.
3. Leave the application as it is and only change the overview.

## Decision

Option 2.

- Menu keeps: Ikhtisar, Rack, Perangkat, Jaringan IP (prefixes with their
  addresses), Alert, Pengaturan. Hidden, routes still reachable by URL:
  Site & Ruangan (moved under Pengaturan), Tipe Perangkat (under Pengaturan),
  Koneksi, Alamat IP (merged into the prefix page), VLAN & VRF, Kesehatan,
  Daya & Termal, Laporan Energi, Event Log, Pemeliharaan.
- Overview: an "Ampere per rack" table replaces the power history chart as the
  main panel. Per rack: total measured A, servers read / servers in rack, open
  issues. Highest ampere first. A rack total with unread servers says so
  ("2 dari 5 server terbaca"); it is never filled from watts.
- IPAM: prefix `role` gets three known values `ipmi`, `internet`, `local`
  (still optional). `ip_addresses` gets a nullable `device_id`; an address may
  point at a device without an interface. The prefix page lists used addresses
  with the device name.

## Consequences

- Nothing is deleted. Bringing a hidden screen back is a menu change.
- Rack totals are lower than reality while some servers report no current.
  Reading current over SNMP would need a new ADR and the owner's test on one
  server.
- `device_id` and `interface_id` on one address must name the same device; the
  database enforces it.

## Amendment (2026-12-17)

After using the demo, the owner asked for the monitoring screens back in the
menu. Kesehatan, Daya & Termal, Laporan Energi and Event Log are visible again
under Monitoring. The overview stays ampere-first: the fleet power chart lives
on Daya & Termal, not on the overview. Koneksi, Alamat IP, VLAN & VRF and
Pemeliharaan stay hidden.

The owner then asked for a chart on the overview, in ampere. The overview now
shows "Ampere dari waktu ke waktu": the summed input current that BMCs report,
for every rack in scope or one chosen rack, from the existing 5-minute and
hourly rollups of `current_a` (scope `''`, never per PSU). The API is
`GET /api/v1/monitoring/current/history`. Servers that report no current are
not counted, every point says how many servers were read, and a bucket with
fewer servers than the busiest one is drawn dashed. Ampere is never derived
from watts.

Racks carry a hand-entered ampere limit, `racks.rated_current_a` (the
datacenter's allotment, above 0 and at most 1000 A, null when not entered).
The rack form asks "Batas arus (A)" instead of a watt rating; an existing watt
rating is kept and still shown on the rack page when set. The rack list, the
rack page and the overview show measured ampere as "x A" with "n% dari y A",
a warning badge from 80% and a critical one from 100%. The limit is never
derived from watts, and the share is only shown when both numbers exist.
