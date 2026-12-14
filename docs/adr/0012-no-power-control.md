# ADR-0012: No power control; the application records and monitors only

Status: Accepted (deviation from the plan: milestone M7 is dropped)

## Context

Plan section 11 and milestone M7 (W26-W28) describe requesting, approving and
executing power actions on servers. On 2026-12-14, before any of it was built,
the owner decided that they only need records and monitoring.

## Options

1. Build M7 and leave it switched off.
2. Drop M7 and keep the small groundwork that earlier milestones already added.
3. Drop M7 and also remove that groundwork from the schema and configuration.

## Decision

Option 2. M7 is not built and M8 follows M6.

- The "Aksi Daya" menu entry is removed.
- No code sends a power command. The Redfish client only reads, apart from
  opening and closing its own login session.
- The groundwork stays, unused: the `power.*` permissions, the `power_operator`
  and `approver` roles, the `bmc_control` secret purpose, and the
  `POWER_CONTROL_ENABLED` and `FORCE_ACTIONS_ENABLED` settings (default
  `false`; they enable nothing).

## Consequences

- BMC accounts only need read access. Use a read-only account where possible.
- The power-control rows of the plan's acceptance matrix do not apply to M8.
- The two unused roles can still be picked in user management. They grant read
  access and a permission that nothing checks. `approver` also reads the site
  audit trail.
- Bringing power control back needs a new ADR and the owner's decision.
