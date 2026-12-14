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
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()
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
      site_id: siteId, type_id: type.id, name: `${name}-${run.toLowerCase()}`, lifecycle: 'active', serial_number: serial, asset_tag: tag && `${run}-${tag}`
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
  await page.getByRole('button', { name: 'Daftarkan BMC' }).click()
  const dialog = page.getByRole('dialog', { name: 'Daftarkan BMC' })
  await dialog.getByLabel('Alamat IP BMC').fill(ip)
  await dialog.getByLabel('Sidik jari SHA-256').fill(PINS[ip.split('.').pop()!]!)
  await dialog.getByLabel('Username BMC').fill('dcim-monitor')
  await dialog.getByLabel('Password BMC').fill(password)
  return dialog
}

const facts = () => page.getByRole('list', { name: 'Data BMC' })
const identity = () => page.getByRole('list', { name: 'Kredensial dan identitas BMC' })

test('approve the management network in settings', async () => {
  await page.goto('/settings/collectors')
  await expect(page.getByRole('heading', { level: 1, name: 'Collector & Kredensial' })).toBeVisible()
  await page.getByRole('button', { name: 'Tambah jaringan' }).click()
  const form = page.getByRole('form', { name: 'Tambah jaringan manajemen' })
  await form.getByLabel('Site').selectOption(siteId)
  await form.getByLabel('Jaringan (CIDR)').fill('192.0.2.0/24')
  await form.getByLabel('Keterangan').fill('Jaringan BMC lab sintetis')
  await form.getByRole('button', { name: 'Setujui jaringan' }).click()
  const table = page.getByRole('table', { name: 'Jaringan manajemen BMC' })
  await expect(table.getByRole('row', { name: new RegExp(`${SITE}.*192\\.0\\.2\\.0/24`) })).toBeVisible()
})

test('enrol BMC with pin, test, ready, enable monitoring', async () => {
  const dialog = await enrol('srv-a', '192.0.2.11', 'FAKE_PASSWORD_bmc_11')
  await page.screenshot({ path: `${SHOTS}/m4-enrol-dialog.png` })
  await dialog.getByRole('button', { name: 'Daftarkan dan uji' }).click()
  await expect(dialog).toBeHidden()
  await expect(facts().getByText('Siap')).toBeVisible({ timeout: 20_000 })
  await expect(facts().getByText('Terjangkau')).toBeVisible()
  await expect(identity().getByText('/redfish/v1/Systems/1')).toBeVisible()
  await page.getByRole('button', { name: 'Mulai pemantauan' }).click()
  await expect(page.getByRole('button', { name: 'Hentikan pemantauan' })).toBeEnabled()
  await expect(page.getByText('Berjalan', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-bmc-ready.png`, fullPage: true })
  await expect(page.getByText('FAKE_PASSWORD_bmc_11')).toHaveCount(0)
})

test('wrong password shows Autentikasi gagal and only that endpoint', async () => {
  const dialog = await enrol('srv-c', '192.0.2.12', 'FAKE_PASSWORD_wrong_12')
  await dialog.getByRole('button', { name: 'Daftarkan dan uji' }).click()
  await expect(facts().getByText('Autentikasi gagal')).toBeVisible({ timeout: 20_000 })
  await expect(facts().getByText('Gagal', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'ditolak' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mulai pemantauan' })).toBeDisabled()
  await page.goto('/settings/collectors')
  const list = page.getByRole('table', { name: 'Endpoint BMC' })
  await expect(list.getByRole('row', { name: new RegExp(`${dev('srv-a')}.*Siap.*Terjangkau`) })).toBeVisible()
  await expect(list.getByRole('row', { name: new RegExp(`${dev('srv-c')}.*Gagal.*Autentikasi gagal`) })).toBeVisible()
})

test('replacing the wrong credential makes the endpoint ready', async () => {
  await openBmcTab('srv-c')
  await page.getByRole('button', { name: 'Ganti kredensial' }).click()
  const dialog = page.getByRole('dialog', { name: 'Ganti kredensial BMC' })
  await dialog.getByLabel('Password BMC').fill('FAKE_PASSWORD_bmc_12')
  await dialog.getByRole('button', { name: 'Simpan dan uji ulang' }).click()
  await expect(facts().getByText('Siap')).toBeVisible({ timeout: 20_000 })
  await expect(identity().getByText(/versi 2/)).toBeVisible()
})

test('serial mismatch goes to Perlu tinjauan and resolves', async () => {
  const dialog = await enrol('srv-b', '192.0.2.13', 'FAKE_PASSWORD_bmc_13')
  await dialog.getByRole('button', { name: 'Daftarkan dan uji' }).click()
  await expect(facts().getByText('Perlu tinjauan')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: 'Mulai pemantauan' })).toBeDisabled()
  await page.getByRole('button', { name: 'Tinjau identitas' }).click()
  const review = page.getByRole('dialog', { name: /Tinjau identitas BMC/ })
  await expect(review.getByLabel('Perbandingan nomor seri')).toContainText('WRONG-SERIAL')
  await expect(review.getByText('SYNTH9A').first()).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-review-dialog.png` })
  await review.getByLabel(/Pakai identitas dari BMC/).check()
  await review.getByRole('button', { name: 'Simpan tinjauan' }).click()
  await expect(review).toBeHidden()
  await expect(facts().getByText('Siap')).toBeVisible()
  await page.getByRole('tab', { name: 'Ringkasan' }).click()
  await expect(page.getByLabel('Data perangkat').getByText(/SYNTH9A.*terverifikasi/)).toBeVisible()
})

test('CSV import preview and commit three rows', async () => {
  await page.goto('/settings/collectors/import')
  await page.getByLabel('Site').selectOption(siteId)
  const pin = PINS['11']
  const csv = 'asset_tag,site_code,rack_code,hostname,bmc_ip,bmc_port,username,password,pin_sha256\n' +
    [1, 2, 3].map(i => `${run}-I${i},${SITE},,${dev(`srv-imp-${i}`)},192.0.2.${20 + i},443,dcim-monitor,FAKE_PASSWORD_imp_${i},${pin}`).join('\n') +
    `\n${run}-A,${SITE},,${dev('srv-a')},192.0.2.11,443,dcim-monitor,FAKE_PASSWORD_bmc_11,${pin}\n`
  await page.getByLabel('Berkas CSV').setInputFiles({ name: 'bmc.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await page.getByRole('button', { name: 'Periksa berkas' }).click()
  const preview = page.getByRole('table', { name: 'Pratinjau impor BMC' })
  await expect(preview.getByText('Diterima')).toHaveCount(3)
  await expect(preview.getByText('Sudah terdaftar')).toHaveCount(1)
  await expect(preview).not.toContainText('FAKE_PASSWORD')
  await page.screenshot({ path: `${SHOTS}/m4-import-preview.png`, fullPage: true })
  await page.getByRole('button', { name: 'Buat 3 endpoint dan uji' }).click()
  const result = page.getByRole('table', { name: 'Hasil impor BMC' })
  await expect(result.getByText('Dibuat', { exact: true })).toHaveCount(3)
  await page.goto('/settings/collectors')
  const list = page.getByRole('table', { name: 'Endpoint BMC' })
  for (const i of [1, 2, 3]) await expect(list.getByRole('row', { name: new RegExp(dev(`srv-imp-${i}`)) })).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/m4-collectors.png`, fullPage: true })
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
  await p.getByRole('button', { name: 'Masuk' }).click()
  await p.getByLabel('Password saat ini').fill('FAKE_PASSWORD_e2e_bmcview_1')
  await p.getByLabel('Password baru', { exact: true }).fill('FAKE_PASSWORD_e2e_bmcview_2')
  await p.getByLabel('Ulangi password baru').fill('FAKE_PASSWORD_e2e_bmcview_2')
  await p.getByRole('button', { name: 'Simpan password' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()
  await p.goto('/settings/collectors')
  await expect(p.getByText('Belum ada BMC terdaftar.')).toBeVisible()
  await expect(p.getByText('192.0.2.0/24')).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Tambah jaringan' })).toHaveCount(0)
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
  await expect(p.getByRole('list', { name: 'Data BMC' })).toBeVisible()
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await p.screenshot({ path: `${SHOTS}/m4-bmc-mobile.png`, fullPage: true })
  await ctx.close()
})
