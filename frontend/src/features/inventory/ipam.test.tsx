import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { PrefixUtilization } from '@/api/client'
import { AddressUtilization } from './PrefixAddressDetails'

const read = [{ permission: 'inventory.read', all_sites: true, site_ids: [] }]
const write = [...read, { permission: 'inventory.write', all_sites: true, site_ids: [] }]

function mockApi(permissions: typeof read, handlers: Record<string, unknown>) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = input.split('?')[0] as string
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    if (path in handlers) {
      const h = handlers[path]
      return typeof h === 'number' ? new Response(JSON.stringify({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }), { status: h }) : new Response(JSON.stringify(h), { status: 200 })
    }
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
  }))
}
function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals() })

const page = <T,>(items: T[]) => ({ items, next_cursor: null })
const vrfs = page([
  { id: 'v1', name: 'Global', description: null, is_default: true, row_version: 1, prefix_count: 3, created_at: '2026-12-01T00:00:00Z' },
  { id: 'v2', name: 'Manajemen', description: 'OOB', is_default: false, row_version: 1, prefix_count: 0, created_at: '2026-12-01T00:00:00Z' }
])
const pfx = (id: string, network: string, parent: string | null, over = {}) => ({
  id, vrf_id: 'v1', vrf_name: 'Global', network, family: 4, site_id: null, site_code: null, parent_id: parent, status: 'active', role: null, description: null,
  child_count: 0, address_count: 2, row_version: 1, created_at: '2026-12-01T00:00:00Z', ...over
})

describe('AddressUtilization', () => {
  const v4: PrefixUtilization = { prefix_id: 'p', network: '198.51.100.64/26', family: 4, size: '64', excluded: '2', usable: '62', used: '8', reserved: '1', available: '53',
    child_covered: '0', child_count: 0, leaf: true, used_percent: 14.52 }
  const v6: PrefixUtilization = {
    prefix_id: 'p', network: '2001:db8::/32', family: 6, size: '79228162514264337593543950336', excluded: '1', usable: '79228162514264337593543950335',
    used: '3', reserved: '0', available: '79228162514264337593543950332', child_covered: '65536', child_count: 1, leaf: false, used_percent: 0
  }
  const value = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
  const widths = () => [...screen.getByRole('img').children].map(e => parseFloat((e as HTMLElement).style.width))
  it('shows what is occupied of the usable addresses, every count and a bar in proportion', () => {
    render(<AddressUtilization data={v4} />)
    expect(screen.getByRole('heading', { name: 'Address utilization' })).toBeInTheDocument()
    expect(screen.getByText('9 of 62 usable addresses')).toBeInTheDocument()
    expect(screen.getByText('14.52%')).toBeInTheDocument()
    expect(['Used', 'Reserved', 'Available', 'Prefix size', 'Usable', 'Excluded'].map(value)).toEqual(['8', '1', '53', '64', '62', '2'])
    expect(screen.getByRole('img', { name: '8 used, 1 reserved, 53 available of 62 usable addresses' })).toBeInTheDocument()
    expect(widths()[0]).toBeCloseTo(12.9032, 3)
    expect(widths()[1]).toBeCloseTo(1.6129, 3)
  })
  it('keeps every IPv6 digit and explains a parent prefix', () => {
    render(<AddressUtilization data={v6} />)
    expect(value('Prefix size')).toContain('79,228,162,514,264,337,593,543,950,336')
    expect(screen.getAllByText(/× 10\^28/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Parent prefix/)).toBeInTheDocument()
  })
  it('draws no bar and no percentage without usable addresses, and keeps real zeros', () => {
    render(<AddressUtilization data={{ ...v4, usable: '0', used: '0', reserved: '0', available: '0', used_percent: null }} />)
    expect(screen.getByText('No usable addresses')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
    expect(value('Used')).toBe('0')
  })
  it('keeps the reported numbers but draws no bar when they do not add up', () => {
    render(<AddressUtilization data={{ ...v4, used: '80', used_percent: 130.65 }} />)
    expect(screen.getByText('130.65%')).toBeInTheDocument()
    expect(value('Used')).toBe('80')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText(/do not add up/)).toBeInTheDocument()
  })
  it('says unavailable for a missing count instead of zero', () => {
    render(<AddressUtilization data={{ ...v4, usable: undefined as unknown as string, used_percent: null }} />)
    expect(screen.getByText('Utilization unavailable')).toBeInTheDocument()
    expect(value('Usable')).toBe('—')
  })
})

describe('prefixes page', () => {
  const data = { '/api/v1/ipam/vrfs': vrfs, '/api/v1/sites': page([]) }
  it('indents children under their parent and offers allocation only on active leaves', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([
      pfx('a', '10.0.0.0/8', null, { child_count: 1 }), pfx('b', '10.1.0.0/16', 'a'), pfx('c', '10.2.0.0/16', null, { status: 'reserved' })]) })
    renderAt('/ipam/prefixes')
    const table = await screen.findByRole('rowgroup', { name: 'VRF: Global' })
    const depth = (text: string) => within(table).getByText(text).closest('.tree-cell')?.getAttribute('data-depth')
    expect(depth('10.0.0.0/8')).toBe('0')
    expect(depth('10.1.0.0/16')).toBe('1')
    expect(within(table).queryByRole('button', { name: 'Allocate an address from 10.0.0.0/8' })).not.toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'Allocate an address from 10.1.0.0/16' })).toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: 'Allocate an address from 10.2.0.0/16' })).not.toBeInTheDocument()
  })
  it('keeps one header over all VRFs and puts edit and delete in a menu', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '10.0.0.0/24', null, { address_count: 36 }), pfx('b', '10.0.0.0/24', null, { vrf_id: 'v2', vrf_name: 'Lab' })]) })
    renderAt('/ipam/prefixes')
    const global = await screen.findByRole('rowgroup', { name: 'VRF: Global' })
    expect(screen.getByRole('rowgroup', { name: 'VRF: Lab' })).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader', { name: 'Prefix' })).toHaveLength(1)
    expect(screen.queryByRole('columnheader', { name: 'VRF' })).not.toBeInTheDocument()
    expect(within(global).getByText('1 prefix')).toBeInTheDocument()
    expect(within(global).getByText('36')).toBeInTheDocument()
    await userEvent.click(within(global).getByRole('button', { name: 'Actions for 10.0.0.0/24' }))
    expect(screen.getAllByRole('menuitem').map(i => i.textContent)).toEqual(['Edit', 'Delete'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(await screen.findByRole('dialog', { name: /Delete prefix 10\.0\.0\.0\/24/ })).toBeInTheDocument()
  })
  it('loads utilization only for the row the user opens', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '10.0.0.0/24', null)]),
      '/api/v1/ipam/prefixes/a/utilization': { prefix_id: 'a', network: '10.0.0.0/24', family: 4, size: '256', excluded: '2', usable: '254', used: '10', reserved: '4', available: '240', child_covered: '0', child_count: 0, leaf: true, used_percent: 5.51 } })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'View IPs 10.0.0.0/24' }))
    expect(await screen.findByText(/5.51%/)).toBeInTheDocument()
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map(c => c[0])
    expect(calls.filter(c => c?.includes('/utilization'))).toHaveLength(1)
  })
  it('hides every write control for a read-only user', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '10.0.0.0/24', null)]) })
    renderAt('/ipam/prefixes')
    await screen.findByRole('rowgroup', { name: 'VRF: Global' })
    for (const name of [/Add prefix/, /Actions for/, /Allocate/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })
  it('shows empty and error states', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([]) })
    renderAt('/ipam/prefixes')
    expect(await screen.findByText('No prefixes yet.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('IP family'), '6')
    expect(await screen.findByText('No prefixes match your filters.')).toBeInTheDocument()
  })
  it('shows an error with retry', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': 500 })
    renderAt('/ipam/prefixes')
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('vlan and vrf page', () => {
  it('protects the default VRF and shows Global for site-less VLANs', async () => {
    mockApi(write, { '/api/v1/ipam/vrfs': vrfs, '/api/v1/sites': page([]),
      '/api/v1/ipam/vlans': page([{ id: 'l1', site_id: null, site_code: null, vid: 100, name: 'servers', description: null, interface_count: 2, row_version: 1, created_at: '2026-12-01T00:00:00Z' }]) })
    renderAt('/ipam/vlans')
    const vrfTable = await screen.findByRole('table', { name: 'VRF list' })
    expect(within(vrfTable).getByRole('button', { name: 'Delete VRF Global' })).toBeDisabled()
    expect(within(vrfTable).getByRole('button', { name: 'Delete VRF Manajemen' })).toBeEnabled()
    expect(within(vrfTable).getByText('Default')).toBeInTheDocument()
    const vlanTable = await screen.findByRole('table', { name: 'VLAN list' })
    expect(within(vlanTable).getByText('Global')).toBeInTheDocument()
  })
  it('read-only users see no create, edit or delete buttons', async () => {
    mockApi(read, { '/api/v1/ipam/vrfs': vrfs, '/api/v1/ipam/vlans': page([]), '/api/v1/sites': page([]) })
    renderAt('/ipam/vlans')
    await screen.findByRole('table', { name: 'VRF list' })
    expect(await screen.findByText('No VLANs in your scope yet.')).toBeInTheDocument()
    for (const name of [/Add VRF/, /Add VLAN/, /Delete VRF/, /Edit VRF/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  })
})

describe('addresses page', () => {
  it('links the bound interface to its device and shows a dash when unbound', async () => {
    const addr = (id: string, address: string, over = {}) => ({
      id, vrf_id: 'v1', vrf_name: 'Global', prefix_id: 'p', prefix: '192.0.2.0/24', address, family: 4, status: 'active', description: null, site_id: null, site_code: null,
      interface_id: null, interface_name: null, device_id: null, device_name: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', ...over
    })
    mockApi(read, { '/api/v1/ipam/vrfs': vrfs, '/api/v1/sites': page([]), '/api/v1/ipam/prefixes': page([]),
      '/api/v1/ipam/addresses': page([addr('a1', '192.0.2.1', { interface_id: 'i', interface_name: 'idrac', device_id: 'd1', device_name: 'srv-01' }), addr('a2', '192.0.2.2')]) })
    renderAt('/ipam/addresses')
    const table = await screen.findByRole('table', { name: 'IP address list' })
    expect(within(table).getByRole('link', { name: 'srv-01:idrac' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(within(table).getAllByRole('cell').some(c => c.textContent === '—')).toBe(true)
  })
})

describe('interface VLAN editor', () => {
  it('blocks saving two untagged VLANs and shows addresses on the interface row', async () => {
    const { InterfacesTab } = await import('./InterfacesTab')
    const { MemoryRouter } = await import('react-router')
    const iface = { id: 'i1', device_id: 'd1', name: 'eth0', kind: 'rj45', enabled: true, mac_address: null, speed_mbps: null, description: null, row_version: 1, cable: null,
      addresses: [{ id: 'a1', address: '192.0.2.5', prefix: '192.0.2.0/24', status: 'active', vrf_name: 'Global' }], vlans: [] }
    const vlan = (id: string, vid: number) => ({ id, site_id: null, site_code: null, vid, name: `v${vid}`, description: null, interface_count: 0, row_version: 1, created_at: '2026-12-01T00:00:00Z' })
    mockApi(write, { '/api/v1/devices/d1/interfaces': page([iface]), '/api/v1/ipam/vlans': page([vlan('l1', 10), vlan('l2', 20)]) })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter><InterfacesTab device={{ id: 'd1', name: 'srv-01', site_id: 's1' } as never} writable /></MemoryRouter></QueryClientProvider>)
    expect(await screen.findByText('192.0.2.5')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /VLAN.*eth0/ }))
    const dialog = await screen.findByRole('dialog')
    for (const vid of [10, 20]) {
      await userEvent.click(await within(dialog).findByLabelText(new RegExp(`^VLAN ${vid} v${vid} `)))
      await userEvent.selectOptions(within(dialog).getByLabelText(new RegExp(`mode.*VLAN ${vid}$|^VLAN ${vid} mode`, 'i')), 'untagged')
    }
    expect(within(dialog).getByRole('alert')).toHaveTextContent('at most one untagged VLAN')
    expect(within(dialog).getByRole('button', { name: 'Save VLANs' })).toBeDisabled()
  })
})

const addr = (id: string, address: string, over = {}) => ({
  id, vrf_id: 'v1', vrf_name: 'Global', prefix_id: 'a', prefix: '192.0.2.0/24', address, family: 4, status: 'active', description: null, site_id: 's1', site_code: 'TVI',
  interface_id: null, interface_name: null, device_id: null, device_name: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', ...over
})
const sentBodies = (method: string, path: string) => (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls
  .filter(([u, init]) => u.split('?')[0] === path && init?.method === method).map(([, init]) => JSON.parse(String(init?.body)))

describe('IP Networks (ADR-0014)', () => {
  const data = { '/api/v1/ipam/vrfs': vrfs, '/api/v1/sites': page([{ id: 's1', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta' }]) }
  it('shows the network type of each prefix', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.168.30.0/24', null, { role: 'ipmi' })]) })
    renderAt('/ipam/prefixes')
    expect(await screen.findByRole('heading', { level: 1, name: 'IP Networks' })).toBeInTheDocument()
    const table = await screen.findByRole('rowgroup', { name: 'VRF: Global' })
    expect(screen.getByRole('columnheader', { name: 'Type' })).toBeInTheDocument()
    expect(within(table).getByText('IPMI')).toBeInTheDocument()
  })
  it('saves the network type chosen in the form', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([]) })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'Add prefix' }))
    await userEvent.type(screen.getByLabelText('Prefix (CIDR)'), '192.168.30.0/24')
    await userEvent.selectOptions(screen.getByLabelText('Network type'), 'ipmi')
    await userEvent.click(screen.getByRole('button', { name: 'Create prefix' }))
    await vi.waitFor(() => expect(sentBodies('POST', '/api/v1/ipam/prefixes')[0]).toMatchObject({ network: '192.168.30.0/24', role: 'ipmi' }))
  })
  const util = { prefix_id: 'a', network: '192.0.2.0/24', family: 4, size: '256', excluded: '2', usable: '254', used: '2', reserved: '0', available: '252', child_covered: '0', child_count: 0, leaf: true, used_percent: 0.79 }
  it('lists the IP addresses of a network with their device, under the control that opens them', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.0.2.0/24', null, { role: 'ipmi' })]), '/api/v1/ipam/prefixes/a/utilization': util,
      '/api/v1/ipam/addresses': page([addr('x1', '192.0.2.10', { device_id: 'd1', device_name: 'srv-r640' }), addr('x2', '192.0.2.11')]) })
    renderAt('/ipam/prefixes')
    const view = await screen.findByRole('button', { name: 'View IPs 192.0.2.0/24' })
    await userEvent.click(view)
    const table = await screen.findByRole('table', { name: 'IP addresses in 192.0.2.0/24' })
    expect(document.getElementById(view.getAttribute('aria-controls')!)).toContainElement(table)
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['IP address', 'Device', 'Status', 'Description'])
    expect(within(table).getByRole('link', { name: 'srv-r640' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(within(table).getByText('Not assigned to a device')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'IP addresses' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Add IP to/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Load more/ })).not.toBeInTheDocument()
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map(c => c[0])
    expect(calls.some(c => c?.startsWith('/api/v1/ipam/addresses?') && c.includes('prefix_id=a'))).toBe(true)
    await userEvent.click(view)
    expect(table).not.toBeInTheDocument()
    expect(view).not.toHaveAttribute('aria-controls')
  })
  it('says how many of the recorded addresses are shown and loads the rest', async () => {
    mockApi(read, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.0.2.0/24', null, { address_count: 3 })]), '/api/v1/ipam/prefixes/a/utilization': util })
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (!url.startsWith('/api/v1/ipam/addresses')) return base(input, init)
      return new Response(JSON.stringify(url.includes('cursor=c2') ? page([addr('x3', '192.0.2.12')]) : { items: [addr('x1', '192.0.2.10'), addr('x2', '192.0.2.11')], next_cursor: 'c2' }), { status: 200 })
    })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'View IPs 192.0.2.0/24' }))
    expect(await screen.findByText('Showing the first 2 of 3 IP addresses')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Load more IP addresses' }))
    expect(await screen.findByText('192.0.2.12')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load more IP addresses' })).not.toBeInTheDocument()
  })
  it('keeps the list when only the utilization fails, and the other way round', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.0.2.0/24', null)]), '/api/v1/ipam/prefixes/a/utilization': 500, '/api/v1/ipam/addresses': page([]) })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'View IPs 192.0.2.0/24' }))
    expect(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(await screen.findByText('No IP addresses yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add IP to 192.0.2.0/24' })).toBeInTheDocument()
  })
  it('edits an address and returns the focus to its row', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.0.2.0/24', null)]), '/api/v1/ipam/prefixes/a/utilization': util, '/api/v1/ipam/addresses': page([addr('x1', '192.0.2.10')]) })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'View IPs 192.0.2.0/24' }))
    const edit = await screen.findByRole('button', { name: 'Edit 192.0.2.10' })
    await userEvent.click(edit)
    await screen.findByRole('dialog', { name: /192\.0\.2\.10/ })
    await userEvent.keyboard('{Escape}')
    await vi.waitFor(() => expect(edit).toHaveFocus())
    expect(screen.getByRole('table', { name: 'IP addresses in 192.0.2.0/24' })).toBeInTheDocument()
  })
  it('binds a new address to a device, with the interface optional', async () => {
    mockApi(write, { ...data, '/api/v1/ipam/prefixes': page([pfx('a', '192.0.2.0/24', null)]), '/api/v1/ipam/addresses': page([]),
      '/api/v1/ipam/prefixes/a/utilization': { prefix_id: 'a', network: '192.0.2.0/24', family: 4, size: '256', excluded: '2', usable: '254', used: '0', reserved: '0', available: '254', child_covered: '0', child_count: 0, leaf: true, used_percent: 0 },
      '/api/v1/devices': page([{ id: 'd1', name: 'srv-r640', site_code: 'TVI' }]),
      '/api/v1/devices/d1/interfaces': page([{ id: 'i1', name: 'idrac', kind: 'bmc' }]) })
    renderAt('/ipam/prefixes')
    await userEvent.click(await screen.findByRole('button', { name: 'View IPs 192.0.2.0/24' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add IP to 192.0.2.0/24' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add IP address' })
    await userEvent.type(within(dialog).getByLabelText('IP address'), '192.0.2.10')
    expect(within(dialog).getByLabelText('Interface')).toBeDisabled()
    await within(dialog).findByRole('option', { name: 'srv-r640 (TVI)' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Device'), 'd1')
    await within(dialog).findByRole('option', { name: /idrac/ })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create address' }))
    await vi.waitFor(() => expect(sentBodies('POST', '/api/v1/ipam/addresses')[0]).toMatchObject({ address: '192.0.2.10', device_id: 'd1', interface_id: null }))
  })
})
