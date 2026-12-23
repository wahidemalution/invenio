import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'

const event = (id: number, over = {}) => ({
  id, occurred_at: '2026-12-01T03:00:00Z', actor_user_id: null, actor_username: `actor-${id}`, action: 'auth.login', entity_type: null, entity_id: null,
  site_id: null, result: 'success', request_id: null, ip: '192.0.2.1', details: {}, ...over
})
let urls: URL[] = []
/** 45 events; a search finds 3, a date finds none. */
function stub(status = 200) {
  urls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://x')
    const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s })
    if (url.pathname === '/api/v1/auth/me') return json({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null },
      csrf_token: 't', permissions: [{ permission: 'audit.read', all_sites: true, site_ids: [] }]
    })
    if (url.pathname === '/api/v1/meta') return json({ display_timezone: 'Asia/Jakarta' })
    if (url.pathname !== '/api/v1/audit') return json({ error: { code: 'not_found', message: 'x', request_id: 'r' } }, 404)
    urls.push(url)
    if (status !== 200) return json({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }, status)
    const p = url.searchParams, total = p.get('from') ? 0 : p.get('q') ? 3 : 45
    const size = Number(p.get('limit')), page = Number(p.get('page'))
    return json({ items: Array.from({ length: Math.max(0, Math.min(size, total - (page - 1) * size)) }, (_, i) => event((page - 1) * size + i + 1, { details: { name: 'rack-x', rack_id: 'hidden' } })), next_cursor: null, total })
  }))
}
function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}
const last = () => urls.at(-1)!.searchParams
beforeEach(() => vi.unstubAllGlobals())

describe('audit log', () => {
  it('shows 20 per page with page numbers, and keeps the page in the address', async () => {
    stub()
    const router = renderAt('/settings/audit')
    expect(await screen.findByText('Showing 1–20 of 45 events')).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: 'Audit trail' })).getAllByRole('row')).toHaveLength(21)
    expect(screen.getAllByText('name: rack-x')[0]).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Page 3' }))
    expect(await screen.findByText('Showing 41–45 of 45 events')).toBeInTheDocument()
    expect(screen.getByText('actor-41')).toBeInTheDocument()
    expect(router.state.location.search).toBe('?page=3')
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument()
  })
  it('searches from page 1, by the action names on screen as well', async () => {
    stub()
    renderAt('/settings/audit?page=2')
    await screen.findByText('Showing 21–40 of 45 events')
    await userEvent.type(screen.getByLabelText('Search events'), 'user dis')
    expect(await screen.findByText('Showing 1–3 of 3 events')).toBeInTheDocument()
    expect(last().get('q')).toBe('user dis')
    expect(last().getAll('q_action')).toEqual(['users.disable'])
    expect(last().get('page')).toBe('1')
  })
  it('filters by date, explains an empty result, and clears', async () => {
    stub()
    renderAt('/settings/audit')
    await screen.findByText('Showing 1–20 of 45 events')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-02' } })
    expect(await screen.findByText('No events match your search or dates.')).toBeInTheDocument()
    expect(last().get('from')).toBe('2026-12-02')
    const asked = urls.length
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } })
    expect(await screen.findByText('End date is before the start date.')).toBeInTheDocument()
    expect(urls).toHaveLength(asked)
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('Showing 1–20 of 45 events')).toBeInTheDocument()
    expect(screen.getByLabelText('From')).toHaveValue('')
  })
  it('goes to the last page when the address is old, and offers a retry on error', async () => {
    stub()
    renderAt('/settings/audit?page=9')
    expect(await screen.findByText('Showing 41–45 of 45 events')).toBeInTheDocument()
    stub(500)
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument())
    expect(screen.getByLabelText('Search events')).toBeInTheDocument()
  })
})
