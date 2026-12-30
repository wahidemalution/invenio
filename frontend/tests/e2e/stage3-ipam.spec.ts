import { expect, test, type Locator, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// M3 IPAM flows. Sorts after stage2-* so the admin already has the permanent password.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'

const run = Date.now().toString(36).toUpperCase().slice(-5)
const VRF = `VRF${run}`
const PARENT = '10.77.0.0/16'
const CHILD = '10.77.1.0/24'
const SITE = `IP${run}`
const SITE_NAME = `Site ipam ${run}`
const MODEL = `Server IPAM ${run}`
const DEVICE = `srv-ip-${run.toLowerCase()}`
const VID = String(2000 + (parseInt(run, 36) % 2000))
const VLAN_NAME = `vlan-${run.toLowerCase()}`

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

async function openPrefixDialog() {
  await page.goto('/ipam/prefixes')
  await page.getByRole('button', { name: 'Add prefix' }).click()
  return page.getByRole('dialog', { name: 'Add prefix' })
}

async function openIps() {
  await page.goto('/ipam/prefixes')
  await page.getByRole('button', { name: `View IPs ${CHILD}` }).click()
  const dialog = page.getByRole('dialog', { name: `IP addresses in ${CHILD}` })
  await expect(dialog.getByRole('table', { name: `Available addresses in ${CHILD}` })).toBeVisible()
  return dialog
}

/** Assigns an available address to a device from the popup. */
async function assign(ips: Locator, address: string, device: string, iface?: string) {
  await ips.getByRole('button', { name: `Assign ${address}`, exact: true }).click()
  const form = page.getByRole('dialog', { name: `Assign ${address}` })
  await form.getByLabel('Search devices').fill(device)
  await form.getByRole('radio', { name: new RegExp(device) }).check()
  if (iface) await pick(form.getByLabel('Interface (optional)'), iface)
  await form.getByRole('button', { name: 'Assign address' }).click()
  await expect(ips.getByText(`${address} is assigned to ${device}.`)).toBeVisible()
}

test('create a VRF', async () => {
  await page.goto('/ipam/vlans')
  await page.getByRole('button', { name: 'Add VRF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add VRF' })
  await dialog.getByLabel('VRF name').fill(VRF)
  await dialog.getByRole('button', { name: 'Create VRF' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('table', { name: 'VRF list' }).getByText(VRF, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete VRF Global' })).toBeDisabled()
})

test('create a parent and a child prefix; the child is indented', async () => {
  for (const network of [PARENT, CHILD]) {
    const dialog = await openPrefixDialog()
    await pick(dialog.getByLabel('VRF', { exact: true }), VRF)
    await dialog.getByLabel('Prefix (CIDR)').fill(network)
    await dialog.getByRole('button', { name: 'Create prefix' }).click()
    await expect(dialog).toBeHidden()
  }
  await page.goto('/ipam/prefixes')
  const table = page.getByRole('rowgroup', { name: `VRF: ${VRF}` })
  await expect(table.locator('.tree-cell[data-depth="0"]', { hasText: PARENT })).toBeVisible()
  await expect(table.locator('.tree-cell[data-depth="1"]', { hasText: CHILD })).toBeVisible()
  // A parent is represented by its children, so only the child lists available addresses.
  await table.getByRole('button', { name: `View IPs ${PARENT}` }).click()
  const parent = page.getByRole('dialog', { name: `IP addresses in ${PARENT}` })
  await expect(parent.getByRole('tab', { name: 'Active' })).toBeVisible()
  await expect(parent.getByRole('tab', { name: /Available/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect((await openIps()).getByText(/of .* usable addresses/)).toBeVisible()
})

test('create an address and refuse a duplicate with a clear message', async () => {
  await page.goto('/ipam/addresses')
  await page.getByRole('button', { name: 'Add IP address' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add IP address' })
  await pick(dialog.getByLabel('VRF', { exact: true }), VRF)
  await dialog.getByLabel('IP address').fill('10.77.1.10')
  await dialog.getByRole('button', { name: 'Create address' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('table', { name: 'IP address list' }).getByText('10.77.1.10', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Add IP address' }).click()
  const again = page.getByRole('dialog', { name: 'Add IP address' })
  await pick(again.getByLabel('VRF', { exact: true }), VRF)
  await again.getByLabel('IP address').fill('10.77.1.10')
  await again.getByRole('button', { name: 'Create address' }).click()
  await expect(again.getByRole('alert')).toContainText('already in use')
  await again.getByRole('button', { name: 'Cancel' }).click()
  // The form holds unsaved input, so the split editor asks first (ADR-0016).
  await again.getByRole('button', { name: 'Discard changes' }).click()
  await expect(again).toBeHidden()
})

test('lists the available addresses lowest first; a reserved one leaves the list and can be released', async () => {
  const ips = await openIps()
  const first = ips.locator('tbody tr').first()
  await expect(first).toContainText('10.77.1.1')
  await expect(ips.getByRole('button', { name: 'Assign 10.77.1.10', exact: true })).toHaveCount(0) // recorded above
  for (const address of ['10.77.1.1', '10.77.1.2']) {
    await ips.getByRole('button', { name: `Reserve ${address}`, exact: true }).click()
    const form = page.getByRole('dialog', { name: `Reserve ${address}` })
    await form.getByLabel('Reserved for (optional)').fill('Gateway')
    await form.getByRole('button', { name: 'Reserve address' }).click()
    await expect(ips.getByText(`${address} is reserved.`)).toBeVisible()
  }
  await expect(first).toContainText('10.77.1.3')

  await ips.getByRole('tab', { name: /Reserved/ }).click()
  const reserved = ips.getByRole('table', { name: `Reserved addresses in ${CHILD}` })
  await expect(reserved.locator('tbody tr')).toHaveCount(2)
  await reserved.getByRole('button', { name: 'Delete 10.77.1.1' }).click()
  await page.getByRole('dialog', { name: 'Delete address 10.77.1.1' }).getByRole('button', { name: 'Delete address' }).click()
  await expect(ips.getByText('10.77.1.1 is available again.')).toBeVisible()
  await expect(reserved.locator('tbody tr')).toHaveCount(1)
  await ips.getByRole('tab', { name: /Available/ }).click()
  await expect(first).toContainText('10.77.1.1')
})

test('create a VLAN, a device with idrac and eth0, and attach the VLAN', async () => {
  await page.goto('/ipam/vlans')
  await page.getByRole('button', { name: 'Add VLAN' }).click()
  const vlanDialog = page.getByRole('dialog', { name: 'Add VLAN' })
  await vlanDialog.getByLabel('VLAN ID').fill(VID)
  await vlanDialog.getByLabel('VLAN name').fill(VLAN_NAME)
  await vlanDialog.getByRole('button', { name: 'Create VLAN' }).click()
  await expect(vlanDialog).toBeHidden()
  const row = page.getByRole('row', { name: new RegExp(VLAN_NAME) })
  await expect(row).toContainText('Global')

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
  for (const [i, [name, kind]] of [['idrac', 'bmc'], ['eth0', 'rj45']].entries()) {
    await typeDialog.getByRole('button', { name: 'Add template' }).click()
    const group = typeDialog.getByRole('group', { name: `Interface template ${i + 1}` })
    await group.getByLabel('Interface name').fill(name as string)
    await group.getByLabel('Type', { exact: true }).selectOption(kind as string)
  }
  await typeDialog.getByRole('button', { name: 'Create device type' }).click()
  await expect(typeDialog).toBeHidden()

  await page.goto('/infrastructure/devices')
  await page.getByRole('button', { name: 'Add device' }).click()
  const dev = page.getByRole('dialog', { name: 'Add device' })
  await pick(dev.getByLabel('Site', { exact: true }), SITE)
  await pick(dev.getByLabel('Device type'), MODEL)
  await dev.getByLabel('Device name').fill(DEVICE)
  await dev.getByRole('button', { name: 'Create device' }).click()
  await expect(dev).toBeHidden()

  await page.getByLabel('Search devices').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('tab', { name: 'Interfaces' }).click()
  await page.getByRole('button', { name: 'Apply type templates' }).click()
  // Templates are copied when the device is created; applying again is safe and adds nothing.
  await expect(page.getByText('All template interfaces already exist. Nothing was added.')).toBeVisible()

  await page.getByRole('button', { name: 'Edit VLANs for interface eth0' }).click()
  const vd = page.getByRole('dialog', { name: 'VLANs for interface eth0' })
  await vd.getByLabel(new RegExp(`VLAN ${VID} `)).check()
  await vd.getByLabel(`VLAN ${VID} mode`, { exact: true }).selectOption('untagged')
  await vd.getByRole('button', { name: 'Save VLANs' }).click()
  await expect(vd).toBeHidden()
  await expect(page.getByRole('table', { name: 'Device interfaces' })).toContainText(`VLAN ${VID} ${VLAN_NAME} (untagged)`)
})

test('an address assigned to the interface shows on the device and in the address list', async () => {
  await assign(await openIps(), '10.77.1.3', DEVICE, 'eth0')
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Search devices').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('tab', { name: 'Interfaces' }).click()
  await expect(page.getByRole('table', { name: 'Device interfaces' })).toContainText('10.77.1.3')
  await page.getByRole('link', { name: 'View IP addresses' }).click()
  await expect(page).toHaveURL(/\/ipam\/addresses\?device_id=/)
  await expect(page.getByRole('table', { name: 'IP address list' }).getByRole('link', { name: `${DEVICE}:eth0` })).toBeVisible()
})

// ADR-0014: a network has a type, and an IP is recorded against a device without an interface.
test('an IPMI network lists the device that uses an address', async () => {
  await page.goto('/ipam/prefixes')
  const table = page.getByRole('rowgroup', { name: `VRF: ${VRF}` })
  await table.getByRole('button', { name: `Actions for ${CHILD}` }).click()
  await page.getByRole('menuitem', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: `Edit prefix ${CHILD}` })
  await edit.getByLabel('Network type').selectOption('ipmi')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(edit).toBeHidden()
  await expect(table.getByRole('row', { name: new RegExp(CHILD.replace(/[./]/g, '\\$&')) }).getByText('IPMI', { exact: true })).toBeVisible()

  const ips = await openIps()
  await ips.getByRole('searchbox', { name: 'Search addresses' }).fill('50')
  await assign(ips, '10.77.1.50', DEVICE)
  await expect(ips.getByText('No available address matches your search.')).toBeVisible()
  await ips.getByRole('tab', { name: /Active/ }).click()
  const active = ips.getByRole('table', { name: `Active addresses in ${CHILD}` })
  await expect(active.getByRole('row', { name: /10\.77\.1\.50/ }).getByRole('link', { name: DEVICE })).toBeVisible()
})

test('archiving a device with addresses is refused with a link to them', async () => {
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Search devices').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Archive device' }).click()
  const dialog = page.getByRole('dialog', { name: `Archive ${DEVICE}` })
  await dialog.getByLabel('Archive reason').fill('Uji pemblokiran alamat')
  await dialog.getByLabel(/Type "/).fill(DEVICE)
  await dialog.getByRole('button', { name: 'Archive device' }).click()
  await expect(dialog.getByRole('alert')).toContainText('IP addresses')
  await expect(dialog.getByRole('link', { name: /device's IP addresses/ })).toBeVisible()
})

test('IPAM pages have no horizontal overflow at 375px', async () => {
  await page.setViewportSize({ width: 375, height: 800 })
  for (const path of ['/ipam/prefixes', '/ipam/addresses', '/ipam/vlans']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
})

test('no console errors during the IPAM run', () => {
  expect(errors).toEqual([])
})
