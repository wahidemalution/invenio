import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'

type Perm = { permission: string; all_sites: boolean; site_ids: string[] }
const perms = (...p: Perm[]) => p
const readOnly = perms({ permission: 'inventory.read', all_sites: true, site_ids: [] })
const writer = perms({ permission: 'inventory.read', all_sites: true, site_ids: [] }, { permission: 'inventory.write', all_sites: true, site_ids: [] })

function mockApi(permissions: Perm[], handlers: Record<string, unknown>) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = input.split('?')[0] as string
    if (path === '/api/v1/auth/me') {
      return new Response(JSON.stringify({
        user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
        session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null },
        csrf_token: 't', permissions
      }), { status: 200 })
    }
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    if (path in handlers) return new Response(JSON.stringify(handlers[path]), { status: 200 })
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
  }))
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}

const site = { id: 's1', code: 'DC1', name: 'Data Center One', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: '2026-12-01T00:00:00Z' }
const rack = {
  id: 'k1', site_id: 's1', room_id: 'r1', room_code: 'R1', room_name: 'Server Room', code: 'A01', name: 'Rack A01', height_u: 42, rated_power_w: null, rated_current_a: null as number | null,
  width_mm: null, depth_mm: null, numbering: 'bottom_up', status: 'active', row_version: 1, used_u: 10, reserved_u: 4, device_count: 3, created_at: '2026-12-01T00:00:00Z'
}

beforeEach(() => { vi.unstubAllGlobals() })

describe('sites page', () => {
  it('hides create and edit controls for a read-only user', async () => {
    mockApi(readOnly, { '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null } })
    renderAt('/infrastructure/sites')
    await userEvent.click(await screen.findByRole('button', { name: 'Rooms at DC1' }))
    expect(screen.queryByRole('button', { name: 'Add site' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Actions for|Add room/ })).not.toBeInTheDocument()
    expect(await screen.findByText('No rooms yet.')).toBeInTheDocument()
  })
  it('offers create, edit and room actions to a writer', async () => {
    mockApi(writer, { '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null } })
    renderAt('/infrastructure/sites')
    expect(await screen.findByRole('button', { name: 'Add site' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Add room to DC1' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Rooms at DC1' }))
    expect(await screen.findByRole('button', { name: 'Rename room DC1 · R1' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Actions for DC1' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit site' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit site DC1' })
    expect(within(dialog).getByLabelText('Allow half-depth devices')).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
  })
  const two = {
    '/api/v1/sites': { items: [site, { ...site, id: 's2', code: 'DC2', name: 'DC2', address: 'Jl. Contoh 2', status: 'planned', allow_half_depth: false }], next_cursor: null },
    '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 1, created_at: '2026-12-01T00:00:00Z' }, { id: 'r2', site_id: 's2', code: 'R1', name: 'Hall', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null }
  }
  it('compares sites in one table and opens the rooms of each on its own', async () => {
    mockApi(readOnly, two)
    renderAt('/infrastructure/sites')
    const first = await screen.findByRole('button', { name: 'Rooms at DC1' })
    const second = screen.getByRole('button', { name: 'Rooms at DC2' })
    const row = first.closest('tr')!
    await waitFor(() => expect(row).toHaveTextContent('1 room'))
    expect(row).toHaveTextContent('Data Center OneDC1Asia/JakartaNot set1 roomAllowedActive')
    expect(second.closest('tr')).toHaveTextContent('DC2Asia/JakartaJl. Contoh 21 roomNot allowedPlanned')
    expect(first).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Server Room')).not.toBeInTheDocument()
    await userEvent.click(first)
    await userEvent.click(second)
    expect(within(screen.getByRole('table', { name: 'Rooms at DC1' })).getByText('Server Room')).toBeInTheDocument()
    await userEvent.click(first)
    expect(screen.queryByText('Server Room')).not.toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: 'Rooms at DC2' })).getByText('Hall')).toBeInTheDocument()
  })
  it('does not claim that nothing matches while the rooms could not be searched', async () => {
    mockApi(readOnly, { '/api/v1/sites': two['/api/v1/sites'] })
    renderAt('/infrastructure/sites')
    await screen.findByRole('button', { name: 'Rooms at DC1' })
    await userEvent.type(screen.getByLabelText('Search sites or rooms'), 'hall')
    expect(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText('No sites match your filters.')).not.toBeInTheDocument()
    expect(screen.queryByText('0 of 2 sites')).not.toBeInTheDocument()
  })
  it('returns the focus to the control that opened a dialog, also from the row menu', async () => {
    mockApi(writer, two)
    renderAt('/infrastructure/sites')
    const add = await screen.findByRole('button', { name: 'Add site' })
    await userEvent.click(add)
    await screen.findByRole('dialog', { name: 'Add site' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(add).toHaveFocus())
    const menu = await screen.findByRole('button', { name: 'Actions for DC1' })
    await userEvent.click(menu)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit site' }))
    await screen.findByRole('dialog', { name: 'Edit site DC1' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).toHaveFocus())
  })
  it('finds a site by its room, filters by status and clears both', async () => {
    mockApi(readOnly, two)
    renderAt('/infrastructure/sites')
    await screen.findByRole('button', { name: 'Rooms at DC1' })
    expect(await screen.findByText('2 sites · 2 rooms')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search sites or rooms'), 'hall')
    expect(screen.queryByRole('button', { name: 'Rooms at DC1' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rooms at DC2' })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'active')
    expect(screen.getByText('No sites match your filters.')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!)
    expect(screen.getAllByRole('button', { name: /^Rooms at/ })).toHaveLength(2)
    expect(screen.getByLabelText('Search sites or rooms')).toHaveFocus()
  })
})

describe('moving between the user page and the sites page', () => {
  const user = { id: 'u2', username: 'budi', display_name: 'Budi', mfa_enabled: false, must_change_password: false, disabled_at: null, last_login_at: null, created_at: '2026-12-01T00:00:00Z', grants: [] }
  it.each([['/settings/users/u2', '/infrastructure/sites'], ['/infrastructure/sites', '/settings/users/u2']])('works from %s to %s without a reload', async (from, to) => {
    mockApi([...writer, { permission: 'users.manage', all_sites: true, site_ids: [] }], {
      '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null },
      '/api/v1/users/u2': user, '/api/v1/roles': { items: [{ key: 'inventory_admin', name: 'Inventory admin' }] }
    })
    const loaded = (path: string) => path === '/infrastructure/sites'
      ? screen.findByRole('button', { name: 'Rooms at DC1' })
      : screen.findByRole('option', { name: 'DC1 · Data Center One' })
    const router = createMemoryRouter(routes, { initialEntries: [from] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    expect(await loaded(from)).toBeInTheDocument()
    await act(() => router.navigate(to))
    expect(await loaded(to)).toBeInTheDocument()
  })
})

describe('racks page', () => {
  it('shows exact utilization numbers and an unentered limit as such, never 0', async () => {
    mockApi(readOnly, {
      '/api/v1/racks': { items: [rack], next_cursor: null }, '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null }
    })
    renderAt('/infrastructure/racks')
    const table = await screen.findByRole('table', { name: 'Racks' })
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('10 U used / 42 U28 U free4 U reserved')
    expect(within(table).getByRole('columnheader', { name: 'Current limit' })).toBeInTheDocument()
    expect(within(table).getByText('No limit set')).toBeInTheDocument()
    expect(within(table).queryByText('0 A')).not.toBeInTheDocument()
    // Rack codes repeat across datacenters, so each row names its site.
    expect(within(table).getByText('DC1 · R1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add rack' })).not.toBeInTheDocument()
  })
  it('lists the measured ampere of each rack against its limit (ADR-0014 amendment)', async () => {
    const group = { id: 'k1', name: 'Rack A01', site_id: 's1', watts: 1500, fresh: 2, monitored: 2, total: 3, amps: 13.2, amps_fresh: 2, open_alerts: 0, rated_current_a: 16 }
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks': { items: [{ ...rack, rated_current_a: 16 }, { ...rack, id: 'k2', code: 'A02', name: 'Rack A02', rated_current_a: 32 }], next_cursor: null },
      '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null },
      '/api/v1/monitoring/power': { total: { ...group, id: null }, sites: [], racks: [group], devices: null }
    })
    renderAt('/infrastructure/racks')
    const table = await screen.findByRole('table', { name: 'Racks' })
    const [first, second] = within(table).getAllByRole('row').slice(1)
    expect(await within(first!).findByText('13.20 A')).toBeInTheDocument()
    expect(within(first!).getByText('83% · Near limit').closest('.status')).toHaveClass('status-warning')
    expect(within(first!).getByText('2 of 3 servers reporting')).toBeInTheDocument()
    expect(first).toHaveTextContent('13.20 A / 16 A')
    expect(within(second!).getByText('No reading')).toBeInTheDocument()
    expect(within(second!).getByText('Limit 32 A')).toBeInTheDocument()
  })
  it('marks a rack over its limit and gives no share where there is no limit', async () => {
    const g = { id: 'k1', name: 'R04', site_id: 's1', watts: 339, fresh: 1, monitored: 1, total: 5, amps: 1.44, amps_fresh: 1, open_alerts: 0, rated_current_a: 1.2 }
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks': { items: [{ ...rack, rated_current_a: 1.2 }, { ...rack, id: 'k2', code: 'R05', rated_current_a: null }], next_cursor: null },
      '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null },
      '/api/v1/monitoring/power': { total: { ...g, id: null }, sites: [], racks: [g, { ...g, id: 'k2', amps: 0.9, rated_current_a: null }], devices: null }
    })
    renderAt('/infrastructure/racks')
    const table = await screen.findByRole('table', { name: 'Racks' })
    const [over, open] = within(table).getAllByRole('row').slice(1)
    expect((await within(over!).findByText('120% · At or over limit')).closest('.status')).toHaveClass('status-critical')
    expect(over).toHaveTextContent('1.44 A / 1.2 A')
    expect(open).toHaveTextContent('0.90 A · No limit set1 of 5 servers reporting')
    expect(open).not.toHaveTextContent('%')
  })
  it('says that readings are unavailable instead of "No reading" when they cannot be loaded', async () => {
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks': { items: [rack], next_cursor: null }, '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null }
    })
    renderAt('/infrastructure/racks')
    expect(await screen.findByText('Readings unavailable')).toBeInTheDocument()
    expect(screen.queryByText('No reading')).not.toBeInTheDocument()
  })
  it('searches every rack, not only the first page, and drops the room when the site changes', async () => {
    mockApi(readOnly, { '/api/v1/sites': { items: [site, { ...site, id: 's2', code: 'DC2' }], next_cursor: null }, '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null } })
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (!url.startsWith('/api/v1/racks')) return base(input, init)
      return new Response(JSON.stringify(url.includes('cursor=c2') ? { items: [{ ...rack, id: 'k2', code: 'Z99', name: 'Last rack' }], next_cursor: null } : { items: [rack], next_cursor: 'c2' }), { status: 200 })
    })
    renderAt('/infrastructure/racks')
    expect(await screen.findByText('2 racks')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search racks'), 'z9')
    expect(screen.getByText('1 of 2 racks')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Z99/ })).toHaveAttribute('href', '/infrastructure/racks/k2')
    expect(screen.queryByRole('link', { name: /A01/ })).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Room'), 'r1')
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's2')
    expect(screen.getByLabelText('Room')).toHaveValue('')
  })
  it('creates a rack with an ampere limit and asks no watts', async () => {
    const created: unknown[] = []
    mockApi(writer, {
      '/api/v1/racks': { items: [], next_cursor: null }, '/api/v1/sites': { items: [site], next_cursor: null },
      '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null }
    })
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === '/api/v1/racks' && init?.method === 'POST') {
        created.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ ...rack, rated_current_a: 16.5 }), { status: 201 })
      }
      return base(input, init)
    })
    renderAt('/infrastructure/racks')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add rack' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add rack' })
    expect(within(dialog).queryByLabelText(/Power rating|Rating/)).not.toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Room'), 'r1')
    await user.type(within(dialog).getByLabelText('Rack code'), 'a09')
    await user.type(within(dialog).getByLabelText('Rack name'), 'Rack A09')
    await user.type(within(dialog).getByLabelText('Current limit (A)'), '16.5')
    await user.click(within(dialog).getByRole('button', { name: 'Create rack' }))
    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({ code: 'A09', rated_current_a: 16.5 })
    expect(created[0]).not.toHaveProperty('rated_power_w')
  })
  it('tells an empty inventory from a filter without results', async () => {
    mockApi(readOnly, { '/api/v1/racks': { items: [], next_cursor: null }, '/api/v1/sites': { items: [], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null } })
    renderAt('/infrastructure/racks')
    expect(await screen.findByText('No racks yet.')).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Show archived racks'))
    expect(await screen.findByText('No racks match your filters.')).toBeInTheDocument()
  })
})

describe('rack detail', () => {
  it('shows no invented telemetry: power is a dash with the manual rating beside it', async () => {
    mockApi(readOnly, {
      '/api/v1/racks/k1/elevation': {
        rack: { ...rack, rated_power_w: 8000, rated_current_a: 16 },
        placements: [{ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Example', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full' }],
        reservations: [], non_rack_devices: [{ device_id: 'd2', device_name: 'pdu-left', lifecycle: 'active', mounting_note: 'Vertical, left side', type_model: 'PDU1', category: 'pdu', manufacturer_name: 'Example' }], free_u: 30
      }
    })
    renderAt('/infrastructure/racks/k1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Rack A01' })).toBeInTheDocument()
    expect(within(screen.getByLabelText('Rack summary')).getByText('Monitored power').nextElementSibling).toHaveTextContent('—')
    expect(screen.getByRole('list', { name: 'Non-rack devices' })).toHaveTextContent('Vertical, left side')
    expect(screen.getByText('1 non-rack device')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /srv-01/ }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Edit rack' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Install device' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Reservations' }))
    expect(screen.getByText('No active reservations.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add reservation' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Power & energy' }))
    expect(screen.getByText('Rating (manual)').nextElementSibling).toHaveTextContent('8000 W')
    // Without a reading the limit is said once, not repeated as a share.
    expect(screen.getByText('Current limit (manual)').nextElementSibling).toHaveTextContent(/^16 A$/)
    expect(within(screen.getByRole('tabpanel', { name: 'Power & energy' })).getByText(/do not have permission to view monitoring/)).toBeInTheDocument()
  })
  it('shows the monitored power of this rack with coverage, its history and its energy record', async () => {
    const group = { id: 'k1', name: 'A01', site_id: 's1', watts: 636, fresh: 2, monitored: 2, total: 3, amps: null, amps_fresh: 0 }
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks/k1/elevation': { rack, free_u: 30, reservations: [], non_rack_devices: [], placements: [] },
      '/api/v1/monitoring/power': { total: { ...group, id: null }, sites: [], racks: [{ ...group, id: 'k2', watts: 99 }, group], devices: [] },
      '/api/v1/monitoring/power/history': { range: '24h', resolution: '5m', bucket_seconds: 300, from: '2026-12-11T03:00:00Z', to: '2026-12-12T03:00:00Z', kwh: null, buckets: [] },
      '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-11-13', to: '2026-12-12', rows: [] }
    })
    renderAt('/infrastructure/racks/k1')
    await screen.findByRole('heading', { level: 1, name: 'Rack A01' })
    const strip = screen.getByLabelText('Rack summary')
    expect(await within(strip).findByText(/2 of 3 servers reporting · 1 not monitored/)).toBeInTheDocument()
    expect(within(strip).getByText('Monitored power').nextElementSibling).toHaveTextContent('636 W')
    expect(within(strip).getByText('No servers report current')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Power & energy' }))
    expect(await screen.findByText('No power readings in this range.')).toBeInTheDocument()
    expect(await screen.findByText(/No energy records/)).toBeInTheDocument()
    const urls = vi.mocked(fetch).mock.calls.map(c => String(c[0]))
    expect(urls.some(u => u.includes('/monitoring/power?') && u.includes('rack_id=k1'))).toBe(true)
    expect(urls.some(u => u.includes('/power/history?') && u.includes('rack_id=k1'))).toBe(true)
    expect(urls.some(u => u.includes('/reports/energy?') && u.includes('rack_id=k1'))).toBe(true)
  })
  const item = (over: object) => ({ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Example', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full', ...over })
  const items = [item({}), item({ placement_id: 'p2', device_id: 'd2', device_name: 'sw-top', category: 'switch', start_u: 42, height_u: 1 }), item({ placement_id: 'p3', device_id: 'd3', device_name: 'srv-rear', lifecycle: 'threshold', start_u: 20, height_u: 1, face: 'rear' })]
  const open = async (permissions = readOnly, extra: Record<string, unknown> = {}) => {
    mockApi(permissions, { '/api/v1/racks/k1/elevation': { rack, free_u: 27, reservations: [], non_rack_devices: [], placements: items }, ...extra })
    renderAt('/infrastructure/racks/k1')
    return screen.findByRole('table', { name: 'Devices in rack' })
  }
  const rowOf = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement

  it('summarises occupancy with the API numbers, not a sum of both faces', async () => {
    await open()
    const strip = screen.getByLabelText('Rack summary')
    expect(within(strip).getByText('23.8%')).toBeInTheDocument()
    expect(strip).toHaveTextContent('10 of 42 U occupied')
    expect(strip).toHaveTextContent('27 U')
    expect(strip).toHaveTextContent('4 U reserved')
    expect(strip).toHaveTextContent('1 threshold · 2 active')
  })
  it('lists devices top to bottom beside the elevation, without a second list', async () => {
    const table = await open()
    expect(within(table).getAllByRole('link').map(l => l.textContent)).toEqual(['sw-top', 'srv-rear', 'srv-01'])
    expect(within(table).getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(screen.queryByRole('list', { name: 'Device placements' })).not.toBeInTheDocument()
  })
  it('selects both ways: block to row, row to block, switching face when needed', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: /^srv-01, Example/ }))
    expect(rowOf('srv-01')).toHaveAttribute('data-selected', 'true')
    const detail = screen.getByRole('region', { name: 'srv-01' })
    expect(within(detail).getByRole('link', { name: 'View device details' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(screen.queryByRole('button', { name: /^srv-rear, Example/ })).not.toBeInTheDocument()
    await userEvent.click(within(rowOf('srv-rear')).getByRole('button', { name: 'Highlight srv-rear in elevation, U20' }))
    expect(screen.getByRole('button', { name: 'Rear' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^srv-rear, Example/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Switched to the rear elevation where srv-rear is installed.')).toBeInTheDocument()
    expect(rowOf('srv-01')).not.toHaveAttribute('data-selected')
    await userEvent.click(screen.getByRole('button', { name: 'Close summary' }))
    expect(screen.queryByRole('region', { name: 'srv-rear' })).not.toBeInTheDocument()
  })
  it('leads with measured ampere, states its coverage and lists each server', async () => {
    const group = { id: 'k1', name: 'A01', site_id: 's1', watts: 525, fresh: 2, monitored: 2, total: 2, amps: 1.2, amps_fresh: 1 }
    await open(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/monitoring/health': { items: [], next_cursor: null },
      '/api/v1/monitoring/power': { total: group, sites: [], racks: [group], devices: [{ device_id: 'd1', watts: 322, amps: 1.2 }, { device_id: 'd3', watts: 203, amps: null }] }
    })
    const strip = screen.getByLabelText('Rack summary')
    await waitFor(() => expect(within(strip).getByText('Monitored current').nextElementSibling).toHaveTextContent('1.2 A'))
    expect(strip).toHaveTextContent('525 W · 2 of 2 servers reporting')
    expect(strip).toHaveTextContent('Current reported by 1 of 2 servers')
    expect(rowOf('srv-01')).toHaveTextContent('1.2 A322 W')
    expect(rowOf('srv-rear')).toHaveTextContent('—203 W')
    expect(rowOf('sw-top')).not.toHaveTextContent('——')
  })
  it('searches and filters, and clears both when a hidden device is picked in the elevation', async () => {
    await open()
    await userEvent.type(screen.getByLabelText('Search devices'), 'sw')
    expect(screen.getByText('1 of 3 devices shown')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^srv-01, Example/ }))
    expect(screen.getByLabelText('Search devices')).toHaveValue('')
    expect(rowOf('srv-01')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByText('Search and filters cleared to show srv-01.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'threshold')
    expect(screen.getByText('1 of 3 devices shown')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search devices'), 'zzz')
    expect(screen.getByText('No devices match your search or filters.')).toBeInTheDocument()
  })
  it('enlarges the same elevation', async () => {
    await open()
    const h = () => Number(screen.getByRole('group', { name: /Rack A01 elevation/ }).getAttribute('viewBox')!.split(' ')[3])
    const compact = h()
    await userEvent.click(screen.getByRole('button', { name: 'Enlarge elevation' }))
    expect(h()).toBeGreaterThan(compact * 1.4)
    expect(screen.getByRole('button', { name: 'Shrink elevation' })).toBeInTheDocument()
  })
  it('places an unplaced device of the site through the existing dialog, with this rack chosen', async () => {
    const device = { id: 'd9', name: 'srv-new', site_id: 's1', category: 'server', manufacturer_name: 'Example', type_model: 'M1', type_height_u: 1, type_depth: 'full', placement: null, mounting_note: null, row_version: 1, lifecycle: 'planned' }
    await open(writer, { '/api/v1/devices': { items: [device], next_cursor: null }, '/api/v1/devices/d9': device, '/api/v1/racks': { items: [rack], next_cursor: null } })
    await userEvent.click(screen.getByRole('button', { name: 'Install device' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install device in rack A01' })
    await within(dialog).findByRole('option', { name: /srv-new/ })
    await userEvent.selectOptions(within(dialog).getByLabelText('Device'), 'd9')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Continue' }))
    const place = await screen.findByRole('dialog', { name: 'Install srv-new in rack' })
    await within(place).findByRole('option', { name: /A01/ })
    expect(within(place).getByLabelText('Destination rack')).toHaveValue('k1')
  })
  it('handles an empty rack', async () => {
    mockApi(readOnly, { '/api/v1/racks/k1/elevation': { rack: { ...rack, used_u: 0, reserved_u: 0, device_count: 0 }, free_u: 42, reservations: [], non_rack_devices: [], placements: [] } })
    renderAt('/infrastructure/racks/k1')
    expect(await screen.findByText('No devices in this rack yet.')).toBeInTheDocument()
    expect(screen.getByLabelText('Rack summary')).toHaveTextContent('0%')
  })
})

describe('device types page', () => {
  it('shows an error state with retry when the API fails', async () => {
    mockApi(readOnly, {})
    renderAt('/infrastructure/device-types')
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
  it('lists counts and offers create only to a global writer', async () => {
    const type = { id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Example', model: 'M1', category: 'server', height_u: 2, depth: 'full', notes: null, row_version: 1, device_count: 3, template_count: 0, interface_templates: [] }
    mockApi(writer, { '/api/v1/device-types': { items: [type], next_cursor: null } })
    renderAt('/infrastructure/device-types')
    const table = await screen.findByRole('table', { name: 'Device types' })
    expect(within(table).getByText('2 U')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add device type' })).toBeInTheDocument()
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Model', 'Manufacturer', 'Category', 'Height', 'Depth', 'Devices', 'Templates', 'Actions'])
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('M1ExampleServer2 UFull30Edit')
  })
  it('searches models and manufacturers and filters by category', async () => {
    const type = { id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', model: 'R640', category: 'server', height_u: 1, depth: 'full', notes: null, row_version: 1, device_count: 3, template_count: 0, interface_templates: [] }
    mockApi(readOnly, { '/api/v1/device-types': { items: [type, { ...type, id: 't2', manufacturer_id: 'm2', manufacturer_name: 'Example', model: '48-port Switch', category: 'switch', depth: 'half' }], next_cursor: null } })
    renderAt('/infrastructure/device-types')
    await screen.findByText('2 device types')
    await userEvent.type(screen.getByLabelText('Search manufacturer or model'), 'dell')
    expect(screen.getByText('1 of 2 device types')).toBeInTheDocument()
    expect(screen.queryByText('48-port Switch')).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'switch')
    expect(screen.getByText('No device types match your filters.')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!)
    await userEvent.selectOptions(screen.getByLabelText('Manufacturer'), 'm2')
    expect(screen.getByText('48-port Switch')).toBeInTheDocument()
    expect(screen.queryByText('R640')).not.toBeInTheDocument()
  })
})
