import { defineConfig, devices } from '@playwright/test';

/**
 * Web E2E for the admin app (T6.2) against the full local stack: Supabase Auth with the Send Email
 * hook, the API (its dev email outbox gives the code) and Postgres for seeding staff and reports.
 * This builds the app and serves it on :3001. Set E2E_BASE_URL to test a running one instead.
 */
const external = process.env.E2E_BASE_URL;
const port = 3001;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? `http://localhost:${port}`,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
  },
  ...(external
    ? {}
    : {
        webServer: {
          // Always a fresh build, so a run never tests an old one.
          command: `pnpm build && pnpm start`,
          url: `http://localhost:${port}/sign-in`,
          reuseExistingServer: false,
          timeout: 300_000,
        },
      }),
});
