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

const site = { id: 's1', code: 'DC1', name: 'Data Center Satu', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: '2026-12-01T00:00:00Z' }
const rack = {
  id: 'k1', site_id: 's1', room_id: 'r1', room_code: 'R1', room_name: 'Ruang Server', code: 'A01', name: 'Rack A01', height_u: 42, rated_power_w: null, rated_current_a: null as number | null,
  width_mm: null, depth_mm: null, numbering: 'bottom_up', status: 'active', row_version: 1, used_u: 10, reserved_u: 4, device_count: 3, created_at: '2026-12-01T00:00:00Z'
}

beforeEach(() => { vi.unstubAllGlobals() })

describe('sites page', () => {
  it('hides create and edit controls for a read-only user', async () => {
    mockApi(readOnly, { '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null } })
    renderAt('/infrastructure/sites')
    expect(await screen.findByRole('heading', { level: 2, name: 'DC1 · Data Center Satu' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah site' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ubah site/ })).not.toBeInTheDocument()
    expect(await screen.findByText('Belum ada ruangan di site ini.')).toBeInTheDocument()
  })
  it('offers create, edit and room actions to a writer', async () => {
    mockApi(writer, { '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Ruang Server', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null } })
    renderAt('/infrastructure/sites')
    expect(await screen.findByRole('button', { name: 'Tambah site' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Ubah nama ruangan R1' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah site DC1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Ubah site DC1' })
    expect(within(dialog).getByLabelText('Izinkan perangkat setengah kedalaman')).toBeChecked()
    expect(within(dialog).getByRole('button', { name: 'Simpan perubahan' })).toBeInTheDocument()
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
      ? screen.findByRole('heading', { level: 2, name: 'DC1 · Data Center Satu' })
      : screen.findByRole('option', { name: 'DC1 · Data Center Satu' })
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
    const table = await screen.findByRole('table', { name: 'Daftar rack' })
    expect(within(table).getByText(/Terpakai 10 U · Dipesan 4 U · Bebas 28 U/)).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Arus' })).toBeInTheDocument()
    expect(within(table).getByText('Batas belum diisi')).toBeInTheDocument()
    expect(within(table).queryByText('0 A')).not.toBeInTheDocument()
    // Rack codes repeat across datacenters, so each row names its site.
    expect(within(table).getByText('DC1 · R1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah rack' })).not.toBeInTheDocument()
  })
  it('lists the measured ampere of each rack against its limit (ADR-0014 amendment)', async () => {
    const group = { id: 'k1', name: 'Rack A01', site_id: 's1', watts: 1500, fresh: 2, monitored: 2, total: 3, amps: 13.2, amps_fresh: 2, open_alerts: 0, rated_current_a: 16 }
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks': { items: [{ ...rack, rated_current_a: 16 }, { ...rack, id: 'k2', code: 'A02', name: 'Rack A02', rated_current_a: 32 }], next_cursor: null },
      '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null },
      '/api/v1/monitoring/power': { total: { ...group, id: null }, sites: [], racks: [group], devices: null }
    })
    renderAt('/infrastructure/racks')
    const table = await screen.findByRole('table', { name: 'Daftar rack' })
    const [first, second] = within(table).getAllByRole('row').slice(1)
    expect(await within(first!).findByText('13,2 A')).toBeInTheDocument()
    expect(within(first!).getByText('83% dari 16 A').closest('.status')).toHaveClass('status-warning')
    expect(within(first!).getByText('2 dari 3 server terbaca')).toBeInTheDocument()
    expect(within(second!).getByText('—')).toBeInTheDocument()
    expect(within(second!).getByText('Batas 32 A')).toBeInTheDocument()
  })
  it('creates a rack with an ampere limit and asks no watts', async () => {
    const created: unknown[] = []
    mockApi(writer, {
      '/api/v1/racks': { items: [], next_cursor: null }, '/api/v1/sites': { items: [site], next_cursor: null },
      '/api/v1/rooms': { items: [{ id: 'r1', site_id: 's1', code: 'R1', name: 'Ruang Server', row_version: 1, created_at: '2026-12-01T00:00:00Z' }], next_cursor: null }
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
    await user.click(await screen.findByRole('button', { name: 'Tambah rack' }))
    const dialog = await screen.findByRole('dialog', { name: 'Tambah rack' })
    expect(within(dialog).queryByLabelText(/Rating daya/)).not.toBeInTheDocument()
    await user.selectOptions(within(dialog).getByLabelText('Ruangan'), 'r1')
    await user.type(within(dialog).getByLabelText('Kode rack'), 'a09')
    await user.type(within(dialog).getByLabelText('Nama rack'), 'Rack A09')
    await user.type(within(dialog).getByLabelText('Batas arus (A)'), '16,5')
    await user.click(within(dialog).getByRole('button', { name: 'Buat rack' }))
    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({ code: 'A09', rated_current_a: 16.5 })
    expect(created[0]).not.toHaveProperty('rated_power_w')
  })
  it('shows an empty state for a filter with no racks', async () => {
    mockApi(readOnly, { '/api/v1/racks': { items: [], next_cursor: null }, '/api/v1/sites': { items: [], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null } })
    renderAt('/infrastructure/racks')
    expect(await screen.findByText('Tidak ada rack yang cocok dengan filter ini.')).toBeInTheDocument()
  })
})

describe('rack detail', () => {
  it('shows no invented telemetry: power is a dash with the manual rating beside it', async () => {
    mockApi(readOnly, {
      '/api/v1/racks/k1/elevation': {
        rack: { ...rack, rated_power_w: 8000, rated_current_a: 16 },
        placements: [{ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Contoh', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full' }],
        reservations: [], non_rack_devices: [{ device_id: 'd2', device_name: 'pdu-kiri', lifecycle: 'active', mounting_note: 'Vertikal sisi kiri', type_model: 'PDU1', category: 'pdu', manufacturer_name: 'Contoh' }], free_u: 30
      }
    })
    renderAt('/infrastructure/racks/k1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Rack A01' })).toBeInTheDocument()
    expect(within(screen.getByLabelText('Ringkasan rack')).getByText('Daya terpantau').nextElementSibling).toHaveTextContent('—')
    expect(screen.getByRole('list', { name: 'Perangkat non-rack' })).toHaveTextContent('Vertikal sisi kiri')
    expect(screen.getByText('1 perangkat non-rack')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /srv-01/ }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Ubah rack' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pasang perangkat' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Reservasi' }))
    expect(screen.getByText('Tidak ada reservasi aktif.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah reservasi' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Daya & energi' }))
    expect(screen.getByText('Rating (manual)').nextElementSibling).toHaveTextContent('8000 W')
    // Without a reading the limit is said once, not repeated as a share.
    expect(screen.getByText('Batas arus (manual)').nextElementSibling).toHaveTextContent(/^16 A$/)
    expect(within(screen.getByRole('tabpanel', { name: 'Daya & energi' })).getByText(/tidak punya izin melihat pemantauan/)).toBeInTheDocument()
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
    const strip = screen.getByLabelText('Ringkasan rack')
    expect(await within(strip).findByText(/2 dari 3 server terbaca · 1 tidak dipantau/)).toBeInTheDocument()
    expect(within(strip).getByText('Daya terpantau').nextElementSibling).toHaveTextContent('636 W')
    expect(within(strip).getByText('Arus tidak dilaporkan server')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Daya & energi' }))
    expect(await screen.findByText('Belum ada pembacaan daya pada rentang ini.')).toBeInTheDocument()
    expect(await screen.findByText(/Belum ada catatan energi/)).toBeInTheDocument()
    const urls = vi.mocked(fetch).mock.calls.map(c => String(c[0]))
    expect(urls.some(u => u.includes('/monitoring/power?') && u.includes('rack_id=k1'))).toBe(true)
    expect(urls.some(u => u.includes('/power/history?') && u.includes('rack_id=k1'))).toBe(true)
    expect(urls.some(u => u.includes('/reports/energy?') && u.includes('rack_id=k1'))).toBe(true)
  })
  const item = (over: object) => ({ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Contoh', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full', ...over })
  const items = [item({}), item({ placement_id: 'p2', device_id: 'd2', device_name: 'sw-atas', category: 'switch', start_u: 42, height_u: 1 }), item({ placement_id: 'p3', device_id: 'd3', device_name: 'srv-belakang', lifecycle: 'maintenance', start_u: 20, height_u: 1, face: 'rear' })]
  const open = async (permissions = readOnly, extra: Record<string, unknown> = {}) => {
    mockApi(permissions, { '/api/v1/racks/k1/elevation': { rack, free_u: 27, reservations: [], non_rack_devices: [], placements: items }, ...extra })
    renderAt('/infrastructure/racks/k1')
    return screen.findByRole('table', { name: 'Perangkat di rack' })
  }
  const rowOf = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement

  it('summarises occupancy with the API numbers, not a sum of both faces', async () => {
    await open()
    const strip = screen.getByLabelText('Ringkasan rack')
    expect(within(strip).getByText('23,8%')).toBeInTheDocument()
    expect(strip).toHaveTextContent('10 dari 42 U terisi')
    expect(strip).toHaveTextContent('27 U')
    expect(strip).toHaveTextContent('4 U dipesan')
    expect(strip).toHaveTextContent('2 aktif · 1 pemeliharaan')
  })
  it('lists devices top to bottom beside the elevation, without a second list', async () => {
    const table = await open()
    expect(within(table).getAllByRole('link').map(l => l.textContent)).toEqual(['sw-atas', 'srv-belakang', 'srv-01'])
    expect(within(table).getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(screen.queryByRole('list', { name: 'Penempatan perangkat' })).not.toBeInTheDocument()
  })
  it('selects both ways: block to row, row to block, switching face when needed', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: /^srv-01, Contoh/ }))
    expect(rowOf('srv-01')).toHaveAttribute('data-selected', 'true')
    const detail = screen.getByRole('region', { name: 'srv-01' })
    expect(within(detail).getByRole('link', { name: 'Buka detail perangkat' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(screen.queryByRole('button', { name: /^srv-belakang, Contoh/ })).not.toBeInTheDocument()
    await userEvent.click(within(rowOf('srv-belakang')).getByRole('button', { name: 'Sorot srv-belakang di elevasi, U20' }))
    expect(screen.getByRole('button', { name: 'Belakang' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^srv-belakang, Contoh/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Elevasi dialihkan ke sisi belakang, tempat srv-belakang terpasang.')).toBeInTheDocument()
    expect(rowOf('srv-01')).not.toHaveAttribute('data-selected')
    await userEvent.click(screen.getByRole('button', { name: 'Tutup ringkasan' }))
    expect(screen.queryByRole('region', { name: 'srv-belakang' })).not.toBeInTheDocument()
  })
  it('leads with measured ampere, states its coverage and lists each server', async () => {
    const group = { id: 'k1', name: 'A01', site_id: 's1', watts: 525, fresh: 2, monitored: 2, total: 2, amps: 1.2, amps_fresh: 1 }
    await open(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/monitoring/health': { items: [], next_cursor: null },
      '/api/v1/monitoring/power': { total: group, sites: [], racks: [group], devices: [{ device_id: 'd1', watts: 322, amps: 1.2 }, { device_id: 'd3', watts: 203, amps: null }] }
    })
    const strip = screen.getByLabelText('Ringkasan rack')
    await waitFor(() => expect(within(strip).getByText('Arus terpantau').nextElementSibling).toHaveTextContent('1,2 A'))
    expect(strip).toHaveTextContent('525 W · 2 dari 2 server terbaca')
    expect(strip).toHaveTextContent('Arus terbaca di 1 dari 2 server')
    expect(rowOf('srv-01')).toHaveTextContent('1,2 A322 W')
    expect(rowOf('srv-belakang')).toHaveTextContent('—203 W')
    expect(rowOf('sw-atas')).not.toHaveTextContent('——')
  })
  it('searches and filters, and clears both when a hidden device is picked in the elevation', async () => {
    await open()
    await userEvent.type(screen.getByLabelText('Cari perangkat'), 'sw')
    expect(screen.getByText('1 dari 3 perangkat ditampilkan')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^srv-01, Contoh/ }))
    expect(screen.getByLabelText('Cari perangkat')).toHaveValue('')
    expect(rowOf('srv-01')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByText('Pencarian dan filter dihapus supaya srv-01 terlihat.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'maintenance')
    expect(screen.getByText('1 dari 3 perangkat ditampilkan')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Cari perangkat'), 'zzz')
    expect(screen.getByText('Tidak ada perangkat yang cocok dengan pencarian atau filter ini.')).toBeInTheDocument()
  })
  it('enlarges the same elevation', async () => {
    await open()
    const h = () => Number(screen.getByRole('group', { name: /Elevasi rack A01/ }).getAttribute('viewBox')!.split(' ')[3])
    const compact = h()
    await userEvent.click(screen.getByRole('button', { name: 'Perbesar elevasi' }))
    expect(h()).toBeGreaterThan(compact * 1.4)
    expect(screen.getByRole('button', { name: 'Perkecil elevasi' })).toBeInTheDocument()
  })
  it('places an unplaced device of the site through the existing dialog, with this rack chosen', async () => {
    const device = { id: 'd9', name: 'srv-baru', site_id: 's1', category: 'server', manufacturer_name: 'Contoh', type_model: 'M1', type_height_u: 1, type_depth: 'full', placement: null, mounting_note: null, row_version: 1, lifecycle: 'planned' }
    await open(writer, { '/api/v1/devices': { items: [device], next_cursor: null }, '/api/v1/devices/d9': device, '/api/v1/racks': { items: [rack], next_cursor: null } })
    await userEvent.click(screen.getByRole('button', { name: 'Pasang perangkat' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pasang perangkat di rack A01' })
    await within(dialog).findByRole('option', { name: /srv-baru/ })
    await userEvent.selectOptions(within(dialog).getByLabelText('Perangkat'), 'd9')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Lanjutkan' }))
    const place = await screen.findByRole('dialog', { name: 'Pasang srv-baru di rack' })
    await within(place).findByRole('option', { name: /A01/ })
    expect(within(place).getByLabelText('Rack tujuan')).toHaveValue('k1')
  })
  it('handles an empty rack', async () => {
    mockApi(readOnly, { '/api/v1/racks/k1/elevation': { rack: { ...rack, used_u: 0, reserved_u: 0, device_count: 0 }, free_u: 42, reservations: [], non_rack_devices: [], placements: [] } })
    renderAt('/infrastructure/racks/k1')
    expect(await screen.findByText('Belum ada perangkat di rack ini.')).toBeInTheDocument()
    expect(screen.getByLabelText('Ringkasan rack')).toHaveTextContent('0%')
  })
})

describe('device types page', () => {
  it('shows an error state with retry when the API fails', async () => {
    mockApi(readOnly, {})
    renderAt('/infrastructure/device-types')
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
  })
  it('lists counts and offers create only to a global writer', async () => {
    const type = { id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Contoh', model: 'M1', category: 'server', height_u: 2, depth: 'full', notes: null, row_version: 1, device_count: 3, template_count: 0, interface_templates: [] }
    mockApi(writer, { '/api/v1/device-types': { items: [type], next_cursor: null } })
    renderAt('/infrastructure/device-types')
    const table = await screen.findByRole('table', { name: 'Daftar tipe perangkat' })
    expect(within(table).getByText('2 U')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tambah tipe' })).toBeInTheDocument()
  })
})
