import { defineConfig, devices } from '@playwright/test'

// Smoke tests run against the full compose stack through Caddy.
// BASE_URL defaults to the caddy service on the compose network.
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'https://caddy',
    // Caddy's internal development CA is not in the test container trust store.
    // This applies only to the disposable test stack, never to BMC transport.
    ignoreHTTPSErrors: true,
    trace: 'off'
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
})
