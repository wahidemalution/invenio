import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// M6 alerts, maintenance, power and live events against the synthetic iDRAC8
// at 192.0.2.12, whose DIMM_A2 reports Critical (compose.e2e.yaml). Sorts
// after stage4-*, which left that address enrolled on another device.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const BASE = process.env.BASE_URL ?? 'https://caddy:8443'
const PINS = Object.fromEntries((process.env.E2E_BMC_PINS ?? '').split(',').filter(Boolean).map(kv => kv.split('=') as [string, string]))

const run = Date.now().toString(36).toUpperCase().slice(-5)
const NAME = `srv-noc-${run.toLowerCase()}`
const TITLE = `Critical component: ${NAME} DIMM_A2`
const SHOTS = 'tests/shots'

test.describe.configure({ mode: 'serial' })

let page: Page
let siteId = ''
let deviceId = ''
let rackId = ''
const errors: string[] = []

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
  const res = await page.request.fetch('/api/v1' + path, {
    method, data: body, headers: { 'X-CSRF-Token': me.csrf_token, Origin: BASE, 'Content-Type': 'application/json' }
  })
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return (res.status() === 204 ? {} : await res.json()) as T
}
const alerts = () => page.getByRole('table', { name: 'Alert list' })
const alertRow = () => alerts().getByRole('row').filter({ hasText: TITLE })

test.beforeAll(async ({ browser }) => {
  expect(PINS['12'], 'E2E_BMC_PINS must carry the pin of 192.0.2.12').toBeTruthy()
  page = await browser.newPage()
  page.on('console', msg => { if (msg.type() === 'error' && !/status of (401|404|409|422)/.test(msg.text())) errors.push(msg.text()) })
  await page.goto('/login')
  await page.getByLabel('Username').fill(ADMIN)
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PW)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)
  // Acknowledging alerts is a NOC permission; the administrator lacks it.
  await page.goto('/settings/users')
  await page.getByRole('link', { name: /Admin E2E/ }).click()
  const grants = page.getByRole('table', { name: 'User roles' })
  await page.locator('label', { hasText: 'Role' }).locator('select').selectOption('noc_operator')
  const before = await grants.getByRole('row').count()
  await page.getByRole('button', { name: 'Grant role' }).click()
  await expect(grants.getByRole('row')).toHaveCount(before + 1)

  const existing = await call<{ items: { id: string; host: string; row_version: number }[] }>('GET', '/bmc/endpoints?limit=200')
  for (const e of existing.items.filter(e => e.host === '192.0.2.12')) await call('DELETE', `/bmc/endpoints/${e.id}?row_version=${e.row_version}`)
  siteId = (await call<{ id: string }>('POST', '/sites', { code: `NC${run}`, name: `Site NOC ${run}`, timezone: 'Asia/Jakarta' })).id
  await call('POST', '/bmc/management-cidrs', { site_id: siteId, cidr: '192.0.2.0/24', description: 'Jaringan BMC lab sintetis' })
  const type = await call<{ id: string }>('POST', '/device-types', { manufacturer: `Synth M6 ${run}`, model: `R-NOC-${run}`, category: 'server', height_u: 1 })
  deviceId = (await call<{ id: string }>('POST', '/devices', { site_id: siteId, type_id: type.id, name: NAME, serial_number: 'SYNTH8A' })).id
  const room = await call<{ id: string }>('POST', '/rooms', { site_id: siteId, code: 'R1', name: 'Ruang NOC' })
  rackId = (await call<{ id: string }>('POST', '/racks', { room_id: room.id, code: `N${run}`, name: `Rack NOC ${run}`, height_u: 42 })).id
  const device = await call<{ row_version: number }>('GET', `/devices/${deviceId}`)
  await call('POST', `/devices/${deviceId}/placements`, { rack_id: rackId, start_u: 10, row_version: device.row_version, reason: 'Pemasangan uji' })
})
test.afterAll(async () => {
  expect(errors, 'unexpected console errors').toEqual([])
  await page.close()
})

test('a critical DIMM opens an alert on the overview', async () => {
  test.setTimeout(180_000) // enrolment, first component poll, next evaluation
  await page.goto(`/infrastructure/devices/${deviceId}`)
  await page.getByRole('tab', { name: 'BMC' }).click()
  await page.getByRole('button', { name: 'Register BMC' }).click()
  const dialog = page.getByRole('dialog', { name: 'Register BMC' })
  await dialog.getByLabel('BMC IP address').fill('192.0.2.12')
  await dialog.getByLabel('SHA-256 fingerprint').fill(PINS['12']!)
  await dialog.getByLabel('BMC username').fill('dcim-monitor')
  await dialog.getByLabel('BMC password').fill('FAKE_PASSWORD_bmc_12')
  await dialog.getByRole('button', { name: 'Register and test' }).click()
  await expect(page.getByRole('list', { name: 'BMC details' }).getByText('Ready')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Start monitoring' }).click()
  await expect(page.getByRole('button', { name: 'Stop monitoring' })).toBeEnabled()
  await page.goto('/overview')
  await expect(alertRow().getByText('Critical', { exact: true })).toBeVisible({ timeout: 120_000 })
  await page.getByLabel('Site').selectOption(siteId)
  await expect(page.getByLabel('Key metrics').getByText('212 W')).toBeVisible({ timeout: 60_000 })
  await expect(alertRow()).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m6-overview.png`, fullPage: true })
})

test('acknowledge shows evidence, actor and history, and reaches open pages live', async () => {
  // An independent stream through the proxy, as another open browser has.
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new EventSource('/api/v1/events/stream').onmessage = e => { seen.push((JSON.parse(String(e.data)) as { type: string }).type) }
  })
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  await alertRow().getByRole('button', { name: TITLE, exact: true }).click()
  await expect(page).toHaveURL(/\/monitoring\/alerts\?alert=/)
  const dialog = page.getByRole('dialog', { name: TITLE })
  await expect(dialog.getByLabel('Evidence')).toContainText('SYNTH-DIMM-1-2')
  await dialog.getByRole('button', { name: 'Acknowledge alert' }).click()
  await expect.poll(seen, { timeout: 5_000 }).toContain('alert.changed')
  await expect(dialog.getByRole('list', { name: 'Alert history' })).toContainText(`Acknowledged by ${ADMIN}`)
  await expect(dialog.getByRole('button', { name: 'Acknowledge alert' })).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/m6-alert-detail.png` })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(alertRow().getByText('Acknowledged', { exact: true })).toBeVisible()
})

test('a maintenance window suppresses the alert and can end early', async () => {
  test.setTimeout(150_000) // two evaluations of 30 s
  await page.goto('/operations/maintenance')
  await page.getByRole('button', { name: 'Schedule maintenance' }).click()
  const dialog = page.getByRole('dialog', { name: 'Schedule maintenance' })
  await dialog.getByLabel('Site').selectOption(siteId)
  await dialog.getByLabel('Selected devices only').check()
  await dialog.getByLabel(NAME).check()
  await dialog.getByLabel('Reason').fill(`Ganti DIMM ${run}`)
  await page.screenshot({ path: `${SHOTS}/m6-maintenance-create.png` })
  await dialog.getByRole('button', { name: 'Save schedule' }).click()
  await expect(dialog).toBeHidden()
  const row = page.getByRole('table', { name: 'Maintenance windows' }).getByRole('row').filter({ hasText: `Ganti DIMM ${run}` })
  await expect(row.getByText('Active')).toBeVisible()
  await expect(row.getByText('1 device')).toBeVisible()
  await page.goto('/monitoring/alerts')
  await expect(alertRow().getByText('Suppressed by maintenance')).toBeVisible({ timeout: 60_000 })
  await page.screenshot({ path: `${SHOTS}/m6-alerts.png`, fullPage: true })
  await page.goto('/operations/maintenance')
  await page.screenshot({ path: `${SHOTS}/m6-maintenance.png`, fullPage: true })
  await row.getByRole('button', { name: /^End/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'End now' }).click()
  await expect(row).toHaveCount(0)
  await page.getByLabel('Show past windows').check()
  await expect(row.getByText('Ended early')).toBeVisible()
  await page.goto('/monitoring/alerts')
  await expect(alertRow()).toBeVisible()
  await expect(alertRow().getByText('Suppressed by maintenance')).toHaveCount(0, { timeout: 60_000 })
})

test('power page charts a device with an energy estimate', async () => {
  test.setTimeout(150_000) // the estimate needs two telemetry samples
  await page.goto('/monitoring/power')
  await page.getByLabel('Device').selectOption({ label: NAME })
  await page.getByRole('tablist', { name: 'Chart range' }).getByRole('tab', { name: '1 hour' }).click()
  const chart = page.getByRole('img', { name: /Power consumption.* chart\./ })
  await expect(chart).toBeVisible()
  await expect(page.getByText(/^Estimated energy/)).toBeVisible({ timeout: 130_000 })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText(/· 212 W/)).toBeVisible()
  await page.getByText('Show as table').click()
  await expect(page.getByRole('table', { name: /^Power consumption.* data$/ })).toContainText('212 W')
  await page.getByText('Show as table').click()
  await page.screenshot({ path: `${SHOTS}/m6-power.png`, fullPage: true })
})

test('resolving needs a reason, and the still-critical DIMM opens a new alert', async () => {
  test.setTimeout(90_000)
  await page.goto('/monitoring/alerts')
  await alertRow().getByRole('button', { name: TITLE, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: TITLE })
  await dialog.getByRole('button', { name: 'Resolve alert' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Enter a reason of at least 3 characters.')
  await dialog.getByLabel('Resolution reason').fill('DIMM dijadwalkan untuk diganti')
  await dialog.getByRole('button', { name: 'Resolve alert' }).click()
  await expect(dialog.getByRole('button', { name: 'Resolve alert' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(alertRow().getByText('Open', { exact: true })).toBeVisible({ timeout: 60_000 })
})

test('power history, rack power and the energy report with its Excel file', async () => {
  // Energy counts whole 5-minute buckets after the placement: up to 5 min until one
  // starts, 5 min to fill, 4 min grace for late samples, then the next ledger run (5 min).
  test.setTimeout(1_500_000)
  await expect.poll(async () => (await call<{ buckets: unknown[] }>('GET', `/monitoring/power/history?range=1h&rack_id=${rackId}`)).buckets.length, { timeout: 1_320_000, intervals: [5_000] }).toBeGreaterThan(0)
  await expect.poll(async () => (await call<{ rows: { kwh: number | null }[] }>('GET', `/reports/energy?group=rack&period=day&rack_id=${rackId}`)).rows.at(-1)?.kwh ?? 0, { timeout: 1_320_000, intervals: [5_000] }).toBeGreaterThan(0)

  // ADR-0014: the fleet power chart moved from the overview to Power & Energy.
  await page.goto('/monitoring/power')
  await page.getByLabel('Site', { exact: true }).selectOption(siteId)
  // ADR-0021: the rack opens to its servers. This iDRAC8 reports no current: "—", never 0 A.
  const amps = page.getByRole('table', { name: 'Current by rack' })
  await amps.getByRole('button', { name: `Servers in Rack NOC ${run}` }).click()
  await expect(amps).toContainText(`Reports power but no current: ${NAME}`)
  await expect(amps).not.toContainText('0 A')
  await page.getByRole('tab', { name: '1 hour' }).click()
  await page.getByRole('group', { name: 'Chart shows' }).getByRole('button', { name: /^Power/ }).click()
  const chart = page.getByRole('img', { name: /^Power chart/ })
  await chart.focus()
  await page.keyboard.press('End')
  await expect(page.getByText(/212 W \(1 server reporting\)/)).toBeVisible()

  await page.goto(`/infrastructure/racks/${rackId}`)
  await expect(page.getByLabel('Rack summary')).toContainText('212 W')
  await page.getByRole('tab', { name: 'Power & energy' }).click()
  await expect(page.getByRole('table', { name: 'Energy details' })).toContainText('1 of 1')
  await page.screenshot({ path: `${SHOTS}/m6-rack-power.png`, fullPage: true })

  // ADR-0020: the old address opens the report tab.
  await page.goto('/monitoring/energy')
  await expect(page).toHaveURL(/\/monitoring\/power\?tab=energy&report=energy$/)
  await page.getByLabel('Site').selectOption(siteId)
  for (const name of ['Weekly', 'Monthly', 'Yearly', 'Daily']) {
    await page.getByRole('tab', { name }).click()
    await expect(page.getByRole('table', { name: 'Energy details' })).toContainText(`N${run}`)
  }
  await expect(page.getByRole('img', { name: /Reported energy per period in kWh/ })).toBeVisible()
  await page.getByRole('button', { name: /^Time coverage/ }).click()
  await expect(page.getByRole('img', { name: /Time coverage per period in %/ })).toBeVisible()
  await expect(page.getByText(/^Showing 1–\d+ of \d+ records?$/)).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m6-energy.png`, fullPage: true })
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download Excel' }).click()
  expect((await download).suggestedFilename()).toMatch(/^energy-rack-day_.*\.xlsx$/)
  expect(await (await download).failure()).toBeNull()
  // ADR-0022: this iDRAC8 reports no current, so the ampere report says so instead of showing 0.
  await page.getByRole('tab', { name: 'Current (A)' }).click()
  await expect(page.getByText(/^No current records in this range/)).toBeVisible()
})

const screens = [
  ['overview', '/overview', 'Alert list'], ['alerts', '/monitoring/alerts', 'Alert list'],
  ['power', '/monitoring/power', 'Current by rack'], ['current-report', '/monitoring/power?tab=energy', ''], ['energy', '/monitoring/power?tab=energy&report=energy', ''], ['maintenance', '/operations/maintenance', '']
] as const

test('mobile layouts have no horizontal overflow', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 800 }, storageState: await page.context().storageState() })
  const p = await ctx.newPage()
  for (const [name, path, table] of screens) {
    await p.goto(path)
    await expect(p.getByRole('heading', { level: 1 })).toBeVisible()
    if (table) await expect(p.getByRole('table', { name: table })).toBeVisible()
    if (name === 'power') {
      await p.getByLabel('Device').selectOption({ label: NAME })
      await expect(p.getByRole('img', { name: /Power consumption.* chart\./ })).toBeVisible()
    }
    expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0)
    await p.screenshot({ path: `${SHOTS}/m6-${name}-mobile.png`, fullPage: true })
  }
  await ctx.close()
})

test('dark theme', async () => {
  await page.goto('/overview')
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  for (const [name, path, table] of screens) {
    await page.goto(path)
    if (table) await expect(page.getByRole('table', { name: table })).toBeVisible()
    if (name === 'power') {
      await page.getByLabel('Device').selectOption({ label: NAME })
      await page.getByRole('tablist', { name: 'Chart range' }).getByRole('tab', { name: '1 hour' }).click()
      await expect(page.getByRole('img', { name: /Power consumption.* chart\./ })).toBeVisible()
    }
    await page.screenshot({ path: `${SHOTS}/m6-${name}-dark.png`, fullPage: true })
  }
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
})
