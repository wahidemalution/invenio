import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import type { EnergyRow } from '@/api/client'
import { routes } from '@/app/router'
import { finishedAverage, periodText, totalsByGroup, totalsByPeriod } from './energy'

let calls: string[] = []
const permissions = ['inventory.read', 'monitoring.read'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
const page = (...items: unknown[]) => ({ items, next_cursor: null })

function renderAt(path: string, handlers: Record<string, unknown>) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('EventSource', class { close() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    calls.push(input)
    const path = input.split('?')[0] as string
    const known: Record<string, unknown> = {
      '/api/v1/auth/me': { user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
        session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-12T10:00:00Z', absolute_expires_at: '2026-12-12T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions },
      '/api/v1/meta': { display_timezone: 'Asia/Jakarta' }, '/api/v1/sites': page(...sites), ...handlers
    }
    const h = known[path]
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    return new Response(JSON.stringify(typeof h === 'function' ? (h as (u: string) => unknown)(input) : h), { status: 200 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals(); cleanup() })

const sites = [{ id: 's1', code: 'JKT', name: 'Jakarta', timezone: 'Asia/Jakarta' }, { id: 's2', code: 'SBY', name: 'Surabaya', timezone: 'Asia/Jakarta' }]
const row = (over: Partial<EnergyRow> = {}): EnergyRow => ({
  period_start: '2026-12-01', period_end: '2026-12-01', in_progress: false, id: 'r1', name: 'A01', site_id: 's1', site_code: 'JKT', room_code: 'DH1', kwh: 12.5, peak_w: 640, peak_at: '2026-12-01T05:00:00Z',
  servers: 3, servers_read: 2, coverage: 0.5, covered_seconds: 43200, expected_seconds: 86400, ...over
})
const power = { total: { id: null, name: '', watts: 812, fresh: 2, monitored: 3, total: 4 }, sites: [{ id: 's1', name: 'Jakarta', watts: 812, fresh: 2, monitored: 3, total: 4 }],
  racks: [{ id: 'r1', name: 'A01', watts: 636, fresh: 2, monitored: 2, total: 3, site_id: 's1' }] }
const history = { range: '24h', resolution: '5m', bucket_seconds: 300, from: '2026-12-11T03:00:00Z', to: '2026-12-12T03:00:00Z', kwh: 1.25,
  buckets: [{ start: '2026-12-12T02:00:00Z', watts: 800, servers: 3 }, { start: '2026-12-12T02:05:00Z', watts: 400, servers: 2 }, { start: '2026-12-12T02:45:00Z', watts: 812, servers: 3 }] }

describe('energy maths', () => {
  it('names periods', () => {
    expect(periodText('day', row())).toBe('1 Des 2026')
    expect(periodText('week', row({ period_start: '2026-11-30', period_end: '2026-12-06' }))).toBe('30 Nov sampai 6 Des 2026')
    expect(periodText('month', row())).toBe('Desember 2026')
    expect(periodText('year', row({ period_start: '2026-01-01' }))).toBe('2026')
  })
  it('keeps unread groups null and weights coverage by time', () => {
    const rows = [row(), row({ id: 'r2', name: 'A02', kwh: null, coverage: 0, covered_seconds: 0 }), row({ period_start: '2026-12-02', kwh: 7.5, coverage: 1, covered_seconds: 86400 })]
    const g = totalsByGroup(rows)
    expect(g.map(x => [x.name, x.kwh, x.coverage])).toEqual([['A01', 20, 0.75], ['A02', null, 0]])
    expect(totalsByPeriod(rows).map(x => [x.period_start, x.kwh, x.coverage])).toEqual([['2026-12-01', 12.5, 0.25], ['2026-12-02', 7.5, 1]])
  })
})

describe('finished average', () => {
  it('leaves out the running period and says nothing without a finished one', () => {
    const run = row({ period_start: '2026-12-02', kwh: 1, in_progress: true })
    expect(finishedAverage(totalsByPeriod([row(), run]))).toBe(12.5)
    expect(finishedAverage(totalsByPeriod([run]))).toBeNull()
  })
})

describe('energy report page', () => {
  const report = (url: string) => {
    const q = new URLSearchParams(url.split('?')[1])
    return { group: q.get('group'), period: q.get('period'), from: '2026-11-13', to: '2026-12-12',
      rows: [row(), row({ id: null, name: '', kwh: null, peak_w: null, peak_at: null, servers: 1, servers_read: 0, coverage: 0, covered_seconds: 0 })] }
  }
  const handlers = { '/api/v1/reports/energy': report, '/api/v1/racks': page({ id: 'r1', code: 'A01', site_id: 's1', name: 'Rack A01' }) }

  it('lists usage per rack and day with coverage, and never 0 for missing data', async () => {
    renderAt('/monitoring/energy', handlers)
    const t = await screen.findByRole('table', { name: 'Rincian energi' })
    const [first, second] = within(t).getAllByRole('row').slice(1)
    expect(first).toHaveTextContent('1 Des 2026')
    expect(first).toHaveTextContent('12,5 kWh')
    expect(first).toHaveTextContent('50%')
    expect(first).toHaveTextContent('2 dari 3')
    expect(first).toHaveTextContent('JKT · DH1')
    expect(second).toHaveTextContent('Di luar rack')
    expect(second).toHaveTextContent('—')
    expect(second).not.toHaveTextContent('0 kWh')
    expect(calls.some(c => c.includes('group=rack&period=day'))).toBe(true)
  })

  it('switches period and offers the same selection as an Excel file', async () => {
    renderAt('/monitoring/energy', handlers)
    await screen.findByRole('table', { name: 'Rincian energi' })
    await userEvent.click(screen.getByRole('tab', { name: 'Tahunan' }))
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    await waitFor(() => expect(calls.at(-1)).toMatch(/period=year.*site_id=s1/))
    const link = await screen.findByRole('link', { name: /Unduh Excel/ })
    expect(link).toHaveAttribute('href', expect.stringMatching(/period=year.*site_id=s1.*format=xlsx/))
  })

  it('never combines one rack with the site grouping', async () => {
    renderAt('/monitoring/energy', handlers)
    await screen.findByRole('table', { name: 'Rincian energi' })
    await userEvent.selectOptions(screen.getByLabelText('Kelompok'), 'site')
    await userEvent.selectOptions(screen.getByLabelText('Rack'), 'r1')
    expect(screen.getByLabelText('Kelompok')).toHaveValue('rack')
    await userEvent.selectOptions(screen.getByLabelText('Kelompok'), 'site')
    expect(screen.getByLabelText('Rack')).toHaveValue('')
    expect(calls.some(c => c.includes('group=site') && c.includes('rack_id'))).toBe(false)
  })

  it('explains an empty ledger', async () => {
    renderAt('/monitoring/energy', { ...handlers, '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-11-13', to: '2026-12-12', rows: [] } })
    expect(await screen.findByText(/Belum ada catatan energi/)).toBeInTheDocument()
  })
})

describe('overview power history', () => {
  const handlers = {
    '/api/v1/overview': { alerts: { critical: 0, warning: 0, acknowledged: 0, suppressed: 0, evaluated_at: '2026-12-12T03:00:00Z', evaluation_late: false }, power: power.total, health: { ok: 1, warning: 0, critical: 0, unknown: 0, stale: 0 } },
    '/api/v1/alerts': page(), '/api/v1/monitoring/power': power, '/api/v1/monitoring/power/history': history, '/api/v1/racks': page(), '/api/v1/ipam/prefixes': page(),
    '/api/v1/monitoring/events': page({ id: 'e1', device_id: 'd1', device_name: 'srv-01', severity: 'warning', message: 'Fan lambat', occurred_at: '2026-12-12T02:00:00Z', received_at: '2026-12-12T02:00:00Z', message_id: null }),
    '/health/ready': { status: 'ready', database: 'ok', schema_version: 14, expected_schema_version: 14 }
  }
  // ADR-0014: the chart left the overview; the Daya & Termal page still draws it.
  it('draws the chart, keeps gaps open and marks buckets with fewer servers', async () => {
    const { container } = renderAt('/monitoring/power', handlers)
    const chart = await screen.findByRole('img', { name: /Grafik daya server/ })
    expect(container.querySelectorAll('[data-segment]')).toHaveLength(2)
    expect(container.querySelector('.chart-line-partial')).toBeInTheDocument()
    expect(screen.getByText(/Garis putus-putus/)).toBeInTheDocument()
    chart.focus()
    await userEvent.keyboard('{Home}{ArrowRight}')
    expect(screen.getByText(/400 W \(2 server terbaca\)/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '7 hari' }))
    await waitFor(() => expect(calls.some(c => c.includes('/power/history?range=7d'))).toBe(true))
  })
  it('lists recent activity and filters every panel by site', async () => {
    renderAt('/overview', handlers)
    expect(await screen.findByText('Fan lambat')).toBeInTheDocument()
    await userEvent.selectOptions(await screen.findByLabelText('Site'), 's1')
    for (const p of ['overview', 'alerts', 'monitoring/power', 'monitoring/events', 'racks', 'ipam/prefixes']) {
      await waitFor(() => expect(calls.some(c => c.startsWith(`/api/v1/${p}?`) && c.includes('site_id=s1')), p).toBe(true))
    }
  })
})
