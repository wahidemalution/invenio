import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { BmcEndpoint, BmcJob } from '@/api/client'
import { connectivityView, jobPollInterval, statusView } from './bmc'

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const manager = perms('inventory.read', 'credentials.manage')

type Handler = unknown | ((init: RequestInit, url: string) => unknown)
let calls: { method: string; path: string; body: unknown }[] = []

function mockApi(permissions: ReturnType<typeof perms>, handlers: Record<string, Handler>) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = input.split('?')[0] as string
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ method, path, body })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const h = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    const v = typeof h === 'function' ? await (h as (i: RequestInit, url: string) => unknown)(init, input) : h
    if (typeof v === 'number') return new Response(JSON.stringify({ error: { code: v === 404 ? 'bmc_not_configured' : 'internal_error', message: 'x', request_id: 'r' } }), { status: v })
    if (v === null) return new Response(null, { status: 204 })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 201 : 200 })
  }))
}
function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}
beforeEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const device = {
  id: 'd1', name: 'srv-01', site_id: 's1', site_code: 'LAB', asset_tag: 'ASSET-001', serial_number: 'SYNTH-0001', serial_verified: false,
  manufacturer_name: 'Synth', type_model: 'R1', category: 'server', type_height_u: 1, type_depth: 'full', lifecycle: 'active', owner_label: null,
  mounting_note: null, notes: null, placement: null, archived_at: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
}
const job = (over: Partial<BmcJob> = {}): BmcJob => ({
  id: 'j1', endpoint_id: 'e1', status: 'succeeded', result: null, created_at: '2026-12-11T01:00:00Z', started_at: null, finished_at: '2026-12-11T01:00:05Z', ...over
} as BmcJob)
const endpoint = (over: Partial<BmcEndpoint> = {}): BmcEndpoint => ({
  id: 'e1', device_id: 'd1', device_name: 'srv-01', site_id: 's1', host: '192.0.2.11', port: 443,
  tls: { mode: 'pin', server_name: null, pin_sha256: 'ab'.repeat(32), ca_sha256: null },
  credential: { id: 'k1', label: 'srv-01-idrac', username: 'dcim-monitor', version: 1, last_validated_at: null, last_result: null },
  status: 'ready', monitoring_enabled: false, connectivity: 'reachable', identity: null, capabilities: null, system_uri: '/redfish/v1/Systems/1',
  last_job: job(), row_version: 3, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z', ...over
} as BmcEndpoint)

describe('pure BMC presentation', () => {
  it('renders status as colour and text', () => {
    expect(statusView(endpoint({ status: 'ready' }))).toEqual({ tone: 'healthy', label: 'Ready' })
    expect(statusView(endpoint({ status: 'failed' }))).toEqual({ tone: 'critical', label: 'Failed' })
    expect(statusView(endpoint({ status: 'needs_review' }))).toEqual({ tone: 'warning', label: 'Needs review' })
    expect(statusView(endpoint({ status: 'pending', last_job: null }))).toEqual({ tone: 'unknown', label: 'Pending test' })
    expect(statusView(endpoint({ status: 'pending', last_job: job({ status: 'running' }) })).label).toBe('Testing')
    expect(connectivityView('auth_failed')).toEqual({ tone: 'critical', label: 'Authentication failed' })
    expect(connectivityView('tls_failed').label).toBe('TLS failed')
    expect(connectivityView('unreachable').label).toBe('Unreachable')
    expect(connectivityView('unknown').label).toBe('Unknown')
    expect(connectivityView(null).label).toBe('—')
  })
  it('polls every 2 s only while a job is queued or running', () => {
    expect(jobPollInterval('queued')).toBe(2000)
    expect(jobPollInterval('running')).toBe(2000)
    expect(jobPollInterval('succeeded')).toBe(false)
    expect(jobPollInterval(undefined)).toBe(false)
  })
})

describe('device BMC tab', () => {
  it('shows status with colour and text, missing values as a dash', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint({ identity: null }) })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    const facts = await screen.findByRole('list', { name: 'BMC details' })
    const status = within(facts).getByText('Ready')
    expect(status.closest('.status')).toHaveClass('status-healthy')
    expect(within(facts).getByText('Reachable')).toBeInTheDocument()
    expect(within(facts).getByText('192.0.2.11:443')).toBeInTheDocument()
    const identity = screen.getByRole('list', { name: 'BMC credentials and identity' })
    expect(within(identity).getByText('Service tag').parentElement).toHaveTextContent('—')
  })
  it('empty state offers enrolment; loading and error states are shown', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': 404 })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByText(/No BMC for this device yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Register BMC' })).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': 500 })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
  it('password cleared after submit and never sent anywhere but the body', async () => {
    let created = false
    mockApi(manager, {
      '/api/v1/devices/d1': device,
      '/api/v1/devices/d1/bmc': () => created ? endpoint({ status: 'pending', last_job: job({ status: 'queued' }) }) : 404,
      'POST /api/v1/devices/d1/bmc': () => { created = true; return endpoint({ status: 'pending' }) }
    })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Register BMC' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('BMC IP address'), '192.0.2.11')
    // A fingerprint is pasted, not typed; typing 64 characters only slows the test.
    await userEvent.click(within(dialog).getByLabelText('SHA-256 fingerprint'))
    await userEvent.paste('ab'.repeat(32))
    await userEvent.type(within(dialog).getByLabelText('BMC username'), 'dcim-monitor')
    const pw = within(dialog).getByLabelText('BMC password')
    expect(pw).toHaveAttribute('type', 'password')
    expect(pw).toHaveAttribute('autocomplete', 'new-password')
    await userEvent.type(pw, 'FAKE_PASSWORD_1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Register and test' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const post = calls.find(c => c.method === 'POST')!
    expect(post.body).toMatchObject({ host: '192.0.2.11', credential: { username: 'dcim-monitor', password: 'FAKE_PASSWORD_1' } })
    expect(calls.every(c => !c.path.includes('FAKE_PASSWORD'))).toBe(true)
    expect(JSON.stringify(window.localStorage)).not.toContain('FAKE_PASSWORD')
    expect(JSON.stringify(window.sessionStorage)).not.toContain('FAKE_PASSWORD')
    await userEvent.click(await screen.findByRole('button', { name: 'Rotate credentials' }))
    expect(within(await screen.findByRole('dialog')).getByLabelText('BMC password')).toHaveValue('')
  })
  it('asks for the password again when the address changes', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint(), 'PATCH /api/v1/bmc/endpoints/e1': endpoint() })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Edit address or TLS' }))
    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.clear(dialog.getByLabelText('BMC IP address'))
    await userEvent.type(dialog.getByLabelText('BMC IP address'), '192.0.2.99')
    await userEvent.click(dialog.getByRole('button', { name: 'Save and retest' }))
    expect(dialog.getByText('Enter a unique password for this BMC.')).toBeInTheDocument()
    expect(calls.some(c => c.method === 'PATCH')).toBe(false)
    await userEvent.type(dialog.getByLabelText('BMC password'), 'FAKE_PASSWORD_2')
    await userEvent.click(dialog.getByRole('button', { name: 'Save and retest' }))
    await waitFor(() => expect(calls.find(c => c.method === 'PATCH')?.body).toMatchObject({ host: '192.0.2.99', credential: { password: 'FAKE_PASSWORD_2' } }))
  })
  it('shows review dialog for needs_review with both serials', async () => {
    const result = {
      connectivity: 'reachable', tls_reason: null, error_code: null, elapsed_ms: 120,
      discovery: { adapter: 'generic', adapter_revision: 1, redfish_version: '1.11.0', vendor: null, firmware: null, chassis_uris: [], manager_uris: [], capabilities: {}, partial: [],
        systems: [{ uri: '/redfish/v1/Systems/1', manufacturer: null, model: null, serial: 'SYNTH-000B', service_tag: null, uuid: null, power_state: null }] },
      identity_check: { inventory_serial: 'SYNTH-0001', discovered_serial: 'SYNTH-000B', discovered_service_tag: null, match: 'mismatch' }
    }
    mockApi(manager, {
      '/api/v1/devices/d1': device,
      '/api/v1/devices/d1/bmc': endpoint({ status: 'needs_review', system_uri: null, last_job: job({ result } as Partial<BmcJob>) }),
      'POST /api/v1/bmc/endpoints/e1/review': endpoint()
    })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Review identity' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('SYNTH-0001')).toBeInTheDocument()
    expect(within(dialog).getAllByText('SYNTH-000B').length).toBeGreaterThan(0)
    await userEvent.click(within(dialog).getByLabelText(/Use BMC identity/))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(calls.find(c => c.path.endsWith('/review'))?.body).toEqual({ job_id: 'j1', system_uri: '/redfish/v1/Systems/1', serial_action: 'adopt_discovered' }))
  })
  it('monitoring toggle disabled unless ready', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint({ status: 'failed', connectivity: 'tls_failed' }) })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Start monitoring' })).toBeDisabled()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint({ status: 'ready' }) })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Start monitoring' })).toBeEnabled()
  })
  it('monitoring toggle shows the new state at once and sends it', async () => {
    let release: () => void = () => {}
    let on = false
    mockApi(manager, {
      '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': () => endpoint({ status: 'ready', monitoring_enabled: on }),
      'PUT /api/v1/bmc/endpoints/e1/monitoring': () => new Promise(r => { release = () => { on = true; r(endpoint({ monitoring_enabled: true, row_version: 4 })) } })
    })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await screen.findByRole('list', { name: 'BMC details' })
    const panel = within(screen.getAllByRole('heading', { name: 'Monitoring' }).map(h => h.closest<HTMLElement>('.section')).find(s => s !== null)!)
    expect(panel.getByText('Stopped')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Start monitoring' }))
    expect(panel.getByText('Running')).toBeInTheDocument()
    expect(calls.find(c => c.method === 'PUT')?.body).toEqual({ row_version: 3, enabled: true })
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop monitoring' })).toBeEnabled())
    expect(panel.getByText('Running')).toBeInTheDocument()
  })
  it('a job without elapsed time shows a dash, not 0 ms', async () => {
    mockApi(manager, {
      '/api/v1/devices/d1': device,
      '/api/v1/devices/d1/bmc': endpoint({ status: 'pending', last_job: job({ status: 'failed',
        result: { connectivity: 'unknown', tls_reason: null, error_code: 'lease_expired', elapsed_ms: null, discovery: null, identity_check: null } }) })
    })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    const facts = await screen.findByRole('list', { name: 'BMC details' })
    expect(facts).not.toHaveTextContent('0 ms')
    expect(facts).toHaveTextContent(/Failed · .* · —/)
  })
  it('read-only users see no write actions', async () => {
    mockApi(perms('inventory.read'), { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint() })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await screen.findByRole('list', { name: 'BMC details' })
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start monitoring' })).not.toBeInTheDocument()
  })
})

describe('collector settings', () => {
  const cidr = { id: 'c1', site_id: 's1', site_code: 'LAB', cidr: '192.0.2.0/24', port: 443, description: 'Lab', created_at: '2026-12-11T00:00:00Z' }
  const sites = { items: [{ id: 's1', code: 'LAB', name: 'Lab' }], next_cursor: null }
  const LIST = '/api/v1/bmc/endpoints', NETS = '/api/v1/bmc/management-cidrs', SITES = '/api/v1/sites'
  const none = { items: [], next_cursor: null, total: 0, registered: 0 }
  /** A server with n endpoints that pages, searches and filters like the real one. */
  function server(n: number, over: (i: number) => Partial<BmcEndpoint> = () => ({})) {
    const all = Array.from({ length: n }, (_, i) => endpoint({ id: `e${i + 1}`, device_id: `d${i + 1}`, device_name: `srv-${String(i + 1).padStart(3, '0')}`, ...over(i + 1) }))
    const urls: string[] = []
    return { urls, handler: (_: RequestInit, url: string) => {
      urls.push(url)
      const p = new URL(url, 'http://x').searchParams
      const size = Number(p.get('limit')), page = Number(p.get('page') ?? 1)
      const hit = all.filter(e => (!p.get('q') || e.device_name.includes(p.get('q')!)) && (!p.get('site_id') || e.site_id === p.get('site_id'))
        && (!p.get('connectivity') || (e.connectivity ?? 'not_checked') === p.get('connectivity')))
      return { items: hit.slice((page - 1) * size, page * size), next_cursor: null, total: hit.length, registered: n }
    } }
  }
  const bodyRows = () => within(screen.getByRole('table', { name: 'BMC endpoints' })).getAllByRole('row').slice(1)
  const pager = () => screen.getByRole('navigation', { name: 'Pages of BMC endpoints' })

  it('opens on Endpoints and shows one table at a time; the tab stays in the address', async () => {
    mockApi(manager, { [NETS]: { items: [cidr] }, [LIST]: { ...none, items: [endpoint({ status: 'needs_review' })], total: 1, registered: 1 }, [SITES]: sites })
    renderAt('/settings/collectors')
    expect(await screen.findByText('Needs review')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(await screen.findByRole('tab', { name: 'Endpoints 1' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('table', { name: 'BMC management networks' })).not.toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Import CSV' })).toHaveAttribute('href', '/settings/collectors/import')
    expect(screen.queryByRole('button', { name: 'Add network' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Management Networks 1' }))
    expect(await screen.findByText('192.0.2.0/24')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'BMC endpoints' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add network' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Import CSV' })).not.toBeInTheDocument()
    cleanup(); renderAt('/settings/collectors?tab=networks')
    expect(await screen.findByText('192.0.2.0/24')).toBeInTheDocument()
  })
  it('Back returns to the previous tab in one step', async () => {
    mockApi(manager, { [NETS]: { items: [cidr] }, [LIST]: server(1).handler, [SITES]: sites })
    const router = renderAt('/settings/collectors')
    await userEvent.click(await screen.findByRole('tab', { name: /Management Networks/ }))
    await screen.findByText('192.0.2.0/24')
    await act(() => router.navigate(-1))
    expect(await screen.findByText('srv-001')).toBeInTheDocument()
  })
  it.each([[1, 1, 'Showing 1–1 of 1 endpoint'], [15, 15, 'Showing 1–15 of 15 endpoints'], [16, 15, 'Showing 1–15 of 16 endpoints'], [31, 15, 'Showing 1–15 of 31 endpoints']])('%i endpoints: %i rows on the first page', async (n, rows, text) => {
    mockApi(manager, { [NETS]: { items: [] }, [LIST]: server(n).handler, [SITES]: sites })
    renderAt('/settings/collectors')
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(rows)
    expect(within(pager()).queryAllByRole('button', { name: /^Page / })).toHaveLength(n > 15 ? Math.ceil(n / 15) : 0)
  })
  it('numbers rows on across pages, and every endpoint appears once', async () => {
    mockApi(manager, { [NETS]: { items: [] }, [LIST]: server(25).handler, [SITES]: sites })
    renderAt('/settings/collectors')
    await screen.findByText('Showing 1–15 of 25 endpoints')
    const cells = () => bodyRows().map(r => within(r).getAllByRole('cell').slice(0, 3).map(c => c.textContent).join(' '))
    const first = cells()
    expect(first[0]).toBe('1 srv-001 LAB')
    expect(within(pager()).getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await userEvent.click(within(pager()).getByRole('button', { name: 'Page 2' }))
    await screen.findByText('Showing 16–25 of 25 endpoints')
    const second = cells()
    expect(second[0]).toBe('16 srv-016 LAB')
    expect(new Set([...first, ...second]).size).toBe(25)
    expect(within(pager()).getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page')
    expect(within(pager()).getByRole('button', { name: 'Next page' })).toBeDisabled()
  })
  it('search and filters start at page 1, combine, and can be cleared', async () => {
    const s = server(40, i => ({ connectivity: i > 35 ? null : 'reachable' }))
    mockApi(manager, { [NETS]: { items: [] }, [LIST]: s.handler, [SITES]: sites })
    renderAt('/settings/collectors?page=3')
    await screen.findByText('Showing 31–40 of 40 endpoints')
    await userEvent.selectOptions(screen.getByLabelText('Connectivity'), 'not_checked')
    expect(await screen.findByText('Showing 1–5 of 5 endpoints')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search devices or IP addresses'), 'srv-00')
    expect(await screen.findByText('No endpoints match your filters.')).toBeInTheDocument()
    expect(s.urls.at(-1)).toMatch(/connectivity=not_checked/)
    expect(s.urls.at(-1)).toMatch(/page=1(&|$)/)
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!)
    expect(await screen.findByText('Showing 1–15 of 40 endpoints')).toBeInTheDocument()
    expect(screen.getByLabelText('Search devices or IP addresses')).toHaveValue('')
    // The tab counts every registered endpoint, not the filtered ones.
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    expect(screen.getByRole('tab', { name: 'Endpoints 40' })).toBeInTheDocument()
  })
  it('goes to the last page when the page in the address no longer exists', async () => {
    mockApi(manager, { [NETS]: { items: [] }, [LIST]: server(20).handler, [SITES]: sites })
    renderAt('/settings/collectors?page=9')
    expect(await screen.findByText('Showing 16–20 of 20 endpoints')).toBeInTheDocument()
  })
  it('empty and error states of both tabs', async () => {
    mockApi(manager, { [NETS]: { items: [] }, [LIST]: none, [SITES]: sites })
    renderAt('/settings/collectors')
    expect(await screen.findByText(/No BMC endpoints registered/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: /Management Networks/ }))
    expect(await screen.findByText(/No approved management networks yet/)).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { [NETS]: 500, [LIST]: 500, [SITES]: sites })
    renderAt('/settings/collectors')
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Endpoints' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Management Networks' }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
  it('without credentials.manage nothing can be changed', async () => {
    mockApi(perms('inventory.read'), { [NETS]: { items: [cidr] }, [LIST]: server(1).handler, [SITES]: sites })
    renderAt('/settings/collectors')
    await screen.findByText('srv-001')
    expect(screen.queryByRole('link', { name: 'Import CSV' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: /Management Networks/ }))
    await screen.findByText('192.0.2.0/24')
    expect(screen.queryByRole('button', { name: 'Add network' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument()
  })
  it('searches networks without touching the endpoint filters', async () => {
    const two = { ...cidr, id: 'c2', cidr: '198.51.100.0/27', description: 'Row B' }
    mockApi(manager, { [NETS]: { items: [cidr, two] }, [LIST]: server(20).handler, [SITES]: sites })
    renderAt('/settings/collectors?tab=networks&q=srv-01')
    await screen.findByText('Showing 1–2 of 2 networks')
    await userEvent.type(screen.getByLabelText('Search network or site'), 'row b')
    expect(await screen.findByText('Showing 1–1 of 1 network')).toBeInTheDocument()
    expect(screen.queryByText('192.0.2.0/24')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Search network or site'), 'zz')
    expect(await screen.findByText('No networks match your filters.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: /Endpoints/ }))
    expect(await screen.findByLabelText('Search devices or IP addresses')).toHaveValue('srv-01')
  })
  it('revokes a network only after a confirmation that names it', async () => {
    let status: number | null = 500
    mockApi(manager, { [NETS]: { items: [cidr] }, [LIST]: none, [SITES]: sites, 'DELETE /api/v1/bmc/management-cidrs/c1': () => status })
    renderAt('/settings/collectors?tab=networks')
    const open = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Actions for LAB 192.0.2.0/24' }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Revoke network…' }))
      return within(await screen.findByRole('dialog', { name: 'Revoke management network?' }))
    }
    const deletes = () => calls.filter(c => c.method === 'DELETE').length
    let d = await open()
    expect(d.getByText('LAB')).toBeInTheDocument()
    expect(d.getByText('192.0.2.0/24')).toBeInTheDocument()
    expect(d.getByText('443')).toBeInTheDocument()
    expect(d.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await userEvent.click(d.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Actions for LAB 192.0.2.0/24' })).toHaveFocus()
    expect(deletes()).toBe(0)
    d = await open()
    await userEvent.click(d.getByRole('button', { name: 'Revoke network' }))
    expect(await d.findByRole('alert')).toBeInTheDocument()
    status = null
    await userEvent.click(d.getByRole('button', { name: 'Revoke network' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByText('Revoked 192.0.2.0/24 port 443 at LAB.')).toBeInTheDocument()
    expect(deletes()).toBe(2)
  })
  it('import preview lists per-row outcome without password column', async () => {
    const batch = {
      batch_id: 'b1', site_id: 's1', status: 'preview', tls_mode: 'pin', expires_at: '2026-12-11T02:00:00Z', counts: { accepted: 1, invalid: 1 },
      rows: [
        { row_no: 1, asset_tag: 'ASSET-001', hostname: 'server-01', bmc_ip: '192.0.2.11', bmc_port: 443, username: 'dcim-monitor', device_id: 'd1', endpoint_id: null, outcome: 'accepted', message_code: null },
        { row_no: 2, asset_tag: 'ASSET-009', hostname: 'server-09', bmc_ip: '192.0.2.14', bmc_port: 443, username: 'dcim-monitor', device_id: null, endpoint_id: null, outcome: 'invalid', message_code: 'device_not_found' }
      ]
    }
    mockApi(manager, { '/api/v1/sites': sites, 'POST /api/v1/bmc/imports': batch })
    renderAt('/settings/collectors/import')
    await screen.findByRole('option', { name: /LAB/ })
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    const file = new File(['asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password,pin_sha256\n'], 'bmc.csv', { type: 'text/csv' })
    await userEvent.upload(screen.getByLabelText('CSV file'), file)
    await userEvent.click(screen.getByRole('button', { name: 'Check file' }))
    const table = await screen.findByRole('table', { name: 'BMC import preview' })
    const headers = within(table).getAllByRole('columnheader').map(h => h.textContent)
    expect(headers.join(' ')).not.toMatch(/password|kata sandi/i)
    expect(within(table).getByText('Accepted')).toBeInTheDocument()
    expect(within(table).getByText(/Device not found/)).toBeInTheDocument()
    expect(calls.find(c => c.method === 'POST')?.body).toBeInstanceOf(FormData)
    expect(screen.getByRole('button', { name: /Create and test 1 endpoint/ })).toBeInTheDocument()
  })
})
