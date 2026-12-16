import {
  Activity, Bell, Box, Building2, Cable, ChartColumn, HeartPulse, Layers3, LayoutDashboard, Network, PanelsTopLeft,
  ScrollText, Server, Settings, ShieldCheck, UserRound, Users, Waypoints, Wrench, Zap, type LucideIcon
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
  /** Kept routed and titled, but not listed in the menu or search (ADR-0014). */
  hidden?: boolean
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

// Labels follow the approved mockup in /mockup. Hidden items keep their route
// and page title but are left out of the menu and search (ADR-0014).
export const navigation: NavGroup[] = [
  { label: 'Workspace', items: [
    { label: 'Ikhtisar', to: '/overview', icon: LayoutDashboard, milestone: 'M0', summary: 'Ampere per rack, perangkat bermasalah, dan status sistem.' }
  ] },
  { label: 'Infrastruktur', items: [
    { label: 'Rack', to: '/infrastructure/racks', icon: PanelsTopLeft, milestone: 'M2', summary: 'Elevasi rack depan/belakang, okupansi U, dan riwayat perpindahan.' },
    { label: 'Perangkat', to: '/infrastructure/devices', icon: Server, milestone: 'M2', summary: 'Inventaris server, switch, PDU, dan storage dengan lokasi fisiknya.' },
    { label: 'Koneksi', to: '/infrastructure/connections', icon: Cable, milestone: 'M2', summary: 'Kabel, endpoint, label, dan status.', hidden: true }
  ] },
  { label: 'Jaringan', items: [
    { label: 'Jaringan IP', to: '/ipam/prefixes', icon: Network, milestone: 'M3', summary: 'Jaringan IPMI, Internet dan Lokal per site, dengan IP yang dipakai perangkat.' },
    { label: 'Alamat IP', to: '/ipam/addresses', icon: Waypoints, milestone: 'M3', summary: 'Alokasi alamat dan penugasan ke perangkat.', hidden: true },
    { label: 'VLAN & VRF', to: '/ipam/vlans', icon: Layers3, milestone: 'M3', summary: 'VLAN per site dan VRF termasuk VRF global.', hidden: true }
  ] },
  { label: 'Monitoring', items: [
    { label: 'Alert', to: '/monitoring/alerts', icon: Bell, milestone: 'M6', summary: 'Antrean alert, pengakuan, dan riwayat resolusi.' },
    { label: 'Kesehatan', to: '/monitoring/health', icon: HeartPulse, milestone: 'M5', summary: 'Kesehatan komponen dari Redfish, dipisahkan dari status data basi.', hidden: true },
    { label: 'Daya & Termal', to: '/monitoring/power', icon: Zap, milestone: 'M6', summary: 'Riwayat daya dan suhu dengan cakupan; celah data tidak diisi.', hidden: true },
    { label: 'Laporan Energi', to: '/monitoring/energy', icon: ChartColumn, milestone: 'M6', summary: 'Pemakaian listrik per rack: harian, mingguan, bulanan, tahunan.', hidden: true },
    { label: 'Event Log', to: '/monitoring/events', icon: ScrollText, milestone: 'M5', summary: 'Log event perangkat keras dari BMC.', hidden: true }
  ] },
  { label: 'Operasi', items: [
    { label: 'Pemeliharaan', to: '/operations/maintenance', icon: Wrench, milestone: 'M6', summary: 'Jendela pemeliharaan dan supresi notifikasi.', hidden: true }
  ] },
  { label: 'Pengaturan', items: [
    { label: 'Site & Ruangan', to: '/infrastructure/sites', icon: Building2, milestone: 'M2', summary: 'Daftar site dan ruangan beserta zona waktunya.' },
    { label: 'Tipe Perangkat', to: '/infrastructure/device-types', icon: Box, milestone: 'M2', summary: 'Vendor, model, tinggi U, kedalaman, dan template antarmuka.' },
    { label: 'Akun saya', to: '/settings/account', icon: UserRound, milestone: 'M1', summary: 'Password, verifikasi dua langkah, dan sesi.' },
    { label: 'Pengguna', to: '/settings/users', icon: Users, milestone: 'M1', summary: 'Akun lokal, peran, dan cakupan site.', anyPermission: ['users.manage'] },
    { label: 'Audit', to: '/settings/audit', icon: ShieldCheck, milestone: 'M1', summary: 'Jejak login, perubahan, dan akses yang ditolak.', anyPermission: ['audit.read', 'audit.read_site'] },
    { label: 'Collector & Kredensial', to: '/settings/collectors', icon: Settings, milestone: 'M4', summary: 'Jaringan manajemen BMC, endpoint terdaftar, dan impor kredensial. Password tidak pernah ditampilkan.', anyPermission: ['inventory.read'] },
    { label: 'Sistem', to: '/settings/system', icon: Activity, milestone: 'M8', summary: 'Backup, ruang disk, proses, dan notifikasi.', anyPermission: ['system.read'] }
  ] }
]

export const navItems: NavItem[] = navigation.flatMap(group => group.items)

/** Exact match first, then the longest parent path (e.g. /settings/users/:id). */
export function findNavItem(pathname: string): NavItem | undefined {
  return navItems.find(item => item.to === pathname)
    ?? navItems.filter(item => pathname.startsWith(item.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]
}
