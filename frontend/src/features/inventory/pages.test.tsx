import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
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
  id: 'k1', site_id: 's1', room_id: 'r1', room_code: 'R1', room_name: 'Ruang Server', code: 'A01', name: 'Rack A01', height_u: 42, rated_power_w: null,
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

describe('racks page', () => {
  it('shows exact utilization numbers and a dash for a missing rating, never 0', async () => {
    mockApi(readOnly, {
      '/api/v1/racks': { items: [rack], next_cursor: null }, '/api/v1/sites': { items: [site], next_cursor: null }, '/api/v1/rooms': { items: [], next_cursor: null }
    })
    renderAt('/infrastructure/racks')
    const table = await screen.findByRole('table', { name: 'Daftar rack' })
    expect(within(table).getByText(/Terpakai 10 U · Dipesan 4 U · Bebas 28 U/)).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Rating (manual)' })).toBeInTheDocument()
    expect(within(table).getAllByRole('cell').some(c => c.textContent === '—')).toBe(true)
    expect(within(table).queryByText('0 W')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah rack' })).not.toBeInTheDocument()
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
        rack: { ...rack, rated_power_w: 8000 },
        placements: [{ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Contoh', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full' }],
        reservations: [], non_rack_devices: [{ device_id: 'd2', device_name: 'pdu-kiri', lifecycle: 'active', mounting_note: 'Vertikal sisi kiri', type_model: 'PDU1', category: 'pdu', manufacturer_name: 'Contoh' }], free_u: 30
      }
    })
    renderAt('/infrastructure/racks/k1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Rack A01' })).toBeInTheDocument()
    const power = screen.getByRole('heading', { level: 2, name: 'Daya' }).closest('.section') as HTMLElement
    expect(within(power).getByText('Daya terpantau').nextElementSibling).toHaveTextContent('—')
    expect(within(power).getByText('Rating (manual)').nextElementSibling).toHaveTextContent('8000 W')
    expect(screen.getByRole('list', { name: 'Perangkat non-rack' })).toHaveTextContent('Vertikal sisi kiri')
    expect(screen.getAllByRole('button', { name: /srv-01/ }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Ubah rack' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah reservasi' })).not.toBeInTheDocument()
  })
  it('shows the monitored power of this rack with coverage, its history and its energy record', async () => {
    const group = { id: 'k1', name: 'A01', site_id: 's1', watts: 636, fresh: 2, monitored: 2, total: 3 }
    mockApi(perms(...readOnly, { permission: 'monitoring.read', all_sites: true, site_ids: [] }), {
      '/api/v1/racks/k1/elevation': { rack, free_u: 30, reservations: [], non_rack_devices: [], placements: [] },
      '/api/v1/monitoring/power': { total: { ...group, id: null }, sites: [], racks: [{ ...group, id: 'k2', watts: 99 }, group] },
      '/api/v1/monitoring/power/history': { range: '24h', resolution: '5m', bucket_seconds: 300, from: '2026-12-11T03:00:00Z', to: '2026-12-12T03:00:00Z', kwh: null, buckets: [] },
      '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-11-13', to: '2026-12-12', rows: [] }
    })
    renderAt('/infrastructure/racks/k1')
    await screen.findByRole('heading', { level: 1, name: 'Rack A01' })
    expect(await screen.findByText(/2 dari 3 server terbaca · 1 tidak dipantau/)).toBeInTheDocument()
    expect(screen.getByText('Daya terpantau').nextElementSibling).toHaveTextContent('636 W')
    await userEvent.click(screen.getByRole('tab', { name: 'Daya & energi' }))
    expect(await screen.findByText('Belum ada pembacaan daya pada rentang ini.')).toBeInTheDocument()
    expect(await screen.findByText(/Belum ada catatan energi/)).toBeInTheDocument()
    const urls = vi.mocked(fetch).mock.calls.map(c => String(c[0]))
    expect(urls.some(u => u.includes('/power/history?') && u.includes('rack_id=k1'))).toBe(true)
    expect(urls.some(u => u.includes('/reports/energy?') && u.includes('rack_id=k1'))).toBe(true)
  })
  it('opens a device summary with a link to its detail page', async () => {
    mockApi(readOnly, {
      '/api/v1/racks/k1/elevation': {
        rack, free_u: 30, reservations: [], non_rack_devices: [],
        placements: [{ placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Contoh', type_model: 'M1', category: 'server', start_u: 10, height_u: 2, face: 'full' }]
      }
    })
    renderAt('/infrastructure/racks/k1')
    await screen.findByRole('heading', { level: 1, name: 'Rack A01' })
    await userEvent.click(screen.getByRole('button', { name: /^Lihat ringkasan srv-01/ }))
    const dialog = await screen.findByRole('dialog', { name: 'srv-01' })
    expect(within(dialog).getByRole('link', { name: 'Buka detail perangkat' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(within(dialog).getByText('Kesehatan').nextElementSibling).toHaveTextContent('—')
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
