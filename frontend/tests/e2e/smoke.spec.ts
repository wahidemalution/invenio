import { expect, test } from '@playwright/test'

test('fresh stack serves the SPA through Caddy and reports a ready database', async ({ page }) => {
  const errors: string[] = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })

  await page.goto('/')
  await expect(page).toHaveURL(/\/overview$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Ikhtisar infrastruktur' })).toBeVisible()

  const status = page.getByRole('table', { name: 'Status sistem' })
  await expect(status.getByText('Terhubung')).toBeVisible()
  await expect(status.getByText('Merespons')).toBeVisible()

  expect(errors).toEqual([])
})

test('deep link is served by SPA fallback, API 404 stays JSON', async ({ page, request }) => {
  await page.goto('/infrastructure/racks')
  await expect(page.getByRole('heading', { level: 1, name: 'Rack' })).toBeVisible()

  const res = await request.get('/api/v1/does-not-exist')
  expect(res.status()).toBe(404)
  const body = await res.json()
  expect(body.error.code).toBe('not_found')
  expect(body.error.request_id).toBeTruthy()
})

test('health endpoints are reachable through the proxy', async ({ request }) => {
  const live = await request.get('/health/live')
  expect(live.status()).toBe(200)
  const ready = await request.get('/health/ready')
  expect(ready.status()).toBe(200)
  expect((await ready.json()).status).toBe('ready')
})

test('keyboard user can reach navigation via skip link and toggle theme', async ({ page }) => {
  await page.goto('/overview')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Langsung ke konten' })).toBeFocused()
  await page.getByRole('button', { name: /Gunakan tema/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
})

test('mobile layout has no horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Buka navigasi' }).click()
  await expect(page.getByRole('dialog', { name: 'Navigasi' })).toBeVisible()
})
