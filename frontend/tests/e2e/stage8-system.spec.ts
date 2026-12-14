import { expect, test, type Page } from '@playwright/test'

// M8 System page against the real backup container, worker and collector.
// Notifications are not configured in this stack (compose.notify.yaml is
// covered by scripts/test-prod.sh).
const SHOTS = 'tests/shots'
let page: Page
const errors: string[] = []

test.describe.configure({ mode: 'serial' })
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('console', msg => { if (msg.type() === 'error' && !/status of 401/.test(msg.text())) errors.push(msg.text()) })
  await page.goto('/login')
  await page.getByLabel('Username').fill('e2e.admin')
  await page.getByLabel('Password', { exact: true }).fill('FAKE_PASSWORD_e2e_admin_2')
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()
})
test.afterAll(async () => { await page.close() })

const open = async (p: Page) => {
  await p.goto('/settings/system')
  await expect(p.getByRole('heading', { level: 1, name: 'Sistem' })).toBeVisible()
  await expect(p.getByRole('table', { name: 'Riwayat backup' }).getByText('Berhasil').first()).toBeVisible()
}

test('shows the first backup, free disk space and running processes', async () => {
  await page.getByRole('navigation', { name: 'Navigasi utama' }).getByRole('link', { name: 'Sistem' }).click()
  await open(page)
  const sum = page.getByRole('group', { name: 'Ringkasan sistem' })
  await expect(sum).toContainText('Aman')
  await expect(sum).toContainText('Collector dan worker aktif')
  await expect(sum).toContainText(/\d+%/)
  await expect(page.getByRole('table', { name: 'Riwayat backup' })).toContainText(/dcim-\d{8}T\d{6}Z\.dump\.age/)
  await expect(page.getByText('Tempat data hari ini dan besok').locator('..')).toContainText('Siap')
  // Nothing configured: both channels are off and offer no test button.
  await expect(page.getByRole('table', { name: 'Kanal notifikasi' }).getByText('Mati', { exact: true })).toHaveCount(2)
  await expect(page.getByRole('button', { name: /Kirim pesan uji/ })).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/m8-system.png`, fullPage: true })
})

test('phone and dark layouts', async ({ browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 800 }, storageState: await page.context().storageState() })
  const p = await ctx.newPage()
  await open(p)
  expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  await p.screenshot({ path: `${SHOTS}/m8-system-mobile.png`, fullPage: true })
  await ctx.close()
  await page.getByRole('button', { name: /Gunakan tema/ }).click()
  await open(page)
  await page.screenshot({ path: `${SHOTS}/m8-system-dark.png`, fullPage: true })
  expect(errors).toEqual([])
})
