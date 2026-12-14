import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { routes } from '@/app/router'
import type { BmcEndpoint, BmcJob } from '@/api/client'
import { connectivityView, jobPollInterval, statusView } from './bmc'

const perms = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const manager = perms('inventory.read', 'credentials.manage')

type Handler = unknown | ((init: RequestInit) => unknown)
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
    const v = typeof h === 'function' ? await (h as (i: RequestInit) => unknown)(init) : h
    if (typeof v === 'number') return new Response(JSON.stringify({ error: { code: v === 404 ? 'bmc_not_configured' : 'internal_error', message: 'x', request_id: 'r' } }), { status: v })
    if (v === null) return new Response(null, { status: 204 })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 201 : 200 })
  }))
}
function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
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
  credential: { username: 'dcim-monitor', version: 1, last_validated_at: null, last_result: null },
  status: 'ready', monitoring_enabled: false, connectivity: 'reachable', identity: null, capabilities: null, system_uri: '/redfish/v1/Systems/1',
  last_job: job(), row_version: 3, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z', ...over
} as BmcEndpoint)

describe('pure BMC presentation', () => {
  it('renders status as colour and text', () => {
    expect(statusView(endpoint({ status: 'ready' }))).toEqual({ tone: 'healthy', label: 'Siap' })
    expect(statusView(endpoint({ status: 'failed' }))).toEqual({ tone: 'critical', label: 'Gagal' })
    expect(statusView(endpoint({ status: 'needs_review' }))).toEqual({ tone: 'warning', label: 'Perlu tinjauan' })
    expect(statusView(endpoint({ status: 'pending', last_job: null }))).toEqual({ tone: 'unknown', label: 'Menunggu uji' })
    expect(statusView(endpoint({ status: 'pending', last_job: job({ status: 'running' }) })).label).toBe('Sedang diuji')
    expect(connectivityView('auth_failed')).toEqual({ tone: 'critical', label: 'Autentikasi gagal' })
    expect(connectivityView('tls_failed').label).toBe('TLS gagal')
    expect(connectivityView('unreachable').label).toBe('Tidak terjangkau')
    expect(connectivityView('unknown').label).toBe('Tidak diketahui')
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
    const facts = await screen.findByRole('list', { name: 'Data BMC' })
    const status = within(facts).getByText('Siap')
    expect(status.closest('.status')).toHaveClass('status-healthy')
    expect(within(facts).getByText('Terjangkau')).toBeInTheDocument()
    expect(within(facts).getByText('192.0.2.11:443')).toBeInTheDocument()
    const identity = screen.getByRole('list', { name: 'Kredensial dan identitas BMC' })
    expect(within(identity).getByText('Service tag').parentElement).toHaveTextContent('—')
  })
  it('empty state offers enrolment; loading and error states are shown', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': 404 })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByText(/Belum ada BMC/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Daftarkan BMC' })).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': 500 })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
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
    await userEvent.click(await screen.findByRole('button', { name: 'Daftarkan BMC' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Alamat IP BMC'), '192.0.2.11')
    await userEvent.type(within(dialog).getByLabelText(/Sidik jari/), 'ab'.repeat(32))
    await userEvent.type(within(dialog).getByLabelText('Username BMC'), 'dcim-monitor')
    const pw = within(dialog).getByLabelText('Password BMC')
    expect(pw).toHaveAttribute('type', 'password')
    expect(pw).toHaveAttribute('autocomplete', 'new-password')
    await userEvent.type(pw, 'FAKE_PASSWORD_1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Daftarkan dan uji' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const post = calls.find(c => c.method === 'POST')!
    expect(post.body).toMatchObject({ host: '192.0.2.11', credential: { username: 'dcim-monitor', password: 'FAKE_PASSWORD_1' } })
    expect(calls.every(c => !c.path.includes('FAKE_PASSWORD'))).toBe(true)
    expect(JSON.stringify(window.localStorage)).not.toContain('FAKE_PASSWORD')
    expect(JSON.stringify(window.sessionStorage)).not.toContain('FAKE_PASSWORD')
    await userEvent.click(await screen.findByRole('button', { name: 'Ganti kredensial' }))
    expect(within(await screen.findByRole('dialog')).getByLabelText('Password BMC')).toHaveValue('')
  })
  it('asks for the password again when the address changes, not for a new certificate', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint(), 'PATCH /api/v1/bmc/endpoints/e1': endpoint() })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah alamat atau TLS' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.queryByLabelText('Password BMC')).not.toBeInTheDocument()
    await userEvent.clear(dialog.getByLabelText('Alamat IP BMC'))
    await userEvent.type(dialog.getByLabelText('Alamat IP BMC'), '192.0.2.99')
    await userEvent.click(dialog.getByRole('button', { name: 'Simpan dan uji ulang' }))
    expect(dialog.getByText('Isi password unik untuk BMC ini.')).toBeInTheDocument()
    expect(calls.some(c => c.method === 'PATCH')).toBe(false)
    await userEvent.type(dialog.getByLabelText('Password BMC'), 'FAKE_PASSWORD_2')
    await userEvent.click(dialog.getByRole('button', { name: 'Simpan dan uji ulang' }))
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
    await userEvent.click(await screen.findByRole('button', { name: 'Tinjau identitas' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('SYNTH-0001')).toBeInTheDocument()
    expect(within(dialog).getAllByText('SYNTH-000B').length).toBeGreaterThan(0)
    await userEvent.click(within(dialog).getByLabelText(/Pakai identitas dari BMC/))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Simpan tinjauan' }))
    await waitFor(() => expect(calls.find(c => c.path.endsWith('/review'))?.body).toEqual({ job_id: 'j1', system_uri: '/redfish/v1/Systems/1', serial_action: 'adopt_discovered' }))
  })
  it('monitoring toggle disabled unless ready', async () => {
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint({ status: 'failed', connectivity: 'tls_failed' }) })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Mulai pemantauan' })).toBeDisabled()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint({ status: 'ready' }) })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    expect(await screen.findByRole('button', { name: 'Mulai pemantauan' })).toBeEnabled()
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
    await screen.findByRole('list', { name: 'Data BMC' })
    const panel = within(screen.getByRole('heading', { name: 'Pemantauan' }).closest<HTMLElement>('.section')!)
    expect(panel.getByText('Mati')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mulai pemantauan' }))
    expect(panel.getByText('Berjalan')).toBeInTheDocument()
    expect(calls.find(c => c.method === 'PUT')?.body).toEqual({ row_version: 3, enabled: true })
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hentikan pemantauan' })).toBeEnabled())
    expect(panel.getByText('Berjalan')).toBeInTheDocument()
  })
  it('a job without elapsed time shows a dash, not 0 ms', async () => {
    mockApi(manager, {
      '/api/v1/devices/d1': device,
      '/api/v1/devices/d1/bmc': endpoint({ status: 'pending', last_job: job({ status: 'failed',
        result: { connectivity: 'unknown', tls_reason: null, error_code: 'lease_expired', elapsed_ms: null, discovery: null, identity_check: null } }) })
    })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    const facts = await screen.findByRole('list', { name: 'Data BMC' })
    expect(facts).not.toHaveTextContent('0 ms')
    expect(facts).toHaveTextContent(/Gagal · .* · —/)
  })
  it('read-only users see no write actions', async () => {
    mockApi(perms('inventory.read'), { '/api/v1/devices/d1': device, '/api/v1/devices/d1/bmc': endpoint() })
    renderAt('/infrastructure/devices/d1')
    await userEvent.click(await screen.findByRole('tab', { name: 'BMC' }))
    await screen.findByRole('list', { name: 'Data BMC' })
    expect(screen.queryByRole('button', { name: 'Uji koneksi' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mulai pemantauan' })).not.toBeInTheDocument()
  })
})

describe('collector settings', () => {
  const cidr = { id: 'c1', site_id: 's1', site_code: 'LAB', cidr: '192.0.2.0/24', port: 443, description: 'Lab', created_at: '2026-12-11T00:00:00Z' }
  const sites = { items: [{ id: 's1', code: 'LAB', name: 'Lab' }], next_cursor: null }
  it('empty, loading and error states for CIDR list', async () => {
    mockApi(manager, { '/api/v1/bmc/management-cidrs': { items: [] }, '/api/v1/bmc/endpoints': { items: [], next_cursor: null }, '/api/v1/sites': sites })
    renderAt('/settings/collectors')
    expect(await screen.findByText(/Belum ada jaringan manajemen/)).toBeInTheDocument()
    cleanup(); vi.unstubAllGlobals()
    mockApi(manager, { '/api/v1/bmc/management-cidrs': 500, '/api/v1/bmc/endpoints': { items: [], next_cursor: null }, '/api/v1/sites': sites })
    renderAt('/settings/collectors')
    expect((await screen.findAllByRole('button', { name: 'Coba lagi' })).length).toBeGreaterThan(0)
  })
  it('lists CIDRs and endpoints with status text', async () => {
    mockApi(manager, { '/api/v1/bmc/management-cidrs': { items: [cidr] }, '/api/v1/bmc/endpoints': { items: [endpoint({ status: 'needs_review' })], next_cursor: null }, '/api/v1/sites': sites })
    renderAt('/settings/collectors')
    expect(await screen.findByText('192.0.2.0/24')).toBeInTheDocument()
    expect(await screen.findByText('Perlu tinjauan')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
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
    await userEvent.upload(screen.getByLabelText('Berkas CSV'), file)
    await userEvent.click(screen.getByRole('button', { name: 'Periksa berkas' }))
    const table = await screen.findByRole('table', { name: 'Pratinjau impor BMC' })
    const headers = within(table).getAllByRole('columnheader').map(h => h.textContent)
    expect(headers.join(' ')).not.toMatch(/password|kata sandi/i)
    expect(within(table).getByText('Diterima')).toBeInTheDocument()
    expect(within(table).getByText(/Perangkat tidak ditemukan/)).toBeInTheDocument()
    expect(calls.find(c => c.method === 'POST')?.body).toBeInstanceOf(FormData)
    expect(screen.getByRole('button', { name: /Buat 1 endpoint/ })).toBeInTheDocument()
  })
})
