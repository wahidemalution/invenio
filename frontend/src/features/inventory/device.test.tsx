import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const viewer = perms('inventory.read', 'monitoring.read')
const operator = perms('inventory.read', 'inventory.write', 'monitoring.read', 'monitoring.sync')

let urls: string[] = []
function mockApi(permissions: ReturnType<typeof perms>, handlers: Record<string, unknown>) {
  urls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = input.split('?')[0] as string
    const method = init.method ?? 'GET'
    urls.push(`${method} ${input}`)
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const h = handlers[method === 'GET' ? path : `${method} ${path}`]
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    return new Response(JSON.stringify(h), { status: 200 })
  }))
}

const at = '2026-12-11T03:00:00Z'
const device = {
  id: 'd1', name: 'srv-01', site_id: 's1', site_code: 'LAB', asset_tag: 'ASSET-001', serial_number: 'SYNTH-0001', serial_verified: true,
  manufacturer_name: 'Synth', type_model: 'R1', category: 'server', type_height_u: 2, type_depth: 'full', lifecycle: 'maintenance', owner_label: null,
  mounting_note: null, notes: null, archived_at: null, row_version: 1, created_at: at, updated_at: at,
  placement: { rack_id: 'r1', rack_code: 'A01', rack_name: 'Baris A', room_code: 'R1', start_u: 5, height_u: 2, face: 'full' }
}
const reading = (key: string, scope: string, value: number | null, unit: string, over = {}) => ({ key, scope, role: null, value, unit, quality: 'ok', sample_at: at, freshness: 'fresh', ...over })
const group = (g: string, over = {}) => ({ group: g, freshness: 'fresh', completeness: 'complete', observed_at: at, last_attempt_at: at, last_success_at: at, error_code: null, ...over })
const monitoring = (over = {}) => ({
  device_id: 'd1', endpoint_id: 'e1', monitoring_enabled: true, connectivity: 'reachable', paused_until: null,
  host: { power: 'on', power_raw: 'On', health: 'ok', health_raw: 'OK', observed_at: at, freshness: 'fresh' },
  groups: ['state', 'telemetry', 'components', 'events'].map(g => group(g)),
  readings: [reading('power_consumed_w', '', 317, 'W'), reading('current_a', '', 1.4, 'A'), reading('current_a', 'PS1', 0.8, 'A'), reading('current_a', 'PS2', 0.6, 'A'),
    reading('temperature_c', 'Intake', 20, 'Cel', { role: 'inlet' }), reading('fan_rpm', 'Fan 1', 5040, 'RPM')],
  ...over
})
const part = (category: string, slot_key: string, over = {}) => ({ id: slot_key, category, slot_key, resource_uri: `/x/${slot_key}`, serial: null, part_number: null, model: null, capacity_mib: null,
  health: 'ok', state_raw: 'Enabled', presence: 'present', suspected_missing: false, missing_count: 0, first_seen_at: at, last_seen_at: at, ...over })
const components = { observed_at: at, completeness: 'complete', groups: [
  { category: 'processor', worst_health: 'ok', items: [part('processor', 'CPU.Socket.1', { model: 'Synth 6138' })] },
  { category: 'memory', worst_health: 'critical', items: [part('memory', 'DIMM_A1', { health: 'critical', capacity_mib: 32768, part_number: 'PN-77' }), part('memory', 'DIMM_A2', { capacity_mib: 32768 })] }
] }
const ev = (id: string, severity: string, message: string) => ({ id, device_id: 'd1', device_name: 'srv-01', site_id: 's1', entry_id: id, severity, severity_raw: null, message_id: null, message, occurred_at: at, received_at: at })
const page = (items: unknown[], next_cursor: string | null = null) => ({ items, next_cursor })
const series = [{ key: 'power_consumed_w', scope: '', unit: 'W', role: null }, { key: 'current_a', scope: '', unit: 'A', role: null }]
const elevation = { rack: { id: 'r1', site_id: 's1', code: 'A01', name: 'Baris A', room_code: 'R1', height_u: 42, numbering: 'bottom_up', status: 'active', used_u: 2, reserved_u: 0, rated_power_w: null },
  placements: [], reservations: [], non_rack_devices: [], free_u: 40 }

const base = {
  '/api/v1/devices/d1': device, '/api/v1/devices/d1/monitoring': monitoring(), '/api/v1/devices/d1/components': components,
  '/api/v1/devices/d1/events': page([ev('1', 'critical', 'Chassis open'), ev('2', 'ok', 'Log cleared')]), '/api/v1/devices/d1/power-transitions': page([]), '/api/v1/devices/d1/component-changes': page([]),
  '/api/v1/devices/d1/interfaces': page([]), '/api/v1/racks/r1/elevation': elevation, '/api/v1/devices/d1/placement-history': page([]),
  '/api/v1/devices/d1/metrics': { key: null, scope: null, unit: null, range: '24h', resolution: 'raw', bucket_seconds: 60, from: at, to: at, buckets: [], energy: null, series }
}
function open(path = '', permissions = viewer, over: Record<string, unknown> = {}) {
  mockApi(permissions, { ...base, ...over })
  const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices/d1' + path] })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}
const strip = async () => within(await screen.findByRole('group', { name: 'Kondisi terkini' }))
beforeEach(() => { vi.unstubAllGlobals(); cleanup() })

describe('device header and status strip', () => {
  it('shows power, health, BMC and measured current on every tab, apart from lifecycle', async () => {
    open('?tab=interfaces', viewer, { '/api/v1/devices/d1/components': { ...components, groups: components.groups.slice(0, 1) } })
    const s = await strip()
    expect(await s.findByText('Menyala')).toBeInTheDocument()
    expect(await s.findByText('Sehat')).toBeInTheDocument()
    expect(s.getByText('Terjangkau')).toBeInTheDocument()
    expect(s.getByText('1,4 A')).toBeInTheDocument()
    expect(s.getByText(/317 W · masuk 20 °C/)).toBeInTheDocument()
    expect(s.queryByText('Pemeliharaan')).toBeNull()
    expect(within(screen.getByRole('heading', { level: 1 }).parentElement!).getByText('Pemeliharaan')).toBeInTheDocument()
  })
  it('a critical part is not hidden behind a healthy host report', async () => {
    open()
    const s = await strip()
    expect(await s.findByText('Kritis')).toBeInTheDocument()
    expect(s.getByText('1 komponen bermasalah, host melaporkan Sehat')).toBeInTheDocument()
  })
  it('never sums the supplies when the server total is missing, and marks stale data', async () => {
    open('', viewer, { '/api/v1/devices/d1/monitoring': monitoring({
      host: { power: 'on', power_raw: 'On', health: 'ok', health_raw: 'OK', observed_at: at, freshness: 'stale' },
      readings: [reading('current_a', 'PS1', 0.8, 'A'), reading('current_a', 'PS2', 0.6, 'A')] }) })
    const s = await strip()
    expect(await s.findByText('—')).toBeInTheDocument()
    expect(s.queryByText('1,4 A')).toBeNull()
    expect(s.getAllByText(/^Data basi, diamati/).length).toBeGreaterThan(0)
  })
  it('without the monitoring permission it says so and asks nothing', async () => {
    open('', perms('inventory.read'))
    expect((await (await strip()).findAllByText('Tanpa izin pemantauan')).length).toBe(4)
    expect(urls.some(u => u.includes('/monitoring'))).toBe(false)
  })
  it('archive sits in the menu and keeps its typed confirmation', async () => {
    open('', operator)
    await userEvent.click(await screen.findByRole('button', { name: 'Tindakan lain' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Arsipkan perangkat' }))
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Arsipkan perangkat' })).toBeDisabled()
  })
  it('read-only users get no edit, archive or sync', async () => {
    open()
    await (await strip()).findByText('Menyala')
    for (const name of ['Ubah perangkat', 'Tindakan lain', 'Sinkronkan sekarang']) expect(screen.queryByRole('button', { name })).toBeNull()
  })
})

describe('overview and placement', () => {
  it('draws the position in the real rack height', async () => {
    open()
    expect(await screen.findByRole('img', { name: 'U5 sampai U6 dari 42 U di rack A01' })).toBeInTheDocument()
    expect(within(screen.getByLabelText('Data perangkat')).getByText('SYNTH-0001 (terverifikasi)')).toBeInTheDocument()
  })
  it('lists the IPs bound to the device, also without an interface (ADR-0014)', async () => {
    open('', viewer, { '/api/v1/ipam/addresses': page([
      { id: 'x1', vrf_id: 'v1', vrf_name: 'Global', prefix_id: 'p1', prefix: '192.168.30.0/24', address: '192.168.30.15', family: 4, status: 'active', description: 'iDRAC', site_id: 's1', site_code: 'LAB',
        interface_id: null, interface_name: null, device_id: 'd1', device_name: 'srv-01', row_version: 1, created_at: at }]) })
    const table = await screen.findByRole('table', { name: 'Alamat IP perangkat' })
    expect(table).toHaveTextContent('192.168.30.15')
    expect(table).toHaveTextContent('192.168.30.0/24')
    expect(urls.some(u => u.startsWith('GET /api/v1/ipam/addresses?') && u.includes('device_id=d1'))).toBe(true)
  })
  it('location tab keeps move, release and the rack link', async () => {
    open('?tab=location', operator)
    expect(await screen.findByRole('button', { name: 'Pindahkan perangkat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lepaskan dari rack' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Buka rack' })).toHaveAttribute('href', '/infrastructure/racks/r1')
  })
})

describe('health views', () => {
  it('summary names the problem and leads to its component group', async () => {
    const router = open('?tab=health')
    const problems = await screen.findByRole('list', { name: 'Perlu perhatian' })
    expect(within(problems).getByText('DIMM_A1')).toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('list', { name: 'Perangkat keras' })).getByRole('link', { name: /RAM/ }))
    expect(router.state.location.search).toBe('?tab=health&view=components&category=memory')
    const ram = await screen.findByRole('table', { name: 'RAM' })
    expect(within(ram).getByText('DIMM_A2')).toBeInTheDocument()
    expect(within(ram).queryByText('CPU.Socket.1')).toBeNull()
  })
  it('one status request serves the strip and the health tab', async () => {
    open('?tab=health')
    await screen.findByRole('list', { name: 'Status perangkat' })
    expect(urls.filter(u => u === 'GET /api/v1/devices/d1/monitoring')).toHaveLength(1)
  })
  it('components filter by health and open every recorded field', async () => {
    open('?tab=health&view=components&category=memory')
    const ram = await screen.findByRole('table', { name: 'RAM' })
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kesehatan' }), 'critical')
    expect(within(ram).queryByText('DIMM_A2')).toBeNull()
    await userEvent.click(within(ram).getByRole('button', { name: 'Detail DIMM_A1' }))
    const dialog = within(await screen.findByRole('dialog'))
    for (const t of ['PN-77', '32 GiB', '/x/DIMM_A1', 'Enabled']) expect(dialog.getByText(t)).toBeInTheDocument()
  })
  it('a failed component read is not shown as an empty server', async () => {
    open('?tab=health&view=components', viewer, { '/api/v1/devices/d1/components': { observed_at: null, completeness: 'failed', groups: [] } })
    expect(await screen.findByText(/Pembacaan komponen terakhir gagal/)).toBeInTheDocument()
  })
  it('sensors start on measured current and filter by kind', async () => {
    open('?tab=health&view=sensors')
    const table = await screen.findByRole('table', { name: 'Pembacaan sensor' })
    await waitFor(() => expect(screen.getByLabelText('Pembacaan')).toHaveDisplayValue(/Arus input/))
    await userEvent.selectOptions(screen.getByLabelText('Jenis'), 'temperature')
    expect(within(table).getByText('20 °C')).toBeInTheDocument()
    expect(within(table).queryByText('317 W')).toBeNull()
  })
  it('events filter the loaded rows and explain an unsupported log', async () => {
    open('?tab=health&view=events', viewer, { '/api/v1/devices/d1/monitoring': monitoring({ groups: [group('events', { completeness: 'unsupported' })] }) })
    const table = await screen.findByRole('table', { name: 'Log event BMC' })
    expect(screen.getByText(/tidak menyediakan log event/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Tingkat'), 'critical')
    expect(within(table).getByText('Chassis open')).toBeInTheDocument()
    expect(within(table).queryByText('Log cleared')).toBeNull()
    expect(screen.getByText('1 dari 2 event yang dimuat')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Daya host' }))
    expect(await screen.findByText('Belum ada perubahan daya yang teramati.')).toBeInTheDocument()
  })
})
