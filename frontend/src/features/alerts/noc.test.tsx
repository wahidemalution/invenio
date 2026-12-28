import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import { zonedToISO } from '@/lib/time'

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const viewer = perms('inventory.read', 'monitoring.read')
const noc = perms('inventory.read', 'monitoring.read', 'alerts.ack')
type Handler = unknown | ((url: string, init: RequestInit) => unknown)
let calls: { method: string; url: string; body: unknown }[] = []

class FakeEventSource {
  static last: FakeEventSource | null = null
  static CLOSED = 2
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  readyState = 1
  closed = false
  readonly url: string
  constructor(url: string) { this.url = url; FakeEventSource.last = this }
  close() { this.closed = true }
}

function mockApi(permissions: ReturnType<typeof perms>, handlers: Record<string, Handler>) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = input.split('?')[0] as string
    const method = init.method ?? 'GET'
    calls.push({ method, url: input, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-12T10:00:00Z', absolute_expires_at: '2026-12-12T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const h = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    const v = typeof h === 'function' ? (h as (u: string, i: RequestInit) => unknown)(input, init) : h
    if (v instanceof Response) return v
    return new Response(JSON.stringify(v), { status: 200 })
  }))
}
const fail = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: 'x', request_id: 'r' } }), { status })
const page = (...items: unknown[]) => ({ items, next_cursor: null })

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals(); cleanup(); FakeEventSource.last = null })

const site = { id: 's1', code: 'JKT', name: 'Jakarta', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1 }
const t0 = '2026-12-12T03:00:00Z'
const alert = (over = {}) => ({
  id: 'a1', rule: 'component_critical', site_id: 's1', device_id: 'd1', device_name: 'srv-01', scope: 'memory/DIMM_A1', severity: 'critical', status: 'open',
  title: 'Critical component: srv-01 DIMM_A1', opened_at: t0, last_seen_at: t0, acknowledged_at: null, resolved_at: null, resolution: null, suppressed_by: null, ...over
})
const detail = (over = {}) => ({
  ...alert(), evidence: { health: 'critical', serial: 'SYNTH-DIMM-1', slot: 'DIMM_A1' }, last_observed_at: t0, acknowledged_by: null, resolved_by: null, resolve_reason: null,
  history: [{ at: t0, kind: 'opened', actor: null, note: null }], ...over
})
const base = { '/api/v1/sites': page(site), '/api/v1/alerts': page(alert()), '/api/v1/alerts/a1': detail() }

describe('alert page', () => {
  it('lists active alerts and labels the ones a maintenance window suppresses', async () => {
    mockApi(viewer, { ...base, '/api/v1/alerts': page(alert(), alert({ id: 'a2', title: 'Stale data: srv-02', severity: 'warning', suppressed_by: 'w1' })) })
    renderAt('/monitoring/alerts')
    const table = await screen.findByRole('table', { name: 'Alert list' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).not.toHaveTextContent('Suppressed by maintenance')
    expect(rows[1]).toHaveTextContent('Suppressed by maintenance')
    expect(calls.some(c => c.url.includes('status=active'))).toBe(true)
  })

  it('filters by severity and explains an empty result', async () => {
    mockApi(viewer, { ...base, '/api/v1/alerts': (u: string) => u.includes('severity=warning') ? page() : page(alert()) })
    renderAt('/monitoring/alerts')
    await screen.findByRole('table', { name: 'Alert list' })
    await userEvent.selectOptions(screen.getByLabelText('Severity'), 'warning')
    expect(await screen.findByText('No alerts match these filters.')).toBeInTheDocument()
  })

  it('shows evidence and history, and hides the actions without permission', async () => {
    mockApi(viewer, base)
    renderAt('/monitoring/alerts')
    await userEvent.click(await screen.findByRole('button', { name: 'Critical component: srv-01 DIMM_A1' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('SYNTH-DIMM-1')).toBeInTheDocument()
    const order = within(dialog).getByLabelText('Evidence').textContent ?? ''
    expect(order.indexOf('Slot')).toBeLessThan(order.indexOf('Serial number'))
    expect(order.indexOf('Serial number')).toBeLessThan(order.indexOf('Health'))
    expect(within(dialog).getByRole('list', { name: 'Alert history' })).toHaveTextContent('Opened')
    expect(within(dialog).queryByRole('button', { name: 'Acknowledge alert' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Resolve alert' })).not.toBeInTheDocument()
  })

  it('acknowledges and then shows who did it', async () => {
    const acked = detail({ status: 'acknowledged', acknowledged_at: t0, acknowledged_by: 'noc' })
    let done = false
    mockApi(noc, { ...base, '/api/v1/alerts/a1': () => done ? acked : detail(), 'POST /api/v1/alerts/a1/ack': () => { done = true; return acked } })
    renderAt('/monitoring/alerts?alert=a1')
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Acknowledge alert' }))
    expect(await within(dialog).findByText(/by noc/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Acknowledge alert' })).not.toBeInTheDocument()
  })

  it('requires a reason of at least 3 characters before resolving', async () => {
    mockApi(noc, { ...base, 'POST /api/v1/alerts/a1/resolve': detail({ status: 'resolved', resolved_at: t0, resolution: 'manual', resolve_reason: 'DIMM diganti' }) })
    renderAt('/monitoring/alerts?alert=a1')
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Resolve alert' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a reason of at least 3 characters.')
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    await userEvent.type(within(dialog).getByLabelText('Resolution reason'), 'DIMM diganti')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resolve alert' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toEqual({ reason: 'DIMM diganti' }))
  })

  it('explains a conflict when someone else resolved it first', async () => {
    mockApi(noc, { ...base, 'POST /api/v1/alerts/a1/ack': () => fail(409, 'alert_not_open') })
    renderAt('/monitoring/alerts?alert=a1')
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Acknowledge alert' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Someone else has already acknowledged or resolved this alert.')
  })
})

describe('maintenance page', () => {
  const win = { id: 'w1', site_id: 's1', site_name: 'Jakarta', device_ids: null, starts_at: t0, ends_at: '2099-12-12T05:00:00Z', reason: 'Ganti PSU', created_by: 'noc', created_at: t0, ended_early_at: null, active: true, suppressed_alerts: 2 }

  it('reads local input in the display timezone, not the browser timezone', () => {
    expect(zonedToISO('2026-12-12T10:00', 'Asia/Jakarta')).toBe('2026-12-12T03:00:00.000Z')
    expect(zonedToISO('2026-07-01T10:00', 'America/New_York')).toBe('2026-07-01T14:00:00.000Z')
    expect(zonedToISO('', 'Asia/Jakarta')).toBeNull()
  })

  it('lists windows with scope and ends one early after confirmation', async () => {
    mockApi(noc, { '/api/v1/sites': page(site), '/api/v1/maintenance-windows': page(win), 'POST /api/v1/maintenance-windows/w1/end': () => new Response(null, { status: 204 }) })
    renderAt('/operations/maintenance')
    const table = await screen.findByRole('table', { name: 'Maintenance windows' })
    expect(within(table).getByText('Active')).toBeInTheDocument()
    expect(within(table).getByText('Entire site')).toBeInTheDocument()
    await userEvent.click(within(table).getByRole('button', { name: 'End Ganti PSU' }))
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'End now' }))
    await waitFor(() => expect(calls.some(c => c.url === '/api/v1/maintenance-windows/w1/end')).toBe(true))
  })

  it('validates and creates a window for the whole site', async () => {
    mockApi(noc, { '/api/v1/sites': page(site), '/api/v1/devices': page(), '/api/v1/maintenance-windows': page(), 'POST /api/v1/maintenance-windows': win })
    renderAt('/operations/maintenance')
    await userEvent.click(await screen.findByRole('button', { name: 'Schedule maintenance' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }))
    expect(within(dialog).getByRole('alert')).toBeInTheDocument()
    await userEvent.selectOptions(within(dialog).getByLabelText('Site'), 's1')
    const set = async (label: string, value: string) => { const el = within(dialog).getByLabelText(label); await userEvent.clear(el); await userEvent.type(el, value) }
    await set('Starts', '2099-12-13T10:00')
    await set('Ends', '2099-12-13T09:00')
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Ganti PSU')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('End time must be after start time.')
    await set('Ends', '2099-12-13T12:00')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toEqual({
      site_id: 's1', starts_at: '2099-12-13T03:00:00.000Z', ends_at: '2099-12-13T05:00:00.000Z', reason: 'Ganti PSU' }))
  })

  it('offers no scheduling without the permission', async () => {
    mockApi(viewer, { '/api/v1/sites': page(site), '/api/v1/maintenance-windows': page(win) })
    renderAt('/operations/maintenance')
    await screen.findByRole('table', { name: 'Maintenance windows' })
    expect(screen.queryByRole('button', { name: 'Schedule maintenance' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^End/ })).not.toBeInTheDocument()
  })
})

const group = (over = {}) => ({ id: 's1', name: 'Jakarta', watts: null, fresh: 0, monitored: 1, total: 2, amps: null, amps_a: null, amps_b: null, amps_fresh: 0, open_alerts: 0, ...over })
const power = { total: group({ id: null, name: '', watts: 812, fresh: 2, monitored: 3, total: 4 }), sites: [group()], racks: [{ ...group({ id: 'r1', name: 'R-01', watts: 812, fresh: 2, monitored: 2, total: 2 }), site_id: 's1' }] }
const series = [{ key: 'power_consumed_w', scope: '', role: null, unit: 'W' }, { key: 'temperature_c', scope: 'Inlet Temp', role: 'inlet', unit: 'Cel' }]
const metrics = (u: string) => {
  const q = new URLSearchParams(u.split('?')[1])
  const temp = q.get('key') === 'temperature_c'
  return { key: q.get('key'), scope: q.get('scope') ?? '', range: q.get('range'), resolution: 'raw', bucket_seconds: 60, from: '2026-12-12T02:00:00Z', to: t0, unit: temp ? 'Cel' : 'W',
    buckets: q.get('key') ? [{ start: '2026-12-12T02:10:00Z', count: 1, min: 400, max: 400, avg: 400, covered_seconds: 60 }, { start: '2026-12-12T02:40:00Z', count: 1, min: 420, max: 420, avg: 420, covered_seconds: 60 }] : [],
    energy: temp || !q.get('key') ? null : { kwh: 0.2, covered_seconds: 1800, expected_seconds: 3600, coverage: 0.5 }, series }
}

describe('power page', () => {
  const handlers = { '/api/v1/sites': page(site), '/api/v1/monitoring/power': power,
    '/api/v1/monitoring/health': page({ device_id: 'd1', device_name: 'srv-01', site_id: 's1', site_name: 'Jakarta' }), '/api/v1/devices/d1/metrics': metrics }

  it('shows totals with coverage and a dash where nothing was read', async () => {
    mockApi(viewer, handlers)
    renderAt('/monitoring/power')
    const row = within(await screen.findByRole('table', { name: 'Current by rack' })).getAllByRole('row')[1]!
    expect(row).toHaveTextContent('—')
    expect(row).toHaveTextContent('0 / 2')
    expect(row).not.toHaveTextContent(/0(\.00)? A/)
    expect(screen.getByText('No server reports current')).toBeInTheDocument()
  })

  it('draws a chart with a break at the gap, an energy estimate and a data table', async () => {
    mockApi(viewer, handlers)
    const { container } = renderAt('/monitoring/power')
    await screen.findByRole('option', { name: 'srv-01' })
    await userEvent.selectOptions(screen.getByLabelText('Device'), 'd1')
    expect(await screen.findByText('Estimated energy: 0.2 kWh over 50% of the time')).toBeInTheDocument()
    expect(container.querySelectorAll('[data-segment]')).toHaveLength(2)
    await userEvent.click(within(screen.getByRole('tablist', { name: 'History range' })).getByRole('tab', { name: '7 days' }))
    await waitFor(() => expect(calls.some(c => c.url.includes('range=7d') && c.url.includes('key=power_consumed_w'))).toBe(true))
    await userEvent.selectOptions(screen.getByLabelText('Reading'), 'temperature_c/Inlet Temp')
    await waitFor(() => expect(calls.some(c => c.url.includes('scope=Inlet+Temp'))).toBe(true))
    await waitFor(() => expect(screen.queryByText(/Estimated energy/)).not.toBeInTheDocument())
  })
})

describe('overview', () => {
  const handlers = {
    ...base, '/api/v1/overview': { alerts: { critical: 1, warning: 2, acknowledged: 1, suppressed: 0, evaluated_at: t0, evaluation_late: false }, power: power.total, health: { ok: 1, warning: 0, critical: 1, unknown: 0, stale: 1 } },
    '/api/v1/monitoring/power': power, '/api/v1/racks': page({ id: 'r1', code: 'R-01', name: 'Rack 1', room_name: 'DC', site_id: 's1', height_u: 42, used_u: 21, reserved_u: 0, device_count: 3 }), '/api/v1/ipam/prefixes': page(),
    '/health/ready': { status: 'ready', database: 'ok', schema_version: 12, expected_schema_version: 12 }
  }
  it('shows real alerts, power with coverage and health with stale devices apart', async () => {
    mockApi(viewer, handlers)
    renderAt('/overview')
    const stats = await screen.findByLabelText('Key metrics')
    // ADR-0014: measured current is the headline; watts stay as the foot.
    expect(await within(stats).findByText(/812 W/)).toBeInTheDocument()
    expect(within(stats).getByText('1 critical · 2 warnings')).toBeInTheDocument()
    expect(within(stats).getByText('50%')).toBeInTheDocument()
    expect(await screen.findByRole('table', { name: 'Alert list' })).toBeInTheDocument()
    expect(screen.getByText('Stale')).toBeInTheDocument()
  })

  it('warns on both alert views when the evaluator stopped, and only then', async () => {
    const late = (evaluated_at: string | null) => ({ ...handlers, '/api/v1/overview': { ...handlers['/api/v1/overview'], alerts: { critical: 0, warning: 0, acknowledged: 0, suppressed: 0, evaluated_at, evaluation_late: true } } })
    mockApi(viewer, late(t0))
    renderAt('/overview')
    expect(await screen.findByText(/Alert evaluation stopped at 12 Dec 2026, 10:00/)).toHaveAttribute('role', 'alert')
    cleanup()
    mockApi(viewer, late(null))
    renderAt('/monitoring/alerts')
    expect(await screen.findByText(/Alert evaluation has not run yet/)).toBeInTheDocument()
    cleanup()
    mockApi(viewer, handlers)
    renderAt('/monitoring/alerts')
    await screen.findByRole('table', { name: 'Alert list' })
    await waitFor(() => expect(calls.some(c => c.url.startsWith('/api/v1/overview'))).toBe(true))
    expect(screen.queryByText(/Alert evaluation/)).not.toBeInTheDocument()
  })

  it('refetches alerts when a live event arrives and closes the stream on unmount', async () => {
    mockApi(viewer, handlers)
    const view = renderAt('/overview')
    await screen.findByRole('table', { name: 'Alert list' })
    const n = () => calls.filter(c => c.url.startsWith('/api/v1/alerts')).length
    const before = n()
    const es = FakeEventSource.last!
    expect(es.url).toBe('/api/v1/events/stream')
    act(() => es.onmessage?.({ data: JSON.stringify({ type: 'alert.changed', entity_id: 'a1', site_id: 's1', occurred_at: t0 }) }))
    await waitFor(() => expect(n()).toBeGreaterThan(before), { timeout: 3000 })
    view.unmount()
    expect(es.closed).toBe(true)
  })
})
