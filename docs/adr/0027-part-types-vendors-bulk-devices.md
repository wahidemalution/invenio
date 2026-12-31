# ADR-0027: Part types, vendors, and adding several devices at once

Status: Accepted (amends ADR-0026)

## Context

ADR-0026 stored manufacturer, model, part number and figures on every part, and
the vendor as free text. The owner buys the same model again and again, so the
same values were typed each time and could differ in spelling. The owner also
buys several servers of one type at once; only the serial numbers differ.

## Options

1. Suggest earlier values while typing. No new data, but spellings still drift.
2. Catalogs: a part type and a vendor are records of their own, and a part
   points to them, as a device points to its device type.
3. Copy an existing part. Fast, but it copies mistakes too.

## Decision

Option 2.

- `part_types`: kind, manufacturer, model, part number and the figures of the
  kind. Manufacturers are the list that device types already use. Kind and
  manufacturer are fixed after creation; the other fields can be corrected and
  the correction applies to every part of the type.
- `vendors`: name, and optionally contact, phone, email and notes. The vendor
  of a part stays optional.
- Every part has a type. A serial number stays unique per kind and manufacturer.
- Both can be created from the form that adds parts. As for device types, this
  needs `inventory.write` for all sites; everyone who can read inventory sees them.
- A type or vendor can be deleted only while no part uses it.
- Migration 26 makes the types and vendors out of the recorded parts. A part
  without a manufacturer or model gets one named "Unknown".
- `POST /devices/bulk` records 1 to 64 devices of one type and site, all or
  none. Each has its own name, serial number and asset tag. Like single devices
  they start as Planned. BMC credentials are not part of it: each BMC has its own.
- In both forms the quantity sets the number of rows, a list copied from a
  spreadsheet fills them, and Enter goes to the next row, so that a barcode
  scanner does not save the form after the first serial number.

## Consequences

- `parts` loses its descriptive columns; the API still returns them, read from
  the type. Requests send `type_id` and `vendor_id`.
