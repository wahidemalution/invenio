import { expect, test, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// ADR-0026. Sorts after smoke.spec.ts, so the admin already has the permanent password.
const run = Date.now().toString(36).toUpperCase().slice(-5)
const DEVICE = `srv-part-${run.toLowerCase()}`
const sn = (n: number) => `SN-${run}-${n}`

test.describe.configure({ mode: 'serial' })
let page: Page
let deviceUrl = ''
const errors: string[] = []

/** Creates what these tests need but do not test. */
const api = (path: string, body: object) => page.evaluate(async ([p, b]) => {
  const me = await (await fetch('/api/v1/auth/me')).json()
  const res = await fetch('/api/v1' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token }, body: JSON.stringify(b) })
  if (!res.ok) throw new Error(`${p}: ${res.status} ${await res.text()}`)
  return await res.json() as { id: string }
}, [path, body] as const)

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('console', msg => { if (msg.type() === 'error' && !/status of (401|409|422)/.test(msg.text())) errors.push(msg.text()) })
  await page.goto('/login')
  await page.getByLabel('Username').fill('e2e.admin')
  await page.getByLabel('Password', { exact: true }).fill('FAKE_PASSWORD_e2e_admin_2')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await ensureInventoryAdmin(page)
  const site = await api('/sites', { code: `PT${run}`, name: `Site parts ${run}` })
  const type = await api('/device-types', { manufacturer: 'ExampleCorp', model: `Server parts ${run}`, category: 'server', height_u: 1 })
  deviceUrl = `/infrastructure/devices/${(await api('/devices', { site_id: site.id, type_id: type.id, name: DEVICE })).id}?tab=parts`
})
test.afterAll(async () => { await page.close() })
const table = () => page.getByRole('table', { name: `Parts in ${DEVICE}` })

test('record two disks of the same model on a server', async () => {
  await page.goto(deviceUrl)
  await expect(page.getByText('No parts recorded for this device yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Add parts' }).click()
  const form = page.getByRole('dialog', { name: `Add parts to ${DEVICE}` })
  await form.getByLabel('Model').fill('PM883')
  await form.getByLabel('Capacity (GB)').fill('960')
  await form.getByLabel('Serial number 1').fill(sn(1))
  await form.getByLabel('Slot 1').fill('Bay 0')
  await form.getByRole('button', { name: 'Add row' }).click()
  await form.getByLabel('Serial number 2').fill(sn(2))
  await form.getByLabel('Slot 2').fill('Bay 1')
  await form.getByRole('button', { name: 'Add 2 parts' }).click()
  await expect(page.getByText('2 parts added.')).toBeVisible()
  await expect(table().getByRole('row', { name: new RegExp(sn(2)) })).toContainText('Bay 1')
})

test('a serial number that is already recorded is refused, with its place', async () => {
  await page.goto('/infrastructure/parts')
  await page.getByRole('button', { name: 'Add parts' }).click()
  const form = page.getByRole('dialog', { name: 'Add parts' })
  await form.getByLabel('Site').selectOption({ label: `PT${run} · Site parts ${run}` })
  await form.getByLabel('Serial number 1').fill(sn(1).toLowerCase())
  await form.getByRole('button', { name: 'Add 1 part' }).click()
  await expect(form.getByRole('alert')).toContainText(`already recorded: installed in ${DEVICE}, Bay 0`)
  await form.getByLabel('Serial number 1').fill(sn(3))
  await form.getByRole('button', { name: 'Add 1 part' }).click()
  await expect(page.getByText('1 part added.')).toBeVisible()
})

test('replace a disk with the spare; the old one goes to repair', async () => {
  await page.goto(deviceUrl)
  await table().getByRole('button', { name: `Replace ${sn(1)}` }).click()
  const form = page.getByRole('dialog', { name: `Replace ${sn(1)}` })
  await form.getByLabel('Search spare parts').fill(sn(3))
  await form.getByRole('radio', { name: new RegExp(sn(3)) }).check()
  await form.getByLabel('Removed part goes to').selectOption('repair')
  await form.getByLabel('Reason').fill('Disk failed')
  await form.getByRole('button', { name: 'Replace part' }).click()
  await expect(page.getByText(`${sn(1)} is replaced.`)).toBeVisible()
  await expect(table().getByRole('row', { name: new RegExp(sn(3)) })).toContainText('Bay 0')
  await expect(table().getByText(sn(1))).toHaveCount(0)

  await page.goto(`/infrastructure/parts?q=${sn(1)}`)
  const row = page.getByRole('table', { name: 'Parts' }).getByRole('row', { name: new RegExp(sn(1)) })
  await expect(row).toContainText('In repair')
  await row.getByRole('button', { name: `Details of ${sn(1)}` }).click()
  const history = page.getByRole('dialog', { name: sn(1) }).getByRole('list', { name: 'History' })
  await expect(history.getByRole('listitem')).toHaveCount(2)
  await expect(history).toContainText('Disk failed')
  await page.keyboard.press('Escape')
})

test('a server with parts cannot be archived', async () => {
  await page.goto(deviceUrl)
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Archive device' }).click()
  const form = page.getByRole('dialog', { name: `Archive ${DEVICE}` })
  await form.getByLabel('Archive reason').fill('Old')
  await form.getByRole('textbox').last().fill(DEVICE)
  await form.getByRole('button', { name: 'Archive device' }).click()
  await expect(form.getByRole('link', { name: /Remove the installed parts first/ })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('the add form stays usable at 390px, and no console errors', async () => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(deviceUrl)
  await expect(table()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Add parts' }).click()
  const form = page.getByRole('dialog', { name: `Add parts to ${DEVICE}` })
  await form.getByRole('button', { name: 'Add row' }).click()
  await expect(form.getByLabel('Slot 2')).toBeVisible()
  expect(errors).toEqual([])
})
