import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'

let calls: { method: string; path: string; body: unknown }[] = []
const page = (...items: unknown[]) => ({ items, next_cursor: null })
const site = { id: 's1', code: 'JKT', name: 'Jakarta', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1 }
const dev = (id: string, name: string) => ({ id, name, site_id: 's1', site_code: 'JKT', lifecycle: 'active' })

function open(handlers: Record<string, unknown>) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0] as string
    const method = init.method ?? 'GET'
    calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
      permissions: ['inventory.read', 'monitoring.read', 'alerts.ack'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const v = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (v === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 201 : 200 })
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/operations/maintenance'] })} /></QueryClientProvider>)
}
afterEach(() => vi.unstubAllGlobals())

describe('maintenance editor', () => {
  it('previews scope, local start and end, duration and the suppression rule, and sends the same payload', async () => {
    open({ '/api/v1/sites': page(site), '/api/v1/devices': page(dev('d1', 'srv-01'), dev('d2', 'srv-02')), '/api/v1/maintenance-windows': page(), 'POST /api/v1/maintenance-windows': { id: 'w1' } })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Schedule maintenance' }))
    const dialog = screen.getByRole('dialog', { name: 'Schedule maintenance' })
    const preview = within(dialog).getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('Alerts are suppressed; monitoring continues.')
    expect(preview).toHaveTextContent('Duration2 h')
    await user.selectOptions(within(dialog).getByLabelText('Site'), 's1')
    expect(preview).toHaveTextContent('ScopeEntire site')
    await user.click(within(dialog).getByLabelText('Selected devices only'))
    await user.click(await within(dialog).findByLabelText('srv-02'))
    expect(preview).toHaveTextContent('Scope1 selected devicesrv-02')
    const set = async (label: string, value: string) => { const el = within(dialog).getByLabelText(label); await user.clear(el); await user.type(el, value) }
    await set('Starts', '2099-12-13T10:00')
    await set('Ends', '2099-12-14T12:30')
    expect(preview).toHaveTextContent('Starts13 Dec 2099, 10:00 GMT+7')
    expect(preview).toHaveTextContent('Ends14 Dec 2099, 12:30 GMT+7')
    expect(preview).toHaveTextContent('Duration1 d 2 h 30 min')
    await set('Ends', '2099-12-13T09:00')
    expect(preview).toHaveTextContent('Duration—')
    await set('Ends', '2099-12-13T12:00')
    await user.type(within(dialog).getByLabelText('Reason'), 'Replace PSU')
    expect(preview).toHaveTextContent('Replace PSU')
    await user.click(within(dialog).getByRole('button', { name: 'Save schedule' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toEqual({
      site_id: 's1', device_ids: ['d2'], starts_at: '2099-12-13T03:00:00.000Z', ends_at: '2099-12-13T05:00:00.000Z', reason: 'Replace PSU' }))
  })

  it('keeps the 14-day limit and asks before discarding a changed form', async () => {
    open({ '/api/v1/sites': page(site), '/api/v1/maintenance-windows': page() })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Schedule maintenance' }))
    const dialog = screen.getByRole('dialog', { name: 'Schedule maintenance' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Schedule maintenance' }))
    const again = screen.getByRole('dialog', { name: 'Schedule maintenance' })
    await user.selectOptions(within(again).getByLabelText('Site'), 's1')
    const set = async (label: string, value: string) => { const el = within(again).getByLabelText(label); await user.clear(el); await user.type(el, value) }
    await set('Starts', '2099-12-01T10:00')
    await set('Ends', '2099-12-16T10:00')
    await user.type(within(again).getByLabelText('Reason'), 'Long job')
    await user.click(within(again).getByRole('button', { name: 'Save schedule' }))
    expect(within(again).getByRole('alert')).toHaveTextContent('Maintenance cannot exceed 14 days.')
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    await user.click(within(again).getByRole('button', { name: 'Cancel' }))
    await user.click(within(again).getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
