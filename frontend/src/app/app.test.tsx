import { describe, expect, it, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { built, routes } from './router'
import { navItems } from './navigation'
import { safeNext } from '@/features/auth/LoginPage'
import { formatTime } from '@/lib/time'

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}

type Reply = { status: number; body?: unknown }
type Handler = Reply | 'network' | ((init: RequestInit) => Reply)

const allPerms: { permission: string; all_sites: boolean; site_ids: string[] }[] = ['inventory.read', 'credentials.manage', 'monitoring.read', 'users.manage', 'audit.read', 'system.read'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
function meBody(over: { must_change_password?: boolean; mfa_pending?: boolean; permissions?: typeof allPerms } = {}) {
  return {
    user: { id: 'u1', username: 'admin', display_name: 'Admin Satu', must_change_password: over.must_change_password ?? false, mfa_enabled: false },
    session: { mfa_verified: !over.mfa_pending, mfa_pending: over.mfa_pending ?? false, idle_expires_at: '2026-12-09T03:30:00Z', absolute_expires_at: '2026-12-09T15:00:00Z', reauth_at: null },
    csrf_token: 'csrf-123',
    permissions: over.mfa_pending ? [] : over.permissions ?? allPerms
  }
}

/** Keys are "PATH" (GET) or "METHOD PATH". /auth/me defaults to a signed-in admin. */
function mockFetch(handlers: Record<string, Handler>) {
  const all: Record<string, Handler> = { '/api/v1/auth/me': { status: 200, body: meBody() }, ...handlers }
  const fn = vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    const h = all[method === 'GET' ? input : `${method} ${input}`]
    if (!h || h === 'network') throw new TypeError('network')
    const r = typeof h === 'function' ? h(init) : h
    if (r.status === 204) return new Response(null, { status: 204 })
    return new Response(JSON.stringify(r.body ?? null), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

const ready = { status: 'ready', database: 'ok', schema_version: 1, expected_schema_version: 1 }
const meta = { api_version: 'v1', app_version: 'test', environment: 'test', display_timezone: 'Asia/Jakarta', server_time: '2026-12-09T03:00:00Z' }

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})

describe('app shell', () => {
  it('redirects / to overview and renders every navigation entry', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    const router = renderAt('/')
    expect(await screen.findByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/overview')
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    for (const item of navItems.filter(i => !i.hidden)) {
      expect(within(nav).getByRole('link', { name: item.label })).toHaveAttribute('href', item.to)
    }
  })

  it('shows only the screens the owner uses, in order (ADR-0014, monitoring restored)', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).getAllByRole('link').map(a => a.textContent)).toEqual([
      'Overview', 'Racks', 'Devices', 'IP Networks', 'Alerts', 'Health', 'Power & Thermal',
      'Energy Reports', 'Event Log', 'Sites & Rooms', 'Device Types',
      'My Account', 'Users', 'Audit', 'Collectors & Credentials', 'Credential Vault', 'System'
    ])
    for (const label of ['Connections', 'IP Addresses', 'VLANs & VRFs', 'Maintenance Windows']) {
      expect(within(nav).queryByRole('link', { name: label })).not.toBeInTheDocument()
    }
  })

  it('keeps hidden screens reachable by URL with their title', async () => {
    mockFetch({})
    renderAt('/infrastructure/connections')
    expect(await screen.findByRole('heading', { level: 1, name: 'Connections' })).toBeInTheDocument()
  })

  it('lists only screens that exist, and no power control (ADR-0012)', async () => {
    expect(navItems.filter(i => !built.has(i.to)).map(i => i.label)).toEqual([])
    mockFetch({})
    renderAt('/operations/power-actions')
    expect(await screen.findByRole('heading', { name: 'Page unavailable' })).toBeInTheDocument()
  })

  it('every nav route resolves to a page, not the 404 view', async () => {
    mockFetch({})
    for (const item of navItems.filter(i => !built.has(i.to))) {
      renderAt(item.to)
      expect(await screen.findByRole('heading', { level: 1, name: item.label })).toBeInTheDocument()
      expect(screen.getByText(new RegExp(`milestone ${item.milestone}`))).toBeInTheDocument()
      cleanup()
    }
  })

  it('shows not-found for unknown routes', async () => {
    mockFetch({})
    renderAt('/nope')
    expect(await screen.findByRole('heading', { name: 'Page unavailable' })).toBeInTheDocument()
  })

  it('toggles theme and keeps it for the session', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Switch to dark theme' }))
    expect(document.documentElement).toHaveClass('dark')
    expect(sessionStorage.getItem('invenio.theme')).toBe('dark')
    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }))
    expect(document.documentElement).not.toHaveClass('dark')
  })

  it('opens search with Ctrl+K and filters menus', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const user = userEvent.setup()
    await screen.findByRole('heading', { level: 1 })
    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Search workspace' })
    await user.type(within(dialog).getByRole('searchbox'), 'rack')
    expect(within(dialog).getByRole('link', { name: /Racks/ })).toHaveAttribute('href', '/infrastructure/racks')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('overview system status', () => {
  it('shows loading, then real readiness data', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    expect(await screen.findByText('Checking system status…')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'System status' })
    expect(within(table).getByText('Connected')).toBeInTheDocument()
    expect(within(table).getByText('1 / 1')).toBeInTheDocument()
  })

  it('renders a 503 readiness body as data, not as an error', async () => {
    mockFetch({
      '/health/ready': { status: 503, body: { ...ready, status: 'not_ready', database: 'schema_outdated', schema_version: 0 } },
      '/api/v1/meta': { status: 200, body: meta }
    })
    renderAt('/overview')
    expect(await screen.findByText('Migration required')).toBeInTheDocument()
  })

  it('shows an error state with retry when the API is unreachable', async () => {
    mockFetch({ '/health/ready': 'network', '/api/v1/meta': 'network' })
    renderAt('/overview')
    const alert = (await screen.findByText(/^System status could not be loaded/)).closest<HTMLElement>('[role="alert"]')!
    expect(alert).toHaveTextContent('Unable to reach the server.')
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('never renders zero for metrics that have no data yet', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const stats = await screen.findByLabelText('Key metrics')
    expect(within(stats).queryByText('0')).not.toBeInTheDocument()
    expect(within(stats).getAllByText('—')).toHaveLength(4)
  })
})

describe('authentication', () => {
  it('sends signed-out users to /login and keeps the destination', async () => {
    mockFetch({ '/api/v1/auth/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'x', request_id: 'r' } } } })
    const router = renderAt('/settings/account')
    expect(await screen.findByRole('heading', { name: 'Sign in to your workspace' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toBe('?next=%2Fsettings%2Faccount')
  })

  it('logs in and lands on the requested page', async () => {
    let signedIn = false
    mockFetch({
      '/api/v1/auth/me': () => signedIn ? { status: 200, body: meBody() } : { status: 401 },
      'POST /api/v1/auth/login': init => {
        const body = JSON.parse(String(init.body)) as { username: string; password: string }
        if (body.password !== 'FAKE_PASSWORD_1x') return { status: 401, body: { error: { code: 'invalid_credentials', message: 'x', request_id: 'r' } } }
        signedIn = true
        return { status: 200, body: { mfa_required: false, must_change_password: false, csrf_token: 'csrf-123' } }
      },
      '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta }
    })
    const router = renderAt('/login?next=%2Fsettings%2Faccount')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Username'), 'admin')
    await user.type(screen.getByLabelText('Password'), 'wrong-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect username or password')
    await user.clear(screen.getByLabelText('Password'))
    await user.type(screen.getByLabelText('Password'), 'FAKE_PASSWORD_1x')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'My Account' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/settings/account')
  })

  it('asks for the second factor when the session is MFA-pending', async () => {
    mockFetch({ '/api/v1/auth/me': { status: 200, body: meBody({ mfa_pending: true }) } })
    const router = renderAt('/overview')
    expect(await screen.findByRole('heading', { name: 'Two-step verification' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
  })

  it('forces a password change before the workspace', async () => {
    mockFetch({ '/api/v1/auth/me': { status: 200, body: meBody({ must_change_password: true }) } })
    const router = renderAt('/overview')
    expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/ganti-password')
  })

  it('hides admin pages from users without the permission', async () => {
    mockFetch({
      '/api/v1/auth/me': { status: 200, body: meBody({ permissions: [{ permission: 'inventory.read', all_sites: false, site_ids: ['s1'] }] }) },
      '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta }
    })
    renderAt('/settings/users')
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).queryByRole('link', { name: 'Users' })).not.toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'Audit' })).not.toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'My Account' })).toBeInTheDocument()
  })

  it('logs out with the CSRF token and returns to /login', async () => {
    let signedIn = true
    const fetchMock = mockFetch({
      '/api/v1/auth/me': () => signedIn ? { status: 200, body: meBody() } : { status: 401 },
      'POST /api/v1/auth/logout': () => { signedIn = false; return { status: 204 } },
      '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta }
    })
    const router = renderAt('/overview')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Admin Satu/ }))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in to your workspace' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/v1/auth/logout' && init?.method === 'POST')
    expect((call?.[1]?.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-123')
  })

  it('accepts only same-app redirect targets', () => {
    expect(safeNext('/settings/users')).toBe('/settings/users')
    for (const bad of [null, '', 'https://evil.example', '//evil.example', '/\\evil.example', '/login']) {
      expect(safeNext(bad)).toBe('/overview')
    }
  })
})

describe('English locale (ADR-0015)', () => {
  it('formats instants in en-GB: day first, English month, 24-hour clock, display zone kept', () => {
    const text = formatTime('2026-12-01T13:05:00Z', 'Asia/Jakarta')
    expect(text).toMatch(/^1 Dec 2026/)
    expect(text).toContain('20:05')
    expect(text).not.toMatch(/Des|PM/)
    expect(formatTime(null)).toBe('—')
  })
})
