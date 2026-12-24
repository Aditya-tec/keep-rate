import { defineConfig, devices } from '@playwright/test';

/** Set to test a deployed site (spec 13.2); otherwise dist/ is served locally with its _headers. */
const external = process.env.E2E_BASE_URL;
const port = Number(process.env.E2E_PORT ?? 4327);
const local = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000, // axe runs twice (light and dark) over long tables
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: external || local, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  ...(external
    ? {}
    : {
        webServer: {
          command: `node scripts/serve.mjs --port ${port}`,
          url: `${local}/`,
          reuseExistingServer: !process.env.CI,
        },
      }),
});
