import { expect, test, type Locator, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// W11 flows. Sorts after stage2-inventory.spec.ts and smoke.spec.ts, so the admin already has the permanent password.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'

const run = Date.now().toString(36).toUpperCase().slice(-5)
const SITE = `CB${run}`
const SITE_NAME = `Site kabel ${run}`
const MODEL = `Switch 1U ${run}`
const SW1 = `sw-${run.toLowerCase()}-01`
const SW2 = `sw-${run.toLowerCase()}-02`
const SW3 = `sw-${run.toLowerCase()}-03`
const LABEL = `K-${run}`

test.describe.configure({ mode: 'serial' })

let page: Page
const errors: string[] = []

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('console', msg => {
    if (msg.type() === 'error' && !/status of (401|409|422)/.test(msg.text())) errors.push(msg.text())
  })
  await page.goto('/login')
  await page.getByLabel('Username').fill(ADMIN)
  await page.getByLabel('Password', { exact: true }).fill(ADMIN_PW)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)
})
test.afterAll(async () => { await page.close() })

async function pick(select: Locator, text: string | RegExp) {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value')
  expect(value, `option ${String(text)}`).toBeTruthy()
  await select.selectOption(value as string)
}

async function createDevice(name: string) {
  await page.goto('/infrastructure/devices')
  await page.getByRole('button', { name: 'Add device' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add device' })
  await pick(dialog.getByLabel('Site'), SITE)
  await pick(dialog.getByLabel('Device type'), MODEL)
  await dialog.getByLabel('Device name').fill(name)
  await dialog.getByRole('button', { name: 'Create device' }).click()
  await expect(dialog).toBeHidden()
}

async function applyTemplates(name: string) {
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Search devices').fill(name)
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await page.getByRole('tab', { name: 'Interfaces' }).click()
  // The templates were copied when the device was created; applying again is safe and adds nothing.
  await page.getByRole('button', { name: 'Apply type templates' }).click()
  await expect(page.getByText('All template interfaces already exist. Nothing was added.')).toBeVisible()
  const table = page.getByRole('table', { name: 'Device interfaces' })
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(table.getByText('eth0')).toBeVisible()
  await expect(table.getByText('eth1')).toBeVisible()
}

async function selectEnd(dialog: Locator, end: 'A' | 'B', device: string, iface: string) {
  await dialog.getByLabel(`Search device ${end}`).fill(device)
  await pick(dialog.getByLabel(`Device ${end}`, { exact: true }), device)
  await pick(dialog.getByLabel(`Interface ${end}`, { exact: true }), iface)
}

test('a type with two templates gives a new device two interfaces', async () => {
  await page.goto('/infrastructure/sites')
  await page.getByRole('button', { name: 'Add site' }).click()
  const siteDialog = page.getByRole('dialog', { name: 'Add site' })
  await siteDialog.getByLabel('Site code').fill(SITE)
  await siteDialog.getByLabel('Site name').fill(SITE_NAME)
  await siteDialog.getByRole('button', { name: 'Create site' }).click()
  await expect(siteDialog).toBeHidden()

  await page.goto('/infrastructure/device-types')
  await page.getByRole('button', { name: 'Add device type' }).click()
  const typeDialog = page.getByRole('dialog', { name: 'Add device type' })
  await typeDialog.getByLabel('Manufacturer').fill('Contoh E2E')
  await typeDialog.getByLabel('Model').fill(MODEL)
  await typeDialog.getByLabel('Height (U)').fill('1')
  for (const [i, name] of ['eth0', 'eth1'].entries()) {
    await typeDialog.getByRole('button', { name: 'Add template' }).click()
    await typeDialog.getByRole('group', { name: `Interface template ${i + 1}` }).getByLabel('Interface name').fill(name)
  }
  await typeDialog.getByRole('button', { name: 'Create device type' }).click()
  await expect(typeDialog).toBeHidden()

  for (const name of [SW1, SW2, SW3]) await createDevice(name)
  await applyTemplates(SW1)
  await applyTemplates(SW2)
  await applyTemplates(SW3)
})

test('connect two interfaces', async () => {
  await page.goto('/infrastructure/connections')
  await page.getByRole('button', { name: 'Connect cable', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect cable' })
  await pick(dialog.getByLabel('Site'), SITE)
  await selectEnd(dialog, 'A', SW1, 'eth0')
  await selectEnd(dialog, 'B', SW2, 'eth0')
  await dialog.getByLabel('Cable label').fill(LABEL)
  await dialog.getByRole('button', { name: 'Connect cable', exact: true }).click()
  await expect(dialog).toBeHidden()
  const row = page.getByRole('row', { name: new RegExp(LABEL) })
  await expect(row).toContainText(`${SW1}:eth0`)
  await expect(row).toContainText(`${SW2}:eth0`)
  await expect(row).toContainText('Connected')

  await page.goto('/infrastructure/devices')
  await page.getByLabel('Search devices').fill(SW1)
  await page.getByRole('link', { name: new RegExp(SW1) }).click()
  await page.getByRole('tab', { name: 'Interfaces' }).click()
  await expect(page.getByRole('link', { name: `${SW2}:eth0` })).toBeVisible()
})

test('a second cable on a connected interface is refused', async () => {
  await page.goto('/infrastructure/connections')
  await page.getByRole('button', { name: 'Connect cable', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect cable' })
  await pick(dialog.getByLabel('Site'), SITE)
  await dialog.getByLabel('Search device A').fill(SW1)
  await pick(dialog.getByLabel('Device A', { exact: true }), SW1)
  // The picker already lists the connected interface as disabled, with its peer.
  const connected = dialog.getByLabel('Interface A', { exact: true }).locator('option', { hasText: 'eth0' })
  await expect(connected).toBeDisabled()
  await expect(connected).toContainText(`${SW2}:eth0`)
  await pick(dialog.getByLabel('Interface A', { exact: true }), 'eth1')
  await selectEnd(dialog, 'B', SW3, 'eth0')
  await dialog.getByLabel('Cable label').fill(LABEL)
  await dialog.getByRole('button', { name: 'Connect cable', exact: true }).click()
  // Same label in the same site is refused by the API.
  await expect(dialog.getByRole('alert')).toContainText('Another cable already uses this label')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // The form holds unsaved input, so the split editor asks first (ADR-0016).
  await dialog.getByRole('button', { name: 'Discard changes' }).click()
  await expect(dialog).toBeHidden()
})

test('the API refuses a second cable on a connected interface even if the UI is bypassed', async () => {
  const list = await page.request.get('/api/v1/cables?limit=50')
  const cable = (await list.json()).items.find((c: { label: string | null }) => c.label === LABEL)
  expect(cable).toBeTruthy()
  const me = await (await page.request.get('/api/v1/auth/me')).json()
  const res = await page.request.post('/api/v1/cables', {
    headers: { 'X-CSRF-Token': me.csrf_token, Origin: new URL(page.url()).origin },
    data: { a_interface_id: cable.a.interface_id, b_interface_id: cable.b.interface_id }
  })
  expect(res.status()).toBe(409)
  expect((await res.json()).error.code).toBe('interface_connected')
})

test('archiving a device with a cable is blocked and links to its cables', async () => {
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Search devices').fill(SW1)
  await page.getByRole('link', { name: new RegExp(SW1) }).click()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Archive device' }).click()
  const dialog = page.getByRole('dialog', { name: `Archive ${SW1}` })
  await dialog.getByLabel('Archive reason').fill('Uji pemblokiran')
  await dialog.getByLabel(/Type "/).fill(SW1)
  await dialog.getByRole('button', { name: 'Archive device' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Disconnect all cables')
  await dialog.getByRole('link', { name: /Connections page/ }).click()
  await expect(page).toHaveURL(/\/infrastructure\/connections\?device_id=/)
  await expect(page.getByRole('row', { name: new RegExp(LABEL) })).toBeVisible()
})

test('disconnecting frees both interfaces', async () => {
  await page.goto('/infrastructure/connections')
  await page.getByRole('button', { name: new RegExp(`Disconnect cable ${LABEL}`) }).click()
  const dialog = page.getByRole('dialog', { name: new RegExp(`Disconnect cable ${LABEL}`) })
  await dialog.getByRole('button', { name: 'Disconnect cable' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('row', { name: new RegExp(LABEL) })).toHaveCount(0)

  await page.getByRole('button', { name: 'Connect cable', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'Connect cable' })
  await pick(create.getByLabel('Site'), SITE)
  await create.getByLabel('Search device A').fill(SW1)
  await pick(create.getByLabel('Device A', { exact: true }), SW1)
  await expect(create.getByLabel('Interface A', { exact: true }).locator('option', { hasText: 'eth0' })).toBeEnabled()
  await create.getByRole('button', { name: 'Cancel' }).click()
  await create.getByRole('button', { name: 'Discard changes' }).click()
  await expect(create).toBeHidden()
})

test('connections page has no horizontal overflow at 375px', async () => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/infrastructure/connections')
  await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible()
  await page.getByRole('button', { name: 'Connect cable', exact: true }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 800 })
})

test('no console errors during the cable run', () => {
  expect(errors).toEqual([])
})
