import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import { readText, sortRacksByAmps } from '@/features/power/power'

const permissions = ['inventory.read', 'monitoring.read'].map(permission => ({ permission, all_sites: true, site_ids: [] }))
const page = (...items: unknown[]) => ({ items, next_cursor: null })
const sites = [{ id: 's1', code: 'TVI', name: 'TVI Bogor', timezone: 'Asia/Jakarta' }]
const group = (over: Record<string, unknown>) => ({ id: null, name: '', watts: null, fresh: 0, monitored: 0, total: 0, amps: null, amps_fresh: 0, open_alerts: 0, ...over })

function renderOverview(power: unknown) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('EventSource', class { close() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = input.split('?')[0] as string
    const known: Record<string, unknown> = {
      '/api/v1/auth/me': { user: { id: 'u1', username: 'noc', display_name: 'NOC', must_change_password: false, mfa_enabled: false },
        session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-16T10:00:00Z', absolute_expires_at: '2026-12-16T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions },
      '/api/v1/meta': { display_timezone: 'Asia/Jakarta' }, '/api/v1/sites': page(...sites), '/api/v1/monitoring/power': power,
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
beforeEach(() => { vi.unstubAllGlobals(); cleanup() })

const r1 = { ...group({ id: 'r1', name: 'A01', amps: 7.5, amps_fresh: 2, total: 3, open_alerts: 1, watts: 1500, fresh: 2, monitored: 3 }), site_id: 's1' }
const r2 = { ...group({ id: 'r2', name: 'B02', amps: null, amps_fresh: 0, total: 3 }), site_id: 's1' }
const r3 = { ...group({ id: 'r3', name: 'C03', amps: 3.2, amps_fresh: 1, total: 1 }), site_id: 's1' }

describe('rack ampere helpers', () => {
  it('sorts racks by ampere, highest first, unread racks last', () => {
    expect(sortRacksByAmps([r2, r3, r1]).map(r => r.name)).toEqual(['A01', 'C03', 'B02'])
  })
  it('says how many servers were read', () => {
    expect(readText(r1)).toBe('2 dari 3 server terbaca')
    expect(readText(r2)).toBe('0 dari 3 server terbaca')
  })
})

describe('overview leads with ampere per rack (ADR-0014)', () => {
  const power = { total: group({ amps: 10.7, amps_fresh: 3, total: 7, watts: 1900, fresh: 3, monitored: 7, open_alerts: 1 }), sites: [], racks: [r2, r1, r3], devices: null }

  it('lists racks by measured ampere with read count and issues', async () => {
    renderOverview(power)
    const table = await screen.findByRole('table', { name: 'Ampere per rack' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => within(r).getByRole('link').textContent)).toEqual(['A01', 'C03', 'B02'])
    expect(within(rows[0]!).getByRole('link')).toHaveAttribute('href', '/infrastructure/racks/r1')
    expect(rows[0]).toHaveTextContent('7,5 A')
    expect(rows[0]).toHaveTextContent('2 dari 3 server terbaca')
    expect(rows[0]).toHaveTextContent('1 issue')
    expect(rows[2]).toHaveTextContent('—')
    expect(rows[2]).toHaveTextContent('0 dari 3 server terbaca')
    expect(rows[2]).toHaveTextContent('Tidak ada')
  })

  it('shows measured current, not watts, as the headline number', async () => {
    renderOverview(power)
    const stats = await screen.findByLabelText('Ringkasan metrik')
    const amps = await within(stats).findByText('Arus terpantau')
    const stat = amps.closest('a')!
    expect(stat).toHaveTextContent('10,7 A')
    expect(stat).toHaveTextContent('3 dari 7 server terbaca')
    expect(screen.queryByText('Daya terpantau')).not.toBeInTheDocument()
  })

  it('says so when no rack holds a server', async () => {
    renderOverview({ ...power, racks: [] })
    expect(await screen.findByText('Belum ada server di rack.')).toBeInTheDocument()
  })
})
