import { expect, test, type Page } from '@playwright/test'

// One serial suite against the real stack (Caddy, API, PostgreSQL). The admin
// is created by scripts/test-e2e.sh with `dcim admin bootstrap`.
const ADMIN = 'e2e.admin'
const TEMP = process.env.E2E_ADMIN_PASSWORD ?? ''
const ADMIN_PW = 'FAKE_PASSWORD_e2e_admin_2'
const VIEWER_TEMP = 'FAKE_PASSWORD_e2e_view_1'
const VIEWER_PW = 'FAKE_PASSWORD_e2e_view_2'

test.describe.configure({ mode: 'serial' })

let page: Page
const errors: string[] = []

test.beforeAll(async ({ browser }) => {
  expect(TEMP, 'E2E_ADMIN_PASSWORD must be set by scripts/test-e2e.sh').not.toBe('')
  page = await browser.newPage()
  page.on('console', msg => {
    // 401 from /auth/me before login is expected and handled.
    if (msg.type() === 'error' && !msg.text().includes('401')) errors.push(msg.text())
  })
})

test.afterAll(async () => { await page.close() })

async function login(p: Page, user: string, pw: string) {
  await p.getByLabel('Username').fill(user)
  await p.getByLabel('Password', { exact: true }).fill(pw)
  await p.getByRole('button', { name: 'Sign in' }).click()
}

async function changePassword(p: Page, current: string, next: string) {
  await expect(p.getByRole('heading', { name: 'Set a new password' })).toBeVisible()
  await p.getByLabel('Current password').fill(current)
  await p.getByLabel('New password', { exact: true }).fill(next)
  await p.getByLabel('Confirm new password').fill(next)
  await p.getByRole('button', { name: 'Save password' }).click()
}

test('health endpoints and API errors are reachable through the proxy', async ({ request }) => {
  const live = await request.get('/health/live')
  expect(live.status()).toBe(200)
  const ready = await request.get('/health/ready')
  expect((await ready.json()).status).toBe('ready')
  const missing = await request.get('/api/v1/does-not-exist')
  expect(missing.status()).toBe(404)
  expect((await missing.json()).error.code).toBe('not_found')
  const me = await request.get('/api/v1/auth/me')
  expect(me.status()).toBe(401)
})

test('signed-out deep link goes to login; wrong password gives a generic error', async () => {
  await page.goto('/infrastructure/racks')
  await expect(page).toHaveURL(/\/login\?next=%2Finfrastructure%2Fracks$/)
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible()
  await login(page, ADMIN, 'FAKE_PASSWORD_wrong_0')
  await expect(page.getByRole('alert')).toContainText('Incorrect username or password')
})

test('first login forces a password change, then opens the requested page', async () => {
  await login(page, ADMIN, TEMP)
  await expect(page).toHaveURL(/\/ganti-password$/)
  await changePassword(page, TEMP, ADMIN_PW)
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  const status = page.getByRole('table', { name: 'System status' })
  await expect(status.getByText('Connected')).toBeVisible()
})

test('session cookie is HttpOnly, Secure and host-only', async () => {
  const cookies = await page.context().cookies()
  const session = cookies.find(c => c.name === '__Host-dcim_session')
  expect(session).toBeTruthy()
  expect(session?.httpOnly).toBe(true)
  expect(session?.secure).toBe(true)
  expect(session?.path).toBe('/')
  expect(await page.evaluate(() => document.cookie)).not.toContain('dcim_session')
})

test('mutation without CSRF token is rejected', async () => {
  const res = await page.request.post('/api/v1/sites', {
    headers: { Origin: 'https://caddy:8443', 'Content-Type': 'application/json' },
    data: { code: 'NOCSRF', name: 'x' }
  })
  expect(res.status()).toBe(403)
  expect((await res.json()).error.code).toBe('csrf_invalid')
})

test('admin creates a viewer and grants a global viewer role', async () => {
  await page.goto('/settings/users')
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible()
  await page.getByRole('button', { name: 'Add user' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add user' })
  await dialog.getByLabel('Username').fill('e2e.viewer')
  await dialog.getByLabel('Display name').fill('Viewer E2E')
  await dialog.getByLabel('Temporary password').fill(VIEWER_TEMP)
  await dialog.getByRole('button', { name: 'Create user' }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('link', { name: /Viewer E2E/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Viewer E2E' })).toBeVisible()
  await expect(page.getByText('No roles assigned.')).toBeVisible()
  await page.getByLabel('Role').selectOption('viewer')
  await page.getByRole('button', { name: 'Grant role' }).click()
  const grants = page.getByRole('table', { name: 'User roles' })
  await expect(grants.getByRole('cell', { name: 'Viewer', exact: true })).toBeVisible()
  await expect(grants.getByRole('cell', { name: 'All sites', exact: true })).toBeVisible()
})

test('audit shows the login failure, the user creation and the grant', async () => {
  await page.goto('/settings/audit')
  const table = page.getByRole('table', { name: 'Audit trail' })
  const search = page.getByLabel('Search events')
  for (const name of ['User created', 'Role granted']) {
    await search.fill(name)
    await expect(table.getByRole('cell', { name, exact: true }).first()).toBeVisible()
  }
  await search.fill('invalid_cred')
  await expect(table.getByText('reason: invalid_credentials').first()).toBeVisible()
  await page.getByLabel('To', { exact: true }).fill('2020-01-01')
  await expect(page.getByText('No events match your search or dates.')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByText(/^Showing 1–/)).toBeVisible()
})

test('keyboard user reaches content via skip link; theme toggles', async () => {
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
})

test('mobile layout has no horizontal overflow on overview, users and login', async ({ browser }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  for (const path of ['/overview', '/settings/users', '/settings/account']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  }
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 800 })

  const anon = await browser.newPage({ viewport: { width: 375, height: 800 } })
  await anon.goto('/login')
  await expect(anon.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible()
  expect(await anon.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  await anon.close()
})

test('logout ends the session server-side', async () => {
  await page.goto('/overview')
  await page.getByRole('button', { name: /Admin E2E/ }).click()
  const loggedOut = page.waitForResponse(r => r.url().endsWith('/api/v1/auth/logout') && r.request().method() === 'POST')
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  // The app leaves the workspace before the logout request returns; wait for it
  // so the next navigation really has no session.
  expect((await loggedOut).ok()).toBe(true)
  await page.goto('/settings/users')
  await expect(page).toHaveURL(/\/login\?next=/)
})

test('viewer sees only what the role allows', async ({ browser }) => {
  const v = await browser.newPage()
  await v.goto('/login')
  await login(v, 'e2e.viewer', VIEWER_TEMP)
  await changePassword(v, VIEWER_TEMP, VIEWER_PW)
  await expect(v.getByRole('heading', { level: 1, name: 'Infrastructure overview' })).toBeVisible()
  const nav = v.getByRole('navigation', { name: 'Main navigation' })
  await expect(nav.getByRole('button', { name: 'Infrastructure' })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Administration' })).toHaveCount(0)
  await v.getByRole('button', { name: /e2e\.viewer/ }).click()
  await v.getByRole('menuitem', { name: 'My Account' }).click()
  await expect(v.getByRole('heading', { level: 1, name: 'My Account' })).toBeVisible()
  await v.goto('/settings/users')
  await expect(v.getByRole('heading', { name: 'Access denied' })).toBeVisible()
  const api = await v.request.get('/api/v1/users')
  expect(api.status()).toBe(403)
  await v.close()
})

test('no console errors during the run', () => {
  expect(errors).toEqual([])
})
