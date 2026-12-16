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
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()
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
  await page.getByRole('button', { name: 'Tambah prefix' }).click()
  return page.getByRole('dialog', { name: 'Tambah prefix' })
}

async function allocate(opts: { device?: string; iface?: string } = {}) {
  await page.goto('/ipam/prefixes')
  await page.getByRole('button', { name: `Alokasikan alamat dari ${CHILD}` }).click()
  const dialog = page.getByRole('dialog', { name: `Alokasikan alamat dari ${CHILD}` })
  if (opts.device) {
    await dialog.getByLabel('Cari perangkat', { exact: true }).fill(opts.device)
    await pick(dialog.getByLabel('Perangkat', { exact: true }), opts.device)
    await pick(dialog.getByLabel('Antarmuka', { exact: true }), opts.iface ?? 'eth0')
  }
  await dialog.getByRole('button', { name: 'Alokasikan alamat' }).click()
  const result = dialog.getByRole('status')
  await expect(result).toContainText('Alamat dialokasikan')
  const address = (await result.locator('strong').innerText()).trim()
  await dialog.getByRole('button', { name: 'Tutup' }).click()
  return address
}

test('create a VRF', async () => {
  await page.goto('/ipam/vlans')
  await page.getByRole('button', { name: 'Tambah VRF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Tambah VRF' })
  await dialog.getByLabel('Nama VRF').fill(VRF)
  await dialog.getByRole('button', { name: 'Buat VRF' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('table', { name: 'Daftar VRF' }).getByText(VRF, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hapus VRF Global' })).toBeDisabled()
})

test('create a parent and a child prefix; the child is indented', async () => {
  for (const network of [PARENT, CHILD]) {
    const dialog = await openPrefixDialog()
    await pick(dialog.getByLabel('VRF', { exact: true }), VRF)
    await dialog.getByLabel('Prefix (CIDR)').fill(network)
    await dialog.getByRole('button', { name: 'Buat prefix' }).click()
    await expect(dialog).toBeHidden()
  }
  await page.goto('/ipam/prefixes')
  const table = page.getByRole('table', { name: `Prefix di VRF ${VRF}` })
  await expect(table.locator('.tree-cell[data-depth="0"]', { hasText: PARENT })).toBeVisible()
  await expect(table.locator('.tree-cell[data-depth="1"]', { hasText: CHILD })).toBeVisible()
  // The parent is not an allocation target; the active leaf is.
  await expect(table.getByRole('button', { name: `Alokasikan alamat dari ${PARENT}` })).toHaveCount(0)
  await expect(table.getByRole('button', { name: `Alokasikan alamat dari ${CHILD}` })).toBeVisible()

  await table.getByRole('button', { name: `Lihat IP ${CHILD}` }).click()
  await expect(page.getByText(/dari .* alamat yang dapat dipakai/)).toBeVisible()
})

test('create an address and refuse a duplicate in Indonesian', async () => {
  await page.goto('/ipam/addresses')
  await page.getByRole('button', { name: 'Tambah alamat' }).click()
  const dialog = page.getByRole('dialog', { name: 'Tambah alamat IP' })
  await pick(dialog.getByLabel('VRF', { exact: true }), VRF)
  await dialog.getByLabel('Alamat IP').fill('10.77.1.10')
  await dialog.getByRole('button', { name: 'Buat alamat' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('table', { name: 'Daftar alamat IP' }).getByText('10.77.1.10', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Tambah alamat' }).click()
  const again = page.getByRole('dialog', { name: 'Tambah alamat IP' })
  await pick(again.getByLabel('VRF', { exact: true }), VRF)
  await again.getByLabel('Alamat IP').fill('10.77.1.10')
  await again.getByRole('button', { name: 'Buat alamat' }).click()
  await expect(again.getByRole('alert')).toContainText('sudah dipakai')
  await again.getByRole('button', { name: 'Batal' }).click()
})

test('allocation returns the lowest free usable address, then the next one', async () => {
  const first = await allocate()
  expect(first).toBe('10.77.1.1')
  const second = await allocate()
  expect(second).toBe('10.77.1.2')
})

test('create a VLAN, a device with idrac and eth0, and attach the VLAN', async () => {
  await page.goto('/ipam/vlans')
  await page.getByRole('button', { name: 'Tambah VLAN' }).click()
  const vlanDialog = page.getByRole('dialog', { name: 'Tambah VLAN' })
  await vlanDialog.getByLabel('VLAN ID').fill(VID)
  await vlanDialog.getByLabel('Nama VLAN').fill(VLAN_NAME)
  await vlanDialog.getByRole('button', { name: 'Buat VLAN' }).click()
  await expect(vlanDialog).toBeHidden()
  const row = page.getByRole('row', { name: new RegExp(VLAN_NAME) })
  await expect(row).toContainText('Global')

  await page.goto('/infrastructure/sites')
  await page.getByRole('button', { name: 'Tambah site' }).click()
  const siteDialog = page.getByRole('dialog', { name: 'Tambah site' })
  await siteDialog.getByLabel('Kode site').fill(SITE)
  await siteDialog.getByLabel('Nama site').fill(SITE_NAME)
  await siteDialog.getByRole('button', { name: 'Buat site' }).click()
  await expect(siteDialog).toBeHidden()

  await page.goto('/infrastructure/device-types')
  await page.getByRole('button', { name: 'Tambah tipe' }).click()
  const typeDialog = page.getByRole('dialog', { name: 'Tambah tipe perangkat' })
  await typeDialog.getByLabel('Produsen').fill('Contoh E2E')
  await typeDialog.getByLabel('Model').fill(MODEL)
  await typeDialog.getByLabel('Tinggi (U)').fill('1')
  for (const [i, [name, kind]] of [['idrac', 'bmc'], ['eth0', 'rj45']].entries()) {
    await typeDialog.getByRole('button', { name: 'Tambah template' }).click()
    const group = typeDialog.getByRole('group', { name: `Template antarmuka ${i + 1}` })
    await group.getByLabel('Nama antarmuka').fill(name as string)
    await group.getByLabel('Jenis', { exact: true }).selectOption(kind as string)
  }
  await typeDialog.getByRole('button', { name: 'Buat tipe' }).click()
  await expect(typeDialog).toBeHidden()

  await page.goto('/infrastructure/devices')
  await page.getByRole('button', { name: 'Tambah perangkat' }).click()
  const dev = page.getByRole('dialog', { name: 'Tambah perangkat' })
  await pick(dev.getByLabel('Site', { exact: true }), SITE)
  await pick(dev.getByLabel('Tipe perangkat'), MODEL)
  await dev.getByLabel('Nama perangkat').fill(DEVICE)
  await dev.getByRole('button', { name: 'Buat perangkat' }).click()
  await expect(dev).toBeHidden()

  await page.getByLabel('Cari perangkat').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('tab', { name: 'Antarmuka' }).click()
  await page.getByRole('button', { name: 'Terapkan template tipe' }).click()
  // Templates are copied when the device is created; applying again is safe and adds nothing.
  await expect(page.getByText('Semua antarmuka dari template sudah ada. Tidak ada yang ditambahkan.')).toBeVisible()

  await page.getByRole('button', { name: 'Ubah VLAN antarmuka eth0' }).click()
  const vd = page.getByRole('dialog', { name: 'VLAN antarmuka eth0' })
  await vd.getByLabel(new RegExp(`VLAN ${VID} `)).check()
  await vd.getByLabel(`Mode VLAN ${VID}`, { exact: true }).selectOption('untagged')
  await vd.getByRole('button', { name: 'Simpan VLAN' }).click()
  await expect(vd).toBeHidden()
  await expect(page.getByRole('table', { name: 'Antarmuka perangkat' })).toContainText(`VLAN ${VID} ${VLAN_NAME} (untagged)`)
})

test('an address allocated to the interface shows on the device and in the address list', async () => {
  const address = await allocate({ device: DEVICE, iface: 'eth0' })
  expect(address).toBe('10.77.1.3')
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Cari perangkat').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('tab', { name: 'Antarmuka' }).click()
  await expect(page.getByRole('table', { name: 'Antarmuka perangkat' })).toContainText('10.77.1.3')
  await page.getByRole('link', { name: 'Lihat alamat IP' }).click()
  await expect(page).toHaveURL(/\/ipam\/addresses\?device_id=/)
  await expect(page.getByRole('table', { name: 'Daftar alamat IP' }).getByRole('link', { name: `${DEVICE}:eth0` })).toBeVisible()
})

// ADR-0014: a network has a type, and an IP is recorded against a device without an interface.
test('an IPMI network lists the device that uses an address', async () => {
  await page.goto('/ipam/prefixes')
  const table = page.getByRole('table', { name: `Prefix di VRF ${VRF}` })
  await table.getByRole('button', { name: `Ubah prefix ${CHILD}` }).click()
  const edit = page.getByRole('dialog', { name: `Ubah prefix ${CHILD}` })
  await edit.getByLabel('Jenis jaringan').selectOption('ipmi')
  await edit.getByRole('button', { name: 'Simpan perubahan' }).click()
  await expect(edit).toBeHidden()
  await expect(table.getByRole('row', { name: new RegExp(CHILD.replace(/[./]/g, '\\$&')) }).getByText('IPMI', { exact: true })).toBeVisible()

  await table.getByRole('button', { name: `Lihat IP ${CHILD}` }).click()
  await page.getByRole('button', { name: `Tambah IP ke ${CHILD}` }).click()
  const dialog = page.getByRole('dialog', { name: 'Tambah alamat IP' })
  await pick(dialog.getByLabel('VRF', { exact: true }), VRF)
  await dialog.getByLabel('Alamat IP').fill('10.77.1.50')
  await dialog.getByLabel('Cari perangkat', { exact: true }).fill(DEVICE)
  await pick(dialog.getByLabel('Perangkat', { exact: true }), DEVICE)
  await dialog.getByRole('button', { name: 'Buat alamat' }).click()
  await expect(dialog).toBeHidden()
  const used = page.getByRole('table', { name: `IP terpakai di ${CHILD}` })
  await expect(used.getByRole('row', { name: /10\.77\.1\.50/ }).getByRole('link', { name: DEVICE })).toBeVisible()
})

test('archiving a device with addresses is refused with a link to them', async () => {
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Cari perangkat').fill(DEVICE)
  await page.getByRole('link', { name: new RegExp(DEVICE) }).click()
  await page.getByRole('button', { name: 'Tindakan lain' }).click()
  await page.getByRole('menuitem', { name: 'Arsipkan perangkat' }).click()
  const dialog = page.getByRole('dialog', { name: `Arsipkan ${DEVICE}` })
  await dialog.getByLabel('Alasan pengarsipan').fill('Uji pemblokiran alamat')
  await dialog.getByLabel(/Ketik/).fill(DEVICE)
  await dialog.getByRole('button', { name: 'Arsipkan perangkat' }).click()
  await expect(dialog.getByRole('alert')).toContainText('alamat IP')
  await expect(dialog.getByRole('link', { name: /alamat IP perangkat ini/ })).toBeVisible()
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
