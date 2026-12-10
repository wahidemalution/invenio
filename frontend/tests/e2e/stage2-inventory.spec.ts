import { expect, test, type Locator, type Page } from '@playwright/test'
import { ensureInventoryAdmin } from './grant-inventory'

// M2 inventory flows against the real stack. This file sorts after smoke.spec.ts on
// purpose: the smoke suite performs the admin's forced first password change and
// creates e2e.viewer, so here both accounts already use their permanent passwords.
const ADMIN = 'e2e.admin'
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const VIEWER = 'e2e.viewer'
const VIEWER_PW = 'FAKE_PASSWORD_e2e_view_2'

// Unique per run so a reused database never collides on codes or names.
const run = Date.now().toString(36).toUpperCase().slice(-5)
const SITE = `E2E${run}`
const SITE_NAME = `Site uji ${run}`
const ROOM = 'R1'
const RACK = `RK${run}`
const TYPE_MODEL = `Server 2U ${run}`
const DEV1 = `srv-${run.toLowerCase()}-01`
const DEV2 = `srv-${run.toLowerCase()}-02`

test.describe.configure({ mode: 'serial' })

let page: Page
const errors: string[] = []

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('console', msg => {
    // Expected 401/409 responses are logged by the browser as resource errors; they are handled in the UI.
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

const section = (p: Page, heading: string): Locator => p.locator('.section', { has: p.getByRole('heading', { level: 2, name: heading }) })

/** Selects an option by visible text (string or pattern) through its value, since label matching is exact. */
async function pick(select: Locator, text: string | RegExp) {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value')
  expect(value, `option ${String(text)}`).toBeTruthy()
  await select.selectOption(value as string)
}

async function openDevice(name: string) {
  await page.goto('/infrastructure/devices')
  await page.getByLabel('Cari nama, asset tag, atau nomor seri').fill(name)
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

async function createDevice(name: string) {
  await page.goto('/infrastructure/devices')
  await page.getByRole('button', { name: 'Tambah perangkat' }).click()
  const dialog = page.getByRole('dialog', { name: 'Tambah perangkat' })
  await pick(dialog.getByLabel('Site'), `${SITE} · ${SITE_NAME}`)
  await pick(dialog.getByLabel('Tipe perangkat'), TYPE_MODEL)
  await dialog.getByLabel('Nama perangkat').fill(name)
  await dialog.getByRole('button', { name: 'Buat perangkat' }).click()
  await expect(dialog).toBeHidden()
}

async function startPlacement(buttonName: string, startU: string) {
  await page.getByRole('tab', { name: 'Lokasi & riwayat' }).click()
  await page.getByRole('button', { name: buttonName }).click()
  const dialog = page.getByRole('dialog')
  await pick(dialog.getByLabel('Rack tujuan'), RACK)
  await dialog.getByLabel('U awal (U terendah)').fill(startU)
  return dialog
}

test('create site, room, device type and rack', async () => {
  await page.goto('/infrastructure/sites')
  await page.getByRole('button', { name: 'Tambah site' }).click()
  const siteDialog = page.getByRole('dialog', { name: 'Tambah site' })
  await siteDialog.getByLabel('Kode site').fill(SITE)
  await siteDialog.getByLabel('Nama site').fill(SITE_NAME)
  await siteDialog.getByRole('button', { name: 'Buat site' }).click()
  await expect(siteDialog).toBeHidden()
  const card = section(page, `${SITE} · ${SITE_NAME}`)
  await expect(card).toBeVisible()

  await card.getByRole('button', { name: 'Tambah ruangan' }).click()
  const roomDialog = page.getByRole('dialog', { name: `Tambah ruangan di ${SITE}` })
  await roomDialog.getByLabel('Kode ruangan').fill(ROOM)
  await roomDialog.getByLabel('Nama ruangan').fill('Ruang server utama')
  await roomDialog.getByRole('button', { name: 'Buat ruangan' }).click()
  await expect(card.getByRole('table', { name: `Ruangan di ${SITE}` }).getByText('Ruang server utama')).toBeVisible()

  await page.goto('/infrastructure/device-types')
  await page.getByRole('button', { name: 'Tambah tipe' }).click()
  const typeDialog = page.getByRole('dialog', { name: 'Tambah tipe perangkat' })
  await typeDialog.getByLabel('Produsen').fill('Contoh E2E')
  await typeDialog.getByLabel('Model').fill(TYPE_MODEL)
  await typeDialog.getByLabel('Tinggi (U)').fill('2')
  await typeDialog.getByRole('button', { name: 'Tambah template' }).click()
  await typeDialog.getByLabel('Nama antarmuka').fill('eth0')
  await typeDialog.getByRole('button', { name: 'Buat tipe' }).click()
  await expect(typeDialog).toBeHidden()
  await expect(page.getByRole('table', { name: 'Daftar tipe perangkat' }).getByText(TYPE_MODEL)).toBeVisible()

  await page.goto('/infrastructure/racks')
  await page.getByRole('button', { name: 'Tambah rack' }).click()
  const rackDialog = page.getByRole('dialog', { name: 'Tambah rack' })
  await pick(rackDialog.getByLabel('Ruangan'), `${SITE} · ${ROOM} · Ruang server utama`)
  await rackDialog.getByLabel('Kode rack').fill(RACK)
  await rackDialog.getByLabel('Nama rack').fill('Rack uji')
  await rackDialog.getByLabel('Tinggi (U)').fill('12')
  await rackDialog.getByRole('button', { name: 'Buat rack' }).click()
  await expect(rackDialog).toBeHidden()
  const row = page.getByRole('row', { name: new RegExp(RACK) })
  await expect(row).toContainText('Terpakai 0 U · Dipesan 0 U · Bebas 12 U')
  await expect(row).toContainText('—')
})

test('place a device and see it in the elevation', async () => {
  await createDevice(DEV1)
  await openDevice(DEV1)
  const dialog = await startPlacement('Pasang di rack', '5')
  await dialog.getByLabel('Alasan').fill('Pemasangan awal')
  await expect(dialog.getByText(/tidak ada konflik/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Konfirmasi pemasangan' }).click()
  await expect(dialog).toBeHidden()

  await page.goto('/infrastructure/racks')
  await page.getByRole('link', { name: new RegExp(RACK) }).click()
  await expect(page.getByRole('heading', { level: 1, name: `Rack ${RACK}` })).toBeVisible()
  const block = page.getByRole('button', { name: new RegExp(`${DEV1}.*U5 sampai U6`) }).first()
  await expect(block).toBeVisible()
  await block.focus()
  await page.keyboard.press('Enter')
  const drawer = page.getByRole('dialog', { name: DEV1 })
  await expect(drawer.getByRole('link', { name: 'Buka detail perangkat' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Belakang', exact: true }).click()
  await expect(page.getByRole('button', { name: new RegExp(DEV1) }).first()).toBeVisible()
  await page.getByRole('tab', { name: 'Riwayat penempatan' }).click()
  await expect(page.getByRole('table', { name: 'Riwayat penempatan rack' }).getByText('Pemasangan awal')).toBeVisible()
})

test('an overlapping placement is rejected with a visible conflict', async () => {
  await createDevice(DEV2)
  await openDevice(DEV2)
  const dialog = await startPlacement('Pasang di rack', '6')
  const alert = dialog.getByRole('alert')
  await expect(alert).toContainText('Unit rack yang diminta sudah terisi.')
  await expect(alert).toContainText(DEV1)
  await expect(alert).toContainText('U6')
  await expect(dialog.getByRole('button', { name: 'Konfirmasi pemasangan' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Batal' }).click()
  await expect(page.getByText('Belum terpasang di rack.')).toBeVisible()
})

test('move preview shows the result and changes nothing until confirmed', async () => {
  await openDevice(DEV1)
  const dialog = await startPlacement('Pindahkan perangkat', '9')
  await expect(dialog.getByText(/Perangkat akan dipindahkan di U9 sampai U10/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Batal' }).click()
  await expect(page.getByRole('link', { name: RACK })).toBeVisible()
  await expect(page.getByText('U5 sampai U6').first()).toBeVisible()

  const again = await startPlacement('Pindahkan perangkat', '9')
  await again.getByLabel('Alasan').fill('Rapikan kabel')
  await expect(again.getByText(/tidak ada konflik/)).toBeVisible()
  await again.getByRole('button', { name: 'Konfirmasi pemindahan' }).click()
  await expect(again).toBeHidden()
  await expect(page.getByText('U9 sampai U10').first()).toBeVisible()
  await expect(page.getByRole('table', { name: 'Riwayat penempatan perangkat' }).getByText('Rapikan kabel')).toBeVisible()
})

test('archiving needs the typed device name, a reason and release confirmation', async () => {
  await openDevice(DEV1)
  await page.getByRole('button', { name: 'Arsipkan perangkat' }).click()
  const dialog = page.getByRole('dialog', { name: `Arsipkan ${DEV1}` })
  const submit = dialog.getByRole('button', { name: 'Arsipkan perangkat' })
  await expect(submit).toBeDisabled()
  await dialog.getByLabel('Alasan pengarsipan').fill('Perangkat dihapus dari layanan')
  await dialog.getByLabel(/Ketik/).fill(DEV1.slice(0, -1))
  await dialog.getByLabel('Lepaskan penempatan di rack saat mengarsipkan').check()
  await expect(submit).toBeDisabled()
  await dialog.getByLabel(/Ketik/).fill(DEV1)
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: DEV1 })).toBeVisible()
  await expect(page.getByText('Diarsipkan').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Arsipkan perangkat' })).toHaveCount(0)
})

test('rack elevation has no horizontal overflow at 375px', async () => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/infrastructure/racks')
  await page.getByRole('link', { name: new RegExp(RACK) }).click()
  await expect(page.getByRole('heading', { level: 1, name: `Rack ${RACK}` })).toBeVisible()
  await page.getByRole('button', { name: 'Berdampingan' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  for (const path of ['/infrastructure/racks', '/infrastructure/devices', '/infrastructure/sites', '/infrastructure/device-types']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
})

test('a viewer sees inventory without write controls', async ({ browser }) => {
  const v = await browser.newPage()
  await v.goto('/login')
  await v.getByLabel('Username').fill(VIEWER)
  await v.getByLabel('Password', { exact: true }).fill(VIEWER_PW)
  await v.getByRole('button', { name: 'Masuk' }).click()
  await expect(v.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()
  for (const [path, button] of [['/infrastructure/sites', 'Tambah site'], ['/infrastructure/racks', 'Tambah rack'], ['/infrastructure/devices', 'Tambah perangkat'], ['/infrastructure/device-types', 'Tambah tipe']] as const) {
    await v.goto(path)
    await expect(v.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(v.getByRole('button', { name: button })).toHaveCount(0)
  }
  const res = await v.request.post('/api/v1/sites', { data: { code: 'NOPE', name: 'x' } })
  expect([401, 403]).toContain(res.status())
  await v.close()
})

test('no console errors during the inventory run', () => {
  expect(errors).toEqual([])
})
