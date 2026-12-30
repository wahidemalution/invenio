# ADR-0019: Sidebar grouped by work, account pages in the account menu

- Status: Accepted (deviation from the mockup's menu; replaces the menu order of ADR-0014; Power & Thermal and Energy Reports became one item in ADR-0020)
- Date: 2026-12-23

## Context

"Settings" mixed physical locations, device types, users, audit, BMC access and
a personal page; "Network" held one item. The owner supplied a redesign handoff
for the sidebar.

## Options

1. **Four groups by work, each can be collapsed (chosen).** Same routes, same
   permissions, one navigation definition.
2. Keep the groups and only reorder them. Rejected: Settings stays a catch-all.
3. An accordion with one open group. Rejected by the handoff: it hides daily
   pages when another group opens.

## Decision

- Overview; Infrastructure (Sites & Rooms, Racks, Devices, IP Networks, Device
  Types); Monitoring (Alerts, Health, Power & Thermal, Energy Reports, Event
  Log); Integrations (BMC Connections, Credential Vault); Administration
  (Users, Audit Log, System). My Account and Sign out are in the account menu.
- Credential Vault holds BMC logins only, so it belongs to Integrations. Audit
  records sign-ins, changes and refused access, while Event Log holds hardware
  events, so "Audit" is shown as "Audit Log". Routes do not change.
- Infrastructure and Monitoring start open. The group of the current page opens
  by itself. What a user opens or closes is kept per user for the browser
  session, like the theme: `localStorage` is barred by the lint rule.
- Hidden screens (ADR-0014) stay hidden: Connections, IP Addresses, VLANs & VRFs
  under Infrastructure, Maintenance Windows under Monitoring.
- Text stays at the old size (items 12 px, headings 11 px, rows 31 px) instead of
  the handoff's 14 px: the owner chose this after seeing both.
- Alerts shows the number of active alerts (2026-12-30, asked for by the owner;
  this replaces the first decision to show none). It is the figure of the
  Overview: open and acknowledged, critical plus warning, for the sites the user
  can see, from the same request. Red with a critical alert, otherwise amber. No
  alerts, no permission or no answer shows no badge, never a 0.

## Consequences

- Menu items are still filtered by permission, and a group without items is not
  shown. The server's checks are unchanged.
- Integrations and Administration need one more click the first time.
