import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { Part } from '@/api/client'
import { bySlot, describePart, splitSerials } from './parts'

type Handler = unknown
let sent: { method: string; path: string; body: unknown }[] = []
const fail = (status: number, code: string, details?: object) => new Response(JSON.stringify({ error: { code, message: 'x', request_id: 'r', details } }), { status })
function mockApi(permissions: string[], handlers: Record<string, Handler>) {
  sent = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = input.split('?')[0]!
    const method = init?.method ?? 'GET'
    if (method !== 'GET') sent.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
      permissions: permissions.map(permission => ({ permission, all_sites: true, site_ids: [] }))
    }))
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }))
    const raw = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (raw === undefined) return fail(404, 'not_found')
    const h = typeof raw === 'function' ? (raw as (url: string) => unknown)(input) : raw
    return h instanceof Response ? h : new Response(JSON.stringify(h))
  }))
}
function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals() })

const part = (id: string, extra: Partial<Part> = {}): Part => ({
  id, kind: 'disk', serial_number: `SN-${id}`, part_number: null, manufacturer: 'Samsung', model: 'PM883', capacity_gb: 960, media: 'ssd', speed_mts: null, power_w: null,
  vendor: null, purchased_on: null, warranty_until: null, notes: null, status: 'installed', site_id: 's1', site_code: 'TVI', device_id: 'd1', device_name: 'srv-1', slot: 'Bay 0',
  row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra
})
const spare = part('b', { status: 'spare', device_id: null, device_name: null, slot: null })
const device = {
  id: 'd1', name: 'srv-1', hostname: null, asset_tag: null, serial_number: null, serial_verified: false, type_id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', type_model: 'R640',
  category: 'server', type_height_u: 1, type_depth: 'full', site_id: 's1', site_code: 'TVI', lifecycle: 'planned', owner_label: null, mounting_note: null, notes: null, archived_at: null,
  placement: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
}
const common = {
  '/api/v1/sites': { items: [{ id: 's1', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta', status: 'active' }], next_cursor: null },
  '/api/v1/devices': { items: [device], next_cursor: null, total: 1 }, '/api/v1/devices/d1': device,
  '/api/v1/parts': (url: string) => url.includes('status=spare') ? { items: [spare], total: 1 } : url.includes('device_id=') ? { items: [part('a')], total: 1 } : { items: [part('a'), spare], total: 2 }
}
const write = ['inventory.read', 'inventory.write']

describe('part helpers', () => {
  it('describes a part without inventing what is unknown', () => {
    expect(describePart(part('a'))).toBe('Samsung PM883 · 960 GB SSD')
    expect(describePart(part('a', { kind: 'memory', media: null, capacity_gb: 32, speed_mts: 2666, model: null }))).toBe('Samsung · 32 GB 2666 MT/s')
    expect(describePart(part('a', { manufacturer: null, model: null, capacity_gb: null, media: null }))).toBe('No details')
  })
  it('sorts slots as numbers and puts parts without a slot last', () => {
    const slots = ['Bay 10', null, 'Bay 2', 'Bay 1'].map((slot, i) => part(String(i), { slot }))
    expect(slots.sort(bySlot).map(p => p.slot)).toEqual(['Bay 1', 'Bay 2', 'Bay 10', null])
  })
  it('splits pasted serial numbers', () => {
    expect(splitSerials(' A1\r\nB2\n\nC3\t')).toEqual(['A1', 'B2', 'C3'])
  })
})

describe('Parts page', () => {
  it('lists installed and spare parts, and filters on the server', async () => {
    mockApi(write, common)
    renderAt('/infrastructure/parts')
    const table = await screen.findByRole('table', { name: 'Parts' })
    expect(within(table).getByRole('link', { name: 'srv-1' })).toHaveAttribute('href', '/infrastructure/devices/d1?tab=parts')
    expect(within(table).getByRole('button', { name: 'Replace SN-a' })).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'Install SN-b' })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'spare')
    await vi.waitFor(() => expect(within(screen.getByRole('table', { name: 'Parts' })).queryByText('SN-a')).not.toBeInTheDocument())
  })
  it('has no actions for a reader', async () => {
    mockApi(['inventory.read'], common)
    renderAt('/infrastructure/parts')
    await screen.findByRole('table', { name: 'Parts' })
    expect(screen.queryByRole('button', { name: 'Add parts' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Install|^Replace/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Details/ })).toHaveLength(2)
  })
})

describe('Parts of a device', () => {
  const open = async (handlers: Record<string, Handler> = {}) => {
    mockApi(write, { ...common, ...handlers })
    renderAt('/infrastructure/devices/d1?tab=parts')
    return screen.findByRole('table', { name: 'Parts in srv-1' })
  }
  it('records several parts at once from a pasted list', async () => {
    await open({ 'POST /api/v1/parts': { items: [part('x'), part('y')] } })
    await userEvent.click(screen.getByRole('button', { name: 'Add parts' }))
    const form = await screen.findByRole('dialog', { name: 'Add parts to srv-1' })
    await userEvent.selectOptions(within(form).getByLabelText('Kind'), 'memory')
    expect(within(form).queryByLabelText('Disk type')).not.toBeInTheDocument()
    await userEvent.type(within(form).getByLabelText('Capacity (GB)'), '32')
    await userEvent.click(within(form).getByLabelText('Serial number 1'))
    await userEvent.paste('MEM-1\nMEM-2')
    await userEvent.type(within(form).getByLabelText('Slot 2'), 'DIMM_A2')
    await userEvent.click(within(form).getByRole('button', { name: 'Add 2 parts' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toMatchObject({ kind: 'memory', capacity_gb: 32, media: null, status: 'installed', device_id: 'd1',
      items: [{ serial_number: 'MEM-1', slot: null }, { serial_number: 'MEM-2', slot: 'DIMM_A2' }] })
    expect(await screen.findByText('2 parts added.')).toBeInTheDocument()
  })
  it('says where a serial number is already recorded and keeps the form', async () => {
    await open({ 'POST /api/v1/parts': () => fail(409, 'part_serial_taken', { serial_number: 'S1', device_name: 'srv-9', slot: 'Bay 3', status: 'installed', site_code: 'DCI' }) })
    await userEvent.click(screen.getByRole('button', { name: 'Add parts' }))
    const form = await screen.findByRole('dialog', { name: 'Add parts to srv-1' })
    await userEvent.type(within(form).getByLabelText('Serial number 1'), 'S1')
    await userEvent.click(within(form).getByRole('button', { name: 'Add 1 part' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('Serial number S1 is already recorded: installed in srv-9, Bay 3 (DCI).')
    expect(within(form).getByLabelText('Serial number 1')).toHaveValue('S1')
  })
  it('replaces a part with a spare in one step', async () => {
    const table = await open({ 'POST /api/v1/parts/a/replace': { removed: part('a'), installed: spare } })
    await userEvent.click(within(table).getByRole('button', { name: 'Replace SN-a' }))
    const form = await screen.findByRole('dialog', { name: 'Replace SN-a' })
    await userEvent.click(await within(form).findByRole('radio', { name: /SN-b/ }))
    await userEvent.selectOptions(within(form).getByLabelText('Removed part goes to'), 'repair')
    await userEvent.click(within(form).getByRole('button', { name: 'Replace part' }))
    expect(within(form).getByText('Reason is required.')).toBeInTheDocument()
    expect(sent).toHaveLength(0)
    await userEvent.type(within(form).getByLabelText('Reason'), 'Failed')
    await userEvent.click(within(form).getByRole('button', { name: 'Replace part' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toEqual({ row_version: 1, old_status: 'repair', reason: 'Failed', part_id: 'b', part_row_version: 1 })
  })
  it('replaces a part with one that is not recorded yet, starting from the same model', async () => {
    const table = await open({ 'POST /api/v1/parts/a/replace': { removed: part('a'), installed: part('n') } })
    await userEvent.click(within(table).getByRole('button', { name: 'Replace SN-a' }))
    const form = await screen.findByRole('dialog', { name: 'Replace SN-a' })
    await userEvent.click(within(form).getByRole('radio', { name: 'New part' }))
    expect(within(form).getByLabelText('Model')).toHaveValue('PM883')
    await userEvent.type(within(form).getByLabelText('Serial number'), 'NEW-1')
    await userEvent.type(within(form).getByLabelText('Reason'), 'Failed')
    await userEvent.click(within(form).getByRole('button', { name: 'Replace part' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toMatchObject({ old_status: 'spare', new_part: { serial_number: 'NEW-1', model: 'PM883', capacity_gb: 960, media: 'ssd' } })
  })
  it('removes a part to the spares', async () => {
    const table = await open({ 'POST /api/v1/parts/a/move': spare })
    await userEvent.click(within(table).getByRole('button', { name: 'Actions for SN-a' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    const form = await screen.findByRole('dialog', { name: 'Remove SN-a' })
    await userEvent.type(within(form).getByLabelText('Reason'), 'Upgrade')
    await userEvent.click(within(form).getByRole('button', { name: 'Remove part' }))
    await vi.waitFor(() => expect(sent[0]?.body).toEqual({ row_version: 1, status: 'spare', site_id: 's1', reason: 'Upgrade' }))
  })
  it('lists the spares of the same site first', async () => {
    const table = await open({ '/api/v1/parts': (url: string) => url.includes('status=spare')
      ? { items: [part('far', { ...spare, id: 'far', serial_number: 'SN-far', site_id: 's9', site_code: 'AAA' }), spare], total: 2 } : { items: [part('a')], total: 1 } })
    await userEvent.click(within(table).getByRole('button', { name: 'Replace SN-a' }))
    const list = await screen.findByRole('radiogroup', { name: 'Spare parts' })
    await within(list).findByText('SN-b')
    expect(within(list).getAllByText(/^SN-/).map(e => e.textContent)).toEqual(['SN-b', 'SN-far'])
  })
  it('installs a spare from the device', async () => {
    await open({ 'POST /api/v1/parts/b/move': part('b') })
    await userEvent.click(screen.getByRole('button', { name: 'Install spare' }))
    const form = await screen.findByRole('dialog', { name: 'Install a spare in srv-1' })
    await userEvent.click(await within(form).findByRole('radio', { name: /SN-b/ }))
    await userEvent.type(within(form).getByLabelText('Slot (optional)'), 'Bay 4')
    await userEvent.type(within(form).getByLabelText('Reason'), 'Extra disk')
    await userEvent.click(within(form).getByRole('button', { name: 'Install part' }))
    await vi.waitFor(() => expect(sent[0]?.body).toEqual({ row_version: 1, status: 'installed', device_id: 'd1', slot: 'Bay 4', reason: 'Extra disk' }))
  })
  it('shows where a part has been', async () => {
    const table = await open({ '/api/v1/parts/a/history': { items: [
      { id: 2, occurred_at: '2026-12-02T00:00:00Z', from_status: 'spare', from_site_code: 'TVI', from_device_name: null, from_slot: null, to_status: 'installed', to_site_code: 'TVI', to_device_name: 'srv-1', to_slot: 'Bay 0', reason: 'New disk', actor_username: 'admin' },
      { id: 1, occurred_at: '2026-12-01T00:00:00Z', from_status: null, from_site_code: null, from_device_name: null, from_slot: null, to_status: 'spare', to_site_code: null, to_device_name: null, to_slot: null, reason: null, actor_username: null }], next_cursor: null } })
    await userEvent.click(within(table).getByRole('button', { name: 'Details of SN-a' }))
    const dialog = await screen.findByRole('dialog', { name: 'SN-a' })
    const list = await within(dialog).findByRole('list', { name: 'History' })
    expect(within(list).getAllByRole('listitem').map(i => i.querySelector('strong')?.textContent)).toEqual(['Installed in srv-1, Bay 0 (TVI)', 'Recorded as spare'])
    expect(within(list).getByText('New disk')).toBeInTheDocument()
  })
})
