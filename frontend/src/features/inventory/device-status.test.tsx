import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import { deviceChangeText } from './DeviceChangeHistory'

// ADR-0017: status follows installation and hostname; offline is manual; site can change before installation.

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const operator = perms('inventory.read', 'inventory.write')

type Reply = { status: number; body: unknown }
type Handler = unknown | ((body: unknown) => Reply)
let posts: { path: string; body: unknown }[] = []

function mockApi(permissions: ReturnType<typeof perms>, handlers: Record<string, Handler>) {
  posts = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = input.split('?')[0] as string
    const method = init.method ?? 'GET'
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined
    if (method !== 'GET') posts.push({ path, body })
    const h = handlers[method === 'GET' ? path : `${method} ${path}`]
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    const r: Reply = typeof h === 'function' ? (h as (b: unknown) => Reply)(body) : { status: 200, body: h }
    return new Response(JSON.stringify(r.body), { status: r.status })
  }))
}

const at = '2026-12-11T03:00:00Z'
const page = (items: unknown[], next_cursor: string | null = null) => ({ items, next_cursor, total: items.length })
const placed = { rack_id: 'r1', rack_code: 'A01', rack_name: 'Row A', room_code: 'R1', start_u: 5, height_u: 2, face: 'full' }
const make = (over: Record<string, unknown> = {}) => ({
  id: 'd1', name: 'srv-01', hostname: null, site_id: 's1', site_code: 'DCI', type_id: 't1', asset_tag: null, serial_number: null, serial_verified: false,
  manufacturer_name: 'Synth', type_model: 'R1', category: 'server', type_height_u: 2, type_depth: 'full', lifecycle: 'threshold', owner_label: null,
  mounting_note: null, notes: null, archived_at: null, row_version: 3, created_at: at, updated_at: at, placement: placed, ...over
})
const sites = page([
  { id: 's1', code: 'DCI', name: 'DC Indonesia', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: at },
  { id: 's2', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: at }
])
const elevation = { rack: { id: 'r1', site_id: 's1', code: 'A01', name: 'Row A', room_code: 'R1', height_u: 42, numbering: 'bottom_up', status: 'active', used_u: 2, reserved_u: 0, rated_power_w: null },
  placements: [], reservations: [], non_rack_devices: [], free_u: 40 }

/** The device as the server holds it; POST handlers replace it. */
let current = make()
function openDevice(path = '', over: Record<string, Handler> = {}) {
  mockApi(operator, {
    '/api/v1/devices/d1': (() => ({ status: 200, body: current })) as Handler,
    '/api/v1/devices/d1/interfaces': page([]), '/api/v1/devices/d1/placement-history': page([]), '/api/v1/devices/d1/history': page([]),
    '/api/v1/ipam/addresses': page([]), '/api/v1/racks/r1/elevation': elevation, '/api/v1/sites': sites, ...over
  })
  const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices/d1' + path] })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
}
const heading = async () => within((await screen.findByRole('heading', { level: 1 })).parentElement!)
beforeEach(() => { vi.unstubAllGlobals(); cleanup(); current = make() })

describe('devices list', () => {
  it('shows a hostname column with the missing-data marker', async () => {
    mockApi(operator, { '/api/v1/devices': page([make({ hostname: 'vm-tvi-01.example.net', lifecycle: 'active' }), make({ id: 'd2', name: 'srv-02' })]), '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    const table = await screen.findByRole('table', { name: 'Devices' })
    const headers = within(table).getAllByRole('columnheader').map(h => h.textContent)
    expect(headers.slice(0, 2)).toEqual(['Device', 'Hostname'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(within(rows[0]!).getAllByRole('cell')[1]).toHaveTextContent('vm-tvi-01.example.net')
    expect(within(rows[0]!).getByText('Active')).toBeInTheDocument()
    expect(within(rows[1]!).getAllByRole('cell')[1]).toHaveTextContent('—No hostname')
    expect(within(rows[1]!).getByText('Threshold')).toBeInTheDocument()
    expect(screen.getByLabelText('Search devices')).toHaveAttribute('placeholder', expect.stringContaining('hostname'))
    const options = [...(screen.getByLabelText('Status') as HTMLSelectElement).options].map(o => o.value)
    expect(options).toEqual(['', 'planned', 'threshold', 'active', 'offline', 'decommissioned'])
    expect(screen.getByText('Showing 1–2 of 2 devices')).toBeInTheDocument()
  })
  it('shows numbered pages of 20 and starts at page 1 again after a filter', async () => {
    mockApi(operator, { '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://x.test')
      if (url.pathname !== '/api/v1/devices') return base(input, init)
      const total = url.searchParams.get('category') ? 21 : 45, size = Number(url.searchParams.get('limit')), n = Number(url.searchParams.get('page'))
      const items = Array.from({ length: total }, (_, i) => make({ id: `d${i + 1}`, name: `srv-${i + 1}` })).slice((n - 1) * size, n * size)
      return new Response(JSON.stringify({ items, next_cursor: null, total }), { status: 200 })
    })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    expect(await screen.findByText('Showing 1–20 of 45 devices')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more devices' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Page 3' }))
    expect(await screen.findByText('Showing 41–45 of 45 devices')).toBeInTheDocument()
    expect(router.state.location.search).toBe('?page=3')
    expect(screen.getByText('srv-41')).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: 'Devices' })).getAllByRole('row')).toHaveLength(6)
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'server')
    expect(await screen.findByText('Showing 1–20 of 21 devices')).toBeInTheDocument()
    expect(router.state.location.search).toBe('?category=server')
  })
  it('goes to the last page when the address names a page that no longer exists', async () => {
    mockApi(operator, { '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://x.test')
      if (url.pathname !== '/api/v1/devices') return base(input, init)
      return new Response(JSON.stringify({ items: url.searchParams.get('page') === '2' ? [make({})] : [], next_cursor: null, total: 21 }), { status: 200 })
    })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices?page=7'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    expect(await screen.findByText('Showing 21–21 of 21 devices')).toBeInTheDocument()
    expect(router.state.location.search).toBe('?page=2')
  })
  it('shows loading, not an earlier empty result, while the next filter is asked', async () => {
    mockApi(operator, { '/api/v1/devices': page([make({})]), '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const base = vi.mocked(fetch).getMockImplementation()!
    let release = () => {}
    let asked = 0
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('/devices?') && url.includes('unplaced=true')) return new Response(JSON.stringify(page([])), { status: 200 })
      if (url.includes('/devices?') && ++asked > 1) await new Promise<void>(r => { release = r })
      return base(input, init)
    })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    await screen.findByText('Showing 1–1 of 1 device')
    await userEvent.click(screen.getByLabelText('Not installed in a rack'))
    await screen.findByText('No devices match your search or filters.')
    expect(screen.getByText('0 devices')).toHaveAttribute('role', 'status')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'server')
    await userEvent.click(screen.getByLabelText('Not installed in a rack'))
    expect(screen.queryByText(/^No devices/)).not.toBeInTheDocument()
    expect(screen.getByText('Loading devices…')).toBeInTheDocument()
    release()
    expect(await screen.findByText('Showing 1–1 of 1 device')).toBeInTheDocument()
  })
  it('moves the focus to the search when the filters are cleared from the empty message', async () => {
    mockApi(operator, { '/api/v1/devices': page([]), '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    await screen.findByText('No devices yet.')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'server')
    await screen.findByText('No devices match your search or filters.')
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[1]!)
    expect(screen.getByLabelText('Search devices')).toHaveFocus()
  })
  it('clears every filter at once', async () => {
    mockApi(operator, { '/api/v1/devices': page([]), '/api/v1/sites': sites, '/api/v1/device-types': page([]) })
    const router = createMemoryRouter(routes, { initialEntries: ['/infrastructure/devices'] })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
    expect(await screen.findByText('No devices yet.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search devices'), 'zzz')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'server')
    await userEvent.click(screen.getByLabelText('Show archived'))
    expect(await screen.findByText('No devices match your search or filters.')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!)
    expect(screen.getByLabelText('Search devices')).toHaveValue('')
    expect(screen.getByLabelText('Category')).toHaveValue('')
    expect(screen.getByLabelText('Show archived')).not.toBeChecked()
    expect(await screen.findByText('No devices yet.')).toBeInTheDocument()
  })
})

describe('hostname', () => {
  it('assigning posts exactly row_version, hostname and reason and shows Active', async () => {
    openDevice('', { 'POST /api/v1/devices/d1/hostname': (b: unknown) => {
      current = make({ hostname: (b as { hostname: string }).hostname, lifecycle: 'active', row_version: 4 })
      return { status: 200, body: current }
    } })
    expect(await (await heading()).findByText('Threshold')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Assign hostname' }))
    const dialog = await screen.findByRole('dialog')
    const preview = within(dialog).getByRole('region', { name: 'Preview' })
    await userEvent.type(within(dialog).getByLabelText('Hostname'), 'VM-TVI-01.example.net')
    expect(within(preview).getByRole('list', { name: 'Hostname preview' })).toHaveTextContent('Resulting statusActive')
    await userEvent.type(within(dialog).getByLabelText('Reason (optional)'), 'Installed by NOC')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign hostname' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ path: '/api/v1/devices/d1/hostname', body: { row_version: 3, hostname: 'vm-tvi-01.example.net', reason: 'Installed by NOC' } })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await (await heading()).findByText('Active')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Status and hostname' })).getByText('vm-tvi-01.example.net')).toBeInTheDocument()
  })

  it('removing sends hostname null without a reason and returns to Threshold', async () => {
    current = make({ hostname: 'vm-tvi-01.example.net', lifecycle: 'active' })
    openDevice('', { 'POST /api/v1/devices/d1/hostname': { ...current, hostname: null, lifecycle: 'threshold' } })
    await userEvent.click(await screen.findByRole('button', { name: 'Change hostname' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByLabelText('Remove the hostname'))
    expect(within(dialog).getByRole('list', { name: 'Hostname preview' })).toHaveTextContent('Resulting statusThreshold')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove hostname' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body).toEqual({ row_version: 3, hostname: null })
  })

  it('refuses a hostname that is not a full name, before asking the server', async () => {
    openDevice()
    await userEvent.click(await screen.findByRole('button', { name: 'Assign hostname' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Hostname'), 'vm-tvi-01')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign hostname' }))
    expect(within(dialog).getByLabelText('Hostname')).toHaveAccessibleDescription(/full hostname/)
    expect(posts).toHaveLength(0)
  })

  it('an offline device stays Offline when it gets a hostname', async () => {
    current = make({ lifecycle: 'offline' })
    openDevice()
    await userEvent.click(await screen.findByRole('button', { name: 'Assign hostname' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Hostname'), 'vm-tvi-01.example.net')
    expect(within(dialog).getByRole('list', { name: 'Hostname preview' })).toHaveTextContent('Resulting statusOffline')
    expect(within(dialog).getByText('The device stays Offline until someone brings it back online.')).toBeInTheDocument()
  })

  it('is disabled with the reason for a 1U device that is not installed', async () => {
    current = make({ type_height_u: 1, placement: null, lifecycle: 'planned' })
    openDevice()
    const button = await screen.findByRole('button', { name: 'Assign hostname' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Install the device in a rack first; the hostname is assigned after installation.')
  })

  it('shows the server message when the hostname is taken', async () => {
    openDevice('', { 'POST /api/v1/devices/d1/hostname': () => ({ status: 409, body: { error: { code: 'hostname_taken', message: 'x', request_id: 'r' } } }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Assign hostname' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Hostname'), 'vm-tvi-01.example.net')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign hostname' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This hostname is already assigned to another device.')
  })
})

describe('offline', () => {
  it('needs a reason and posts row_version, offline and reason', async () => {
    openDevice('', { 'POST /api/v1/devices/d1/status': () => { current = make({ lifecycle: 'offline', row_version: 4 }); return { status: 200, body: current } } })
    await userEvent.click(await screen.findByRole('button', { name: 'Mark offline' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark offline' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reason is required.')
    expect(posts).toHaveLength(0)
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'PSU failed')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark offline' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ path: '/api/v1/devices/d1/status', body: { row_version: 3, offline: true, reason: 'PSU failed' } })
    expect(await screen.findByRole('button', { name: 'Bring back online' })).toBeInTheDocument()
    expect((await heading()).getByText('Offline')).toBeInTheDocument()
  })
})

describe('change site', () => {
  it('is disabled while the device is in a rack', async () => {
    openDevice('?tab=location')
    const button = await screen.findByRole('button', { name: 'Change site' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Release the device from its rack first.')
  })

  it('posts row_version, site_id and reason and names the blockers on 409', async () => {
    current = make({ placement: null, lifecycle: 'planned' })
    openDevice('?tab=location', { 'POST /api/v1/devices/d1/site': () => ({ status: 409, body: { error: {
      code: 'device_site_locked', message: 'x', request_id: 'r', details: { blockers: ['BMC registration', 'IP addresses'] } } } }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Change site' }))
    const dialog = await screen.findByRole('dialog')
    const select = within(dialog).getByLabelText('New site') as HTMLSelectElement
    await waitFor(() => expect([...select.options].map(o => o.value)).toEqual(['', 's2']))
    await userEvent.selectOptions(select, 's2')
    expect(within(dialog).getByRole('list', { name: 'Site change preview' })).toHaveTextContent('ChangeDCI → TVI')
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Plan changed to TVI')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change site' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ path: '/api/v1/devices/d1/site', body: { row_version: 3, site_id: 's2', reason: 'Plan changed to TVI' } })
    expect(await within(dialog).findByText('The device cannot change site yet. Remove these first: BMC registration, IP addresses.')).toBeInTheDocument()
  })
})

describe('device history', () => {
  const entry = (id: number, field: string, from_value: string | null, to_value: string | null, cause: string, reason: string | null = null, actor_name: string | null = 'NOC') =>
    ({ id, occurred_at: at, field, from_value, to_value, cause, reason, actor_name })

  it('renders each change as a sentence with its cause', async () => {
    openDevice('?tab=location', { '/api/v1/devices/d1/history': page([
      entry(6, 'hostname', 'vm-tvi-01.example.net', null, 'release', 'Moved out'),
      entry(5, 'hostname', 'vm-tvi-01.example.net', 'vm-tvi-02.example.net', 'hostname'),
      entry(4, 'hostname', null, 'vm-tvi-01.example.net', 'hostname', 'Installed'),
      entry(3, 'status', 'threshold', 'active', 'hostname'),
      entry(2, 'status', 'planned', 'threshold', 'install'),
      entry(1, 'site', 'DCI', 'TVI', 'site', 'Plan changed'),
      entry(0, 'status', 'maintenance', 'offline', 'migration', null, null)
    ]) })
    const table = await screen.findByRole('table', { name: 'Device history' })
    const changes = within(table).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[1]!.textContent)
    expect(changes).toEqual([
      'Hostname vm-tvi-01.example.net removed (released from rack)',
      'Hostname changed from vm-tvi-01.example.net to vm-tvi-02.example.net',
      'Hostname set to vm-tvi-01.example.net',
      'Status changed from Threshold to Active',
      'Status changed from Planned to Threshold (installed in a rack)',
      'Site changed from DCI to TVI',
      'Status changed from Maintenance to Offline (status rules updated)'
    ])
    const last = within(table).getAllByRole('row').at(-1)!
    expect(within(last).getAllByRole('cell')[2]).toHaveTextContent(/^—$/)
    expect(within(last).getAllByRole('cell')[3]).toHaveTextContent(/^—$/)
  })

  it('says so when nothing is recorded', async () => {
    openDevice('?tab=location')
    expect(await screen.findByText('No changes recorded yet.')).toBeInTheDocument()
  })

  it('formats a site change without a cause note', () => {
    expect(deviceChangeText({ field: 'site', from_value: 'DCI', to_value: 'TVI', cause: 'site' })).toBe('Site changed from DCI to TVI')
  })
})
