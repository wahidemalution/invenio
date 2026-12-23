import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import type { ReactNode } from 'react'
import { routes } from '@/app/router'
import type { BmcEndpoint, Device, VaultCredential, VaultStatus } from '@/api/client'
import { EnrolDialog } from '@/features/bmc/EnrolDialog'
import { DeviceDialog } from '@/features/inventory/DeviceDialog'

const PASSWORD = 'FAKE_PASSWORD_vault_ui'
const PIN = 'ab'.repeat(32)
type Call = { method: string; url: string; path: string; body: unknown }
let calls: Call[] = []

const grant = (...p: string[]) => p.map(permission => ({ permission, all_sites: true, site_ids: [] }))
const all = grant('inventory.read', 'inventory.write', 'credentials.manage')
const refuse = (status: number, code: string) => ({ __status: status, code })

function stub(handlers: Record<string, unknown>, permissions = all) {
  calls = []
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    const path = url.split('?')[0] as string
    const method = init.method ?? 'GET'
    calls.push({ method, url, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    if (path === '/api/v1/auth/me') return new Response(JSON.stringify({
      user: { id: 'u1', username: 'admin', display_name: 'Admin', must_change_password: false, mfa_enabled: false },
      session: { mfa_verified: true, mfa_pending: false, idle_expires_at: '2026-12-10T10:00:00Z', absolute_expires_at: '2026-12-10T20:00:00Z', reauth_at: null }, csrf_token: 't', permissions
    }), { status: 200 })
    if (path === '/api/v1/meta') return new Response(JSON.stringify({ display_timezone: 'Asia/Jakarta' }), { status: 200 })
    const h = handlers[`${method} ${path}`]
    const v = typeof h === 'function' ? (h as (u: string) => unknown)(url) : h
    if (v === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'x', request_id: 'r' } }), { status: 404 })
    const e = v as { __status?: number; code?: string }
    if (e.__status) return new Response(JSON.stringify({ error: { code: e.code, message: 'x', request_id: 'r' } }), { status: e.__status })
    return new Response(JSON.stringify(v), { status: method === 'POST' ? 201 : 200 })
  }))
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const renderAt = (path: string) => render(<QueryClientProvider client={client()}><RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} /></QueryClientProvider>)
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={client()}>{ui}</QueryClientProvider>)
afterEach(() => vi.unstubAllGlobals())

const site = (id: string, code: string) => ({ id, code, name: code, timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: '2026-12-01T00:00:00Z' })
const sites = { items: [site('s1', 'DTP'), site('s2', 'NEX')], next_cursor: null }
const credential = (over: Partial<VaultCredential> = {}): VaultCredential => ({
  id: '7d1f0c9a-0000-4000-8000-000000000001', label: 'DL-RW121', site_id: 's1', site_code: 'DTP', status: 'available', username: 'dcim-monitor', version: 1, host: '192.0.2.21', port: 443,
  tls: { mode: 'pin', server_name: null, pin_sha256: PIN, ca_sha256: null }, device_id: null, device_name: null, device_serial: null, in_vault: true,
  last_validated_at: null, last_result: null, retired_at: null, row_version: 4, created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', ...over
})
const used = credential({ id: '7d1f0c9a-0000-4000-8000-000000000002', label: 'DL-RW122', status: 'in_use', device_id: 'd1', device_name: 'srv-01', device_serial: 'SYNTH-0001', last_result: 'ok', last_validated_at: '2026-12-21T00:00:00Z' })
const noSerial = credential({ id: '7d1f0c9a-0000-4000-8000-000000000003', label: 'DL-RW123', status: 'in_use', device_id: 'd2', device_name: 'srv-02' })
const list = (...items: VaultCredential[]) => ({ items, next_cursor: null, counts: { available: 1, in_use: 2, retired: 0 } })
const status = (over: Partial<VaultStatus> = {}): VaultStatus => ({
  available: true, checked_at: '2026-12-23T00:00:00Z', differences: 0, refused_last_hour: 0, cert_expires_at: '2027-12-20T00:00:00Z', last_backup_at: '2026-12-23T00:00:00Z', backup_failed: false, ...over
})
const VAULT = 'GET /api/v1/bmc/vault'
const LIST = 'GET /api/v1/bmc/credentials'
const SITES = 'GET /api/v1/sites'
const one = (c: VaultCredential) => `/api/v1/bmc/credentials/${c.id}`

describe('credential vault page', () => {
  it('lists label, status and the device with its serial, a dash when there is none', async () => {
    stub({ [VAULT]: status(), [LIST]: list(credential(), used, noSerial), [SITES]: sites })
    renderAt('/settings/vault')
    const table = await screen.findByRole('table', { name: 'Stored credentials' })
    const row = (name: string) => within(table).getByRole('row', { name: new RegExp(name) })
    expect(within(row('DL-RW121')).getByText('Available').closest('.status')).toHaveClass('status-healthy')
    expect(row('DL-RW122')).toHaveTextContent('In use')
    expect(row('DL-RW122')).toHaveTextContent('SYNTH-0001')
    expect(within(row('DL-RW122')).getByRole('link', { name: /srv-01/ })).toHaveAttribute('href', '/infrastructure/devices/d1')
    expect(row('DL-RW123')).toHaveTextContent('Serial —')
    expect(within(row('DL-RW121')).getByRole('link', { name: 'DL-RW121' })).toHaveAttribute('href', `/settings/vault/${credential().id}`)
  })

  it('has icon actions per row that fit its status', async () => {
    const c = credential()
    const gone = credential({ id: '7d1f0c9a-0000-4000-8000-000000000004', label: 'DL-RW099', status: 'retired' })
    stub({ [VAULT]: status(), [LIST]: list(c, used, gone), [SITES]: sites, [`PATCH ${one(used)}`]: { ...used, label: 'DL-RW500' }, [`POST ${one(c)}/retire`]: { ...c, status: 'retired' } })
    renderAt('/settings/vault')
    const user = userEvent.setup()
    const actions = async (label: string) => within(await screen.findByRole('group', { name: `Actions for ${label}` }))
    expect((await actions('DL-RW121')).getByRole('link', { name: 'View DL-RW121' })).toHaveAttribute('href', `/settings/vault/${c.id}`)
    // In use: the password changes on the device, and it cannot be retired here.
    expect((await actions('DL-RW122')).getByRole('link', { name: 'Change password of DL-RW122 on its device' })).toHaveAttribute('href', '/infrastructure/devices/d1?tab=bmc')
    expect((await actions('DL-RW122')).queryByRole('button', { name: /Retire/ })).not.toBeInTheDocument()
    expect((await actions('DL-RW099')).queryByRole('button')).not.toBeInTheDocument()
    expect((await actions('DL-RW099')).getAllByRole('link')).toHaveLength(1)

    await user.click((await actions('DL-RW122')).getByRole('button', { name: 'Rename DL-RW122' }))
    const rename = within(await screen.findByRole('dialog', { name: 'Rename DL-RW122' }))
    await user.clear(rename.getByLabelText('Label'))
    await user.type(rename.getByLabelText('Label'), 'DL-RW500')
    await user.click(rename.getByRole('button', { name: 'Save label' }))
    await waitFor(() => expect(calls.find(x => x.method === 'PATCH')?.body).toEqual({ row_version: used.row_version, label: 'DL-RW500' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click((await actions('DL-RW121')).getByRole('button', { name: 'Replace password or address of DL-RW121' }))
    expect(await screen.findByRole('dialog', { name: 'Replace password or address of DL-RW121' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replace password or address of DL-RW121' })).toHaveFocus())

    await user.click((await actions('DL-RW121')).getByRole('button', { name: 'Retire DL-RW121' }))
    expect(calls.some(x => x.path.endsWith('/retire'))).toBe(false)
    await user.click(within(await screen.findByRole('dialog', { name: 'Retire DL-RW121' })).getByRole('button', { name: 'Retire credential' }))
    await waitFor(() => expect(calls.find(x => x.path.endsWith('/retire'))?.body).toEqual({ row_version: 4 }))
  })

  it('filters by status on the server', async () => {
    stub({ [VAULT]: status(), [LIST]: list(credential()), [SITES]: sites })
    renderAt('/settings/vault')
    await screen.findByRole('table', { name: 'Stored credentials' })
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'retired')
    await waitFor(() => expect(calls.some(c => c.url.includes('/bmc/credentials?') && c.url.includes('status=retired'))).toBe(true))
  })

  it('says plainly when the vault does not answer and offers no new credential', async () => {
    stub({ [VAULT]: status({ available: false }), [LIST]: list(credential()), [SITES]: sites })
    renderAt('/settings/vault')
    expect(await screen.findByRole('alert')).toHaveTextContent('The credential vault does not answer')
    expect(screen.getByRole('button', { name: 'Add credential' })).toBeDisabled()
  })

  it('has empty and error states', async () => {
    stub({ [VAULT]: status(), [LIST]: { items: [], next_cursor: null, counts: { available: 0, in_use: 0, retired: 0 } }, [SITES]: sites })
    const first = renderAt('/settings/vault')
    expect(await screen.findByText(/No stored credentials yet/)).toBeInTheDocument()
    first.unmount()
    stub({ [VAULT]: status(), [LIST]: refuse(500, 'internal_error'), [SITES]: sites })
    renderAt('/settings/vault')
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('is hidden and closed without the permission', async () => {
    stub({}, grant('inventory.read'))
    renderAt('/settings/vault')
    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Credential Vault' })).not.toBeInTheDocument()
  })

  it('stores a labelled credential and forgets the password', async () => {
    stub({ [VAULT]: status(), [LIST]: list(), [SITES]: sites, 'POST /api/v1/bmc/credentials': credential() })
    renderAt('/settings/vault')
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add credential' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Add credential' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Add credential' }))
    await user.click(dialog.getByRole('button', { name: 'Store credential' }))
    expect(dialog.getByLabelText('Label')).toHaveAccessibleDescription(/Enter a label/)
    expect(calls.some(c => c.method === 'POST')).toBe(false)
    await user.type(dialog.getByLabelText('Label'), 'DL-RW121')
    await user.selectOptions(dialog.getByLabelText('Site'), 's1')
    await user.type(dialog.getByLabelText('BMC IP address'), '192.0.2.21')
    await user.click(dialog.getByLabelText('SHA-256 fingerprint'))
    await user.paste(PIN)
    await user.type(dialog.getByLabelText('BMC username'), 'dcim-monitor')
    await user.type(dialog.getByLabelText('BMC password'), PASSWORD)
    expect(dialog.getByRole('region', { name: 'Preview' })).not.toHaveTextContent(PASSWORD)
    await user.click(dialog.getByRole('button', { name: 'Store credential' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(calls.find(c => c.method === 'POST')?.body).toEqual({
      site_id: 's1', host: '192.0.2.21', port: 443, tls: { mode: 'pin', pin_sha256: PIN }, credential: { label: 'DL-RW121', username: 'dcim-monitor', password: PASSWORD }
    })
    expect(JSON.stringify(window.localStorage) + JSON.stringify(window.sessionStorage)).not.toContain('FAKE_PASSWORD')
    expect(document.body.innerHTML).not.toContain(PASSWORD)
  })

  it('says that the password must be typed again when the server refuses', async () => {
    stub({ [VAULT]: status(), [LIST]: list(), [SITES]: sites, 'POST /api/v1/bmc/credentials': refuse(409, 'credential_label_exists') })
    renderAt('/settings/vault')
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add credential' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Add credential' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Add credential' }))
    await user.type(dialog.getByLabelText('Label'), 'DL-RW121')
    await user.selectOptions(dialog.getByLabelText('Site'), 's1')
    await user.type(dialog.getByLabelText('BMC IP address'), '192.0.2.21')
    await user.click(dialog.getByLabelText('SHA-256 fingerprint'))
    await user.paste(PIN)
    await user.type(dialog.getByLabelText('BMC username'), 'dcim-monitor')
    await user.type(dialog.getByLabelText('BMC password'), PASSWORD)
    await user.click(dialog.getByRole('button', { name: 'Store credential' }))
    await waitFor(() => expect(dialog.getByLabelText('BMC password')).toHaveAccessibleDescription(/Not kept after sending. Enter it again./))
    expect(dialog.getByLabelText('BMC password')).toHaveValue('')
    expect(dialog.getByLabelText('BMC IP address')).toHaveValue('192.0.2.21')
  })
})

describe('one credential', () => {
  const access = { items: [
    { id: 9, at: '2026-12-22T01:00:00Z', caller: 'collector', action: 'release', result: 'release_limited', purpose: 'poll', version: 1, device_id: 'd1', actor_id: null },
    { id: 8, at: '2026-12-22T00:00:00Z', caller: 'collector', action: 'release', result: 'released', purpose: 'test', version: 1, device_id: 'd1', actor_id: null }
  ], next_cursor: null }

  it('shows its random ID, address and the vault log in words', async () => {
    stub({ [`GET ${one(used)}`]: used, [`GET ${one(used)}/access`]: access })
    renderAt(`/settings/vault/${used.id}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'DL-RW122' })).toBeInTheDocument()
    expect(screen.getByText(used.id)).toBeInTheDocument()
    expect(screen.getByText('192.0.2.21:443')).toBeInTheDocument()
    const log = await screen.findByRole('table', { name: 'Vault log' })
    expect(within(log).getByText('Password released for a connection test')).toBeInTheDocument()
    expect(within(log).getByText('Refused: hourly limit reached')).toBeInTheDocument()
    // In use: rotated or removed on the device, never here.
    expect(screen.queryByRole('button', { name: 'Retire' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Replace password or address' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open srv-01' })).toHaveAttribute('href', '/infrastructure/devices/d1')
  })

  it('renames, and asks before it retires', async () => {
    const c = credential()
    stub({ [`GET ${one(c)}`]: c, [`GET ${one(c)}/access`]: { items: [], next_cursor: null }, [`PATCH ${one(c)}`]: { ...c, label: 'DL-RW200' }, [`POST ${one(c)}/retire`]: { ...c, status: 'retired' } })
    renderAt(`/settings/vault/${c.id}`)
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const dialog = within(await screen.findByRole('dialog'))
    await userEvent.clear(dialog.getByLabelText('Label'))
    await userEvent.type(dialog.getByLabelText('Label'), 'DL-RW200')
    await userEvent.click(dialog.getByRole('button', { name: 'Save label' }))
    await waitFor(() => expect(calls.find(x => x.method === 'PATCH')?.body).toEqual({ row_version: 4, label: 'DL-RW200' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'Retire' }))
    const confirm = within(await screen.findByRole('dialog'))
    expect(calls.some(x => x.path.endsWith('/retire'))).toBe(false)
    expect(confirm.getByText(/cannot be undone/)).toBeInTheDocument()
    await userEvent.click(confirm.getByRole('button', { name: 'Retire credential' }))
    await waitFor(() => expect(calls.find(x => x.path.endsWith('/retire'))?.body).toEqual({ row_version: 4 }))
  })

  it('shows the credential while only the log is out of reach', async () => {
    stub({ [`GET ${one(used)}`]: used, [`GET ${one(used)}/access`]: refuse(503, 'vault_unavailable') })
    renderAt(`/settings/vault/${used.id}`)
    expect(await screen.findByRole('heading', { level: 1, name: 'DL-RW122' })).toBeInTheDocument()
    expect(await screen.findByText(/The credential vault does not answer/)).toBeInTheDocument()
  })
})

const device = {
  id: 'd1', name: 'srv-01', site_id: 's1', site_code: 'DTP', asset_tag: null, serial_number: 'SYNTH-0001', serial_verified: false, manufacturer_name: 'Synth', type_model: 'R1',
  category: 'server', type_height_u: 1, type_depth: 'full', lifecycle: 'active', row_version: 1
} as unknown as Device

describe('choosing a stored credential', () => {
  it('for an existing device: the credential brings its address, nothing else is asked', async () => {
    stub({ [LIST]: list(credential()), 'POST /api/v1/devices/d1/bmc': {} })
    const onClose = vi.fn()
    wrap(<EnrolDialog device={device} mode="create" onClose={onClose} />)
    await screen.findByRole('option', { name: /DL-RW121/ })
    expect(calls.find(c => c.path === '/api/v1/bmc/credentials')?.url).toMatch(/site_id=s1.*status=available|status=available.*site_id=s1/)
    await userEvent.selectOptions(screen.getByLabelText('Stored credential'), credential().id)
    expect(screen.queryByLabelText('BMC password')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('BMC IP address')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Preview' })).toHaveTextContent('192.0.2.21:443')
    await userEvent.click(screen.getByRole('button', { name: 'Register and test' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls.find(c => c.method === 'POST')?.body).toEqual({ credential_id: credential().id })
  })

  it('for a new device: only credentials of its site, sent with the device', async () => {
    const type = { id: 't1', manufacturer_id: 'm1', manufacturer_name: 'Dell', model: 'R640', category: 'server', height_u: 1, depth: 'full', notes: null, row_version: 1, device_count: 0, template_count: 0, interface_templates: [] }
    stub({ [SITES]: sites, 'GET /api/v1/device-types': { items: [type], next_cursor: null }, 'POST /api/v1/devices': { id: 'new', name: 'srv-09' },
      [LIST]: (url: string) => url.includes('site_id=s1') ? list(credential()) : list() })
    wrap(<DeviceDialog onClose={() => {}} />)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Device name'), 'srv-09')
    await screen.findByRole('option', { name: /R640/ })
    await user.selectOptions(screen.getByLabelText('Device type'), 't1')
    expect(screen.queryByLabelText('BMC credential')).not.toBeInTheDocument()
    await screen.findByRole('option', { name: /DTP/ })
    await user.selectOptions(screen.getByLabelText('Site'), 's1')
    await screen.findByRole('option', { name: /DL-RW121/ })
    await user.selectOptions(screen.getByLabelText('BMC credential'), credential().id)
    expect(screen.getByRole('list', { name: 'Device preview' })).toHaveTextContent('BMC credentialDL-RW121')
    // Another site: the choice does not follow.
    await user.selectOptions(screen.getByLabelText('Site'), 's2')
    expect(await screen.findByText(/No available credentials at this site/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Site'), 's1')
    await screen.findByRole('option', { name: /DL-RW121/ })
    expect(screen.getByLabelText('BMC credential')).toHaveValue('')
    await user.selectOptions(screen.getByLabelText('BMC credential'), credential().id)
    await user.click(screen.getByRole('button', { name: 'Create device' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ name: 'srv-09', bmc_credential_id: credential().id }))
  })

  it('the choice is absent without the permission', async () => {
    stub({ [SITES]: sites, 'GET /api/v1/device-types': { items: [], next_cursor: null } }, grant('inventory.read', 'inventory.write'))
    wrap(<DeviceDialog onClose={() => {}} />)
    await screen.findByRole('option', { name: /DTP/ })
    await userEvent.selectOptions(screen.getByLabelText('Site'), 's1')
    expect(screen.queryByLabelText('BMC credential')).not.toBeInTheDocument()
    expect(calls.some(c => c.path === '/api/v1/bmc/credentials')).toBe(false)
  })

  it('a new certificate asks for the password again', async () => {
    const endpoint = { id: 'e1', device_id: 'd1', device_name: 'srv-01', site_id: 's1', host: '192.0.2.11', port: 443, tls: { mode: 'pin', server_name: null, pin_sha256: PIN, ca_sha256: null },
      credential: { id: used.id, label: 'DL-RW122', username: 'dcim-monitor', version: 1, last_validated_at: null, last_result: null }, status: 'ready', row_version: 3 } as unknown as BmcEndpoint
    stub({ 'PATCH /api/v1/bmc/endpoints/e1': {} })
    wrap(<EnrolDialog device={device} endpoint={endpoint} mode="edit" onClose={() => {}} />)
    await userEvent.click(screen.getByLabelText('Change TLS trust'))
    await userEvent.click(screen.getByLabelText('SHA-256 fingerprint'))
    await userEvent.paste('cd'.repeat(32))
    await userEvent.click(screen.getByRole('button', { name: 'Save and retest' }))
    expect(screen.getByText('Enter a unique password for this BMC.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('BMC password'), PASSWORD)
    await userEvent.click(screen.getByRole('button', { name: 'Save and retest' }))
    await waitFor(() => expect(calls.find(c => c.method === 'PATCH')?.body).toMatchObject({ tls: { pin_sha256: 'cd'.repeat(32) }, credential: { username: 'dcim-monitor', password: PASSWORD } }))
  })
})
