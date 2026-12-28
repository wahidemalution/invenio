# Permission matrix

Read from the database of schema 18 (`roles`, `role_permissions`).
A role is granted globally or per site. Everything not listed is denied, and a
site outside the scope answers 404. Roles can be combined.

| Permission | Allows | security_admin | inventory_admin | noc_operator | viewer |
|---|---|---|---|---|---|
| `inventory.read` | sites, racks, devices, IPAM, cables | yes | yes | yes | yes |
| `inventory.write` | change them; sites and device types need it globally | | yes | | |
| `monitoring.read` | health, power, energy, alerts, events | yes | yes | yes | yes |
| `monitoring.sync` | ask for an immediate reading | yes | yes | yes | |
| `alerts.ack` | acknowledge, resolve, maintenance windows | | | yes | |
| `credentials.manage` | BMC addresses, credential vault page, approved networks, import | yes | | | |
| `system.read` (global only) | the Sistem page | yes | | yes | |
| `system.manage` (global only) | send a test notification | yes | | | |
| `audit.read` | the whole audit log | yes | | | |
| `audit.read_site` | audit of the granted sites | | yes | yes | |
| `users.manage` | users, roles, password resets | yes | | | |

`security_admin` cannot change inventory, and `inventory_admin` cannot see or
set BMC passwords. Nobody can read a stored BMC password: the API holds only
the key that locks it.

The roles `power_operator` and `approver` and the `power.*` permissions still
exist in the database from M1. No route uses them
([ADR-0012](adr/0012-no-power-control.md)), so they give no more than
`viewer` does (`approver` also `audit.read_site`).

## Processes

| Process | Database role | Keys it holds | Can reach |
|---|---|---|---|
| api | `dcim_api` | MFA key, BMC public key | database |
| worker | `dcim_worker` | none | database; webhook or mail relay only with `compose.notify.yaml` |
| collector | `dcim_collector` | vault client certificate; one password at a time | database, vault, BMC management network |
| vault | `vault_app` (own database) | vault private key | its own database only |
| backup | `dcim_backup`: reads all, writes only its two status tables | public recipient | database |
| caddy | none | TLS certificate key | api, published port |
