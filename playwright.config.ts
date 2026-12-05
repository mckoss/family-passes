import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against a production build served by the real server (server/main.ts), laid
// out as in production: the landing page at /, the app at /app/ and the API at /api. So the
// service worker, the Content-Security-Policy and the family sync are all what users get.
// E2E_PORT lets two checkouts run the tests at the same time.
const PORT = Number(process.env.E2E_PORT) || 4175;
const ORIGIN = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  use: {
    baseURL: `${ORIGIN}/app/`,
    // Most tests don't want the service worker in the way; the offline tests opt back in.
    serviceWorkers: 'block',
    trace: 'off',
  },
  // The app is used on a phone, so that is what the tests drive.
  projects: [{ name: 'phone', use: { ...devices['Pixel 7'] } }],
  webServer: {
    // A separate build directory, so this never clobbers the deploy build in dist/, and a database
    // in memory that is gone when the run ends.
    command: 'npx vite build -c vite.landing.config.ts && npx vite build && node server/main.ts',
    env: {
      OUT_DIR: 'dist-e2e',
      STATIC_DIR: 'dist-e2e',
      DATA_DIR: ':memory:',
      PORT: String(PORT),
      // Every test phone comes from this one address: the per-address limits would stop them.
      RATE_LIMIT_REQUESTS: '100000',
      RATE_LIMIT_JOINS: '100000',
    },
    url: `${ORIGIN}/app/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
