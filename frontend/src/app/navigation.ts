import {
  Activity, Bell, Box, Building2, Cable, Component, HeartPulse, KeyRound, Layers3, LayoutDashboard, MemoryStick, Network, PanelsTopLeft,
  ScrollText, Server, Settings, ShieldCheck, UserRound, Store, Users, Waypoints, Wrench, Zap, type LucideIcon
} from 'lucide-react'

export type Milestone = 'M0' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M8'

export interface NavItem {
  label: string
  to: string
  icon: LucideIcon
  /** Milestone that delivers this screen (plan section 15). */
  milestone: Milestone
  summary: string
  /** Shown only to users holding any of these permissions (server enforces too). */
  anyPermission?: string[]
  /** Other words the menu search finds this item by. */
  keywords?: string
  /** Kept routed and titled, but not listed in the menu or search (ADR-0014). */
  hidden?: boolean
}

export interface NavGroup {
  id: string
  /** Null for items that stand on their own above the groups. */
  label: string | null
  /** Open until the user closes it. */
  open: boolean
  items: NavItem[]
}

// Grouped by work (ADR-0019), in English (ADR-0015). Hidden items keep their
// route and page title but are left out of the menu and search (ADR-0014).
export const navigation: NavGroup[] = [
  { id: 'top', label: null, open: true, items: [
    { label: 'Overview', to: '/overview', icon: LayoutDashboard, milestone: 'M0', summary: 'Input current by rack, devices requiring attention, and system status.' }
  ] },
  { id: 'infrastructure', label: 'Infrastructure', open: true, items: [
    { label: 'Sites & Rooms', to: '/infrastructure/sites', icon: Building2, milestone: 'M2', summary: 'Sites and rooms with their time zones.' },
    { label: 'Racks', to: '/infrastructure/racks', icon: PanelsTopLeft, milestone: 'M2', summary: 'Front and rear rack elevations, rack unit occupancy, and placement history.' },
    { label: 'Devices', to: '/infrastructure/devices', icon: Server, milestone: 'M2', summary: 'Inventory of servers, switches, PDUs, and storage with their physical locations.' },
    { label: 'Parts', to: '/infrastructure/parts', icon: MemoryStick, milestone: 'M8', summary: 'Disks, memory, PSUs and other parts with their serial numbers, installed or spare.', keywords: 'disk ram memory psu cpu serial number spare warranty' },
    { label: 'IP Networks', to: '/ipam/prefixes', icon: Network, milestone: 'M3', summary: 'IPMI, Internet, and local networks by site, including device IP assignments.' },
    { label: 'Device Types', to: '/infrastructure/device-types', icon: Box, milestone: 'M2', summary: 'Manufacturer, model, rack unit height, depth, and interface templates.' },
    { label: 'Part Types', to: '/infrastructure/part-types', icon: Component, milestone: 'M8', summary: 'Models of disks, memory, PSUs and other parts, selected when parts are added.', keywords: 'manufacturer model part number disk ram' },
    { label: 'Vendors', to: '/infrastructure/vendors', icon: Store, milestone: 'M8', summary: 'Companies that sold the parts, with their contact details.', keywords: 'supplier purchase' },
    { label: 'Connections', to: '/infrastructure/connections', icon: Cable, milestone: 'M2', summary: 'Cables, endpoints, labels, and status.', hidden: true },
    { label: 'IP Addresses', to: '/ipam/addresses', icon: Waypoints, milestone: 'M3', summary: 'IP address allocation and device assignments.', hidden: true },
    { label: 'VLANs & VRFs', to: '/ipam/vlans', icon: Layers3, milestone: 'M3', summary: 'Site VLANs and VRFs, including global VRFs.', hidden: true }
  ] },
  { id: 'monitoring', label: 'Monitoring', open: true, items: [
    { label: 'Alerts', to: '/monitoring/alerts', icon: Bell, milestone: 'M6', summary: 'Alert queue, acknowledgments, and resolution history.' },
    { label: 'Health', to: '/monitoring/health', icon: HeartPulse, milestone: 'M5', summary: 'Redfish component health, separate from data freshness.' },
    { label: 'Power & Energy', to: '/monitoring/power', icon: Zap, milestone: 'M6', summary: 'Live power, current, and temperature, and the energy report by day, week, month, or year.', keywords: 'power & thermal temperature energy reports kwh' },
    { label: 'Event Log', to: '/monitoring/events', icon: ScrollText, milestone: 'M5', summary: 'Hardware event logs from BMCs.' },
    { label: 'Maintenance Windows', to: '/operations/maintenance', icon: Wrench, milestone: 'M6', summary: 'Maintenance windows and notification suppression.', hidden: true }
  ] },
  { id: 'integrations', label: 'Integrations', open: false, items: [
    { label: 'BMC Connections', to: '/settings/collectors', icon: Settings, milestone: 'M4', summary: 'BMC management networks, registered BMCs, and CSV imports.', anyPermission: ['inventory.read'] },
    { label: 'Credential Vault', to: '/settings/vault', icon: KeyRound, milestone: 'M4', summary: 'BMC credentials by label, the server that uses each, and the vault log. Passwords are never displayed.', anyPermission: ['credentials.manage'] }
  ] },
  { id: 'administration', label: 'Administration', open: false, items: [
    { label: 'Users', to: '/settings/users', icon: Users, milestone: 'M1', summary: 'Local accounts, roles, and site scope.', anyPermission: ['users.manage'] },
    { label: 'Audit Log', to: '/settings/audit', icon: ShieldCheck, milestone: 'M1', summary: 'Sign-ins, changes, and denied access.', anyPermission: ['audit.read', 'audit.read_site'] },
    { label: 'System', to: '/settings/system', icon: Activity, milestone: 'M8', summary: 'Backups, disk space, processes, and notifications.', anyPermission: ['system.read'] }
  ] }
]

/** In the account menu, not in the sidebar's list. */
export const accountItem: NavItem =
  { label: 'My Account', to: '/settings/account', icon: UserRound, milestone: 'M1', summary: 'Password, two-step verification, and sessions.' }

export const navItems: NavItem[] = [...navigation.flatMap(group => group.items), accountItem]

/** Exact match first, then the longest parent path (e.g. /settings/users/:id). */
export function findNavItem(pathname: string): NavItem | undefined {
  return navItems.find(item => item.to === pathname)
    ?? navItems.filter(item => pathname.startsWith(item.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]
}
