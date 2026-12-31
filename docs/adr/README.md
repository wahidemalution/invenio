# Architecture Decision Records

The plan's ADR table (`DCIM-IPAM-Greenfield-Implementation-Plan.md` section 2,
ADR 001–012) is the baseline. Files here record decisions made during
implementation, including any deviation from the plan. A deviation is written
here **before** it is implemented.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-stack-and-pinned-versions.md) | Stack and pinned versions | Accepted |
| [0002](0002-ui-kit-from-mockup-instead-of-mantine.md) | UI kit from the mockup instead of Mantine | Accepted (deviation) |
| [0003](0003-docker-first-development-and-db-roles.md) | Docker-first development, secret files, DB roles | Accepted |
| [0004](0004-hpke-envelope-for-bmc-credentials.md) | HPKE-wrapped envelopes for BMC credentials, separate MFA key | Accepted (deviation) |
| [0005](0005-m2-schema-simplifications-and-sync-import.md) | M2 schema simplifications, synchronous import commit | Accepted (deviation) |
| [0006](0006-m3-ipam-scope-and-allocation-rules.md) | M3 IPAM scope, visibility and allocation rules | Accepted (deviation) |
| [0007](0007-m4-redfish-onboarding-scope.md) | M4 Redfish onboarding scope, trust policy and onboarding jobs | Accepted (deviation) |
| [0008](0008-m5-monitoring-engine-scope.md) | M5 monitoring engine: schedules, snapshots, components, samples | Accepted (deviation) |
| [0009](0009-m6-noc-operations-scope.md) | M6 NOC operations: alerts, maintenance, charts, live updates | Accepted (deviation) |
| [0010](0010-energy-ledger-and-reports.md) | Permanent energy ledger, usage reports, fleet power history | Accepted |
| [0011](0011-measured-input-current.md) | Measured input current (ampere) per power supply | Accepted |
| [0012](0012-no-power-control.md) | No power control, M7 dropped | Accepted (deviation) |
| [0013](0013-m8-production-readiness-scope.md) | M8: backups, notifications, system status | Accepted (deviation) |
| [0014](0014-simple-records-and-ampere-first.md) | Simple records, ampere first: hidden screens, IP to device | Accepted (deviation) |
| [0015](0015-english-ui.md) | English user interface (supersedes ADR-0002's UI language) | Accepted (deviation) |
| [0016](0016-split-editor.md) | Split editor (preview left, form right) for create/edit | Accepted |
| [0017](0017-device-status-hostname-site.md) | Device status from installation and hostname; site change; device history | Accepted (deviation) |
| [0018](0018-credential-vault.md) | Credential vault for BMC passwords | Accepted (deviation) |
| [0019](0019-sidebar-by-workflow.md) | Sidebar grouped by work, account pages in the account menu | Accepted (deviation) |
| [0020](0020-power-and-energy-on-one-page.md) | Power & Thermal and Energy Reports on one page | Accepted |
| [0021](0021-ampere-per-feed-on-the-live-tab.md) | The Live tab shows ampere per PSU, server and rack | Accepted |
| [0022](0022-ampere-report.md) | Ampere report with a permanent daily record | Accepted |
| [0023](0023-power-energy-console.md) | Power & Energy as a monitoring console | Accepted |
| [0024](0024-infrastructure-lists.md) | Infrastructure lists as one compact table layout | Accepted |
| [0025](0025-ip-popup-with-available-addresses.md) | View IPs is a popup with the available addresses | Accepted |
| [0026](0026-parts-inventory.md) | Parts (disks, memory, PSUs) as assets of their own | Accepted |
| [0027](0027-part-types-vendors-bulk-devices.md) | Part types, vendors, and adding several devices at once | Accepted |

Template: Context, Options, Decision, Consequences.
