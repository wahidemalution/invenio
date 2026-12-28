import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'

const PASSWORD = 'FAKE_PASSWORD_temp_123'
let calls: { method: string; path: string; body: unknown }[] = []

function open() {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0] as string
    const method = init.method ?? 'GET'
    calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
      permissions: [{ permission: 'users.manage', all_sites: true, site_ids: [] }]
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    if (path === '/api/v1/users' && method === 'GET') return new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 })
    if (path === '/api/v1/users' && method === 'POST') return new Response(JSON.stringify({ id: 'u2' }), { status: 201 })
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/settings/users'] })} /></QueryClientProvider>)
}
afterEach(() => vi.unstubAllGlobals())

describe('create user editor', () => {
  it('previews name and username, never the temporary password, and sends the same payload', async () => {
    open()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog', { name: 'Add user' })
    const preview = within(dialog).getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('Roles are granted after the account is created.')
    await user.type(within(dialog).getByLabelText('Username'), 'New.Viewer ')
    await user.type(within(dialog).getByLabelText('Display name'), 'New Viewer')
    await user.type(within(dialog).getByLabelText('Temporary password'), PASSWORD)
    expect(preview).toHaveTextContent('Display nameNew Viewer')
    expect(preview).toHaveTextContent('Usernamenew.viewer')
    expect(preview.textContent).not.toContain('FAKE_PASSWORD')
    const labels = [...document.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label')).join(' ')
    expect(labels).not.toContain('FAKE_PASSWORD')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(calls.find(c => c.method === 'POST')?.body).toEqual({ username: 'new.viewer', display_name: 'New Viewer', temporary_password: PASSWORD })
  })

  it('a typed password alone makes the form ask before closing', async () => {
    open()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add user' }))
    const dialog = screen.getByRole('dialog', { name: 'Add user' })
    await user.type(within(dialog).getByLabelText('Temporary password'), PASSWORD)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Discard your changes?')
    await user.click(within(dialog).getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(calls.some(c => c.method === 'POST')).toBe(false)
  })
})
