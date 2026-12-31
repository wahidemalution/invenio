import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { Part, PartType, Vendor } from '@/api/client'
import { pastedCells, repeatedSerial } from '@/components/form/rows'
import { nameSeries } from '@/features/inventory/forms'
import { bySlot, describePart } from './parts'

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
  id, kind: 'disk', type_id: 'pt1', vendor_id: null, serial_number: `SN-${id}`, part_number: null, manufacturer: 'Samsung', model: 'PM883', capacity_gb: 960, media: 'ssd', speed_mts: null, power_w: null,
  vendor: null, purchased_on: null, warranty_until: null, notes: null, status: 'installed', site_id: 's1', site_code: 'TVI', device_id: 'd1', device_name: 'srv-1', slot: 'Bay 0',
  row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra
})
const partType = (id: string, extra: Partial<PartType> = {}): PartType => ({
  id, kind: 'disk', manufacturer_id: 'm1', manufacturer: 'Samsung', model: 'PM883', part_number: 'MZ7', capacity_gb: 960, media: 'ssd', speed_mts: null, power_w: null, notes: null,
  row_version: 1, part_count: 0, ...extra
})
const memoryType = partType('pt2', { kind: 'memory', model: 'M393', part_number: null, capacity_gb: 32, media: null, speed_mts: 2666, part_count: 4 })
const vendor = (id: string, extra: Partial<Vendor> = {}): Vendor => ({ id, name: 'Example Supplier', contact_name: null, phone: null, email: null, notes: null, row_version: 1, part_count: 0, ...extra })
const spare = part('b', { status: 'spare', device_id: null, device_name: null, slot: null })
const device = {
  id: 'd1', name: 'srv-1', hostname: null, asset_tag: null, serial_number: null, serial_verified: false, type_id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', type_model: 'R640',
  category: 'server', type_height_u: 1, type_depth: 'full', site_id: 's1', site_code: 'TVI', lifecycle: 'planned', owner_label: null, mounting_note: null, notes: null, archived_at: null,
  placement: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
}
const common = {
  '/api/v1/part-types': { items: [partType('pt1'), memoryType], next_cursor: null }, '/api/v1/vendors': { items: [vendor('v1')], next_cursor: null },
  '/api/v1/manufacturers': { items: [{ id: 'm1', name: 'Samsung' }] },
  '/api/v1/sites': { items: [{ id: 's1', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta', status: 'active' }], next_cursor: null },
  '/api/v1/devices': { items: [device], next_cursor: null, total: 1 }, '/api/v1/devices/d1': device,
  '/api/v1/parts': (url: string) => url.includes('status=spare') ? { items: [spare], total: 1 } : url.includes('device_id=') ? { items: [part('a')], total: 1 } : { items: [part('a'), spare], total: 2 }
}
const write = ['inventory.read', 'inventory.write']

describe('part helpers', () => {
  it('describes a part without inventing what is unknown', () => {
    expect(describePart(part('a'))).toBe('Samsung PM883 · 960 GB SSD')
    expect(describePart(part('a', { kind: 'memory', media: null, capacity_gb: 32, speed_mts: 2666 }))).toBe('Samsung PM883 · 32 GB 2666 MT/s')
    expect(describePart(part('a', { capacity_gb: null, media: null }))).toBe('Samsung PM883')
  })
  it('sorts slots as numbers and puts parts without a slot last', () => {
    const slots = ['Bay 10', null, 'Bay 2', 'Bay 1'].map((slot, i) => part(String(i), { slot }))
    expect(slots.sort(bySlot).map(p => p.slot)).toEqual(['Bay 1', 'Bay 2', 'Bay 10', null])
  })
})

describe('row helpers', () => {
  it('reads a pasted column or table, and leaves a single value to the input', () => {
    expect(pastedCells(' A1\r\nB2\n\nC3\t', 1)).toEqual([['A1'], ['B2'], ['C3']])
    expect(pastedCells('A1\tBay 0\nB2\tBay 1\textra', 2)).toEqual([['A1', 'Bay 0'], ['B2', 'Bay 1']])
    expect(pastedCells('A1', 2)).toBeNull()
  })
  it('counts names on from the first and keeps the width', () => {
    expect(nameSeries('srv-09', 3)).toEqual(['srv-09', 'srv-10', 'srv-11'])
    expect(nameSeries('dc1-web', 2)).toEqual(['dc1-web', 'dc2-web'])
    expect(nameSeries('storage', 2)).toEqual(['storage', 'storage-2'])
    expect(nameSeries('', 2)).toEqual(['', ''])
  })
  it('finds a serial number that is entered twice', () => {
    expect(repeatedSerial(['A', '', '', ' a '])).toBe('Serial number a is entered twice, in rows 1 and 4.')
    expect(repeatedSerial(['A', '', ''])).toBeNull()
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
    expect(within(form).queryByRole('option', { name: /PM883/ })).not.toBeInTheDocument()
    await userEvent.selectOptions(await within(form).findByLabelText('Part type'), 'Samsung M393 · 32 GB 2666 MT/s')
    await userEvent.click(within(form).getByLabelText('Serial number 1'))
    await userEvent.paste('MEM-1\nMEM-2')
    await userEvent.type(within(form).getByLabelText('Slot 2'), 'DIMM_A2')
    await userEvent.click(within(form).getByRole('button', { name: 'Add 2 parts' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toMatchObject({ type_id: 'pt2', vendor_id: null, status: 'installed', device_id: 'd1',
      items: [{ serial_number: 'MEM-1', slot: null }, { serial_number: 'MEM-2', slot: 'DIMM_A2' }] })
    expect(await screen.findByText('2 parts added.')).toBeInTheDocument()
  })
  it('says where a serial number is already recorded and keeps the form', async () => {
    await open({ 'POST /api/v1/parts': () => fail(409, 'part_serial_taken', { serial_number: 'S1', device_name: 'srv-9', slot: 'Bay 3', status: 'installed', site_code: 'DCI' }) })
    await userEvent.click(screen.getByRole('button', { name: 'Add parts' }))
    const form = await screen.findByRole('dialog', { name: 'Add parts to srv-1' })
    await userEvent.selectOptions(within(form).getByLabelText('Part type'), await within(form).findByRole('option', { name: /PM883/ }))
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
  it('replaces a part with one that is not recorded yet, starting from the same type', async () => {
    const table = await open({ 'POST /api/v1/parts/a/replace': { removed: part('a'), installed: part('n') } })
    await userEvent.click(within(table).getByRole('button', { name: 'Replace SN-a' }))
    const form = await screen.findByRole('dialog', { name: 'Replace SN-a' })
    await userEvent.click(within(form).getByRole('radio', { name: 'New part' }))
    expect(await within(form).findByRole('option', { name: /PM883/ })).toBeInTheDocument()
    expect(within(form).getByLabelText('Part type')).toHaveValue('pt1')
    await userEvent.type(within(form).getByLabelText('Serial number'), 'NEW-1')
    await userEvent.type(within(form).getByLabelText('Reason'), 'Failed')
    await userEvent.click(within(form).getByRole('button', { name: 'Replace part' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toMatchObject({ old_status: 'spare', new_part: { serial_number: 'NEW-1', type_id: 'pt1' } })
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

describe('Adding many parts of one type', () => {
  const open = async (handlers: Record<string, Handler> = {}, permissions = write) => {
    mockApi(permissions, { ...common, ...handlers })
    renderAt('/infrastructure/parts')
    await userEvent.click(await screen.findByRole('button', { name: 'Add parts' }))
    return screen.findByRole('dialog', { name: 'Add parts' })
  }
  const serials = (form: HTMLElement) => within(form).getAllByLabelText(/^Serial number \d/).map(i => (i as HTMLInputElement).value)
  it('makes as many rows as the quantity, and never drops a filled row', async () => {
    const form = await open()
    const quantity = within(form).getByLabelText('Quantity')
    await userEvent.clear(quantity)
    await userEvent.type(quantity, '12')
    expect(serials(form)).toHaveLength(12)
    await userEvent.type(within(form).getByLabelText('Serial number 3'), 'S3')
    await userEvent.clear(quantity)
    await userEvent.type(quantity, '2')
    await userEvent.tab()
    expect(serials(form)).toEqual(['', '', 'S3'])
    expect(quantity).toHaveValue('3')
  })
  it('goes to the next row on Enter, as a barcode scanner sends it, without saving', async () => {
    const form = await open()
    const quantity = within(form).getByLabelText('Quantity')
    await userEvent.clear(quantity)
    await userEvent.type(quantity, '2')
    await userEvent.type(within(form).getByLabelText('Serial number 1'), 'S1{Enter}')
    expect(within(form).getByLabelText('Serial number 2')).toHaveFocus()
    await userEvent.keyboard('S2{Enter}')
    expect(serials(form)).toEqual(['S1', 'S2'])
    expect(sent).toHaveLength(0)
    expect(within(form).queryByText('Select a part type.')).not.toBeInTheDocument()
  })
  it('creates a missing type and vendor without leaving the form', async () => {
    const added = partType('pt9', { model: 'PM893', capacity_gb: 1920 })
    let types = [partType('pt1')]
    let vendors = [vendor('v1')]
    const form = await open({
      '/api/v1/part-types': () => ({ items: types, next_cursor: null }), 'POST /api/v1/part-types': () => { types = [...types, added]; return added },
      '/api/v1/vendors': () => ({ items: vendors, next_cursor: null }), 'POST /api/v1/vendors': () => { const v = vendor('v9', { name: 'New Trading' }); vendors = [...vendors, v]; return v },
      'POST /api/v1/parts': { items: [part('x')] }
    })
    await userEvent.type(within(form).getByLabelText('Serial number 1'), 'KEEP')
    await userEvent.click(within(form).getByRole('button', { name: 'New part type' }))
    const typeForm = await screen.findByRole('dialog', { name: 'Add part type' })
    await userEvent.type(within(typeForm).getByLabelText('Manufacturer'), 'Samsung')
    await userEvent.type(within(typeForm).getByLabelText('Model'), 'PM893')
    await userEvent.type(within(typeForm).getByLabelText('Capacity (GB)'), '1920')
    await userEvent.click(within(typeForm).getByRole('button', { name: 'Add part type' }))
    await vi.waitFor(() => expect(within(form).getByLabelText('Part type')).toHaveValue('pt9'))
    await userEvent.click(within(form).getByText('Purchase and notes'))
    await userEvent.click(within(form).getByRole('button', { name: 'New vendor' }))
    const vendorForm = await screen.findByRole('dialog', { name: 'Add vendor' })
    await userEvent.type(within(vendorForm).getByLabelText('Name'), 'New Trading')
    await userEvent.click(within(vendorForm).getByRole('button', { name: 'Add vendor' }))
    await vi.waitFor(() => expect(within(form).getByLabelText('Vendor')).toHaveValue('v9'))
    await userEvent.selectOptions(within(form).getByLabelText('Site'), 's1')
    await userEvent.click(within(form).getByRole('button', { name: 'Add 1 part' }))
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[0]!.body).toMatchObject({ kind: 'disk', manufacturer: 'Samsung', model: 'PM893', capacity_gb: 1920, media: null })
    expect(sent[2]!.body).toMatchObject({ type_id: 'pt9', vendor_id: 'v9', items: [{ serial_number: 'KEEP', slot: null }] })
  })
  it('returns to the button when the type dialog is closed', async () => {
    const form = await open()
    const button = within(form).getByRole('button', { name: 'New part type' })
    await userEvent.click(button)
    await screen.findByRole('dialog', { name: 'Add part type' })
    await userEvent.keyboard('{Escape}')
    await vi.waitFor(() => expect(button).toHaveFocus())
    expect(form).toBeInTheDocument()
  })
  it('asks for a type before saving', async () => {
    const form = await open()
    await userEvent.click(within(form).getByRole('button', { name: 'Add 1 part' }))
    expect(within(form).getByText('Select a part type.')).toBeInTheDocument()
    expect(sent).toHaveLength(0)
  })
})

describe('Part types and vendors', () => {
  it('lists types with the number of parts, edits one and deletes an unused one', async () => {
    mockApi(write, { ...common, 'PATCH /api/v1/part-types/pt1': partType('pt1'), 'DELETE /api/v1/part-types/pt1': () => new Response(null, { status: 204 }) })
    renderAt('/infrastructure/part-types')
    const table = await screen.findByRole('table', { name: 'Part types' })
    expect(within(table).getByRole('link', { name: '4 parts of Samsung M393' })).toHaveAttribute('href', '/infrastructure/parts?type=pt2')
    await userEvent.click(within(table).getByRole('button', { name: 'Actions for Samsung PM883' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
    let form = await screen.findByRole('dialog', { name: 'Edit Samsung PM883' })
    expect(within(form).queryByLabelText('Manufacturer')).not.toBeInTheDocument()
    await userEvent.clear(within(form).getByLabelText('Model'))
    await userEvent.type(within(form).getByLabelText('Model'), 'PM883a')
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }))
    await vi.waitFor(() => expect(sent[0]?.body).toMatchObject({ row_version: 1, model: 'PM883a', capacity_gb: 960, media: 'ssd' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await userEvent.click(within(table).getByRole('button', { name: 'Actions for Samsung PM883' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    form = await screen.findByRole('dialog', { name: 'Delete Samsung PM883?' })
    await userEvent.click(within(form).getByRole('button', { name: 'Delete part type' }))
    await vi.waitFor(() => expect(sent[1]).toMatchObject({ method: 'DELETE', path: '/api/v1/part-types/pt1' }))
  })
  it('does not offer to delete a type that parts use', async () => {
    mockApi(write, common)
    renderAt('/infrastructure/part-types')
    await userEvent.click(within(await screen.findByRole('table', { name: 'Part types' })).getByRole('button', { name: 'Actions for Samsung M393' }))
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
  })
  it('adds a vendor', async () => {
    mockApi(write, { ...common, 'POST /api/v1/vendors': vendor('v2') })
    renderAt('/infrastructure/vendors')
    await screen.findByRole('table', { name: 'Vendors' })
    await userEvent.click(screen.getByRole('button', { name: 'Add vendor' }))
    const form = await screen.findByRole('dialog', { name: 'Add vendor' })
    await userEvent.click(within(form).getByRole('button', { name: 'Add vendor' }))
    expect(within(form).getByText('Name is required.')).toBeInTheDocument()
    await userEvent.type(within(form).getByLabelText('Name'), 'Second Supplier')
    await userEvent.type(within(form).getByLabelText('Email'), 'sales@example.net')
    await userEvent.click(within(form).getByRole('button', { name: 'Add vendor' }))
    await vi.waitFor(() => expect(sent[0]?.body).toEqual({ name: 'Second Supplier', contact_name: null, phone: null, email: 'sales@example.net', notes: null }))
  })
  it('has no actions for a reader', async () => {
    mockApi(['inventory.read'], common)
    renderAt('/infrastructure/vendors')
    await screen.findByRole('table', { name: 'Vendors' })
    expect(screen.queryByRole('button', { name: 'Add vendor' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Actions/ })).not.toBeInTheDocument()
  })
})

describe('Adding several devices', () => {
  const type = { id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', model: 'R640', category: 'server', height_u: 1, depth: 'full', notes: null, row_version: 1, device_count: 0, template_count: 0, interface_templates: [] }
  const open = async (handlers: Record<string, Handler> = {}) => {
    mockApi(write, { ...common, '/api/v1/device-types': { items: [type], next_cursor: null }, ...handlers })
    renderAt('/infrastructure/devices')
    await userEvent.click(await screen.findByRole('button', { name: 'Add several' }))
    const form = await screen.findByRole('dialog', { name: 'Add several devices' })
    await userEvent.selectOptions(within(form).getByLabelText('Site'), await within(form).findByRole('option', { name: /TVI/ }))
    await userEvent.selectOptions(within(form).getByLabelText('Device type'), await within(form).findByRole('option', { name: /R640/ }))
    return form
  }
  it('numbers the names on from the first and takes a list copied from a spreadsheet', async () => {
    const form = await open({ 'POST /api/v1/devices/bulk': { items: [device, device, device] } })
    const quantity = within(form).getByLabelText('Quantity')
    await userEvent.clear(quantity)
    await userEvent.type(quantity, '2')
    await userEvent.type(within(form).getByLabelText('First device name'), 'srv-tvi-09')
    expect(within(form).getByLabelText('Device name 2')).toHaveValue('srv-tvi-10')
    await userEvent.click(within(form).getByLabelText('Serial number 1'))
    await userEvent.paste('SN1\tTAG1\r\nSN2\tTAG2\r\nSN3\tTAG3\r\n')
    expect(within(form).getByLabelText('Device name 3')).toHaveValue('srv-tvi-11')
    await userEvent.clear(within(form).getByLabelText('Device name 3'))
    await userEvent.type(within(form).getByLabelText('Device name 3'), 'spare-server')
    await userEvent.click(within(form).getByRole('button', { name: 'Create 3 devices' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.body).toEqual({ site_id: 's1', type_id: 't1', owner_label: null, notes: null, serial_verified: false, items: [
      { name: 'srv-tvi-09', serial_number: 'SN1', asset_tag: 'TAG1' }, { name: 'srv-tvi-10', serial_number: 'SN2', asset_tag: 'TAG2' }, { name: 'spare-server', serial_number: 'SN3', asset_tag: 'TAG3' }] })
    expect(await screen.findByText('3 devices created.')).toBeInTheDocument()
  })
  it('says which row is refused and keeps the form', async () => {
    const form = await open({ 'POST /api/v1/devices/bulk': () => fail(409, 'device_name_taken', { row: 2 }) })
    await userEvent.type(within(form).getByLabelText('First device name'), 'srv-1')
    await userEvent.click(within(form).getByRole('button', { name: 'Add row' }))
    await userEvent.click(within(form).getByRole('button', { name: 'Create 2 devices' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(/^Row 2: /)
    expect(within(form).getByLabelText('Device name 2')).toHaveValue('srv-2')
  })
})
