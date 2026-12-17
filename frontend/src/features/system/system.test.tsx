import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import { ageText, backupView, channelView, dayText, errorCodeText, formatBytes, storageView } from './system'

const now = Date.parse('2026-12-14T12:00:00Z')
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
const run = (over = {}) => ({ started_at: ago(61), finished_at: ago(60), status: 'ok' as const, file_name: 'dcim-20261214T110000Z.dump.age', size_bytes: 289298, schema_version: 16, error_code: null, removed: false, ...over })
const failed = { status: 'failed' as const, file_name: null, size_bytes: null, error_code: 'write_failed' }

describe('system helpers', () => {
  it('judges backups like the alert rule', () => {
    expect(backupView({ last_good_backup_at: ago(60), backups: [run()] }, now)).toEqual({ tone: 'healthy', label: 'Healthy', age: '1 hour ago' })
    expect(backupView({ last_good_backup_at: ago(60 * 27), backups: [run()] }, now).label).toBe('Overdue')
    expect(backupView({ last_good_backup_at: ago(60), backups: [run({ status: 'running' }), run(failed), run()] }, now).tone).toBe('warning')
    expect(backupView({ last_good_backup_at: null, backups: [] }, now)).toEqual({ tone: 'unknown', label: 'No backup yet', age: 'Never' })
    expect(backupView({ last_good_backup_at: null, backups: [run(failed)] }, now).tone).toBe('critical')
  })
  it('does not trust an old disk measurement', () => {
    const v = (free: number, min = 1) => storageView({ volume: 'database', total_bytes: 100, free_bytes: free, checked_at: ago(min) }, now)
    expect([v(40).tone, v(14).tone, v(6).tone, v(6, 30).tone]).toEqual(['healthy', 'warning', 'critical', 'unknown'])
  })
  it('shows a failing channel until it works again', () => {
    const c = (over = {}) => channelView({ channel: 'webhook', enabled: true, target: 'x', min_severity: 'warning', pending: 0, last_success_at: null, last_failure_at: null, last_error: null, ...over })
    expect(c({ enabled: false }).label).toBe('Disabled')
    expect(c().label).toBe('Enabled, never sent')
    expect(c({ last_success_at: ago(9), last_failure_at: ago(3) }).tone).toBe('critical')
    expect(c({ last_success_at: ago(2), last_failure_at: ago(3) }).tone).toBe('healthy')
  })
  it('formats sizes, ages and codes', () => {
    expect(formatBytes(289298)).toBe('282.5 KB')
    expect(formatBytes(0)).toBe('0 B')
    expect(dayText('2026-12-01')).toBe('1 Dec 2026')
    expect([ageText(0), ageText(60_000), ageText(5 * 60_000), ageText(3600_000), ageText(47 * 3600_000), ageText(72 * 3600_000)])
      .toEqual(['Just now', '1 minute ago', '5 minutes ago', '1 hour ago', '47 hours ago', '3 days ago'])
    expect(errorCodeText('http_403')).toBe('Rejected by destination (code 403)')
    expect(errorCodeText('sesuatu_baru')).toBe('sesuatu_baru')
  })
})

const status = (over = {}) => ({
  schema_version: 16, database_bytes: 5_000_000, last_good_backup_at: new Date(Date.now() - 3600_000).toISOString(), backups: [run(failed), run({ started_at: ago(99) })],
  storage: [{ volume: 'database', total_bytes: 1000, free_bytes: 780, checked_at: new Date().toISOString() }],
  processes: [{ owner: 'abc-1', role: 'worker', started_at: ago(60), last_seen_at: new Date().toISOString(), alive: true }], poll_lag_seconds: 0, polls_overdue: 0, alerts_checked_at: null,
  samples: { oldest_day: '2026-12-01', today_ready: true, tomorrow_ready: true },
  channels: [{ channel: 'webhook', enabled: true, target: 'hook.example', min_severity: 'warning', pending: 0, last_success_at: null, last_failure_at: null, last_error: null },
    { channel: 'email', enabled: false, target: null, min_severity: 'warning', pending: 0, last_success_at: null, last_failure_at: null, last_error: null }], ...over
})

function open(permissions: string[], handlers: Record<string, () => Response>) {
  const calls: string[] = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${url.split('?')[0]}`
    calls.push(key)
    if (key === 'GET /api/v1/auth/me') return Response.json({
      user: { id: 'u1', username: 'ops', display_name: 'Ops', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: ago(-60), absolute_expires_at: ago(-600), reauth_at: null }, csrf_token: 't',
      permissions: permissions.map(permission => ({ permission, all_sites: true, site_ids: [] }))
    })
    if (key === 'GET /api/v1/meta') return Response.json({ display_timezone: 'Asia/Jakarta' })
    return handlers[key]?.() ?? Response.json({ error: { code: 'not_found', message: 'x', request_id: 'r' } }, { status: 404 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/settings/system'] })} /></QueryClientProvider>)
  return calls
}

describe('system page', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(cleanup)

  it('names the failed backup, the missing collector and the channels', async () => {
    open(['system.read'], { 'GET /api/v1/system/status': () => Response.json(status()) })
    const sum = await screen.findByRole('group', { name: 'System summary' })
    expect(sum).toHaveTextContent('1 hour ago')
    expect(sum).toHaveTextContent('Last attempt failed')
    expect(sum).toHaveTextContent('Collector not running')
    expect(screen.getByRole('table', { name: 'Backup history' })).toHaveTextContent('Could not write file; check disk space')
    const ch = screen.getByRole('table', { name: 'Notification channels' })
    expect(ch).toHaveTextContent('hook.example')
    // Reading is not managing.
    expect(within(ch).queryByRole('button')).not.toBeInTheDocument()
  })

  it('sends a test message and reports the real result', async () => {
    let polls = 0
    const t = (over: object) => Response.json({ id: '7', channel: 'webhook', status: 'pending', last_error: null, ...over })
    open(['system.read', 'system.manage'], {
      'GET /api/v1/system/status': () => Response.json(status()),
      'POST /api/v1/system/notifications/test': () => t({}),
      'GET /api/v1/system/notifications/test/7': () => ++polls < 2 ? t({}) : t({ status: 'failed', last_error: 'http_403' })
    })
    const buttons = await screen.findAllByRole('button', { name: /Send test message/ })
    expect(buttons).toHaveLength(1) // the channel that is off has none
    await userEvent.click(buttons[0]!)
    expect(await screen.findByRole('alert', undefined, { timeout: 4000 })).toHaveTextContent('Failed: Rejected by destination (code 403).')
  })

  it('is closed without the permission and shows a load error', async () => {
    const calls = open(['inventory.read'], {})
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeInTheDocument()
    expect(calls).not.toContain('GET /api/v1/system/status')
    cleanup()
    open(['system.read'], { 'GET /api/v1/system/status': () => Response.json({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }, { status: 500 }) })
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})
