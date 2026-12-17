import { expect, type Page } from '@playwright/test'

// The bootstrap administrator is a security admin only (separation of duties).
// Inventory specs need inventory.write, so they grant it through the UI first.
// Safe to call from several specs: it does nothing when the grant exists.
export async function ensureInventoryAdmin(page: Page) {
  await page.goto('/settings/users')
  await page.getByRole('link', { name: /Admin E2E/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Admin E2E' })).toBeVisible()
  const grants = page.getByRole('table', { name: 'User roles' })
  const already = await page.getByText('No roles assigned.').isHidden() && (await grants.getByRole('cell', { name: 'Inventory admin', exact: true }).count()) > 0
  if (!already) {
    await page.locator('label', { hasText: 'Role' }).locator('select').selectOption('inventory_admin')
    await page.getByRole('button', { name: 'Grant role' }).click()
    await expect(grants.getByRole('cell', { name: 'Inventory admin', exact: true })).toBeVisible()
  }
  // Permissions are read when the session starts the app, so reload them.
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
}
