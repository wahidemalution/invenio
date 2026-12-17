# ADR-0017: Device status from installation and hostname; site change; device history

- Status: Accepted (deviation)
- Date: 2026-12-17

## Context

A device's lifecycle was chosen by hand: planned, active, maintenance,
decommissioned. The owner's data centres work differently:

- A server is bought for one site, but the plan can change before it is
  installed (bought for DCI, installed at TVI). The site was fixed at creation.
- The hostname (for example `vm-tvi-01.rumahweb.net`) is given only after the
  server is installed in a rack, and that is when it counts as live.
- The owner distinguishes Active, Offline and Threshold (installed, waiting
  for its hostname), plus Planned for devices not yet installed.
- Hostname changes, removals and site moves must be traceable later.

## Options

1. Keep a hand-picked lifecycle and add a hostname field. Status and reality
   drift apart; nothing enforces "active means it has a hostname".
2. Derive status from installation and hostname, with Offline as the one
   manual state. Chosen.

## Decision

Status values: `planned`, `threshold`, `active`, `offline`, plus
`decommissioned` for archived devices (unchanged).

- New devices start `planned`. Status is no longer accepted on create, edit or
  CSV import.
- Installing into a rack makes a planned device `threshold`. Moving between
  racks changes nothing.
- Saving a hostname makes the device `active`; clearing it returns it to
  `threshold` (or `planned` when not in a rack).
- Releasing a device from its rack clears its hostname and returns it to
  `planned`. The hostname only exists while the device is installed.
- `offline` is set and cleared by an operator with a reason. Clearing it
  returns the derived status. Hostname and placement changes keep an offline
  device offline.
- The database enforces `active` only with a hostname.

Hostname: lowercase, a fully qualified name of at least two labels (letters,
digits, hyphen; no label starts or ends with a hyphen; at most 63 characters a
label, 253 in total), unique among non-archived devices. It can be set only
while the device is in a rack, except for 0U types, which never occupy units.

Site change: allowed only while the device is not in a rack and has no BMC,
no connected cable and no IP address bound to it. Otherwise the API answers
409 `device_site_locked` and names each blocker. Interfaces move with the
device (foreign key `ON UPDATE CASCADE`). The user needs write access to both
sites. The name must be free at the destination.

History: a new `device_history` table records hostname, site and status
changes with actor, reason and cause (`hostname`, `status`, `site`,
`install`, `release`, `migration`). Placement history stays where it is.

Energy coverage counts `threshold` and `active` as in service (before:
`active` and `maintenance`). An installed server draws power whether or not it
has a hostname; an offline one does not.

Existing data (migration 00022):

- `maintenance` becomes `offline`.
- `active` without a hostname becomes `threshold` when installed, `planned`
  otherwise.
- `planned` devices already installed become `threshold`.
- Each change is written to `device_history` with cause `migration`.

## Consequences

- The lifecycle select disappears from the device editor. In CSV import a
  `lifecycle` value other than empty or `planned` is reported as a row
  problem instead of being ignored.
- Releasing a server from its rack drops its hostname; reinstalling needs the
  hostname assigned again. This is deliberate and shown in the history.
- Devices without a hostname on the owner's canary data become threshold or
  planned and leave the energy coverage only if they are offline.
