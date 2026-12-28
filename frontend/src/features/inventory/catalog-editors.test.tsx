import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import type { ReactNode } from 'react'
import { routes } from '@/app/router'
import type { Device, Interface } from '@/api/client'
import { InterfacesTab } from './InterfacesTab'

type Write = { method: string; path: string; body: unknown }
const writer = [{ permission: 'inventory.read', all_sites: true, site_ids: [] }, { permission: 'inventory.write', all_sites: true, site_ids: [] }]
const page = <T,>(items: T[]) => ({ items, next_cursor: null })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Answers GETs from `routes`, records every write and answers it with an empty object. */
function mockApi(routes: Record<string, unknown>, writes: Write[] = []) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0] as string
    const method = init.method ?? 'GET'
    if (method !== 'GET') {
      writes.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null })
      return json({})
    }
    if (path === '/api/v1/auth/me') return json({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null },
      csrf_token: 't', permissions: writer
    })
    if (path === '/api/v1/meta') return json({ display_timezone: 'Asia/Jakarta' })
    if (path in routes) return json(routes[path])
    return json({ error: { code: 'not_found', message: 'x', request_id: 'r' } }, 404)
  }))
  return writes
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const renderAt = (path: string) => render(<QueryClientProvider client={client()}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={client()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
const previewOf = (dialog: HTMLElement) => within(dialog).getByRole('region', { name: 'Preview' })

afterEach(() => vi.unstubAllGlobals())

const site = { id: 's1', code: 'DC1', name: 'Data Center One', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 4, created_at: '2026-12-01T00:00:00Z' }
const room = { id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 2, created_at: '2026-12-01T00:00:00Z' }

describe('site editor', () => {
  it('previews the draft and sends the same create payload', async () => {
    const writes = mockApi({ '/api/v1/sites': page([]), '/api/v1/rooms': page([]) })
    renderAt('/infrastructure/sites')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add site' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add site' })
    const preview = previewOf(dialog)
    expect(preview).toHaveTextContent('Unnamed site')
    expect(preview).toHaveTextContent('Asia/Jakarta')
    await user.type(within(dialog).getByLabelText('Site code'), 'dc-jkt1')
    await user.type(within(dialog).getByLabelText('Site name'), 'Jakarta One')
    await user.type(within(dialog).getByLabelText('Address'), 'Jl. Contoh 1')
    expect(preview).toHaveTextContent('Jakarta One')
    expect(preview).toHaveTextContent('DC-JKT1')
    expect(preview).toHaveTextContent('Jl. Contoh 1')
    expect(preview).toHaveTextContent('Added after the site is created')
    await user.click(within(dialog).getByRole('button', { name: 'Create site' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'POST', path: '/api/v1/sites', body: { code: 'DC-JKT1', name: 'Jakarta One', timezone: 'Asia/Jakarta', address: 'Jl. Contoh 1', status: 'active' } })
  })

  it('on edit, shows the real room count, warns about the half-depth policy, asks before discarding and keeps row_version', async () => {
    const writes = mockApi({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([room]) })
    renderAt('/infrastructure/sites')
    const user = userEvent.setup()
    await screen.findByText('1 room')
    await user.click(screen.getByRole('button', { name: 'Actions for DC1' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit site' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit site DC1' })
    const preview = previewOf(dialog)
    expect(within(preview).getByRole('list', { name: 'Site preview' })).toHaveTextContent('Rooms1')
    expect(preview).toHaveTextContent('Allowed')
    await user.click(within(dialog).getByLabelText('Allow half-depth devices'))
    expect(preview).toHaveTextContent('Not allowed')
    expect(within(preview).getByRole('status')).toHaveTextContent('every device occupies both the front and rear faces')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Discard your changes?')
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'PATCH', path: '/api/v1/sites/s1', body: { row_version: 4, name: 'Data Center One', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: false } })
  })

  it('closes at once when nothing changed', async () => {
    mockApi({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([]) })
    renderAt('/infrastructure/sites')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Actions for DC1' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit site' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit site DC1' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('room editor', () => {
  it('previews Site › Room and sends the same create payload', async () => {
    const writes = mockApi({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([]) })
    renderAt('/infrastructure/sites')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add room to DC1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add room to DC1' })
    const preview = previewOf(dialog)
    expect(preview).toHaveTextContent('DC1 · Data Center One')
    await user.type(within(dialog).getByLabelText('Room code'), 'r2')
    await user.type(within(dialog).getByLabelText('Room name'), 'Second hall')
    expect(preview).toHaveTextContent('DC1 › R2')
    expect(preview).toHaveTextContent('Second hall')
    await user.click(within(dialog).getByRole('button', { name: 'Create room' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'POST', path: '/api/v1/rooms', body: { site_id: 's1', code: 'R2', name: 'Second hall' } })
  })

  it('asks before discarding a typed name', async () => {
    const writes = mockApi({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([room]) })
    renderAt('/infrastructure/sites')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Rooms at DC1' }))
    await user.click(await screen.findByRole('button', { name: 'Rename room DC1 · R1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename room R1' })
    await user.type(within(dialog).getByLabelText('Room name'), ' B')
    await user.keyboard('{Escape}')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Discard your changes?')
    await user.click(within(dialog).getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(writes).toHaveLength(0)
  })
})

const deviceType = {
  id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', model: 'PowerEdge R640', category: 'server', height_u: 1, depth: 'full', notes: null, row_version: 5,
  device_count: 3, template_count: 1, interface_templates: [{ name: 'idrac', kind: 'bmc', speed_mbps: 1000 }]
}

describe('device type editor', () => {
  it('draws the draft height and category, lists templates as entered, and sends the same create payload', async () => {
    const writes = mockApi({ '/api/v1/device-types': page([]) })
    renderAt('/infrastructure/device-types')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add device type' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add device type' })
    const preview = previewOf(dialog)
    expect(preview).toHaveTextContent('1 U. Schematic, not a photo.')
    expect(preview).toHaveTextContent('None. New devices of this type start without interfaces.')
    await user.type(within(dialog).getByLabelText('Manufacturer'), 'Example')
    await user.type(within(dialog).getByLabelText('Model'), 'SW-48')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'switch')
    await user.clear(within(dialog).getByLabelText('Height (U)'))
    await user.type(within(dialog).getByLabelText('Height (U)'), 'x')
    expect(preview).toHaveTextContent('Enter a height from 0 to 100 U to draw the device.')
    await user.clear(within(dialog).getByLabelText('Height (U)'))
    await user.type(within(dialog).getByLabelText('Height (U)'), '2')
    expect(preview).toHaveTextContent('2 U. Schematic, not a photo.')
    expect(preview).toHaveTextContent('SW-48')
    expect(preview).toHaveTextContent('Example')
    await user.click(within(dialog).getByRole('button', { name: 'Add template' }))
    const row = within(dialog).getByRole('group', { name: 'Interface template 1' })
    await user.type(within(row).getByLabelText('Interface name'), 'xe0')
    await user.selectOptions(within(row).getByLabelText('Type'), 'sfp_plus')
    await user.type(within(row).getByLabelText('Speed (Mbps)'), '10000')
    expect(within(preview).getByRole('list', { name: 'Interface templates as entered' })).toHaveTextContent('xe0 · SFP+ · 10 Gbps')
    expect(preview).toHaveTextContent('1 template')
    await user.click(within(dialog).getByRole('button', { name: 'Create device type' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'POST', path: '/api/v1/device-types', body: {
      manufacturer: 'Example', model: 'SW-48', category: 'switch', height_u: 2, depth: 'full', notes: null, interface_templates: [{ name: 'xe0', kind: 'sfp_plus', speed_mbps: 10000 }]
    } })
  })

  it('on edit, says height and depth are locked, and leaves unchanged locked fields out', async () => {
    const writes = mockApi({ '/api/v1/device-types': page([deviceType]), '/api/v1/device-types/t1': deviceType })
    renderAt('/infrastructure/device-types')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit type Dell PowerEdge R640' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit type PowerEdge R640' })
    const preview = previewOf(dialog)
    expect(preview).toHaveTextContent('Used by 3 active devices, so height and depth are locked.')
    expect(preview).toHaveTextContent('idrac · BMC · 1 Gbps')
    await user.type(within(dialog).getByLabelText('Model'), ' v2')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'PATCH', path: '/api/v1/device-types/t1', body: {
      row_version: 5, model: 'PowerEdge R640 v2', category: 'server', notes: null, interface_templates: [{ name: 'idrac', kind: 'bmc', speed_mbps: 1000 }]
    } })
  })

  it('asks before discarding an added template', async () => {
    mockApi({ '/api/v1/device-types': page([]) })
    renderAt('/infrastructure/device-types')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add device type' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add device type' })
    await user.click(within(dialog).getByRole('button', { name: 'Add template' }))
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(within(dialog).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
  })
})

const iface = (over: Partial<Interface> = {}): Interface => ({
  id: 'i1', device_id: 'd1', name: 'eth0', kind: 'rj45', enabled: true, mac_address: null, speed_mbps: 1000, description: null, row_version: 6, cable: null, addresses: [], vlans: [], ...over
})
const device = { id: 'd1', name: 'srv-01', site_id: 's1' } as Device
const vlan = (id: string, vid: number, site_id: string | null = null) => ({
  id, site_id, site_code: site_id ? 'DC1' : null, vid, name: `v${vid}`, description: null, interface_count: 0, row_version: 1, created_at: '2026-12-01T00:00:00Z'
})

describe('interface editor', () => {
  it('previews Device › Interface with admin state only, and sends the same create payload', async () => {
    const writes = mockApi({ '/api/v1/devices/d1/interfaces': page([iface()]) })
    wrap(<InterfacesTab device={device} writable />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add interface' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add interface to srv-01' })
    const preview = previewOf(dialog)
    const facts = within(preview).getByRole('list', { name: 'Interface preview' })
    expect(facts).toHaveTextContent('Admin stateEnabled')
    expect(facts).toHaveTextContent('Link stateNot recorded')
    expect(facts).toHaveTextContent('Speed—')
    expect(within(dialog).getByLabelText('MAC address')).not.toBeVisible()
    await user.type(within(dialog).getByLabelText('Interface name'), 'eth1')
    await user.selectOptions(within(dialog).getByLabelText('Type'), 'sfp28')
    await user.type(within(dialog).getByLabelText('Speed (Mbps)'), '25000')
    await user.click(within(dialog).getByLabelText('Enabled'))
    expect(preview).toHaveTextContent('srv-01 › eth1')
    expect(facts).toHaveTextContent('SFP28')
    expect(facts).toHaveTextContent('25 Gbps')
    expect(facts).toHaveTextContent('Admin stateDisabled')
    expect(facts).toHaveTextContent('Link stateNot recorded')
    await user.click(within(dialog).getByRole('button', { name: 'Add interface' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'POST', path: '/api/v1/devices/d1/interfaces', body: {
      name: 'eth1', kind: 'sfp28', enabled: false, mac_address: null, speed_mbps: 25000, description: null
    } })
  })

  it('opens the folded section that holds a saved MAC, keeps row_version, and asks before discarding', async () => {
    const writes = mockApi({ '/api/v1/devices/d1/interfaces': page([iface({ mac_address: 'aa:bb:cc:dd:ee:ff' })]) })
    wrap(<InterfacesTab device={device} writable />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit interface eth0' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit interface eth0' })
    expect(within(dialog).getByLabelText('MAC address')).toBeVisible()
    await user.type(within(dialog).getByLabelText('Description'), 'Uplink')
    expect(previewOf(dialog)).toHaveTextContent('Uplink')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(within(dialog).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/interfaces/i1', body: { row_version: 6, description: 'Uplink', mac_address: 'aa:bb:cc:dd:ee:ff' } })
  })
})

describe('interface VLAN membership editor', () => {
  it('previews the selected VLANs with their modes and replaces the membership with the same payload', async () => {
    const writes = mockApi({
      '/api/v1/devices/d1/interfaces': page([iface({ vlans: [{ vlan_id: 'l1', vid: 10, name: 'v10', mode: 'untagged' }] })]),
      '/api/v1/ipam/vlans': page([vlan('l1', 10), vlan('l2', 20, 's1'), vlan('l3', 30, 's9')])
    })
    wrap(<InterfacesTab device={device} writable />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit VLANs for interface eth0' }))
    const dialog = await screen.findByRole('dialog', { name: 'VLANs for interface eth0' })
    const preview = previewOf(dialog)
    expect(within(preview).getByRole('list', { name: 'Selected VLANs' })).toHaveTextContent('VLAN 10 v10 · Untagged')
    await user.click(await within(dialog).findByLabelText(/^VLAN 20 v20 /))
    expect(within(dialog).queryByLabelText(/^VLAN 30 /)).not.toBeInTheDocument()
    const selected = within(preview).getByRole('list', { name: 'Selected VLANs' })
    expect(within(selected).getAllByRole('listitem').map(li => li.textContent)).toEqual(['VLAN 10 v10 · Untagged', 'VLAN 20 v20 · Tagged'])
    expect(within(preview).getByRole('list', { name: 'VLAN membership preview' })).toHaveTextContent('UntaggedVLAN 10 v10')
    await user.click(within(dialog).getByRole('button', { name: 'Save VLANs' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0]).toEqual({ method: 'PUT', path: '/api/v1/interfaces/i1/vlans', body: { vlans: [{ vlan_id: 'l1', mode: 'untagged' }, { vlan_id: 'l2', mode: 'tagged' }] } })
  })

  it('says that saving an empty list removes every VLAN, and asks before discarding', async () => {
    mockApi({
      '/api/v1/devices/d1/interfaces': page([iface({ vlans: [{ vlan_id: 'l1', vid: 10, name: 'v10', mode: 'tagged' }] })]),
      '/api/v1/ipam/vlans': page([vlan('l1', 10)])
    })
    wrap(<InterfacesTab device={device} writable />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit VLANs for interface eth0' }))
    const dialog = await screen.findByRole('dialog', { name: 'VLANs for interface eth0' })
    await user.click(await within(dialog).findByLabelText(/^VLAN 10 v10 /))
    expect(previewOf(dialog)).toHaveTextContent('No VLANs. Saving removes every VLAN from this interface.')
    await user.keyboard('{Escape}')
    expect(within(dialog).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
  })
})
