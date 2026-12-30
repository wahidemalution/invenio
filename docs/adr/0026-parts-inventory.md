# ADR-0026: Parts (disks, memory, PSUs) as assets of their own

Status: Accepted

## Context

The owner wants to record disks, memory, PSUs and other parts with their serial
numbers and tie each to a server. The application already reads components from
the BMC (`hardware_components`), but that is an observation: it does not cover
servers without monitoring, spare parts, or where a part was before.

## Options

1. A part is an asset with its own history; the BMC reading is compared with it.
2. A plain list of parts on each server. Moving a part loses its history.
3. BMC readings only. No unmonitored servers and no spares.

## Decision

Option 1, in three stages: records (this ADR), comparison with the BMC, then
CSV import and Excel export.

- A part has a kind, an optional serial number, part number, manufacturer,
  model, the figures that belong to its kind, and optional purchase data.
- A part is `installed` (on a device, with an optional slot), `spare`, in
  `repair`, or `retired`. It always has a site. An installed part has the site
  of its device and follows the device when that changes site.
- Database constraints: a slot holds one part of a kind, a serial number is
  unique per kind and manufacturer, and only an installed part has a device.
- A missing serial number stays missing. It is never invented.
- Every change of status, device, slot or site adds a row to `part_history`
  with the time, the person and the reason. The application can add rows to
  it, not change or delete them. Parts are therefore retired, not deleted.
- A move that follows from a site change of the device is in the device
  history, not repeated for each part.
- A device with installed parts cannot be archived.
- Replacing a part removes the old one and installs the new one in one
  transaction. The new one is an existing spare or a new record.
- Permissions are `inventory.read` and `inventory.write` of the part's site. A
  move between sites needs write access to both.
- Records are never changed by a BMC reading.

## Consequences

- New tables `parts` and `part_history`; existing data does not change.
- The Health tab keeps showing what the BMC reports. The Parts tab shows what
  is recorded.
