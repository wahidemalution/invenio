import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { HardwareEvent } from '@/api/client'

const sev = ['critical', 'warning', 'ok'] as const
const event = (n: number, over: Partial<HardwareEvent> = {}): HardwareEvent => ({
  id: `v${n}`, device_id: 'd1', device_name: 'srv-01', site_id: 's1', entry_id: String(n), severity: sev[n % 3]!, severity_raw: null, message_id: `MEM${n}`,
  message: `Message ${n}`, occurred_at: '2026-12-01T03:00:00Z', received_at: '2026-12-23T04:08:00Z', ...over
})
let urls: URL[] = []
let fail = false
function stub(all: HardwareEvent[]) {
  urls = []; fail = false
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://x'), p = url.searchParams
    const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s })
    const error = (s: number) => json({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }, s)
    switch (url.pathname) {
      case '/api/v1/auth/me': return json({
        user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
        session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
        permissions: ['inventory.read', 'monitoring.read'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
      })
      case '/api/v1/meta': return json({ display_timezone: 'Asia/Jakarta' })
      case '/api/v1/sites': return json({ items: [{ id: 's1', code: 'LAB', name: 'Lab' }, { id: 's2', code: 'DCI', name: 'Dci' }], next_cursor: null })
      case '/api/v1/monitoring/health': return json({ items: [{ device_id: 'd1', device_name: 'srv-01', site_id: 's1' }, { device_id: 'd2', device_name: 'srv-02', site_id: 's2' }].filter(d => !p.get('site_id') || d.site_id === p.get('site_id')), next_cursor: null })
      case '/api/v1/monitoring/events': {
        urls.push(url)
        if (fail) return error(500)
        const scoped = all.filter(e => (!p.get('q') || e.message.includes(p.get('q')!)) && (!p.get('device_id') || e.device_id === p.get('device_id')))
        const hit = scoped.filter(e => !p.get('severity') || e.severity === p.get('severity'))
        const size = Number(p.get('limit')), page = Number(p.get('page'))
        const counts = { critical: 0, warning: 0, ok: 0, unknown: 0 }
        for (const e of scoped) counts[e.severity]++
        return json({ items: hit.slice((page - 1) * size, page * size), next_cursor: null, total: hit.length, counts })
      }
    }
    return error(404)
  }))
}
function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}
const many = (n: number) => Array.from({ length: n }, (_, i) => event(i + 1))
const last = () => urls.at(-1)!.searchParams
const rows = () => within(screen.getByRole('table', { name: 'Hardware events' })).getAllByRole('row').slice(1)
const quick = () => within(screen.getByRole('group', { name: 'Severity' }))
beforeEach(() => vi.unstubAllGlobals())

describe('event log', () => {
  it.each([[1, 1, 'Showing 1–1 of 1 event', 0], [15, 15, 'Showing 1–15 of 15 events', 0], [16, 15, 'Showing 1–15 of 16 events', 2], [31, 15, 'Showing 1–15 of 31 events', 3]])('%i events: %i rows on the first page', async (n, count, text, pages) => {
    stub(many(n))
    renderAt('/monitoring/events')
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(rows()).toHaveLength(count)
    expect(screen.queryAllByRole('button', { name: /^Page / })).toHaveLength(pages)
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()
  })
  it('numbers rows on across pages and names both times', async () => {
    stub(many(20))
    renderAt('/monitoring/events')
    await screen.findByText('Showing 1–15 of 20 events')
    expect(last().get('sort')).toBe('event_desc')
    expect(screen.getByRole('columnheader', { name: 'Event time' })).toHaveAttribute('aria-sort', 'descending')
    expect(screen.getByRole('columnheader', { name: 'Received' })).not.toHaveAttribute('aria-sort')
    const first = rows()[0]!
    for (const text of ['1 Dec 2026', '10:00 GMT+7', 'LAB', 'MEM1', '23 Dec 2026', '11:08 GMT+7']) expect(first).toHaveTextContent(text)
    expect(within(first).getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    await screen.findByText('Showing 16–20 of 20 events')
    expect(within(rows()[0]!).getAllByRole('cell')[0]).toHaveTextContent('16')
  })
  it('severity buttons filter from page 1 and keep every count', async () => {
    stub(many(45))
    renderAt('/monitoring/events?page=2')
    await screen.findByText('Showing 16–30 of 45 events')
    expect(quick().getByRole('button', { name: 'All events 45' })).toHaveAttribute('aria-pressed', 'true')
    expect(quick().queryByRole('button', { name: /Unknown/ })).not.toBeInTheDocument()
    await userEvent.click(quick().getByRole('button', { name: 'Critical 15' }))
    expect(await screen.findByText('Showing 1–15 of 15 events')).toBeInTheDocument()
    expect(quick().getByRole('button', { name: 'Critical 15' })).toHaveAttribute('aria-pressed', 'true')
    expect(quick().getByRole('button', { name: 'All events 45' })).toHaveAttribute('aria-pressed', 'false')
  })
  it('sends search, device, dates, time basis and sort, and resets them all', async () => {
    stub(many(20))
    const router = renderAt('/monitoring/events')
    await screen.findByText('Showing 1–15 of 20 events')
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument()
    await screen.findByRole('option', { name: 'srv-02' })
    await userEvent.selectOptions(screen.getByLabelText('Device'), 'd1')
    await userEvent.selectOptions(screen.getByLabelText('Date range'), '168')
    await waitFor(() => expect(last().get('last_hours')).toBe('168'))
    expect(last().get('device_id')).toBe('d1')
    await userEvent.selectOptions(screen.getByLabelText('Filter dates by'), 'received')
    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'received_asc')
    await waitFor(() => expect(last().get('sort')).toBe('received_asc'))
    expect(last().get('time')).toBe('received')
    expect(screen.getByRole('columnheader', { name: 'Received' })).toHaveAttribute('aria-sort', 'ascending')
    // A device of another site cannot stay selected.
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's2')
    await waitFor(() => expect(last().get('site_id')).toBe('s2'))
    expect(last().get('device_id')).toBeNull()
    await userEvent.type(screen.getByLabelText('Search events'), 'nothing')
    expect(await screen.findByText('No events match your filters.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
    expect(await screen.findByText('Showing 1–15 of 20 events')).toBeInTheDocument()
    expect(router.state.location.search).toBe('')
    expect(screen.getByLabelText('Search events')).toHaveValue('')
  })
  it('today and a custom range are days of the display zone; a reversed range asks nothing', async () => {
    stub(many(1))
    renderAt('/monitoring/events')
    await screen.findByText('Showing 1–1 of 1 event')
    await userEvent.selectOptions(screen.getByLabelText('Date range'), 'today')
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
    await waitFor(() => expect([last().get('from'), last().get('to')]).toEqual([today, today]))
    await userEvent.selectOptions(screen.getByLabelText('Date range'), 'custom')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-05' } })
    await waitFor(() => expect(last().get('from')).toBe('2026-12-05'))
    const asked = urls.length
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } })
    expect(await screen.findByText('End date is before the start date.')).toBeInTheDocument()
    expect(urls).toHaveLength(asked)
  })
  it('opens the whole event in a panel and returns the focus', async () => {
    stub([event(1, { occurred_at: null, severity_raw: 'Non-recoverable', message: '<b>Bold</b> claim' })])
    renderAt('/monitoring/events')
    const open = await screen.findByRole('button', { name: 'View event details: srv-01 MEM1' })
    await userEvent.click(open)
    const d = within(await screen.findByRole('dialog', { name: 'Event details' }))
    expect(d.getByText('<b>Bold</b> claim')).toBeInTheDocument()
    expect(d.getByRole('list', { name: 'Event fields' })).toHaveTextContent('Event time—')
    expect(d.getByText('23 Dec 2026, 11:08 GMT+7')).toBeInTheDocument()
    expect(d.getByText('Non-recoverable')).toBeInTheDocument()
    expect(d.getByRole('link', { name: 'Open device' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(open).toHaveFocus()
  })
  it('refresh goes to page 1 with the same filters; an error offers a retry', async () => {
    stub(many(40))
    renderAt('/monitoring/events?page=2&sort=event_asc')
    await screen.findByText('Showing 16–30 of 40 events')
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('Showing 1–15 of 40 events')
    expect(last().get('sort')).toBe('event_asc')
    fail = true
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
  it('an empty log says so, and an old page number goes to the last page', async () => {
    stub([])
    renderAt('/monitoring/events')
    expect(await screen.findByText(/No hardware events recorded/)).toBeInTheDocument()
    stub(many(20))
    renderAt('/monitoring/events?page=9')
    expect(await screen.findByText('Showing 16–20 of 20 events')).toBeInTheDocument()
  })
})
