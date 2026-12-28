import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// The rack page against the real stack: a 42 U rack with multi-unit, front,
// rear and full-depth devices, a reservation and a 0U PDU. All names are synthetic.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const VIEWER = 'e2e.viewer'
const VIEWER_PW = 'FAKE_PASSWORD_e2e_view_2'
const BASE = process.env.BASE_URL ?? 'https://caddy:8443'
const run = Date.now().toString(36).toUpperCase().slice(-5)
const SHOTS = 'tests/shots'

test.describe.configure({ mode: 'serial' })

let page: Page
let siteId = ''
let rackId = ''
const errors: string[] = []
const n = (name: string) => `${name}-${run.toLowerCase()}`

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
  const res = await page.request.fetch('/api/v1' + path, {
    method, data: body, headers: { 'X-CSRF-Token': me.csrf_token, Origin: BASE, 'Content-Type': 'application/json' }
  })
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return (res.status() === 204 ? {} : await res.json()) as T
}
async function login(p: Page, user: string, password: string) {
  await p.goto('/login')
  await p.getByLabel('Username').fill(user)
  await p.getByLabel('Password', { exact: true }).fill(password)
  await p.getByRole('button', { name: 'Sign in' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
}
const block = (p: Page, name: string) => p.getByRole('button', { name: new RegExp(`^${n(name)}, `) })
const row = (p: Page, name: string) => p.getByRole('table', { name: 'Devices in rack' }).getByRole('row').filter({ hasText: n(name) })
const overflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const open = async (p: Page, id = rackId) => { await p.goto(`/infrastructure/racks/${id}`); await expect(p.getByLabel('Rack summary')).toBeVisible() }

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', msg => { if (msg.type() === 'error' && !/status of (401|404|409|422)/.test(msg.text())) errors.push(msg.text()) })
  await login(page, ADMIN, ADMIN_PW)
  await ensureInventoryAdmin(page)
  const site = await call<{ id: string; row_version: number }>('POST', '/sites', { code: `RX${run}`, name: `Site rack ${run}`, timezone: 'Asia/Jakarta' })
  siteId = site.id
  await call('PATCH', `/sites/${siteId}`, { row_version: site.row_version, allow_half_depth: true })
  const room = await call<{ id: string }>('POST', '/rooms', { site_id: siteId, code: 'R1', name: 'Ruang rack' })
  rackId = (await call<{ id: string }>('POST', '/racks', { room_id: room.id, code: `X${run}`, name: `Rack contoh ${run}`, height_u: 42, rated_power_w: 8000 })).id
  const type = async (model: string, category: string, height_u: number, depth = 'full') =>
    (await call<{ id: string }>('POST', '/device-types', { manufacturer: `Contoh ${run}`, model, category, height_u, depth })).id
  const types = { s1: await type('S1', 'server', 1), s2: await type('S2', 'server', 2), s4: await type('S4', 'storage', 4), sw: await type('SW48', 'switch', 1, 'half'), pdu: await type('PDU-V', 'pdu', 0) }
  // Status follows installation and hostname (ADR-0017): new devices are planned, installed ones threshold.
  const device = async (name: string, type_id: string, mounting_note?: string) =>
    call<{ id: string; row_version: number }>('POST', '/devices', { site_id: siteId, type_id, name: n(name), mounting_note })
  const current = (id: string) => call<{ row_version: number }>('GET', `/devices/${id}`)
  const place = async (name: string, type_id: string, start_u: number, face = 'full', state: 'threshold' | 'active' | 'offline' = 'active') => {
    const d = await device(name, type_id)
    await call('POST', `/devices/${d.id}/placements`, { rack_id: rackId, start_u, face, row_version: d.row_version, reason: 'Pemasangan uji' })
    if (state === 'active') await call('POST', `/devices/${d.id}/hostname`, { row_version: (await current(d.id)).row_version, hostname: `${n(name).toLowerCase()}.example.net` })
    if (state === 'offline') await call('POST', `/devices/${d.id}/status`, { row_version: (await current(d.id)).row_version, offline: true, reason: 'Uji offline' })
  }
  await place('sw-inti', types.sw, 42, 'front')
  await place('sw-mgmt', types.sw, 42, 'rear')
  await place('sw-akses', types.sw, 40, 'rear', 'offline')
  for (const [i, u] of [36, 34, 32, 30].entries()) await place(`srv-app-${i + 1}`, types.s2, u)
  for (const [i, u] of [28, 27, 26, 25].entries()) await place(`srv-web-${i + 1}`, types.s1, u, 'full', i === 2 ? 'offline' : 'active')
  await place('penyimpanan', types.s4, 14)
  await place('srv-basis-data', types.s2, 8, 'full', 'threshold')
  await device('srv-baru', types.s1)
  const pdu = await device('pdu-kiri', types.pdu, 'Vertikal sisi kiri')
  await call('POST', `/devices/${pdu.id}/hostname`, { row_version: pdu.row_version, hostname: `${n('pdu-kiri').toLowerCase()}.example.net` })
  await call('POST', `/racks/${rackId}/reservations`, { start_u: 20, height_u: 3, face: 'full', reason: 'Pengadaan server baru' })
})
test.afterAll(async () => {
  expect(errors, 'unexpected console errors').toEqual([])
  await page.close()
})

test('summary numbers match the API, and 42 U fit beside the device list', async () => {
  await open(page)
  const api = await call<{ rack: { used_u: number; reserved_u: number }; free_u: number; placements: unknown[] }>('GET', `/racks/${rackId}/elevation`)
  const strip = page.getByLabel('Rack summary')
  await expect(strip).toContainText(`${api.rack.used_u} of 42 U occupied`)
  await expect(strip).toContainText(`${api.free_u} U`)
  await expect(strip).toContainText(`${api.rack.reserved_u} U reserved`)
  await expect(page.getByText(`${api.placements.length} of ${api.placements.length} devices shown`)).toBeVisible()
  await expect(page.getByRole('list', { name: 'Non-rack devices' })).toContainText(n('pdu-kiri'))
  const rack = (await page.getByRole('group', { name: /Rack .* elevation/ }).boundingBox())!
  const list = (await page.getByRole('table', { name: 'Devices in rack' }).boundingBox())!
  expect(list.x).toBeGreaterThan(rack.x + rack.width)
  expect(rack.height / 42).toBeLessThanOrEqual(18)
  await page.screenshot({ path: `${SHOTS}/rack-1440.png`, fullPage: true })
})

test('selection works in both directions, with mouse and keyboard', async () => {
  await block(page, 'srv-app-2').click()
  await expect(row(page, 'srv-app-2')).toHaveAttribute('data-selected', 'true')
  await expect(page.getByRole('region', { name: n('srv-app-2') })).toContainText('U34 to U35')
  await expect(page.getByRole('link', { name: 'View device details' })).toBeInViewport()
  await row(page, 'sw-akses').getByRole('button').press('Enter')
  await expect(page.getByRole('button', { name: 'Rear', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(block(page, 'sw-akses')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(/Switched to the rear elevation/)).toBeVisible()
  await page.getByRole('button', { name: 'Both' }).click()
  const table = page.getByRole('table', { name: 'Devices in rack' }).locator('xpath=ancestor::*[contains(@class, "table-scroll")]')
  expect(await table.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${SHOTS}/rack-both.png`, fullPage: true })
  await page.getByLabel('Search devices', { exact: true }).fill('srv-web')
  await expect(page.getByText(/^4 of 13 devices/)).toBeVisible()
  await block(page, 'penyimpanan').first().focus()
  await page.keyboard.press('Space')
  await expect(page.getByLabel('Search devices', { exact: true })).toHaveValue('')
  await expect(row(page, 'penyimpanan')).toHaveAttribute('data-selected', 'true')
  await page.getByRole('button', { name: 'Enlarge elevation' }).click()
  await expect(page.getByRole('button', { name: 'Shrink elevation' })).toBeVisible()
  await page.getByRole('button', { name: 'Close summary' }).click()
  await page.getByRole('region', { name: n('penyimpanan') }).waitFor({ state: 'detached' })
  await row(page, 'penyimpanan').getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1, name: n('penyimpanan') })).toBeVisible()
})

test('tabs keep their address, and reservations can be added and released', async () => {
  await open(page)
  await page.getByRole('tab', { name: 'Reservations (1)' }).click()
  await expect(page).toHaveURL(/tab=reservations/)
  await page.reload()
  await page.getByRole('button', { name: 'Add reservation' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Start U (lowest U)').fill('2')
  await dialog.getByLabel('Reason').fill('Cadangan')
  await dialog.getByRole('button', { name: 'Create reservation' }).click()
  await expect(page.getByRole('tab', { name: 'Reservations (2)' })).toBeVisible()
  await page.getByRole('button', { name: 'Release reservation U2', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Reservations (1)' })).toBeVisible()
  await page.getByRole('tab', { name: 'Placement history' }).click()
  await expect(page.getByRole('table', { name: 'Rack placement history' })).toContainText('Pemasangan uji')
})

test('a device is placed from the rack page', async () => {
  await open(page)
  await page.getByRole('button', { name: 'Install device' }).click()
  const picker = page.getByRole('dialog', { name: /Install device in rack/ })
  await expect(picker.getByRole('option', { name: new RegExp(n('pdu-kiri')) })).toHaveCount(0)
  await picker.getByLabel('Device').selectOption({ label: `${n('srv-baru')} · Server 1 U` })
  await picker.getByRole('button', { name: 'Continue' }).click()
  const dialog = page.getByRole('dialog', { name: `Install ${n('srv-baru')} in rack` })
  await expect(dialog.getByLabel('Destination rack')).toHaveValue(rackId)
  await dialog.getByLabel('Start U (lowest U)').fill('5')
  await dialog.getByLabel('Reason').fill('Dipasang dari halaman rack')
  await expect(dialog.getByText(/no conflicts/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Confirm installation' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page, 'srv-baru')).toContainText('U5')
  await expect(block(page, 'srv-baru')).toBeVisible()
})

test('1280 px, dark theme and phone', async ({ browser }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await block(page, 'srv-app-1').click()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${SHOTS}/rack-1280.png`, fullPage: true })
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.screenshot({ path: `${SHOTS}/rack-dark.png`, fullPage: true })
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 800 }, storageState: await page.context().storageState() })
  const p = await ctx.newPage()
  await open(p)
  expect(await overflow(p)).toBeLessThanOrEqual(0)
  await p.getByRole('button', { name: 'Both' }).click()
  expect(await overflow(p)).toBeLessThanOrEqual(0)
  await p.getByRole('button', { name: 'Front', exact: true }).click()
  await p.screenshot({ path: `${SHOTS}/rack-mobile.png`, fullPage: true })
  await block(p, 'srv-app-1').click()
  await expect(p.getByRole('link', { name: 'View device details' })).toBeInViewport()
  // The panel floats over the list, so the chosen row has to end above it.
  await expect.poll(async () => {
    const chosen = await row(p, 'srv-app-1').boundingBox(), panel = await p.locator('.rack-selected').boundingBox()
    return chosen && panel ? chosen.y + chosen.height - panel.y : null
  }).toBeLessThanOrEqual(0)
  await p.screenshot({ path: `${SHOTS}/rack-mobile-selected.png` })
  await ctx.close()
})

test('a viewer can select but not change anything', async ({ browser }) => {
  const v = await browser.newPage()
  await login(v, VIEWER, VIEWER_PW)
  await open(v)
  await block(v, 'srv-app-1').click()
  await expect(v.getByRole('link', { name: 'View device details' })).toBeVisible()
  for (const name of ['Install device', 'Edit rack', 'Move device']) await expect(v.getByRole('button', { name })).toHaveCount(0)
  await v.getByRole('tab', { name: /Reservations/ }).click()
  await expect(v.getByRole('table', { name: 'Active reservations' })).toBeVisible()
  await expect(v.getByRole('button', { name: /reservation/ })).toHaveCount(0)
  await v.close()
})
