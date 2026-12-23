import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import { readText, sortRacksByAmps } from '@/features/power/power'

const permissions = ['inventory.read', 'monitoring.read'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
const page = (...items: unknown[]) => ({ items, next_cursor: null })
const sites = [{ id: 's1', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta' }]
const group = (over: Record<string, unknown>) => ({ id: null, name: '', watts: null, fresh: 0, monitored: 0, total: 0, amps: null, amps_a: null, amps_b: null, amps_fresh: 0, open_alerts: 0, ...over })

const calls: string[] = []
const noHistory = { range: '24h', resolution: '5m', bucket_seconds: 300, from: '2026-12-16T03:00:00Z', to: '2026-12-17T03:00:00Z', buckets: [] }

function renderOverview(power: unknown, history: unknown = noHistory) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('EventSource', class { close() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    calls.push(input)
    const path = input.split('?')[0] as string
    const known: Record<string, unknown> = {
      '/api/v1/auth/me': { user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
        session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-16T10:00:00Z', absolute_expires_at: '2026-12-16T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions },
      '/api/v1/meta': { display_timezone: 'Asia/Jakarta' }, '/api/v1/sites': page(...sites), '/api/v1/monitoring/power': power, '/api/v1/monitoring/current/history': history,
      '/api/v1/overview': { alerts: { critical: 0, warning: 1, acknowledged: 0, suppressed: 0, evaluated_at: null, evaluation_late: false },
        power: (power as { total: unknown }).total, health: { ok: 1, warning: 1, critical: 0, stale: 0, unknown: 0 } }
    }
    const h = known[path]
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    return new Response(JSON.stringify(h), { status: 200 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/overview'] })} /></QueryClientProvider>)
}
beforeEach(() => { vi.unstubAllGlobals(); cleanup(); calls.length = 0 })

const r1 = { ...group({ id: 'r1', name: 'A01', amps: 7.5, amps_fresh: 2, total: 3, open_alerts: 1, watts: 1500, fresh: 2, monitored: 3 }), site_id: 's1', rated_current_a: 16 }
const r2 = { ...group({ id: 'r2', name: 'B02', amps: null, amps_fresh: 0, total: 3 }), site_id: 's1', rated_current_a: null }
const r3 = { ...group({ id: 'r3', name: 'C03', amps: 3.2, amps_fresh: 1, total: 1 }), site_id: 's1', rated_current_a: 4 }

describe('rack ampere helpers', () => {
  it('sorts racks by ampere, highest first, unread racks last', () => {
    expect(sortRacksByAmps([r2, r3, r1]).map(r => r.name)).toEqual(['A01', 'C03', 'B02'])
  })
  it('says how many servers were read', () => {
    expect(readText(r1)).toBe('2 of 3 servers reporting')
    expect(readText(r2)).toBe('0 of 3 servers reporting')
  })
})

describe('overview leads with ampere per rack (ADR-0014)', () => {
  const power = { total: group({ amps: 10.7, amps_fresh: 3, total: 7, watts: 1900, fresh: 3, monitored: 7, open_alerts: 1 }), sites: [], racks: [r2, r1, r3], devices: null }

  it('lists racks by measured ampere with read count and issues', async () => {
    renderOverview(power)
    const table = await screen.findByRole('table', { name: 'Current by rack' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => within(r).getByRole('link').textContent)).toEqual(['A01', 'C03', 'B02'])
    expect(within(rows[0]!).getByRole('link')).toHaveAttribute('href', '/infrastructure/racks/r1')
    expect(rows[0]).toHaveTextContent('7.5 A')
    expect(rows[0]).toHaveTextContent('2 of 3 servers reporting')
    expect(rows[0]).toHaveTextContent('1 issue')
    expect(rows[2]).toHaveTextContent('—')
    expect(rows[2]).toHaveTextContent('0 of 3 servers reporting')
    expect(rows[2]).toHaveTextContent('None')
  })

  it('shows each rack against its ampere limit and flags one near it', async () => {
    renderOverview(power)
    const table = await screen.findByRole('table', { name: 'Current by rack' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('47% of 16 A')
    expect(within(rows[1]!).getByText('80% of 4 A').closest('.status')).toHaveClass('status-warning')
    expect(rows[2]).toHaveTextContent('No limit set')
  })

  it('shows measured current, not watts, as the headline number', async () => {
    renderOverview(power)
    const stats = await screen.findByLabelText('Key metrics')
    const amps = await within(stats).findByText('Monitored current')
    const stat = amps.closest('a')!
    expect(stat).toHaveTextContent('10.7 A')
    expect(stat).toHaveTextContent('3 of 7 servers reporting')
    expect(screen.queryByText('Monitored power')).not.toBeInTheDocument()
  })

  it('says so when no rack holds a server', async () => {
    renderOverview({ ...power, racks: [] })
    expect(await screen.findByText('No servers in racks yet.')).toBeInTheDocument()
  })
})

describe('current by rack sits under the chart and stays short', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...group({ id: `k${i}`, name: `R${String(i + 1).padStart(2, '0')}`, amps: 20 - i, amps_fresh: 1, total: 1 }), site_id: 's1', rated_current_a: null }))
  const power = { total: group({ amps: 10.7, amps_fresh: 3, total: 7 }), sites: [], racks: many, devices: null }

  it('places the rack table after the current-over-time chart', async () => {
    renderOverview(power)
    const table = await screen.findByRole('table', { name: 'Current by rack' })
    const chart = screen.getByRole('heading', { name: 'Current over time' })
    expect(chart.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows only the 8 racks with the highest current and says how many exist', async () => {
    renderOverview(power)
    const table = await screen.findByRole('table', { name: 'Current by rack' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(8)
    expect(rows[0]).toHaveTextContent('R01')
    expect(rows[7]).toHaveTextContent('R08')
    const foot = screen.getByText('Top 8 of 12 racks by current').closest('.table-foot')!
    expect(within(foot as HTMLElement).getByRole('link', { name: 'View all 12 racks' })).toHaveAttribute('href', '/infrastructure/racks')
  })
})

describe('ampere over time on the overview (ADR-0014 amendment)', () => {
  const power = { total: group({ amps: 10.7, amps_fresh: 3, total: 7 }), sites: [], racks: [r2, r1, r3], devices: null }
  const history = { ...noHistory, buckets: [
    { start: '2026-12-17T02:40:00Z', amps: 1.1, servers: 1 },
    { start: '2026-12-17T02:45:00Z', amps: 1.2, servers: 2 },
    { start: '2026-12-17T02:50:00Z', amps: 1.25, servers: 2 }
  ] }

  it('draws summed ampere for the last 24 hours and reads each point by keyboard', async () => {
    renderOverview(power, history)
    const chart = await screen.findByRole('img', { name: /Current chart/ })
    expect(calls.some(c => c.includes('/monitoring/current/history?range=24h'))).toBe(true)
    const user = userEvent.setup()
    chart.focus()
    await user.keyboard('{End}')
    expect(screen.getByText(/1.25 A \(2 servers reporting\)/)).toBeInTheDocument()
    expect(screen.getByText(/Dashed line/)).toBeInTheDocument()
  })

  it('narrows the chart to one rack', async () => {
    renderOverview(power, history)
    await screen.findByRole('img', { name: /Current chart/ })
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Rack in chart'), 'TVI · A01')
    await waitFor(() => expect(calls.some(c => c.includes('/monitoring/current/history') && c.includes('rack_id=r1'))).toBe(true))
  })

  it('says so when nothing was read, instead of drawing zero', async () => {
    renderOverview(power)
    expect(await screen.findByText('No current readings in this range.')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /Current chart/ })).not.toBeInTheDocument()
  })
})
