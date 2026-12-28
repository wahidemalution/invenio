import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import type { EnergyRow } from '@/api/client'
import { routes } from '@/app/router'
import { fillPeriods, finishedAverage, periodText, totalsByGroup, totalsByPeriod } from './energy'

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
    return new Response(JSON.stringify(typeof h === 'function' ? await (h as (u: string) => unknown)(input) : h), { status: 200 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  return { ...render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>), router, client }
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
    expect(periodText('day', row())).toBe('1 Dec 2026')
    expect(periodText('week', row({ period_start: '2026-11-30', period_end: '2026-12-06' }))).toBe('30 Nov to 6 Dec 2026')
    expect(periodText('month', row())).toBe('December 2026')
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

describe('periods without records', () => {
  const starts = (period: 'day' | 'week' | 'month' | 'year', from: string, to: string) => fillPeriods(period, from, to, []).map(p => p.period_start)
  it('covers the whole range on calendar boundaries', () => {
    expect(starts('day', '2028-02-28', '2028-03-01')).toEqual(['2028-02-28', '2028-02-29', '2028-03-01'])
    expect(starts('week', '2026-12-21', '2027-01-10')).toEqual(['2026-12-21', '2026-12-28', '2027-01-04'])
    expect(starts('month', '2026-11-01', '2027-01-31')).toEqual(['2026-11-01', '2026-12-01', '2027-01-01'])
    expect(starts('year', '2025-01-01', '2026-12-31')).toEqual(['2025-01-01', '2026-01-01'])
    expect(fillPeriods('month', '2028-02-01', '2028-02-29', [])[0]!.period_end).toBe('2028-02-29')
  })
  it('keeps the read periods and never fills in a 0', () => {
    const filled = fillPeriods('day', '2026-11-30', '2026-12-02', totalsByPeriod([row()]))
    expect(filled.map(p => [p.period_start, p.kwh, p.expected])).toEqual([['2026-11-30', null, 0], ['2026-12-01', 12.5, 86400], ['2026-12-02', null, 0]])
  })
})

describe('energy report page', () => {
  const report = (url: string) => {
    const q = new URLSearchParams(url.split('?')[1])
    return { group: q.get('group'), period: q.get('period'), from: '2026-11-13', to: '2026-12-12',
      rows: [row(), row({ id: null, name: '', kwh: null, peak_w: null, peak_at: null, servers: 1, servers_read: 0, coverage: 0, covered_seconds: 0 })] }
  }
  const handlers = { '/api/v1/reports/energy': report, '/api/v1/racks': page({ id: 'r1', code: 'A01', site_id: 's1', name: 'Rack A01' }) }

  it('shows days down and racks across, with coverage and never 0 for missing data', async () => {
    renderAt('/monitoring/energy', handlers)
    // The first render of the file loads every module: close to a second on a busy machine.
    const t = await screen.findByRole('table', { name: 'Energy per day, JKT' }, { timeout: 5000 })
    expect(within(t).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Period', 'A01DH1', 'Outside rackDH1'])
    const first = within(t).getByRole('rowheader', { name: '1 Dec 2026' }).closest('tr')!
    expect(within(first).getAllByRole('cell').map(c => c.textContent)).toEqual(['12.5050%', '—'])
    expect(calls.some(c => c.includes('group=rack&period=day'))).toBe(true)
  })
  it('lists each record with its peak and coverage per server', async () => {
    renderAt('/monitoring/power?tab=energy&report=energy&group=device', handlers)
    const t = await screen.findByRole('table', { name: 'Energy details' })
    const [first, second] = within(t).getAllByRole('row').slice(1)
    expect(first).toHaveTextContent('1 Dec 2026')
    expect(first).toHaveTextContent('12.5 kWh')
    expect(first).toHaveTextContent('50%')
    expect(first).toHaveTextContent('2 of 3')
    expect(second).toHaveTextContent('—')
    expect(second).not.toHaveTextContent('0 kWh')
  })

  it('switches period and offers the same selection as an Excel file', async () => {
    renderAt('/monitoring/energy', handlers)
    await screen.findByRole('table', { name: /^Energy per day/ })
    await userEvent.click(screen.getByRole('tab', { name: 'Yearly' }))
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    await waitFor(() => expect(calls.at(-1)).toMatch(/period=year.*site_id=s1/))
    const link = await screen.findByRole('link', { name: /Download Excel/ })
    expect(link).toHaveAttribute('href', expect.stringMatching(/period=year.*site_id=s1.*format=xlsx/))
  })

  it('never combines one rack with the site grouping', async () => {
    renderAt('/monitoring/energy', handlers)
    await screen.findByRole('table', { name: /^Energy per day/ })
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'site')
    await userEvent.selectOptions(screen.getByLabelText('Rack'), 'r1')
    expect(screen.getByLabelText('Group by')).toHaveValue('rack')
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'site')
    expect(screen.getByLabelText('Rack')).toHaveValue('')
    expect(calls.some(c => c.includes('group=site') && c.includes('rack_id'))).toBe(false)
  })

  const days = (...rows: EnergyRow[]) => ({ ...handlers, '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-05', rows } })
  const day = (n: number, over: Partial<EnergyRow> = {}) => row({ period_start: `2026-12-0${n}`, period_end: `2026-12-0${n}`, coverage: 1, covered_seconds: 86400, ...over })
  it('draws a line that breaks at days without readings and marks partial and lone days', async () => {
    const { container } = renderAt('/monitoring/energy', days(day(1), day(2, { covered_seconds: 81993 }), day(3, { kwh: null, covered_seconds: 0 }), day(5, { kwh: 0, in_progress: true })))
    const chart = await screen.findByRole('img', { name: /Reported energy per period in kWh/ })
    // Two connected days; the lone 5 December is a point, not a line.
    expect(container.querySelectorAll('[data-segment]')).toHaveLength(1)
    expect(container.querySelectorAll('.energy-dot-partial')).toHaveLength(1)
    expect(container.querySelectorAll('.energy-dot')).toHaveLength(2)
    chart.focus()
    await userEvent.keyboard('{Home}{ArrowRight}')
    expect(screen.getByRole('status', { name: 'Chart value' })).toHaveTextContent('2 Dec 2026 · Reported energy 12.5 kWh · Time coverage 94% · Partial coverage')
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')
    expect(screen.getByRole('status', { name: 'Chart value' })).toHaveTextContent('4 Dec 2026 · Reported energy — · Time coverage — · No readings')
    await userEvent.keyboard('{End}')
    expect(screen.getByRole('status', { name: 'Chart value' })).toHaveTextContent('5 Dec 2026 · Reported energy 0 kWh · Time coverage 100% · In progress')
  })
  it('switches the chart between energy and coverage without asking again', async () => {
    renderAt('/monitoring/energy', days(day(1), day(2)))
    const energy = await screen.findByRole('button', { name: 'Reported energy 25 kWh' }), coverage = screen.getByRole('button', { name: 'Time coverage 100%' })
    expect(energy).toHaveAttribute('aria-pressed', 'true')
    const asked = calls.length
    await userEvent.click(coverage)
    expect(coverage).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('img', { name: /Time coverage per period in %/ })).toHaveTextContent('100%')
    expect(calls).toHaveLength(asked)
  })
  it('says so when nothing was read in the range', async () => {
    renderAt('/monitoring/energy', days(day(1, { kwh: null, covered_seconds: 0, coverage: 0 })))
    expect(await screen.findByText('No energy readings in this range.')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
  const asServers = (h: ReturnType<typeof days>) => ({ ...h, '/api/v1/reports/energy': { ...h['/api/v1/reports/energy'], group: 'device' } })
  it('pages, searches and sorts both tables apart from each other', async () => {
    const racks = Array.from({ length: 16 }, (_, i) => String(i + 1).padStart(2, '0'))
    renderAt('/monitoring/power?tab=energy&report=energy&group=device', asServers(days(...racks.flatMap((n, i) => [1, 2].map(d => day(d, { id: `r${n}`, name: `R${n}`, room_code: i < 8 ? 'DH1' : 'DH2', kwh: i + 1, peak_w: 100 - i }))))))
    const names = (t: string) => within(screen.getByRole('table', { name: t })).getAllByRole('row').slice(1).map(r => within(r).getByRole('link').textContent)
    await screen.findByText('Showing 1–15 of 16 servers')
    expect(screen.getByText('Showing 1–15 of 32 records')).toBeInTheDocument()
    expect(names('Total by server')[0]).toBe('R16')
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Pages of details' })).getByRole('button', { name: 'Page 3' }))
    expect(screen.getByText('Showing 31–32 of 32 records')).toBeInTheDocument()
    expect(screen.getByText('Showing 1–15 of 16 servers')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Sort totals'), 'peak')
    expect(names('Total by server')[0]).toBe('R01')
    await userEvent.type(screen.getByLabelText('Search totals'), 'dh2')
    expect(screen.getByText('Showing 1–8 of 8 servers')).toBeInTheDocument()
    expect(screen.getByText('Showing 31–32 of 32 records')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search details'), 'zzz')
    expect(screen.getByText('No records match your search.')).toBeInTheDocument()
    // Neither search touches the report itself.
    expect(screen.getByRole('button', { name: 'Reported energy 272 kWh' })).toBeInTheDocument()
  })
  it('resets every report filter at once', async () => {
    renderAt('/monitoring/energy', handlers)
    await screen.findByRole('table', { name: /^Energy per day/ })
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeDisabled()
    await userEvent.click(screen.getByRole('tab', { name: 'Monthly' }))
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(screen.getByRole('tab', { name: 'Daily' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText('Site')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Reset filters' })).toBeDisabled()
  })

  it('explains an empty ledger', async () => {
    renderAt('/monitoring/energy', { ...handlers, '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-11-13', to: '2026-12-12', rows: [] } })
    expect(await screen.findByText(/No energy records/)).toBeInTheDocument()
  })
})

describe('current report (ADR-0022)', () => {
  const v = (a: number | null, b: number | null, total: number) => ({ a, b, total })
  const cur = (over: object) => ({ period_start: '2026-12-01', period_end: '2026-12-01', in_progress: false, id: 'k4', name: 'Rak4-RW', site_id: 's1', site_code: 'TVI', room_code: 'DH1', limit_a: 20,
    average: v(8, 8, 16), highest: v(9.1, 9.5, 18.6), highest_at: '2026-12-01T03:00:00Z', servers: 2, servers_total: 5, hours_read: 24, ...over })
  const rows = [cur({}), cur({ period_start: '2026-12-03', period_end: '2026-12-03', in_progress: true, highest: v(10, 10.4, 20.4) }),
    cur({ id: 'k17', name: 'Rak17-RW', limit_a: null, highest: v(null, null, 17) }), cur({ id: 'x1', name: 'Rak41A', site_code: 'DTP', highest: v(3, 3.1, 6.1) })]
  const servers = [cur({ id: 'd1', name: 'srv-01', limit_a: null, servers_total: null, highest: v(0.7, 0.5, 1.2) })]
  const handlers = { '/api/v1/racks': page({ id: 'k4', code: 'R4', room_code: 'DH1', site_id: 's1', name: 'Rak4-RW' }),
    '/api/v1/reports/current': (u: string) => ({ group: u.includes('group=device') ? 'device' : 'rack', period: new URLSearchParams(u.split('?')[1]).get('period'), from: '2026-12-01', to: '2026-12-03',
      rows: u.includes('group=device') ? servers : u.includes('rack_id=k4') ? rows.slice(0, 2) : rows }) }
  const line = (t: HTMLElement, name: string | RegExp) => within(within(t).getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map(c => c.textContent)

  it('opens first and shows dates down, racks across with A, B, A+B and the limit, per site', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    const t = await screen.findByRole('table', { name: 'Current report, TVI' })
    expect(within(t).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Period', 'Rak4-RW', 'Limit 20 A', 'Rak17-RW', 'No limit set', 'A', 'B', 'A+B', 'A', 'B', 'A+B'])
    expect(within(t).getAllByRole('rowheader').map(h => h.textContent)).toEqual(['Highest shown', '3 Dec 2026In progress', '1 Dec 2026'])
    expect(line(t, '1 Dec 2026')).toEqual(['9.10', '9.50', '18.6093%', '—', '—', '17.00'])
    expect(line(t, /3 Dec 2026/)).toEqual(['10.00', '10.40', '20.40102%', '—', '—', '—'])
    expect(line(t, 'Highest shown')).toEqual(['10.00', '10.40', '20.40102%', '—', '—', '17.00'])
    for (const cell of within(t).getAllByText('20.40')) expect(cell).toHaveClass('critical')
    expect(within(t).getByText('18.60')).toHaveClass('warning')
    // Only the site with a rack over its limit is open; the others open on demand.
    expect(screen.queryByRole('table', { name: 'Current report, DTP' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^DTP/ }))
    expect(screen.getByRole('table', { name: 'Current report, DTP' })).toHaveTextContent('6.10')
    expect(screen.queryByText(/^Showing/)).not.toBeInTheDocument()
    expect(calls.some(c => c.includes('/reports/energy'))).toBe(false)
  })
  it('never says 100% below the limit', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/current': { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-03', rows: [cur({ highest: v(9.9, 10.06, 19.96) })] } })
    expect(line(await screen.findByRole('table', { name: 'Current report, TVI' }), '1 Dec 2026')).toEqual(['9.90', '10.06', '19.9699%'])
  })
  it('switches to the average and offers the same choice as an Excel file', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    const t = await screen.findByRole('table', { name: 'Current report, TVI' })
    await userEvent.click(screen.getByRole('tab', { name: 'Average' }))
    expect(line(t, '1 Dec 2026').slice(0, 3)).toEqual(['8.00', '8.00', '16.0080%'])
    await userEvent.click(screen.getByRole('tab', { name: 'Monthly' }))
    await waitFor(() => expect(screen.getByRole('link', { name: /Download Excel/ })).toHaveAttribute('href', expect.stringMatching(/reports\/current.*group=rack&period=month.*value=average.*format=xlsx/)))
  })
  it('adds the servers of one chosen rack', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    await screen.findByRole('table', { name: 'Current report, TVI' })
    expect(calls.some(c => c.includes('group=device'))).toBe(false)
    await userEvent.selectOptions(screen.getByLabelText('Rack'), 'k4')
    const t = await screen.findByRole('table', { name: 'Current report, servers in Rak4-RW' })
    expect(line(t, '1 Dec 2026')).toEqual(['0.70', '0.50', '1.20'])
    expect(screen.getByText('Servers with current').nextElementSibling).toHaveTextContent('2 of 5')
  })
  it('keeps the kWh report one click away', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/energy': { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-02', rows: [row()] } })
    await userEvent.click(await screen.findByRole('tab', { name: 'Energy (kWh)' }))
    expect(await screen.findByRole('table', { name: 'Energy details' })).toBeInTheDocument()
  })
  const fact = (name: string) => screen.getByText(name, { selector: 'dt' }).closest('div')!
  it('sums up the report itself, not the live load', async () => {
    vi.setSystemTime(new Date('2026-12-03T05:00:00Z'))
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/racks': page(...['k4', 'k17', 'x1', 'k9'].map(id => ({ id, code: id, room_code: 'DH1', site_id: 's1', name: id, status: 'active' }))) })
    await screen.findByRole('table', { name: 'Current report, TVI' })
    expect(fact('Racks with readings')).toHaveTextContent('3 / 4 racks')
    expect(fact('Days with readings')).toHaveTextContent('2 / 3 days')
    expect(fact('Racks at or over limit')).toHaveTextContent('1')
    expect(screen.getByRole('note')).toHaveTextContent('3 Dec 2026 is in progress. Only 2 of 3 days have readings.')
    await userEvent.click(screen.getByRole('tab', { name: 'Average' }))
    expect(fact('Racks at or over limit')).toHaveTextContent('0')
    vi.useRealTimers()
  })
  it('fills the panel on every site and scrolls only when the racks need more room', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    await screen.findByRole('table', { name: 'Current report, TVI' })
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    // jsdom has no layout: the table keeps the full width of the panel, with a least width per rack.
    expect(screen.getByRole('table', { name: 'Current report, DTP' })).toHaveStyle({ minWidth: `${145 + 3 * 48}px` })
    expect(screen.getByRole('table', { name: 'Current report, TVI' })).toHaveStyle({ minWidth: `${145 + 6 * 48}px` })
    expect(screen.getByRole('table', { name: 'Current report, DTP' }).style.width).toBe('')
    expect(screen.getAllByRole('link', { name: 'Rak4-RW' })[0]).toHaveAttribute('href', '/infrastructure/racks/k4')
  })
  it('puts the limit above A+B and names the rack for every total', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    const t = await screen.findByRole('table', { name: 'Current report, TVI' })
    expect(within(t).getByRole('columnheader', { name: 'Rak4-RW' })).toHaveAttribute('colspan', '2')
    expect(within(t).getByRole('columnheader', { name: 'Limit 20 A' })).toHaveAttribute('colspan', '1')
    const total = within(within(t).getByRole('rowheader', { name: '1 Dec 2026' }).closest('tr')!).getAllByRole('cell')[2]!
    expect(total).toHaveTextContent('18.60')
    expect(total.getAttribute('headers')!.split(' ').map(id => document.getElementById(id)?.textContent)).toEqual(['1 Dec 2026', 'Rak4-RW', 'Limit 20 A', 'A+B'])
  })
  it('does not call racks without a limit safe, nor their unread neighbours read', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/current': { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-03', rows: rows.map(r => ({ ...r, limit_a: null })) } })
    await screen.findByRole('table', { name: /^Current report/ })
    expect(fact('Racks at or over limit')).toHaveTextContent('—')
    expect(screen.queryByText('No measured overload')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^TVI/ })).toHaveTextContent('No limit set')
    expect(screen.getByRole('button', { name: /^TVI/ })).toHaveTextContent(/servers read in these racks/)
  })
  it('counts an archived rack with records in the total too', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/racks': page(
      { id: 'k4', code: 'R4', room_code: 'DH1', site_id: 's1', name: 'Rak4-RW', status: 'archived' }, { id: 'k9', code: 'R9', room_code: 'DH1', site_id: 's1', name: 'Rak9', status: 'active' }) })
    await screen.findByRole('table', { name: 'Current report, TVI' })
    await waitFor(() => expect(fact('Racks with readings')).toHaveTextContent('3 / 4 racks'))
  })
  it('never shows the old report under new filters as if it were current', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/current': (u: string) =>
      u.includes('site_id=') ? new Promise(() => {}) : { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-03', rows } })
    await screen.findByRole('table', { name: 'Current report, TVI' })
    expect(fact('Sites with readings').closest('[aria-busy="true"]')).toBeNull()
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    await waitFor(() => expect(fact('Sites with readings').closest('[aria-busy="true"]')).not.toBeNull())
  })
  it('opens and closes the sites together and one by one', async () => {
    renderAt('/monitoring/power?tab=energy', handlers)
    await screen.findByRole('table', { name: 'Current report, TVI' })
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(screen.getAllByRole('table')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: /^TVI/ }))
    expect(screen.getByRole('button', { name: /^TVI/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('table', { name: 'Current report, TVI' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }))
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
  it('shows the same records as rows, by status, and remembers the choice in the address', async () => {
    const { router } = renderAt('/monitoring/power?tab=energy', handlers)
    await screen.findByRole('table', { name: 'Current report, TVI' })
    const asked = calls.length
    await userEvent.click(screen.getByRole('tab', { name: 'Rows' }))
    const t = await screen.findByRole('table', { name: 'Current records' })
    expect(within(t).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Period', 'Site', 'Rack', 'A (A)', 'B (A)', 'A+B (A)', 'Limit utilization'])
    const lines = () => within(t).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell').map(c => c.textContent))
    expect(lines()).toHaveLength(4)
    expect(lines()[0]).toEqual(['3 Dec 2026In progress', 'TVI', 'Rak4-RW', '10.00', '10.40', '20.40', '102% of 20 AAt or over limit'])
    expect(lines().at(-1)).toEqual(['1 Dec 2026', 'TVI', 'Rak17-RW', '—', '—', '17.00', 'No limit set'])
    await userEvent.selectOptions(screen.getByLabelText('Status of records'), 'near')
    expect(lines().map(l => l[5])).toEqual(['18.60'])
    expect(router.state.location.search).toContain('view=rows')
    expect(calls).toHaveLength(asked)
  })
  it('does not ask or export with the end before the start', async () => {
    renderAt('/monitoring/power?tab=energy&from=2026-12-03&to=2026-12-01', handlers)
    expect(await screen.findByText('End date is before the start date.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeDisabled()
    expect(calls.some(c => c.includes('/reports/'))).toBe(false)
  })
  it('says why a download failed and lets the user try again', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/current': (u: string) => {
      if (u.includes('format=xlsx')) throw new Error('offline')
      return { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-03', rows }
    } })
    await userEvent.click(await screen.findByRole('link', { name: 'Download Excel' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The file could not be downloaded.')
    expect(screen.getByRole('link', { name: 'Download Excel' })).toBeInTheDocument()
  })
  it('explains an empty record', async () => {
    renderAt('/monitoring/power?tab=energy', { ...handlers, '/api/v1/reports/current': { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-03', rows: [] } })
    expect(await screen.findByText(/No current records in this range/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Download Excel/ })).not.toBeInTheDocument()
  })
})

describe('power and energy page (ADR-0020)', () => {
  const report = { group: 'rack', period: 'day', from: '2026-12-01', to: '2026-12-02', rows: [row()] }
  const handlers = { '/api/v1/reports/energy': report, '/api/v1/racks': page(), '/api/v1/monitoring/power': power, '/api/v1/monitoring/power/history': history, '/api/v1/monitoring/health': page() }
  const at = (r: { state: { location: { pathname: string; search: string } } }) => r.state.location.pathname + r.state.location.search

  it('opens the old address on the report tab with its filters', async () => {
    const { router } = renderAt('/monitoring/energy?site=s1', handlers)
    expect(await screen.findByRole('heading', { level: 1, name: 'Power & Energy' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Reports' })).toHaveAttribute('aria-selected', 'true')
    expect(at(router)).toBe('/monitoring/power?site=s1&tab=energy&report=energy')
    await waitFor(() => expect(calls.some(c => c.includes('/reports/energy') && c.includes('site_id=s1'))).toBe(true))
  })
  it('keeps the site on both tabs and the report filters on the way back', async () => {
    renderAt('/monitoring/power', handlers)
    await userEvent.selectOptions(await screen.findByLabelText('Site'), 's1')
    expect(calls.some(c => c.includes('/reports/'))).toBe(false)
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Energy (kWh)' }))
    expect(await screen.findByRole('table', { name: 'Energy details' })).toBeInTheDocument()
    expect(screen.getByLabelText('Site')).toHaveValue('s1')
    await userEvent.click(screen.getByRole('tab', { name: 'Monthly' }))
    await userEvent.click(screen.getByRole('tab', { name: 'Live' }))
    expect(await screen.findByRole('table', { name: 'Current by rack' })).toBeInTheDocument()
    expect(screen.getByLabelText('Site')).toHaveValue('s1')
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }))
    expect(await screen.findByRole('tab', { name: 'Monthly' })).toHaveAttribute('aria-selected', 'true')
  })
  it('reset clears the report filters and stays on the tab', async () => {
    const { router } = renderAt('/monitoring/power?tab=energy&report=energy&site=s1&period=year&group=nonsense', handlers)
    expect(await screen.findByLabelText('Group by')).toHaveValue('rack')
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(at(router)).toBe('/monitoring/power?tab=energy&report=energy')
  })
  it('one click on a tab is one step back', async () => {
    const { router } = renderAt('/monitoring/power', handlers)
    await userEvent.click(await screen.findByRole('tab', { name: 'Reports' }))
    await router.navigate(-1)
    await waitFor(() => expect(at(router)).toBe('/monitoring/power'))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Live' })).toHaveAttribute('aria-selected', 'true'))
  })
})

describe('live ampere per rack (ADR-0021)', () => {
  const g = (over: object) => ({ ...power.sites[0], watts: null, fresh: 0, monitored: 2, total: 2, amps: null, amps_a: null, amps_b: null, amps_fresh: 0, open_alerts: 0, site_id: 's1', rated_current_a: null, ...over })
  const racks = [
    g({ id: 'k17', name: 'Rak17-RW' }),
    g({ id: 'k5', name: 'Rak5-DRI', amps: 8, amps_a: 4, amps_b: 4, amps_fresh: 2, rated_current_a: 20 }),
    g({ id: 'k4', name: 'Rak4-RW', amps: 19.2, amps_a: 9.4, amps_b: 9.8, amps_fresh: 2, watts: 4100, fresh: 2, rated_current_a: 20 })
  ]
  const total = g({ id: null, name: '', amps: 27.2, amps_a: 13.4, amps_b: 13.8, amps_fresh: 4, total: 6, watts: 5200, fresh: 4 })
  const devices = [
    { device_id: 'd1', name: 'srv-01', watts: 260, amps: 1.2, amps_a: 0.7, amps_b: 0.5, open_alerts: 0 },
    { device_id: 'd2', name: 'srv-02', watts: 90, amps: null, amps_a: 0.4, amps_b: null, open_alerts: 0 },
    { device_id: 'd3', name: 'srv-03', watts: 212, amps: null, amps_a: null, amps_b: null, open_alerts: 0 },
    { device_id: 'd4', name: 'srv-04', watts: null, amps: null, amps_a: null, amps_b: null, open_alerts: 0 }
  ]
  const amps = { ...history, buckets: [{ start: '2026-12-12T02:00:00Z', amps: 26, servers: 4 }, { start: '2026-12-12T02:05:00Z', amps: 28, servers: 4 }] }
  const handlers = {
    '/api/v1/monitoring/power': (u: string) => ({ total, sites: [], racks: u.includes('rack_id=k4') ? [racks[2]] : racks, devices: u.includes('rack_id=') ? devices : null }),
    '/api/v1/monitoring/power/history': history, '/api/v1/monitoring/current/history': amps, '/api/v1/monitoring/health': page()
  }
  const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map(c => c.textContent)
  const rackTable = () => screen.findByRole('table', { name: 'Current by rack' })

  it('lists A, B, A+B and the share of the limit, closest to the limit first and unread racks last', async () => {
    renderAt('/monitoring/power', handlers)
    const table = await rackTable()
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Rack / Site', 'PSU A', 'PSU B', 'Total (A+B)', 'Limit utilization', 'Reporting'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => cells(r).slice(1))).toEqual([
      ['9.40 A', '9.80 A', '19.20 A', '96% of 20 ANear limit', '2 / 2'], ['4.00 A', '4.00 A', '8.00 A', '40% of 20 A', '2 / 2'], ['—', '—', '—', 'No reading', '0 / 2']])
    expect(rows[0]).toHaveTextContent('Rak4-RW')
    expect(screen.getByText('3 racks · 1 at 80% or above')).toBeInTheDocument()
  })
  it('sorts by name in natural order and searches', async () => {
    renderAt('/monitoring/power', handlers)
    const table = await rackTable()
    await userEvent.selectOptions(screen.getByLabelText('Sort racks'), 'name')
    expect(within(table).getAllByRole('link').map(a => a.textContent)).toEqual(['Rak4-RW', 'Rak5-DRI', 'Rak17-RW'])
    await userEvent.type(screen.getByLabelText('Search racks'), 'rak5')
    expect(within(table).getAllByRole('link').map(a => a.textContent)).toEqual(['Rak5-DRI'])
    await userEvent.type(screen.getByLabelText('Search racks'), 'zzz')
    expect(screen.getByText('No racks match your search and status.')).toBeInTheDocument()
  })
  it('opens a rack to its servers and names the unread ones in one row, with the reason', async () => {
    renderAt('/monitoring/power', handlers)
    const table = await rackTable()
    expect(calls.some(c => c.includes('rack_id='))).toBe(false)
    const open = within(table).getByRole('button', { name: 'Servers in Rak4-RW' })
    expect(open).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(open)
    expect(open).toHaveAttribute('aria-expanded', 'true')
    const one = (await within(table).findByRole('link', { name: 'srv-01' })).closest('tr')!
    expect(cells(one).slice(1, 4)).toEqual(['0.70 A', '0.50 A', '1.20 A'])
    const two = within(table).getByRole('link', { name: 'srv-02' }).closest('tr')!
    expect(cells(two).slice(1, 4)).toEqual(['0.40 A', '—', '—'])
    expect(within(table).getByRole('link', { name: 'srv-03' }).closest('p')).toHaveTextContent('Reports power but no current: srv-03')
    expect(within(table).getByRole('link', { name: 'srv-04' }).closest('p')).toHaveTextContent('No reading: srv-04')
    await userEvent.click(open)
    expect(within(table).queryByRole('link', { name: 'srv-01' })).not.toBeInTheDocument()
  })
  const fact = (name: string) => screen.getByText(name, { selector: 'dt' }).closest('div')!
  it('puts the latest load, power, limits and coverage above the history', async () => {
    renderAt('/monitoring/power', handlers)
    await rackTable()
    expect(fact('Total current (A+B)')).toHaveTextContent('27.20 A')
    expect(fact('Total current (A+B)')).toHaveTextContent('A 13.40 A · B 13.80 A')
    expect(fact('Power')).toHaveTextContent('5,200 W')
    expect(fact('Racks at or over limit')).toHaveTextContent('0 / 3 racks')
    expect(fact('Racks at or over limit')).toHaveTextContent('1 near limit')
    expect(fact('Servers reporting current')).toHaveTextContent('4 / 6 servers')
    expect(fact('Servers reporting current')).toHaveTextContent('66% · partial coverage')
    // Nothing to inspect, so nothing to click.
    expect(screen.queryByRole('button', { name: /Inspect/ })).not.toBeInTheDocument()
  })
  it('draws one history that switches between current and power', async () => {
    renderAt('/monitoring/power', handlers)
    const chart = await screen.findByRole('img', { name: /^Current chart/ })
    expect(fact('Average')).toHaveTextContent('27.00 A')
    expect(fact('Highest')).toHaveTextContent('28.00 A')
    chart.focus()
    await userEvent.keyboard('{End}')
    expect(screen.getByText(/28.00 A \(4 servers reporting\)/)).toBeInTheDocument()
    expect(calls.some(c => c.includes('/power/history'))).toBe(false)
    await userEvent.click(screen.getByRole('tab', { name: 'Power (W)' }))
    expect(await screen.findByRole('img', { name: /^Power chart/ })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: / chart\./ })).toHaveLength(1)
  })
  it('draws one sample as one point and says that the history is short', async () => {
    const { container } = renderAt('/monitoring/power', { ...handlers, '/api/v1/monitoring/current/history': { ...amps, buckets: amps.buckets.slice(0, 1) } })
    expect(await screen.findByText('Limited history: 1 sample')).toBeInTheDocument()
    expect(container.querySelectorAll('.chart-dot')).toHaveLength(1)
    expect(container.querySelector('.chart-line')).not.toBeInTheDocument()
  })
  const over = g({ id: 'k9', name: 'Rak9', amps: 1.44, amps_a: 0.8, amps_b: 0.64, amps_fresh: 1, rated_current_a: 1.2 })
  const names = (t: HTMLElement) => within(t).getAllByRole('link').map(a => a.textContent)
  it('filters the table from the over-limit figure, which keeps its own count', async () => {
    renderAt('/monitoring/power', { ...handlers, '/api/v1/monitoring/power': { total, sites: [], devices: null, racks: [...racks, over] } })
    const table = await rackTable()
    expect(names(table)[0]).toBe('Rak9')
    expect(within(table).getByText('120% of 1.2 A')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search racks'), 'rak5')
    await userEvent.click(screen.getByRole('button', { name: 'Inspect affected racks' }))
    expect(screen.getByLabelText('Status')).toHaveValue('over')
    expect(screen.getByLabelText('Search racks')).toHaveValue('')
    expect(names(table)).toEqual(['Rak9'])
    expect(fact('Racks at or over limit')).toHaveTextContent('1 / 4 racks')
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'no-reading')
    expect(names(table)).toEqual(['Rak17-RW'])
    expect(fact('Racks at or over limit')).toHaveTextContent('1 / 4 racks')
  })
  it('pages the filtered racks and keeps the table when the tab changes', async () => {
    const many = Array.from({ length: 23 }, (_, i) => g({ id: `r${i}`, name: `Rack ${i + 1}`, amps: 23 - i, amps_a: 1, amps_b: 1, amps_fresh: i % 2, rated_current_a: 100 }))
    renderAt('/monitoring/power', { ...handlers, '/api/v1/racks': page(), '/api/v1/monitoring/power': { total, sites: [], devices: null, racks: many } })
    await rackTable()
    expect(screen.getByText('Showing 1–10 of 23 racks')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Page 3' }))
    expect(screen.getByText('Showing 21–23 of 23 racks')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }))
    await userEvent.click(screen.getByRole('tab', { name: 'Live' }))
    expect(await screen.findByText('Showing 21–23 of 23 racks')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Rows'), '25')
    expect(screen.getByText('Showing 1–23 of 23 racks')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search racks'), 'rack 2')
    expect(screen.getByText('Showing 1–5 of 5 racks')).toBeInTheDocument()
  })
  it('keeps the last values when an update fails and says how old they are', async () => {
    let down = false
    const { client } = renderAt('/monitoring/power', { ...handlers, '/api/v1/monitoring/power': () => {
      if (down) throw new Error('offline')
      return { total, sites: [], devices: null, racks }
    } })
    const table = await rackTable()
    down = true
    await act(() => client.refetchQueries({ queryKey: ['power', 'overview'] }))
    expect(await screen.findByText(/^Update failed\. Values from /)).toBeInTheDocument()
    expect(table).toBeInTheDocument()
    expect(table).toHaveTextContent('19.20 A')
  })
  it('shows the one PSU that reports', async () => {
    renderAt('/monitoring/power', { ...handlers, '/api/v1/monitoring/power': { total: { ...total, amps_b: null }, sites: [], devices: null, racks } })
    await rackTable()
    expect(fact('Total current (A+B)')).toHaveTextContent('A 13.40 A · B —')
  })
  it('changes only the history with the range', async () => {
    renderAt('/monitoring/power', handlers)
    await rackTable()
    const latest = () => calls.filter(c => c.split('?')[0] === '/api/v1/monitoring/power').length
    const before = latest()
    await userEvent.click(screen.getByRole('tab', { name: '7 days' }))
    await waitFor(() => expect(calls.some(c => c.includes('/current/history?range=7d'))).toBe(true))
    expect(latest()).toBe(before)
  })
  it('one rack in the address narrows the chart, the table, the totals and the devices', async () => {
    const { router } = renderAt('/monitoring/power?rack=k4', { ...handlers, '/api/v1/monitoring/health': page({ device_id: 'd1', device_name: 'srv-01', site_id: 's1', site_name: 'x' }, { device_id: 'd9', device_name: 'other-rack-srv', site_id: 's1', site_name: 'x' }) })
    const table = await rackTable()
    expect(within(table).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Servers in Rak4-RW'])
    expect(await within(table).findByRole('link', { name: 'srv-01' })).toBeInTheDocument()
    expect(fact('Total current (A+B)')).toHaveTextContent('19.20 A')
    expect(fact('Limit utilization')).toHaveTextContent('96% of 20 A')
    // Only this rack's servers: a server of another rack would contradict the Rack field.
    await waitFor(() => expect(within(screen.getByLabelText('Device')).getAllByRole('option').map(o => o.textContent)).toEqual(['All devices', 'srv-01']))
    await waitFor(() => expect(calls.some(c => c.includes('/current/history') && c.includes('rack_id=k4'))).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
  })
})

describe('overview power history', () => {
  const handlers = {
    '/api/v1/overview': { alerts: { critical: 0, warning: 0, acknowledged: 0, suppressed: 0, evaluated_at: '2026-12-12T03:00:00Z', evaluation_late: false }, power: power.total, health: { ok: 1, warning: 0, critical: 0, unknown: 0, stale: 0 } },
    '/api/v1/alerts': page(), '/api/v1/monitoring/power': power, '/api/v1/monitoring/power/history': history, '/api/v1/racks': page(), '/api/v1/ipam/prefixes': page(),
    '/api/v1/monitoring/events': page({ id: 'e1', device_id: 'd1', device_name: 'srv-01', severity: 'warning', message: 'Fan lambat', occurred_at: '2026-12-12T02:00:00Z', received_at: '2026-12-12T02:00:00Z', message_id: null }),
    '/health/ready': { status: 'ready', database: 'ok', schema_version: 14, expected_schema_version: 14 }
  }
  // ADR-0014: the chart left the overview; the Live tab of Power & Energy still draws it.
  it('draws the watt chart, keeps gaps open and marks buckets with fewer servers', async () => {
    const { container } = renderAt('/monitoring/power', handlers)
    await userEvent.click(await screen.findByRole('tab', { name: 'Power (W)' }))
    const chart = await screen.findByRole('img', { name: /^Power chart/ })
    expect(container.querySelectorAll('[data-segment]')).toHaveLength(2)
    expect(container.querySelector('.chart-line-partial')).toBeInTheDocument()
    expect(screen.getByText(/Dashed line/)).toBeInTheDocument()
    chart.focus()
    await userEvent.keyboard('{Home}{ArrowRight}')
    expect(screen.getByText(/400 W \(2 servers reporting\)/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '7 days' }))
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
