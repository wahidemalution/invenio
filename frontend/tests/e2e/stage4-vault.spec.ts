import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// Credential vault (ADR-0018) against the synthetic BMC at 192.0.2.12. Sorts
// after stage4-bmc, whose endpoint for that address is removed first, and
// leaves the address free for stage6-*. Passwords are synthetic.
const BASE = process.env.BASE_URL ?? 'https://caddy:8443'
const PIN = Object.fromEntries((process.env.E2E_BMC_PINS ?? '').split(',').filter(Boolean).map(kv => kv.split('=') as [string, string]))['12']
const PASSWORD = 'FAKE_PASSWORD_bmc_12'
const run = Date.now().toString(36).toUpperCase().slice(-5)
const SITE = `VA${run}`
const LABEL = `DL-RW-${run}`
const SHOTS = 'tests/shots'

test.describe.configure({ mode: 'serial' })
let page: Page
let siteId = ''
let typeId = ''
let deviceId = ''
let credentialId = ''
const errors: string[] = []

async function request(method: string, path: string, body?: unknown) {
  const me = await (await page.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
  return page.request.fetch('/api/v1' + path, { method, data: body, headers: { 'X-CSRF-Token': me.csrf_token, Origin: BASE, 'Content-Type': 'application/json' } })
}
async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(method, path, body)
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return (res.status() === 204 ? {} : await res.json()) as T
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('console', msg => { if (msg.type() === 'error' && !/status of (401|404|409|422)/.test(msg.text())) errors.push(msg.text()) })
  await page.goto('/login')
  await page.getByLabel('Username').fill('e2e.admin')
  await page.getByLabel('Password', { exact: true }).fill('FAKE_PASSWORD_e2e_admin_2')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)
  const existing = await call<{ items: { id: string; host: string; row_version: number }[] }>('GET', '/bmc/endpoints?limit=200')
  for (const e of existing.items.filter(e => e.host === '192.0.2.12')) await call('DELETE', `/bmc/endpoints/${e.id}?row_version=${e.row_version}`)
  siteId = (await call<{ id: string }>('POST', '/sites', { code: SITE, name: `Vault ${run}`, timezone: 'Asia/Jakarta' })).id
  await call('POST', '/bmc/management-cidrs', { site_id: siteId, cidr: '192.0.2.0/24', description: 'Synthetic BMC network' })
  // The narrowest network decides the site of a new credential; other specs approve the same /24.
  await call('POST', '/bmc/management-cidrs', { site_id: siteId, cidr: '192.0.2.12/32', description: 'Synthetic BMC' })
  typeId = (await call<{ id: string }>('POST', '/device-types', { manufacturer: `Synth ${run}`, model: `V-${run}`, category: 'server', height_u: 1 })).id
})
test.afterAll(async () => {
  expect(errors, 'unexpected console errors').toEqual([])
  await page.close()
})

const row = () => page.getByRole('table', { name: 'Stored credentials' }).getByRole('row', { name: new RegExp(LABEL) })

test('store a labelled credential', async () => {
  await page.goto('/settings/vault')
  await expect(page.getByRole('group', { name: 'Vault summary' })).toContainText('Answering')
  await page.getByRole('button', { name: 'Add credential' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add credential' })
  await dialog.getByLabel('Label').fill(LABEL)
  await expect(dialog.getByLabel('Site')).toHaveCount(0)
  await dialog.getByLabel('BMC IP address').fill('192.0.2.12')
  await dialog.getByLabel('SHA-256 fingerprint').fill(PIN!)
  await dialog.getByLabel('BMC username').fill('dcim-monitor')
  await dialog.getByLabel('BMC password').fill(PASSWORD)
  await page.screenshot({ path: `${SHOTS}/vault-add.png` })
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog).toBeHidden()
  await expect(row()).toContainText('Available')
  await expect(row()).toContainText(SITE)
})

test('add a device with it: the collector logs in and the credential is taken', async () => {
  await page.goto('/infrastructure/devices')
  await page.getByRole('button', { name: 'Add device' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add device' })
  await dialog.getByLabel('Device name').fill(`vault-srv-${run.toLowerCase()}`)
  await dialog.getByLabel('Site').selectOption(siteId)
  await dialog.getByLabel('Device type').selectOption(typeId)
  await dialog.getByLabel('Serial number', { exact: true }).fill('SYNTH8A-V')
  await dialog.getByLabel('BMC credential').selectOption({ label: `${LABEL} (192.0.2.12:443)` })
  await page.screenshot({ path: `${SHOTS}/vault-device.png` })
  await dialog.getByRole('button', { name: 'Create device' }).click()
  await expect(dialog).toBeHidden()
  const found = await call<{ items: { id: string }[] }>('GET', `/devices?site_id=${siteId}`)
  deviceId = found.items[0]!.id
  await page.goto(`/infrastructure/devices/${deviceId}`)
  await page.getByRole('tab', { name: 'BMC' }).click()
  await expect(page.getByRole('list', { name: 'BMC details' }).getByText('Reachable')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('link', { name: LABEL }).click()
  await expect(page.getByRole('heading', { level: 1, name: LABEL })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Credential details' })).toContainText('SYNTH8A-V')
  await expect(page.getByRole('table', { name: 'Vault log' }).getByText('Password released for a connection test')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retire' })).toHaveCount(0)
  credentialId = page.url().split('/').pop()!
  await page.screenshot({ path: `${SHOTS}/vault-credential.png`, fullPage: true })
})

test('a second device cannot use it', async () => {
  await page.goto('/settings/vault')
  await expect(row()).toContainText(/In use.*vault-srv-/)
  await expect(row().getByRole('link', { name: `View ${LABEL}` })).toBeVisible()
  await row().getByRole('button', { name: `Retire ${LABEL}` }).click()
  await expect(page.getByRole('dialog', { name: `${LABEL} is in use` }).getByRole('button', { name: 'Retire credential' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.screenshot({ path: `${SHOTS}/vault-list.png`, fullPage: true })
  const second = await request('POST', '/devices', { site_id: siteId, type_id: typeId, name: `vault-two-${run.toLowerCase()}`, bmc_credential_id: credentialId })
  expect(second.status()).toBe(409)
  expect(await second.text()).toContain('credential_in_use')
  const devices = await call<{ items: unknown[] }>('GET', `/devices?site_id=${siteId}`)
  expect(devices.items, 'the refused device is not left behind').toHaveLength(1)
})

test('edit one in use from the list: wrong password is seen, the right one repairs it', async () => {
  const save = async (password: string) => {
    await page.goto('/settings/vault')
    await row().getByRole('button', { name: `Edit ${LABEL}` }).click()
    const dialog = page.getByRole('dialog', { name: `Edit ${LABEL}` })
    await expect(dialog.getByLabel('BMC IP address')).toHaveValue('192.0.2.12')
    await dialog.getByLabel('BMC password').fill(password)
    await expect(dialog.getByRole('region', { name: 'Preview' })).toContainText('Saving tests the connection again.')
    if (password === PASSWORD) await page.screenshot({ path: `${SHOTS}/vault-edit.png` })
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toBeHidden()
    await page.goto(`/infrastructure/devices/${deviceId}?tab=bmc`)
  }
  const facts = page.getByRole('list', { name: 'BMC details' })
  await save('FAKE_PASSWORD_wrong')
  await expect(facts.getByText('Authentication failed')).toBeVisible({ timeout: 20_000 })
  await save(PASSWORD)
  await expect(facts.getByText('Reachable')).toBeVisible({ timeout: 20_000 })
})

test('no answer of the API carries the password', async () => {
  for (const path of [`/bmc/credentials/${credentialId}`, `/bmc/credentials?site_id=${siteId}`, `/bmc/credentials/${credentialId}/access`, `/devices/${deviceId}/bmc`]) {
    const text = await (await page.request.get('/api/v1' + path)).text()
    expect(text).not.toContain('FAKE_PASSWORD')
    expect(text).not.toContain('"password')
  }
})

test('both vault pages fit a phone, in light and dark', async ({ browser }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, colorScheme, viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })
    const p = await ctx.newPage()
    for (const [name, path] of [['list', '/settings/vault'], ['one', `/settings/vault/${credentialId}`]] as const) {
      await p.goto(path)
      await expect(p.getByRole('table').first()).toBeVisible()
      expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      await p.screenshot({ path: `${SHOTS}/vault-phone-${name}-${colorScheme}.png`, fullPage: true })
    }
    await ctx.close()
  }
})

test('removing the BMC retires the credential for good', async () => {
  await page.goto(`/infrastructure/devices/${deviceId}`)
  await page.getByRole('tab', { name: 'BMC' }).click()
  await page.getByRole('button', { name: 'Remove BMC' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove BMC' }).click()
  await expect(page.getByText(/No BMC for this device yet/)).toBeVisible()
  await page.goto('/settings/vault')
  await expect(row()).toContainText('Retired')
  const again = await request('POST', `/devices/${deviceId}/bmc`, { credential_id: credentialId })
  expect(again.status()).toBe(409)
})
