import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// M4 BMC onboarding against three synthetic BMCs on 192.0.2.0/24
// (compose.e2e.yaml). Sorts after stage3-*, so the admin has its permanent
// password. All passwords are synthetic FAKE_PASSWORD_* values.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const BASE = process.env.BASE_URL ?? 'https://caddy:8443'
const PINS = Object.fromEntries((process.env.E2E_BMC_PINS ?? '').split(',').filter(Boolean).map(kv => kv.split('=') as [string, string]))

const run = Date.now().toString(36).toUpperCase().slice(-5)
const SITE = `BM${run}`
const OTHER = `BX${run}`
const SHOTS = 'tests/shots'

test.describe.configure({ mode: 'serial' })

let page: Page
let siteId = ''
let otherSiteId = ''
const devices: Record<string, string> = {}
const errors: string[] = []

/** JSON API call with the browser session; used only to seed data quickly. */
async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
  const res = await page.request.fetch('/api/v1' + path, {
    method, data: body, headers: { 'X-CSRF-Token': me.csrf_token, Origin: BASE, 'Content-Type': 'application/json' }
  })
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return (res.status() === 204 ? {} : await res.json()) as T
}

test.beforeAll(async ({ browser }) => {
  expect(Object.keys(PINS).sort(), 'E2E_BMC_PINS must carry the three mock pins').toEqual(['11', '12', '13'])
  page = await browser.newPage()
  page.on('console', msg => {
    if (msg.type() === 'error' && !/status of (401|404|409|422)/.test(msg.text())) errors.push(msg.text())
  })
  await page.goto('/login')
  await page.getByLabel('Username').fill(ADMIN)
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PW)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)

  siteId = (await call<{ id: string }>('POST', '/sites', { code: SITE, name: `Site BMC ${run}`, timezone: 'Asia/Jakarta' })).id
  otherSiteId = (await call<{ id: string }>('POST', '/sites', { code: OTHER, name: `Site lain ${run}`, timezone: 'Asia/Jakarta' })).id
  const type = await call<{ id: string }>('POST', '/device-types', { manufacturer: `Synth ${run}`, model: `R-BMC-${run}`, category: 'server', height_u: 1 })
  const seed: [string, string | null, string | null][] = [
    ['srv-a', 'SYNTH-0001', 'A'], ['srv-b', 'WRONG-SERIAL', 'B'], ['srv-c', 'SYNTH8A', 'C'],
    ['srv-imp-1', null, 'I1'], ['srv-imp-2', null, 'I2'], ['srv-imp-3', null, 'I3']
  ]
  for (const [name, serial, tag] of seed) {
    devices[name] = (await call<{ id: string }>('POST', '/devices', {
      site_id: siteId, type_id: type.id, name: `${name}-${run.toLowerCase()}`, serial_number: serial, asset_tag: tag && `${run}-${tag}`
    })).id
  }
})
test.afterAll(async () => {
  expect(errors, 'unexpected console errors').toEqual([])
  await page.close()
})

const dev = (n: string) => `${n}-${run.toLowerCase()}`

async function openBmcTab(name: string) {
  await page.goto(`/infrastructure/devices/${devices[name]}`)
  await page.getByRole('tab', { name: 'BMC' }).click()
}

async function enrol(name: string, ip: string, password: string) {
  await openBmcTab(name)
  await page.getByRole('button', { name: 'Register BMC' }).click()
  const dialog = page.getByRole('dialog', { name: 'Register BMC' })
  await dialog.getByLabel('BMC IP address').fill(ip)
  await dialog.getByLabel('SHA-256 fingerprint').fill(PINS[ip.split('.').pop()!]!)
  await dialog.getByLabel('BMC username').fill('dcim-monitor')
  await dialog.getByLabel('BMC password').fill(password)
  return dialog
}

const facts = () => page.getByRole('list', { name: 'BMC details' })
const identity = () => page.getByRole('list', { name: 'BMC credentials and identity' })

test('approve the management network in settings', async () => {
  await page.goto('/settings/collectors')
  await expect(page.getByRole('heading', { level: 1, name: 'BMC Connections' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Endpoints/ })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('tab', { name: /^Management Networks/ }).click()
  await page.getByRole('button', { name: 'Add network' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add management network' })
  await dialog.getByLabel('Site').selectOption(siteId)
  await dialog.getByLabel('Network (CIDR)').fill('192.0.2.0/24')
  await dialog.getByLabel('Description').fill('Jaringan BMC lab sintetis')
  await dialog.getByRole('button', { name: 'Approve network' }).click()
  await expect(dialog).toBeHidden()
  const table = page.getByRole('table', { name: 'BMC management networks' })
  await expect(table.getByRole('row', { name: new RegExp(`${SITE}.*192\\.0\\.2\\.0/24`) })).toBeVisible()
})

test('enrol BMC with pin, test, ready, enable monitoring', async () => {
  const dialog = await enrol('srv-a', '192.0.2.11', 'FAKE_PASSWORD_bmc_11')
  await page.screenshot({ path: `${SHOTS}/m4-enrol-dialog.png` })
  await dialog.getByRole('button', { name: 'Register and test' }).click()
  await expect(dialog).toBeHidden()
  await expect(facts().getByText('Ready')).toBeVisible({ timeout: 20_000 })
  await expect(facts().getByText('Reachable')).toBeVisible()
  await expect(identity().getByText('/redfish/v1/Systems/1')).toBeVisible()
  await page.getByRole('button', { name: 'Start monitoring' }).click()
  await expect(page.getByRole('button', { name: 'Stop monitoring' })).toBeEnabled()
  await expect(page.getByText('Running', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-bmc-ready.png`, fullPage: true })
  await expect(page.getByText('FAKE_PASSWORD_bmc_11')).toHaveCount(0)
})

test('wrong password shows Authentication failed and only that endpoint', async () => {
  const dialog = await enrol('srv-c', '192.0.2.12', 'FAKE_PASSWORD_wrong_12')
  await dialog.getByRole('button', { name: 'Register and test' }).click()
  await expect(facts().getByText('Authentication failed')).toBeVisible({ timeout: 20_000 })
  await expect(facts().getByText('Failed', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'rejected' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start monitoring' })).toBeDisabled()
  await page.goto('/settings/collectors')
  await page.getByLabel('Search devices or IP addresses').fill(run.toLowerCase())
  const list = page.getByRole('table', { name: 'BMC endpoints' })
  await expect(list.getByRole('row', { name: new RegExp(`${dev('srv-a')}.*Ready.*Reachable`) })).toBeVisible()
  await expect(list.getByRole('row', { name: new RegExp(`${dev('srv-c')}.*Failed.*Authentication failed`) })).toBeVisible()
})

test('replacing the wrong credential makes the endpoint ready', async () => {
  await openBmcTab('srv-c')
  await page.getByRole('button', { name: 'Rotate credentials' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rotate BMC credentials' })
  await dialog.getByLabel('BMC password').fill('FAKE_PASSWORD_bmc_12')
  await dialog.getByRole('button', { name: 'Save and retest' }).click()
  await expect(facts().getByText('Ready')).toBeVisible({ timeout: 20_000 })
  await expect(identity().getByText(/version 2/)).toBeVisible()
})

test('serial mismatch goes to Needs review and resolves', async () => {
  const dialog = await enrol('srv-b', '192.0.2.13', 'FAKE_PASSWORD_bmc_13')
  await dialog.getByRole('button', { name: 'Register and test' }).click()
  await expect(facts().getByText('Needs review')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: 'Start monitoring' })).toBeDisabled()
  await page.getByRole('button', { name: 'Review identity' }).click()
  const review = page.getByRole('dialog', { name: /Review BMC identity/ })
  await expect(review.getByLabel('Serial number comparison')).toContainText('WRONG-SERIAL')
  await expect(review.getByText('SYNTH9A').first()).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-review-dialog.png` })
  await review.getByLabel(/Use BMC identity/).check()
  await review.getByRole('button', { name: 'Save review' }).click()
  await expect(review).toBeHidden()
  await expect(facts().getByText('Ready')).toBeVisible()
  await page.getByRole('tab', { name: 'Summary' }).click()
  await expect(page.getByLabel('Device details').getByText(/SYNTH9A.*verified/)).toBeVisible()
})

test('CSV import preview and commit three rows', async () => {
  await page.goto('/settings/collectors/import')
  await page.getByLabel('Site').selectOption(siteId)
  const pin = PINS['11']
  const csv = 'asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password,pin_sha256\n' +
    [1, 2, 3].map(i => `${run}-I${i},${SITE},,${dev(`srv-imp-${i}`)},192.0.2.${20 + i},443,dcim-monitor,FAKE_PASSWORD_imp_${i},${pin}`).join('\n') +
    `\n${run}-A,${SITE},,${dev('srv-a')},192.0.2.11,443,dcim-monitor,FAKE_PASSWORD_bmc_11,${pin}\n`
  await page.getByLabel('CSV file').setInputFiles({ name: 'bmc.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await page.getByRole('button', { name: 'Check file' }).click()
  const preview = page.getByRole('table', { name: 'BMC import preview' })
  await expect(preview.getByText('Accepted')).toHaveCount(3)
  await expect(preview.getByText('Already registered')).toHaveCount(1)
  await expect(preview).not.toContainText('FAKE_PASSWORD')
  await page.screenshot({ path: `${SHOTS}/m4-import-preview.png`, fullPage: true })
  await page.getByRole('button', { name: 'Create and test 3 endpoints' }).click()
  const result = page.getByRole('table', { name: 'BMC import results' })
  await expect(result.getByText('Created', { exact: true })).toHaveCount(3)
  await page.goto('/settings/collectors')
  await page.getByLabel('Search devices or IP addresses').fill(run.toLowerCase())
  const list = page.getByRole('table', { name: 'BMC endpoints' })
  for (const i of [1, 2, 3]) await expect(list.getByRole('row', { name: new RegExp(dev(`srv-imp-${i}`)) })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-collectors.png`, fullPage: true })
})

test('revoking a network asks first and names the rule', async () => {
  const extra = await call<{ id: string }>('POST', '/bmc/management-cidrs', { site_id: siteId, cidr: '198.51.100.0/27', description: 'Synthetic, to revoke' })
  expect(extra.id).toBeTruthy()
  await page.goto('/settings/collectors?tab=networks')
  const row = page.getByRole('row', { name: new RegExp(`${SITE}.*198\\.51\\.100\\.0/27`) })
  const ask = async () => {
    await row.getByRole('button', { name: /^Actions for/ }).click()
    await page.getByRole('menuitem', { name: 'Revoke network…' }).click()
    return page.getByRole('dialog', { name: 'Revoke management network?' })
  }
  let dialog = await ask()
  await expect(dialog).toContainText('198.51.100.0/27')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toBeVisible()
  dialog = await ask()
  await dialog.getByRole('button', { name: 'Revoke network' }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toHaveCount(0)
})

test('site viewer cannot see BMC credentials metadata of other site', async ({ browser }) => {
  const username = `e2e.bmcview.${run.toLowerCase()}`
  const user = await call<{ id: string }>('POST', '/users', { username, display_name: 'Viewer site lain', temporary_password: 'FAKE_PASSWORD_e2e_bmcview_1' })
  await call('POST', `/users/${user.id}/grants`, { role_key: 'viewer', site_id: otherSiteId })
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true })
  const p = await ctx.newPage()
  await p.goto('/login')
  await p.getByLabel('Username').fill(username)
  await p.getByLabel('Password', { exact: true }).fill('FAKE_PASSWORD_e2e_bmcview_1')
  await p.getByRole('button', { name: 'Sign in' }).click()
  await p.getByLabel('Current password').fill('FAKE_PASSWORD_e2e_bmcview_1')
  await p.getByLabel('New password', { exact: true }).fill('FAKE_PASSWORD_e2e_bmcview_2')
  await p.getByLabel('Confirm new password').fill('FAKE_PASSWORD_e2e_bmcview_2')
  await p.getByRole('button', { name: 'Save password' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await p.goto('/settings/collectors')
  await expect(p.getByText('No BMC endpoints registered.')).toBeVisible()
  await expect(p.getByRole('link', { name: 'Import CSV' })).toHaveCount(0)
  await p.getByRole('tab', { name: /^Management Networks/ }).click()
  await expect(p.getByText('No approved management networks yet.')).toBeVisible()
  await expect(p.getByText('192.0.2.0/24')).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Add network' })).toHaveCount(0)
  const res = await p.request.get(`/api/v1/devices/${devices['srv-a']}/bmc`)
  expect(res.status()).toBe(404)
  expect(await res.text()).not.toContain('dcim-monitor')
  await ctx.close()
})

test('mobile layout of the BMC tab has no horizontal overflow', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 800 }, storageState: await page.context().storageState() })
  const p = await ctx.newPage()
  await p.goto(`/infrastructure/devices/${devices['srv-a']}`)
  await p.getByRole('tab', { name: 'BMC' }).click()
  await expect(p.getByRole('list', { name: 'BMC details' })).toBeVisible()
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await p.screenshot({ path: `${SHOTS}/m4-bmc-mobile.png`, fullPage: true })
  await ctx.close()
})
