import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import type { ReactNode } from 'react'
import { routes } from '@/app/router'
import type { BmcEndpoint, BmcJob, Device } from '@/api/client'
import { EnrolDialog } from './EnrolDialog'
import { ReviewDialog } from './ReviewDialog'

const PASSWORD = 'FAKE_PASSWORD_preview_1'
const PIN = 'AB'.repeat(32)
let calls: { method: string; path: string; body: unknown }[] = []

function stub(handlers: Record<string, unknown>, permissions = [{ permission: 'credentials.manage', all_sites: true, site_ids: [] }]) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input).split('?')[0] as string
    const method = init.method ?? 'GET'
    calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't',
      permissions: [{ permission: 'inventory.read', all_sites: true, site_ids: [] }, ...permissions]
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const v = handlers[`${method} ${path}`] ?? (method === 'GET' ? handlers[path] : undefined)
    if (v === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 201 : 200 })
  }))
}
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
afterEach(() => vi.unstubAllGlobals())

/** No secret in the preview text, nor in any aria-label anywhere on the page. */
function expectNoSecret(preview: HTMLElement, ...secrets: string[]) {
  const labels = [...document.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label')).join(' ')
  for (const s of secrets) {
    expect(preview.textContent).not.toContain(s)
    expect(labels).not.toContain(s)
  }
}

const device = {
  id: 'd1', name: 'srv-01', site_id: 's1', site_code: 'LAB', asset_tag: 'ASSET-001', serial_number: 'SYNTH-0001', serial_verified: false,
  manufacturer_name: 'Synth', type_model: 'R1', category: 'server', type_height_u: 1, type_depth: 'full', lifecycle: 'active', owner_label: null,
  mounting_note: null, notes: null, placement: null, archived_at: null, row_version: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
} as unknown as Device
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

describe('BMC enrol editor', () => {
  it('previews address, TLS mode and whether credentials are entered, never their values, and sends the same payload', async () => {
    stub({ 'POST /api/v1/devices/d1/bmc': endpoint({ status: 'pending' }) })
    const onClose = vi.fn()
    wrap(<EnrolDialog device={device} mode="create" onClose={onClose} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('srv-01')
    expect(preview).toHaveTextContent('Not tested')
    expect(within(preview).getByRole('list', { name: 'BMC preview' })).toHaveTextContent('Credentials enteredNo')
    await user.type(screen.getByLabelText('BMC IP address'), '192.0.2.11')
    await user.click(screen.getByLabelText('SHA-256 fingerprint'))
    await user.paste(PIN)
    await user.type(screen.getByLabelText('BMC username'), 'dcim-monitor')
    await user.type(screen.getByLabelText('BMC password'), PASSWORD)
    expect(preview).toHaveTextContent('192.0.2.11:443')
    expect(preview).toHaveTextContent('Public-key fingerprint (SHA-256)')
    expect(within(preview).getByRole('list', { name: 'BMC preview' })).toHaveTextContent('Credentials enteredYes')
    expectNoSecret(preview, PASSWORD, 'FAKE_PASSWORD_', 'dcim-monitor', PIN, PIN.toLowerCase())
    await user.click(screen.getByRole('button', { name: 'Register and test' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls.filter(c => c.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/devices/d1/bmc', body: {
      host: '192.0.2.11', port: 443, tls: { mode: 'pin', pin_sha256: 'ab'.repeat(32) }, credential: { username: 'dcim-monitor', password: PASSWORD }
    } }])
    expect(JSON.stringify(window.localStorage) + JSON.stringify(window.sessionStorage)).not.toContain('FAKE_PASSWORD')
  })

  it('a CA certificate shows only the mode, not the PEM', async () => {
    stub({})
    wrap(<EnrolDialog device={device} mode="create" onClose={() => {}} />)
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('TLS trust'), 'ca')
    await user.type(screen.getByLabelText('CA certificate (PEM)'), '-----BEGIN CERTIFICATE-----FAKECERT')
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('CA certificate')
    expectNoSecret(preview, 'BEGIN CERTIFICATE', 'FAKECERT')
  })

  it('asks before discarding when only the password has text', async () => {
    stub({})
    const onClose = vi.fn()
    wrap(<EnrolDialog device={device} endpoint={endpoint()} mode="credential" onClose={onClose} />)
    const user = userEvent.setup()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('BMC password'), PASSWORD)
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByLabelText('BMC password')).toHaveValue(PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(calls.some(c => c.method !== 'GET')).toBe(false)
  })

  it('an unchanged edit closes at once and keeps the stored TLS', async () => {
    stub({})
    const onClose = vi.fn()
    wrap(<EnrolDialog device={device} endpoint={endpoint()} mode="edit" onClose={onClose} />)
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('Unchanged')
    expect(preview).toHaveTextContent('Credentials enteredNo')
    expectNoSecret(preview, 'dcim-monitor', 'ab'.repeat(32))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('BMC identity review editor', () => {
  const result = {
    connectivity: 'reachable', tls_reason: null, error_code: null, elapsed_ms: 120,
    discovery: { adapter: 'generic', adapter_revision: 1, redfish_version: '1.11.0', vendor: null, firmware: null, chassis_uris: [], manager_uris: [], capabilities: {}, partial: [],
      systems: [{ uri: '/redfish/v1/Systems/1', manufacturer: null, model: null, serial: 'SYNTH-000B', service_tag: 'TAG9', uuid: null, power_state: null }] },
    identity_check: { inventory_serial: 'SYNTH-0001', discovered_serial: 'SYNTH-000B', discovered_service_tag: 'TAG9', match: 'mismatch' }
  }
  it('shows both serials side by side and the selected decision, and sends the same review', async () => {
    stub({ 'POST /api/v1/bmc/endpoints/e1/review': endpoint() })
    const onClose = vi.fn()
    wrap(<ReviewDialog device={device} endpoint={endpoint({ status: 'needs_review', last_job: job({ result } as Partial<BmcJob>) })} onClose={onClose} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    const compare = within(preview).getByRole('list', { name: 'Serial number comparison' })
    expect(compare).toHaveTextContent('Inventory serial numberSYNTH-0001')
    expect(compare).toHaveTextContent('BMC serial numberSYNTH-000B')
    expect(compare).toHaveTextContent('BMC service tagTAG9')
    const decision = within(preview).getByRole('list', { name: 'Selected decision' })
    expect(decision).toHaveTextContent('/redfish/v1/Systems/1')
    expect(decision).toHaveTextContent('Serial numberNot selected')
    await user.click(screen.getByLabelText(/Inventory is correct/))
    expect(decision).toHaveTextContent('Keep the inventory serial number')
    await user.click(screen.getByLabelText(/Use BMC identity/))
    expect(decision).toHaveTextContent('Use the BMC identity')
    await user.click(screen.getByRole('button', { name: 'Save review' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls.find(c => c.path.endsWith('/review'))?.body).toEqual({ job_id: 'j1', system_uri: '/redfish/v1/Systems/1', serial_action: 'adopt_discovered' })
  })

  it('without a test result there is nothing to save', () => {
    stub({})
    wrap(<ReviewDialog device={device} endpoint={endpoint({ last_job: null })} onClose={() => {}} />)
    expect(screen.getByText('No test result to review yet. Run a connection test first.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save review' })).toBeDisabled()
  })
})

describe('management network editor', () => {
  it('previews site, range and port with the no-scan notice, and sends the same payload', async () => {
    stub({
      '/api/v1/bmc/management-cidrs': { items: [] }, '/api/v1/bmc/endpoints': { items: [], next_cursor: null, total: 0, registered: 0 },
      '/api/v1/sites': { items: [{ id: 's1', code: 'LAB', name: 'Lab' }], next_cursor: null },
      'POST /api/v1/bmc/management-cidrs': { id: 'c1' }
    })
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/settings/collectors?tab=networks'] })} /></QueryClientProvider>)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add network' }))
    const dialog = screen.getByRole('dialog', { name: 'Add management network' })
    const preview = within(dialog).getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('Only approved management networks are contacted; nothing is scanned.')
    expect(preview).toHaveTextContent('SiteLAB · Lab')
    await user.type(within(dialog).getByLabelText('Network (CIDR)'), '192.0.2.0/24')
    await user.clear(within(dialog).getByLabelText('BMC HTTPS port'))
    await user.type(within(dialog).getByLabelText('BMC HTTPS port'), '8443')
    expect(preview).toHaveTextContent('192.0.2.0/24')
    expect(preview).toHaveTextContent('BMC HTTPS port8443')
    expect(preview).toHaveTextContent('Description—')
    await user.click(within(dialog).getByRole('button', { name: 'Approve network' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(calls.find(c => c.method === 'POST')?.body).toEqual({ site_id: 's1', cidr: '192.0.2.0/24', port: 8443, description: null })
  })
})
