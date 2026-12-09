import { describe, expect, it, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from './router'
import { navItems } from './navigation'

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}

function mockFetch(handlers: Record<string, { status: number; body: unknown } | 'network'>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const h = handlers[input]
    if (!h || h === 'network') throw new TypeError('network')
    return new Response(JSON.stringify(h.body), { status: h.status, headers: { 'Content-Type': 'application/json' } })
  }))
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
    expect(await screen.findByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/overview')
    const nav = screen.getByRole('navigation', { name: 'Navigasi utama' })
    for (const item of navItems) {
      expect(within(nav).getByRole('link', { name: item.label })).toHaveAttribute('href', item.to)
    }
  })

  it('every nav route resolves to a page, not the 404 view', async () => {
    mockFetch({})
    for (const item of navItems.filter(i => i.to !== '/overview')) {
      renderAt(item.to)
      expect(await screen.findByRole('heading', { level: 1, name: item.label })).toBeInTheDocument()
      expect(screen.getByText(new RegExp(`milestone ${item.milestone}`))).toBeInTheDocument()
      cleanup()
    }
  })

  it('shows not-found for unknown routes', async () => {
    mockFetch({})
    renderAt('/nope')
    expect(await screen.findByRole('heading', { name: 'Halaman tidak tersedia' })).toBeInTheDocument()
  })

  it('toggles theme and keeps it for the session', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Gunakan tema gelap' }))
    expect(document.documentElement).toHaveClass('dark')
    expect(sessionStorage.getItem('invenio.theme')).toBe('dark')
    await user.click(screen.getByRole('button', { name: 'Gunakan tema terang' }))
    expect(document.documentElement).not.toHaveClass('dark')
  })

  it('opens search with Ctrl+K and filters menus', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const user = userEvent.setup()
    await screen.findByRole('heading', { level: 1 })
    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Cari di workspace' })
    await user.type(within(dialog).getByRole('searchbox'), 'rack')
    expect(within(dialog).getByRole('link', { name: /Rack/ })).toHaveAttribute('href', '/infrastructure/racks')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('overview system status', () => {
  it('shows loading, then real readiness data', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    expect(screen.getByText('Memeriksa status sistem…')).toBeInTheDocument()
    const table = await screen.findByRole('table', { name: 'Status sistem' })
    expect(within(table).getByText('Terhubung')).toBeInTheDocument()
    expect(within(table).getByText('1 / 1')).toBeInTheDocument()
  })

  it('renders a 503 readiness body as data, not as an error', async () => {
    mockFetch({
      '/health/ready': { status: 503, body: { ...ready, status: 'not_ready', database: 'schema_outdated', schema_version: 0 } },
      '/api/v1/meta': { status: 200, body: meta }
    })
    renderAt('/overview')
    expect(await screen.findByText('Skema perlu migrasi')).toBeInTheDocument()
  })

  it('shows an error state with retry when the API is unreachable', async () => {
    mockFetch({ '/health/ready': 'network', '/api/v1/meta': 'network' })
    renderAt('/overview')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Server tidak dapat dihubungi.')
    expect(within(alert).getByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
  })

  it('never renders zero for metrics that have no data yet', async () => {
    mockFetch({ '/health/ready': { status: 200, body: ready }, '/api/v1/meta': { status: 200, body: meta } })
    renderAt('/overview')
    const stats = await screen.findByLabelText('Ringkasan metrik')
    expect(within(stats).queryByText('0')).not.toBeInTheDocument()
    expect(within(stats).getAllByText('—')).toHaveLength(4)
  })
})
