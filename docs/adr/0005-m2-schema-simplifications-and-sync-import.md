# ADR-0005: M2 schema simplifications and synchronous import commit

- Status: Accepted (deviation from plan sections 5 and 13)
- Date: 2026-12-10
- Milestone: M2 (W07 to W11)

## Context

Plan section 5 lists `rack_placements.active` and a `placement_history` table,
and section 13 makes `POST /imports/{id}/commit` an asynchronous job. M2 also
needs a rule for who may edit the shared device-type catalogue.

## Decisions

1. **No `active` flag on `rack_placements`.** A device has at most one row
   (`UNIQUE (device_id)`). Releasing or moving deletes or rewrites it, and every
   change appends a row to `placement_history` (insert-only for runtime roles).
   Same guarantee ("one active placement per device") with one fewer state to
   get wrong, and `rack_occupancies` can use `ON DELETE CASCADE`.
2. **Site is a constrained copy.** `racks.site_id`, `devices.site_id` and
   `rack_placements.site_id` exist, but composite foreign keys
   (`(room_id, site_id)`, `(rack_id, site_id)`, `(device_id, site_id)`) make a
   device in site A unplaceable in a rack of site B. Plan section 5 allows this
   when constrained.
3. **Import commit is synchronous.** `POST /imports/inventory` stages a
   preview (max 500 rows, 1 MiB). `POST /imports/{id}/commit` applies the
   selected valid rows in one transaction and returns the per-row result, with
   an idempotency key. `GET /imports/{id}` still returns state and result. A
   worker-based async commit adds a job queue that M5 builds anyway (W19); at
   500 rows a transaction finishes in well under a second. Revisit if imports
   grow.
4. **Device types: global write.** The catalogue is shared by every site, so
   creating or editing manufacturers and device types needs a global
   `inventory.write` grant. Reading needs `inventory.read` anywhere. A
   site-scoped inventory admin can still use existing types.
5. **Cables stay inside one site.** Both interfaces of a cable must belong to
   devices of the same site (service check), so site scope never needs to hide
   half a cable.

## Consequences

- Moves are `UPDATE`/`DELETE`+`INSERT` inside one transaction with the rack
  rows locked in id order; the GiST exclusion constraint `rack_no_overlap` is
  the last line of defence.
- A cross-site cable or an async import needs a new ADR.
