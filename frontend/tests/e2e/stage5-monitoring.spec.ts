import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// M5 monitoring against the synthetic Dell iDRAC9 BMC at 192.0.2.13
// (compose.e2e.yaml). Sorts after stage4-*, which left 192.0.2.13 enrolled
// on another device; that endpoint is removed first. Passwords are synthetic.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const BASE = process.env.BASE_URL ?? 'https://caddy:8443'
const PINS = Object.fromEntries((process.env.E2E_BMC_PINS ?? '').split(',').filter(Boolean).map(kv => kv.split('=') as [string, string]))

const run = Date.now().toString(36).toUpperCase().slice(-5)
const SITE = `MN${run}`
const NAME = `srv-mon-${run.toLowerCase()}`
const SHOTS = 'tests/shots'

test.describe.configure({ mode: 'serial' })

let page: Page
let deviceId = ''
const errors: string[] = []

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
  const res = await page.request.fetch('/api/v1' + path, {
    method, data: body, headers: { 'X-CSRF-Token': me.csrf_token, Origin: BASE, 'Content-Type': 'application/json' }
  })
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return (res.status() === 204 ? {} : await res.json()) as T
}

test.beforeAll(async ({ browser }) => {
  expect(PINS['13'], 'E2E_BMC_PINS must carry the pin of 192.0.2.13').toBeTruthy()
  page = await browser.newPage()
  page.on('console', msg => {
    // 429 is the expected answer to a second "Sync now" within 60 s.
    if (msg.type() === 'error' && !/status of (401|404|409|422|429)/.test(msg.text())) errors.push(msg.text())
  })
  await page.goto('/login')
  await page.getByLabel('Username').fill(ADMIN)
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PW)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)

  const existing = await call<{ items: { id: string; host: string; row_version: number }[] }>('GET', '/bmc/endpoints?limit=200')
  for (const e of existing.items.filter(e => e.host === '192.0.2.13')) await call('DELETE', `/bmc/endpoints/${e.id}?row_version=${e.row_version}`)
  const siteId = (await call<{ id: string }>('POST', '/sites', { code: SITE, name: `Site monitoring ${run}`, timezone: 'Asia/Jakarta' })).id
  await call('POST', '/bmc/management-cidrs', { site_id: siteId, cidr: '192.0.2.0/24', description: 'Jaringan BMC lab sintetis' })
  const type = await call<{ id: string }>('POST', '/device-types', { manufacturer: `Synth M5 ${run}`, model: `R-MON-${run}`, category: 'server', height_u: 1 })
  deviceId = (await call<{ id: string }>('POST', '/devices', { site_id: siteId, type_id: type.id, name: NAME, serial_number: 'SYNTH9A' })).id
})
test.afterAll(async () => {
  expect(errors, 'unexpected console errors').toEqual([])
  await page.close()
})

test('enrol the iDRAC9 BMC and enable monitoring', async () => {
  await page.goto(`/infrastructure/devices/${deviceId}`)
  await page.getByRole('tab', { name: 'BMC' }).click()
  await page.getByRole('button', { name: 'Register BMC' }).click()
  const dialog = page.getByRole('dialog', { name: 'Register BMC' })
  await dialog.getByLabel('BMC IP address').fill('192.0.2.13')
  await dialog.getByLabel('SHA-256 fingerprint').fill(PINS['13']!)
  await dialog.getByLabel('BMC username').fill('dcim-monitor')
  await dialog.getByLabel('BMC password').fill('FAKE_PASSWORD_bmc_13')
  await dialog.getByRole('button', { name: 'Register and test' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('list', { name: 'BMC details' }).getByText('Ready')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Start monitoring' }).click()
  await expect(page.getByRole('button', { name: 'Stop monitoring' })).toBeEnabled()
})

test('Health tab shows host state, readings, DIMMs and the critical SEL event', async () => {
  test.setTimeout(120_000) // waits for the first polls of four groups
  await page.getByRole('tab', { name: 'Health' }).click()
  const facts = page.getByRole('list', { name: 'Device status' })
  await expect(facts).toBeVisible()
  await page.getByRole('button', { name: 'Sync now' }).click()
  await expect(page.getByText(/Request sent|less than 60 seconds/)).toBeVisible()
  await expect(facts.getByText('On', { exact: true })).toBeVisible({ timeout: 45_000 })
  await expect(facts.getByText('Healthy', { exact: true })).toBeVisible()
  await expect(facts.getByText('Reachable')).toBeVisible()
  await expect(facts.getByText('Fresh', { exact: true })).toBeVisible()
  await page.getByRole('group', { name: 'Health sections' }).getByRole('button', { name: 'Sensors & trends' }).click()
  const readings = page.getByRole('table', { name: 'Sensor readings' })
  await expect(readings.getByText('212 W')).toBeVisible({ timeout: 45_000 })
  for (const amps of ['0.5 A', '0.4 A', '0.9 A']) await expect(readings.getByText(amps, { exact: true })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m5-health-sensors.png`, fullPage: true })
  await page.getByRole('group', { name: 'Health sections' }).getByRole('button', { name: 'Components' }).click()
  await page.getByRole('navigation', { name: 'Component categories' }).getByRole('link', { name: /RAM/ }).click()
  const ram = page.getByRole('table', { name: 'RAM' })
  await expect(ram.getByText('DIMM_A1')).toBeVisible({ timeout: 45_000 })
  await expect(ram.getByText('DIMM_A2')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m5-health-components.png`, fullPage: true })
  await page.getByRole('group', { name: 'Health sections' }).getByRole('button', { name: 'Events & history' }).click()
  const events = page.getByRole('table', { name: 'BMC event log' })
  await expect(events.getByRole('row').filter({ hasText: 'MEM0001' }).getByText('Critical')).toBeVisible({ timeout: 45_000 })
  await page.getByRole('group', { name: 'Health sections' }).getByRole('button', { name: 'Overview' }).click()
  await expect(page.getByRole('list', { name: 'Hardware' }).getByRole('link', { name: /RAM/ })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m5-health-tab.png`, fullPage: true })
  // A second request inside 60 s is refused with a clear message.
  await page.getByRole('button', { name: 'Sync now' }).click()
  await expect(page.getByText(/less than 60 seconds/)).toBeVisible()
})

test('health page lists the device with its freshness', async () => {
  await page.goto('/monitoring/health')
  await expect(page.getByRole('heading', { level: 1, name: 'Health' })).toBeVisible()
  const row = page.getByRole('table', { name: 'Device health' }).getByRole('row').filter({ hasText: NAME })
  await expect(row.getByText('On', { exact: true })).toBeVisible()
  await expect(row.getByText('Fresh', { exact: true })).toBeVisible()
  await expect(page.getByText(/active collectors?/)).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m5-health-page.png`, fullPage: true })
})

test('events page filters by severity', async () => {
  await page.goto('/monitoring/events')
  await expect(page.getByRole('heading', { level: 1, name: 'Event Log' })).toBeVisible()
  await page.getByLabel('Search events').fill(NAME)
  await page.getByRole('group', { name: 'Severity' }).getByRole('button', { name: /^Critical/ }).click()
  const table = page.getByRole('table', { name: 'Hardware events' })
  const row = table.getByRole('row').filter({ hasText: NAME }).filter({ hasText: 'MEM0001' })
  await expect(row.getByText('Critical')).toBeVisible()
  await expect(table.getByText('Warning', { exact: true })).toHaveCount(0)
  await row.getByRole('button', { name: /^View event details/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Event details' })
  await expect(sheet).toContainText('MEM0001')
  await expect(sheet.getByRole('button', { name: 'Copy event details' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await page.screenshot({ path: `${SHOTS}/m5-events.png`, fullPage: true })
})

test('mobile layout of the Health tab has no horizontal overflow', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 800 }, storageState: await page.context().storageState() })
  const p = await ctx.newPage()
  await p.goto(`/infrastructure/devices/${deviceId}`)
  await p.getByRole('tab', { name: 'Health' }).click()
  await expect(p.getByRole('list', { name: 'Device status' }).getByText('On', { exact: true })).toBeVisible()
  await expect(p.getByRole('list', { name: 'Hardware' })).toBeVisible()
  await p.screenshot({ path: `${SHOTS}/m5-health-mobile.png`, fullPage: true })
  const overflow = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(await overflow()).toBeLessThanOrEqual(0)
  for (const [query, ready] of [
    ['tab=health&view=components&category=memory', p.getByRole('table', { name: 'RAM' })], ['tab=health&view=sensors', p.getByRole('table', { name: 'Sensor readings' })],
    ['tab=health&view=events', p.getByRole('table', { name: 'BMC event log' })], ['', p.getByLabel('Device details')],
    ['tab=location', p.getByRole('heading', { name: 'Placement history' })], ['tab=interfaces', p.getByRole('link', { name: 'View IP addresses' })]
  ] as const) {
    await p.goto(`/infrastructure/devices/${deviceId}?${query}`)
    await expect(ready).toBeVisible()
    expect(await overflow(), query).toBeLessThanOrEqual(0)
  }
  await ctx.close()
})

test('Health tab in dark theme', async () => {
  await page.goto(`/infrastructure/devices/${deviceId}`)
  await page.getByRole('tab', { name: 'Health' }).click()
  await page.getByRole('group', { name: 'Health sections' }).getByRole('button', { name: 'Events & history' }).click()
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('table', { name: 'BMC event log' })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m5-health-dark.png`, fullPage: true })
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
})
