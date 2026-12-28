import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { Cable, IpAddress, Prefix, Vlan, Vrf } from '@/api/client'
import { AllocateDialog, PrefixDialog } from './PrefixesPage'
import { AddressDialog } from './AddressesPage'
import { VlanDialog, VrfDialog } from './VlansPage'
import { CreateCableDialog, EditCableDialog } from './ConnectionsPage'

const page = <T,>(items: T[]) => ({ items, next_cursor: null })
const me = {
  user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
  session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
  permissions: [{ permission: 'inventory.read', all_sites: true, site_ids: [] }, { permission: 'inventory.write', all_sites: true, site_ids: [] }]
}
const site = { id: 's1', code: 'DC1', name: 'Data Center One', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: '2026-12-01T00:00:00Z' }
const vrfs = page([
  { id: 'v1', name: 'Global', description: null, is_default: true, row_version: 1, prefix_count: 3, created_at: '2026-12-01T00:00:00Z' },
  { id: 'v2', name: 'Management', description: null, is_default: false, row_version: 1, prefix_count: 0, created_at: '2026-12-01T00:00:00Z' }
])
const iface = (id: string, name: string) => ({ id, device_id: 'd1', name, kind: 'rj45', enabled: true, mac_address: null, speed_mbps: null, description: null, row_version: 1, cable: null, addresses: [], vlans: [] })
const base: Record<string, unknown> = {
  '/api/v1/auth/me': me,
  '/api/v1/meta': { display_timezone: 'Asia/Jakarta' },
  '/api/v1/sites': page([site]),
  '/api/v1/ipam/vrfs': vrfs,
  '/api/v1/devices': page([{ id: 'd1', name: 'sw-01', site_code: 'DC1' }, { id: 'd2', name: 'sw-02', site_code: 'DC1' }]),
  '/api/v1/devices/d1/interfaces': page([iface('i1', 'eth0')]),
  '/api/v1/devices/d2/interfaces': page([iface('i2', 'eth1')])
}

type Sent = { method: string; path: string; body: unknown }
function stub(sent: Sent[], reply: unknown = { id: 'new' }) {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0] as string
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      sent.push({ method: init.method, path, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify(reply), { status: 200 })
    }
    if (path in base) return new Response(JSON.stringify(base[path]), { status: 200 })
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
  }))
}
function wrap(ui: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}
const preview = () => screen.getByRole('region', { name: 'Preview' })

afterEach(() => vi.unstubAllGlobals())

const prefix: Prefix = {
  id: 'p1', vrf_id: 'v1', vrf_name: 'Global', network: '192.0.2.0/24', family: 4, site_id: null, site_code: null, parent_id: null, status: 'active', role: null, description: null,
  child_count: 0, address_count: 2, row_version: 4, created_at: '2026-12-01T00:00:00Z'
} as Prefix

describe('prefix editor', () => {
  it('previews the draft without guessed counts and sends the same create payload', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<PrefixDialog onClose={() => {}} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('New prefix')
    await user.type(screen.getByLabelText('Prefix (CIDR)'), '198.51.100.0/24')
    await user.selectOptions(screen.getByLabelText('Network type'), 'ipmi')
    expect(preview()).toHaveTextContent('198.51.100.0/24')
    const facts = within(preview()).getByRole('list', { name: 'Prefix preview' })
    expect(facts).toHaveTextContent('IP familyIPv4')
    expect(facts).toHaveTextContent('Network typeIPMI')
    expect(facts).toHaveTextContent('Parent prefixChosen by the server')
    expect(await within(preview()).findByText('VRF Global (default)')).toBeInTheDocument()
    expect(preview()).not.toHaveTextContent(/usable|available|free|occupied/i)
    await user.click(screen.getByRole('button', { name: 'Create prefix' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/v1/ipam/prefixes', body: { vrf_id: null, network: '198.51.100.0/24', site_id: null, status: 'active', role: 'ipmi', description: null } })
  })

  it('on edit shows only utilization the page already loaded, keeps row_version, and asks before discarding', async () => {
    const sent: Sent[] = []
    stub(sent)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['prefix-util', 'p1'], { prefix_id: 'p1', network: '192.0.2.0/24', family: 4, size: '256', excluded: '2', usable: '254', used: '10', reserved: '4', available: '240', child_covered: '0', child_count: 0, leaf: true, used_percent: 5.51 })
    const onClose = vi.fn()
    wrap(<PrefixDialog prefix={prefix} onClose={onClose} />, client)
    const user = userEvent.setup()
    const facts = within(preview()).getByRole('list', { name: 'Prefix preview' })
    expect(facts).toHaveTextContent('Addresses recorded2')
    expect(facts).toHaveTextContent('Occupied5.51% of 254 usable')
    await user.selectOptions(screen.getByLabelText('Status'), 'reserved')
    expect(preview()).toHaveTextContent('Reserved')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Discard your changes?')
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'PATCH', path: '/api/v1/ipam/prefixes/p1', body: { row_version: 4, status: 'reserved', role: null, description: null } })
  })

  it('without loaded utilization, shows no occupancy at all', () => {
    stub([])
    wrap(<PrefixDialog prefix={prefix} onClose={() => {}} />)
    expect(preview()).not.toHaveTextContent(/Occupied|usable/)
  })
})

describe('allocate editor', () => {
  it('previews the target and binding, never a guessed address, then shows the server result', async () => {
    const sent: Sent[] = []
    stub(sent, { id: 'a9', address: '192.0.2.1' })
    const onClose = vi.fn()
    wrap(<AllocateDialog prefix={prefix} onClose={onClose} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('The server picks the lowest free usable address.')
    expect(preview()).toHaveTextContent('AddressAssigned by the server')
    expect(preview().textContent?.match(/\d+\.\d+\.\d+\.\d+/g)).toEqual(['192.0.2.0'])
    await user.selectOptions(await screen.findByLabelText('Device'), await screen.findByRole('option', { name: 'sw-01 (DC1)' }))
    await user.selectOptions(screen.getByLabelText('Interface'), await screen.findByRole('option', { name: 'eth0 (RJ45)' }))
    expect(preview()).toHaveTextContent('Devicesw-01')
    expect(preview()).toHaveTextContent('Interfaceeth0')
    await user.click(screen.getByRole('button', { name: 'Allocate address' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Address allocated: 192.0.2.1')
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/v1/ipam/prefixes/p1/allocate', body: { status: 'active', description: null, interface_id: 'i1' } })
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before dropping a typed description', async () => {
    stub([])
    const onClose = vi.fn()
    wrap(<AllocateDialog prefix={prefix} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Description'), 'idrac')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('alert')).toHaveTextContent('Discard your changes?')
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

const address: IpAddress = {
  id: 'a1', vrf_id: 'v1', vrf_name: 'Global', prefix_id: 'p1', prefix: '192.0.2.0/24', address: '192.0.2.5', family: 4, status: 'active', description: null, site_id: 's1', site_code: 'DC1',
  interface_id: 'i1', interface_name: 'eth0', device_id: 'd1', device_name: 'sw-01', row_version: 7, created_at: '2026-12-01T00:00:00Z'
} as IpAddress

describe('address editor', () => {
  it('previews address, server-found prefix and chosen device, and sends the same create payload', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<AddressDialog onClose={() => {}} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('New IP address')
    await user.type(screen.getByLabelText('IP address'), '192.0.2.10')
    await user.selectOptions(await screen.findByLabelText('Device'), await screen.findByRole('option', { name: 'sw-02 (DC1)' }))
    const facts = within(preview()).getByRole('list', { name: 'Address preview' })
    expect(preview()).toHaveTextContent('192.0.2.10')
    expect(facts).toHaveTextContent('PrefixFound by the server from the VRF')
    expect(facts).toHaveTextContent('sw-02, no interface')
    await user.click(screen.getByRole('button', { name: 'Create address' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/v1/ipam/addresses', body: { vrf_id: null, address: '192.0.2.10', status: 'active', description: null, device_id: 'd2', interface_id: null } })
  })

  it('on edit, shows Address › Prefix › Device / Interface and the release, and keeps row_version', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<AddressDialog address={address} onClose={() => {}} />)
    const user = userEvent.setup()
    const facts = within(preview()).getByRole('list', { name: 'Address preview' })
    expect(facts).toHaveTextContent('Prefix192.0.2.0/24')
    expect(facts).toHaveTextContent('sw-01 : eth0')
    await user.click(screen.getByLabelText('Release from device now'))
    expect(facts).toHaveTextContent('Released from the device when saved')
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'PATCH', path: '/api/v1/ipam/addresses/a1', body: { row_version: 7, status: 'active', description: null, device_id: null } })
  })
})

describe('address editor, release then undo', () => {
  it('unticking the release drops a device picked before it, so nothing hidden is sent', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<AddressDialog address={address} onClose={() => {}} />)
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Device'), await screen.findByRole('option', { name: 'sw-02 (DC1)' }))
    await user.click(screen.getByLabelText('Release from device now'))
    await user.click(screen.getByLabelText('Release from device now'))
    expect(screen.getByLabelText('Device')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).not.toHaveProperty('device_id')
  })
})

describe('VRF and VLAN editors', () => {
  it('VRF: compact identity preview, same payload, dirty close asks', async () => {
    const sent: Sent[] = []
    stub(sent)
    const onClose = vi.fn()
    const vrf = { ...vrfs.items[1]!, prefix_count: 5, row_version: 2 } as Vrf
    wrap(<VrfDialog vrf={vrf} onClose={onClose} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('Management')
    expect(preview()).toHaveTextContent('Prefixes5')
    await user.type(screen.getByLabelText('Description'), 'OOB')
    expect(preview()).toHaveTextContent('DescriptionOOB')
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Discard your changes?')
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'PATCH', path: '/api/v1/ipam/vrfs/v2', body: { row_version: 2, name: 'Management', description: 'OOB' } })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('VLAN: previews VID and scope from the draft and sends the same create payload', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<VlanDialog onClose={() => {}} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('New VLAN')
    await user.type(screen.getByLabelText('VLAN ID'), '100')
    await user.type(screen.getByLabelText('VLAN name'), 'servers')
    expect(preview()).toHaveTextContent('VLAN 100')
    expect(preview()).toHaveTextContent('servers')
    expect(await within(preview()).findByText('Global (all sites)')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Site'), 's1')
    expect(preview()).toHaveTextContent('DC1 · Data Center One')
    await user.click(screen.getByRole('button', { name: 'Create VLAN' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/v1/ipam/vlans', body: { site_id: 's1', vid: 100, name: 'servers', description: null } })
  })

  it('VLAN edit closes at once when nothing changed', async () => {
    stub([])
    const onClose = vi.fn()
    const vlan = { id: 'l1', site_id: null, site_code: null, vid: 20, name: 'mgmt', description: null, interface_count: 3, row_version: 1, created_at: '2026-12-01T00:00:00Z' } as Vlan
    wrap(<VlanDialog vlan={vlan} onClose={onClose} />)
    expect(preview()).toHaveTextContent('VLAN 20')
    expect(preview()).toHaveTextContent('Interfaces3')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('cable editors', () => {
  it('create: previews Device A : interface ↔ Device B : interface and sends the same payload', async () => {
    const sent: Sent[] = []
    stub(sent)
    wrap(<CreateCableDialog onClose={() => {}} />)
    const user = userEvent.setup()
    expect(screen.getByRole('button', { name: 'Connect cable' })).toBeDisabled()
    await user.selectOptions(await screen.findByLabelText('Site'), await screen.findByRole('option', { name: 'DC1 · Data Center One' }))
    await user.selectOptions(screen.getByLabelText('Device A'), await within(screen.getByLabelText('Device A')).findByRole('option', { name: 'sw-01' }))
    await user.selectOptions(screen.getByLabelText('Interface A'), await screen.findByRole('option', { name: 'eth0 (RJ45)' }))
    await user.selectOptions(screen.getByLabelText('Device B'), await within(screen.getByLabelText('Device B')).findByRole('option', { name: 'sw-02' }))
    await user.selectOptions(screen.getByLabelText('Interface B'), await screen.findByRole('option', { name: 'eth1 (RJ45)' }))
    await user.type(screen.getByLabelText('Cable label'), 'C-001')
    expect(within(preview()).getByRole('list', { name: 'Cable preview' })).toHaveTextContent('sw-01 : eth0 ↔ sw-02 : eth1')
    expect(preview()).toHaveTextContent('C-001')
    expect(preview()).toHaveTextContent('not proof of a working link')
    await user.click(screen.getByRole('button', { name: 'Connect cable' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'POST', path: '/api/v1/cables', body: { a_interface_id: 'i1', b_interface_id: 'i2', label: 'C-001', status: 'connected' } })
  })

  it('create: Cancel after choosing a site asks first', async () => {
    stub([])
    const onClose = vi.fn()
    wrap(<CreateCableDialog onClose={onClose} />)
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Site'), await screen.findByRole('option', { name: 'DC1 · Data Center One' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('edit: fixed endpoints in the preview, label and status from the draft, same payload', async () => {
    const sent: Sent[] = []
    stub(sent)
    const cable = {
      id: 'c1', site_id: 's1', label: 'C-001', status: 'connected', row_version: 5, created_at: '2026-12-01T00:00:00Z',
      a: { interface_id: 'i1', interface_name: 'eth0', device_id: 'd1', device_name: 'sw-01' }, b: { interface_id: 'i2', interface_name: 'eth1', device_id: 'd2', device_name: 'sw-02' }
    } as Cable
    wrap(<EditCableDialog cable={cable} onClose={() => {}} />)
    const user = userEvent.setup()
    expect(preview()).toHaveTextContent('sw-01 : eth0 ↔ sw-02 : eth1')
    await user.selectOptions(screen.getByLabelText('Cable status'), 'planned')
    expect(preview()).toHaveTextContent('Planned')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({ method: 'PATCH', path: '/api/v1/cables/c1', body: { row_version: 5, label: 'C-001', status: 'planned' } })
  })
})
