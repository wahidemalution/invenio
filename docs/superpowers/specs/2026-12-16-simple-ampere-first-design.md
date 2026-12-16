# Simple records, ampere first (design)

Decision record: ADR-0014. Approved by the owner on 2026-12-16 ("setuju, coba dulu aja").

## Why

The owner uses the application as a simple record: which device sits in which
rack, whether it has an issue, how many ampere it draws, and the total ampere
per rack. IPAM is a record of IPMI, Internet and Local networks per datacenter
and which device uses which address. The current look is fine; it must be
clearer and have fewer screens.

## Goals

1. Overview leads with ampere per rack.
2. Menu shows only: Ikhtisar, Rack, Perangkat, Jaringan IP, Alert, Pengaturan.
3. A network has a type (IPMI / Internet / Lokal) and shows its used addresses
   with the device name.
4. An address can be linked to a device directly.

## Non-goals

- No visual redesign: same components, theme and mockup style.
- No feature is deleted from code, schema or API.
- No SNMP, no manual ampere entry (owner chose option 1).

## Anti-goals

- Ampere derived from watts, or a rack total shown as complete when servers are
  unread.
- A screen the owner still needs becoming unreachable.

## Approaches

1. Delete the extra features. Rejected: irreversible, large, no gain for the owner.
2. Hide screens, ampere-first overview, direct IP-to-device link. **Chosen.**
3. Change the overview only. Rejected: leaves the menu as busy as now and IPAM
   still needs an interface per address.

## The design

### Overview (Ikhtisar)

- Stat row: keep "Server aktif" and the alert count. "Daya terpantau" becomes
  "Arus terpantau" (total A, with "x dari y server terbaca"; watts as small foot
  text).
- Main panel "Ampere per rack" replaces the power history chart. Columns: Rack
  (with site), Total A, Server terbaca (`amps_fresh` / `total`), Issue (open
  alerts in the rack). Sorted by A, highest first; racks with no reading last.
  Click a row opens the rack page.
- The power history chart stays on the hidden Daya & Termal page.
- Data: `GET /monitoring/power` already returns per-rack `amps`,
  `amps_fresh`, `total`. Add `open_alerts` (integer) to each rack entry.

### Rack page

Already shows A per server and the rack total. Only check that the per-device
list shows A and issue status clearly; no layout change.

### Menu

Groups become: Workspace (Ikhtisar), Infrastruktur (Rack, Perangkat), Jaringan
(Jaringan IP), Monitoring (Alert), Pengaturan (Site & Ruangan, Tipe Perangkat,
Akun saya, Pengguna, Audit, Collector & Kredensial, Sistem). Hidden routes stay
registered and reachable by URL and by in-page links.

### IPAM

- Prefix form: "Jenis" select with IPMI / Internet / Lokal / (kosong), stored in
  the existing `prefixes.role` as `ipmi`, `internet`, `local`. Prefix list shows
  the type as a text label.
- Migration: `ip_addresses.device_id uuid NULL` referencing `devices(id)`; site
  must match; when `interface_id` is also set, the interface must belong to the
  same device (trigger or composite check).
- Address form: "Perangkat" picker (devices of the same site). Interface stays
  optional and only appears under it.
- Prefix detail page: table of used addresses: IP, Perangkat (link), status,
  description. Free addresses count stays as today.
- API: `device_id` and `device_name` on IPAddress; `device_id` filter on list.

## Left to the builder

- Exact Indonesian copy, following existing tone.
- Whether "Issue" counts all open alerts or only critical/warning: count all
  open (active + acknowledged) and show severity colour of the worst one.
- Test updates for hidden menu items.
