# ADR-0006: M3 IPAM scope, visibility and allocation rules

Status: Accepted (deviation from plan section 5.2 wording, written before implementation)

## Context

Plan section 5.2 sets the IPAM invariants but leaves several choices open: who may see objects that belong to no site, what an address may be allocated from when prefixes nest, and how much of a prefix tree may change after creation. These choices decide where bugs can hide, so they are fixed here.

## Decisions

1. **Site visibility.** A prefix, VLAN or address with `site_id = NULL` is global. Reading or writing a global object needs a *global* grant of `inventory.read` or `inventory.write`. A site-scoped user sees only objects of their sites, plus the addresses and VLANs attached to interfaces they can see. VRFs hold no site data (name, description) and global VLANs are shared reference data, so any holder of `inventory.read` may list them and attach a global VLAN to an interface of a site they manage; only a global writer may create or change them.
2. **Explicit default VRF.** Migration 00006 inserts one row (`is_default`, name `Global`), protected from deletion and from changing the flag. No `NULL` VRF anywhere.
3. **Hierarchy.** `prefixes.parent_id` is kept and always points to the *most specific* containing prefix of the same VRF. The database enforces strict containment and same VRF (composite foreign key plus trigger). The service keeps the closest-parent property when a prefix is created: under an exclusive lock on the VRF row it re-points the children and addresses that now belong to the new prefix. Deleting a prefix that still has children or addresses is refused (`prefix_has_children`, `prefix_has_addresses`); nothing is re-parented on delete.
4. **Immutable identity.** `network`, `vrf_id` and `site_id` of a prefix never change after creation (database trigger). Status, role and description can.
5. **Addresses.** Host-only (`/32`, `/128`), unique per VRF, containment in `prefix_id` is checked by a trigger; that it is the *most specific* containing prefix is kept by the service under the VRF lock (the same lock orders address creation against prefix creation). The network and broadcast addresses of IPv4 prefixes up to /30 and the subnet-router anycast address of IPv6 prefixes up to /126 cannot be assigned; `/31`, `/32`, `/127`, `/128` have no exclusions. If the prefix has a site, the address carries that site.
6. **Binding.** An address binds to at most one interface; an interface may have many addresses. A binding to an interface of another site than the prefix is refused. An interface or device with bound addresses cannot be deleted or archived until they are released (same stance as cables).
7. **Allocation** (`POST /ipam/prefixes/{id}/allocate`) works only on a leaf prefix with status `active`. A parent's space is represented by its children, so choosing addresses there would double-book. It locks the VRF row (shared) and the prefix row, finds the lowest free usable address with a gap query on the unique index (never enumerating the range, so IPv6 is safe) and retries a bounded number of times if a concurrent manual create takes the candidate.
8. **Utilization** counts every address once (the address belongs to exactly one prefix). Sizes are returned as decimal strings from arbitrary precision integers. `available = usable - used - reserved`, `used` counts `active` and `deprecated` addresses, `reserved` counts `reserved` ones. Child coverage is reported separately and never subtracted twice.
9. **VLANs** are per site or global; VID 1..4094 unique per site and unique among global VLANs. Interface membership allows at most one untagged VLAN per interface, and a VLAN of another site cannot be attached.
10. **No external effects.** IPAM does not change DNS, DHCP, routes, or any BMC allowlist. A prefix existing in IPAM never opens a network for polling (plan section 5.2).

11. **Creating a prefix is a write on what it encloses.** A new prefix re-points existing children and addresses. The caller must be able to write every object that would move; otherwise the request is refused (403) and nothing changes. A site writer therefore cannot take over global addresses by carving a prefix out of a global one.
12. **What the API will not reveal.** Reading a prefix, address or VLAN outside the caller's scope answers 404; `parent_id` is hidden when the parent is unreadable; counts (`prefix_count`, `interface_count`) cover only the caller's scope; creating an address under a prefix the caller cannot read answers like "no prefix". Creating and allocating require write access to the prefix's site, and binding requires reading the interface.

## Consequences

- One unavoidable oracle remains: VRFs are shared, so creating a prefix whose network already exists, or that would collide with an unreadable object, answers 409 and a caller can probe for it. Tenants that must not learn anything about each other should use separate VRFs.

- Site-only users cannot allocate from global prefixes. Teams that need self-service allocation need site-scoped prefixes.
- Reorganising a tree means deleting leaves first. This is slower but cannot orphan addresses.
- All invariants that protect data (containment, uniqueness, host-only, exclusions, site match, one untagged VLAN) are database constraints or triggers, so a bug in a handler cannot corrupt them.
