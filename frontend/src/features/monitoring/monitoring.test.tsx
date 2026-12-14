import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { DeviceMonitoring } from '@/api/client'
import { formatReading, freshnessView, healthView, powerView } from './monitoring'

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const viewer = perms('inventory.read', 'monitoring.read')
const noc = perms('inventory.read', 'monitoring.read', 'monitoring.sync')

type Handler = unknown | ((url: string, init: RequestInit) => unknown)
let urls: string[] = []

function mockApi(permissions: ReturnType<typeof perms>, handlers: Record<string, Handler>) {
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
    const h = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    const v = typeof h === 'function' ? await (h as (u: string, i: RequestInit) => unknown)(input, init) : h
    if (v instanceof Response) return v
    if (typeof v === 'number') return new Response(JSON.stringify({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }), { status: v })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 202 : 200 })
  }))
}
const errorResponse = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: 'x', request_id: 'r' } }), { status })

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals(); cleanup() })

const device = {
  id: 'd1', name: 'srv-01', site_id: 's1', site_code: 'LAB', asset_tag: 'ASSET-001', serial_number: 'SYNTH-0001', serial_verified: false,
  manufacturer_name: 'Synth', type_model: 'R1', category: 'server', type_height_u: 1, type_depth: 'full', lifecycle: 'active', owner_label: null,
  mounting_note: null, notes: null, placement: null, archived_at: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
}
const old = '2026-12-11T03:00:00Z'
const group = (g: string, over = {}) => ({ group: g, freshness: 'fresh', completeness: 'complete', observed_at: old, last_attempt_at: old, last_success_at: old, error_code: null, ...over })
const monitoring = (over: Partial<DeviceMonitoring> = {}): DeviceMonitoring => ({
  device_id: 'd1', endpoint_id: 'e1', monitoring_enabled: true, connectivity: 'reachable', paused_until: null,
  host: { power: 'on', power_raw: 'On', health: 'ok', health_raw: 'OK', observed_at: old, freshness: 'fresh' },
  groups: ['state', 'telemetry', 'components', 'events'].map(g => group(g)),
  readings: [], ...over
} as DeviceMonitoring)
const components = { observed_at: old, completeness: 'complete', groups: [
  { category: 'memory', worst_health: 'critical', items: [
    { id: 'c1', category: 'memory', slot_key: 'DIMM_A1', resource_uri: '/m/1', serial: 'SYNTH-DIMM-1', part_number: null, model: null, capacity_mib: 32768, health: 'critical', state_raw: 'Enabled', presence: 'present', suspected_missing: false, missing_count: 0, first_seen_at: old, last_seen_at: old },
    { id: 'c2', category: 'memory', slot_key: 'DIMM_A2', resource_uri: '/m/2', serial: null, part_number: null, model: null, capacity_mib: null, health: 'ok', state_raw: null, presence: 'not_observed', suspected_missing: true, missing_count: 2, first_seen_at: old, last_seen_at: old }
  ] }
] }
const empty = { items: [], next_cursor: null }

async function openHealthTab(permissions = viewer, over: Record<string, Handler> = {}, view?: string) {
  mockApi(permissions, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/monitoring': monitoring(), '/api/v1/devices/d1/components': components,
    '/api/v1/devices/d1/events': empty, '/api/v1/devices/d1/power-transitions': empty, '/api/v1/devices/d1/component-changes': empty, ...over })
  renderAt('/infrastructure/devices/d1')
  await userEvent.click(await screen.findByRole('tab', { name: 'Kesehatan' }))
  if (view) await userEvent.click(await screen.findByRole('button', { name: view }))
}

describe('pure monitoring presentation', () => {
  it('labels every axis in Indonesian with a tone', () => {
    expect(healthView('critical')).toEqual({ tone: 'critical', label: 'Kritis' })
    expect(healthView(null).label).toBe('—')
    expect(powerView('powering_on').label).toBe('Sedang menyala')
    expect(freshnessView('stale')).toEqual({ tone: 'warning', label: 'Basi' })
    expect(freshnessView('never_observed').label).toBe('Belum pernah terbaca')
  })
  it('missing reading is a dash, explicit 0 W is 0 W', () => {
    expect(formatReading(null, 'W')).toBe('—')
    expect(formatReading(0, 'W')).toBe('0 W')
    expect(formatReading(23.5, 'Cel')).toBe('23,5 °C')
    expect(formatReading(4200, 'RPM')).toBe('4.200 RPM')
  })
})

describe('Kesehatan tab', () => {
  it('axes render independently: host on, BMC unreachable, data stale with its time', async () => {
    await openHealthTab(viewer, { '/api/v1/devices/d1/monitoring': monitoring({
      connectivity: 'unreachable',
      host: { power: 'on', power_raw: 'On', health: 'ok', health_raw: 'OK', observed_at: old, freshness: 'stale' }
    }) })
    const facts = await screen.findByRole('list', { name: 'Status perangkat' })
    expect(within(facts).getByText('Menyala')).toBeInTheDocument()
    expect(within(facts).getByText('Tidak terjangkau').closest('.status')).toHaveClass('status-critical')
    expect(within(facts).getByText('Basi')).toBeInTheDocument()
    expect(screen.getByText(/Data basi\. Nilai di bawah berasal dari pembacaan terakhir pada 11 Des 2026/)).toBeInTheDocument()
  })
  it('missing reading shows a dash, explicit 0 W shows 0 W', async () => {
    await openHealthTab(viewer, { '/api/v1/devices/d1/monitoring': monitoring({ readings: [
      { key: 'power_consumed_w', scope: '', role: null, value: 0, unit: 'W', quality: 'ok', sample_at: old, freshness: 'fresh' },
      { key: 'temperature_c', scope: 'Inlet', role: 'inlet', value: null, unit: 'Cel', quality: 'invalid', sample_at: old, freshness: 'fresh' }
    ] }) }, 'Sensor & tren')
    const table = await screen.findByRole('table', { name: 'Pembacaan sensor' })
    expect(within(table).getByText('0 W')).toBeInTheDocument()
    const inlet = within(table).getAllByText('Inlet')[0]!.closest('tr')!
    expect(within(inlet).getByText('—')).toBeInTheDocument()
    expect(within(inlet).getByText('Tidak valid')).toBeInTheDocument()
  })
  it('components grouped by category with the suspected missing label', async () => {
    await openHealthTab(viewer, {}, 'Komponen')
    const mem = await screen.findByRole('table', { name: 'RAM' })
    expect(within(mem).getByText('DIMM_A1').closest('tr')!).toHaveTextContent('Kritis')
    expect(within(mem).getByText('DIMM_A2').closest('tr')!).toHaveTextContent('Diduga hilang')
    expect(within(mem).getByText('DIMM_A1').closest('tr')!).toHaveTextContent('32 GiBSYNTH-DIMM-1')
  })
  it('sync button hidden without permission; shows the rate limit message', async () => {
    await openHealthTab(viewer)
    await screen.findByRole('list', { name: 'Status perangkat' })
    expect(screen.queryByRole('button', { name: 'Sinkronkan sekarang' })).toBeNull()
    cleanup(); vi.unstubAllGlobals()
    await openHealthTab(noc, { 'POST /api/v1/devices/d1/monitoring/sync': () => errorResponse(429, 'sync_rate_limited') })
    await userEvent.click(await screen.findByRole('button', { name: 'Sinkronkan sekarang' }))
    expect(await screen.findByText(/kurang dari 60 detik/)).toBeInTheDocument()
  })
  it('device without a BMC says so; loading error offers a retry', async () => {
    await openHealthTab(viewer, { '/api/v1/devices/d1/monitoring': monitoring({ endpoint_id: null, monitoring_enabled: false, connectivity: null,
      host: { power: null, power_raw: null, health: null, health_raw: null, observed_at: null, freshness: 'never_observed' }, groups: [] }) })
    expect(await screen.findByText(/belum dipantau/)).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    await openHealthTab(viewer, { '/api/v1/devices/d1/monitoring': 500 })
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
  })
})

describe('monitoring pages', () => {
  const row = { device_id: 'd1', device_name: 'srv-01', site_id: 's1', site_code: 'LAB', endpoint_id: 'e1', connectivity: 'reachable',
    power: 'off', health: 'warning', worst_component_health: 'critical', freshness: 'stale', observed_at: old, last_success_at: old }
  it('health page lists devices with freshness, power and health', async () => {
    mockApi(viewer, { '/api/v1/monitoring/health': { items: [row], next_cursor: null }, '/api/v1/sites': { items: [], next_cursor: null } })
    renderAt('/monitoring/health')
    const table = await screen.findByRole('table', { name: 'Kesehatan perangkat' })
    const tr = within(table).getByText('srv-01').closest('tr')!
    expect(tr).toHaveTextContent('Mati')
    expect(tr).toHaveTextContent('Basi')
    expect(tr).toHaveTextContent('Kritis')
    expect(within(tr).getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
  })
  it('health page empty and error states', async () => {
    mockApi(viewer, { '/api/v1/monitoring/health': empty, '/api/v1/sites': empty })
    renderAt('/monitoring/health')
    expect(await screen.findByText(/Belum ada perangkat yang dipantau/)).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    mockApi(viewer, { '/api/v1/monitoring/health': 500, '/api/v1/sites': empty })
    renderAt('/monitoring/health')
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
  })
  it('events page filters by severity', async () => {
    const ev = { id: 'v1', device_id: 'd1', device_name: 'srv-01', site_id: 's1', entry_id: '3', severity: 'critical', severity_raw: 'Critical',
      message_id: 'MEM0001', message: 'Multi-bit memory errors detected', occurred_at: old, received_at: old }
    mockApi(viewer, { '/api/v1/monitoring/events': { items: [ev], next_cursor: null }, '/api/v1/sites': empty })
    renderAt('/monitoring/events')
    const table = await screen.findByRole('table', { name: 'Event perangkat keras' })
    expect(within(table).getByText('Multi-bit memory errors detected').closest('tr')!).toHaveTextContent('Kritis')
    await userEvent.selectOptions(screen.getByLabelText('Tingkat'), 'critical')
    await vi.waitFor(() => expect(urls.some(u => u.startsWith('GET /api/v1/monitoring/events') && u.includes('severity=critical'))).toBe(true))
  })
})
