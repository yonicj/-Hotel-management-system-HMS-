import { defineConfig, devices } from '@playwright/test';

const e2eDatabaseUrl =
  process.env.DATABASE_URL_E2E ||
  'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_e2e?schema=public';

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 30000,
  expect: {
    timeout: 5000,
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.CLIENT_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: process.env.CI ? undefined : 'chrome',
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter=@ehms/api start',
      url: 'http://localhost:4000/health',
      reuseExistingServer: false,
      timeout: 30000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
        CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:3000',
        DATABASE_URL: e2eDatabaseUrl,
        DATABASE_URL_E2E: e2eDatabaseUrl,
      },
    },
    {
      command: 'pnpm --filter=@ehms/web start',
      url: 'http://localhost:3000',
      reuseExistingServer: false,
      timeout: 30000,
      env: {
        ...process.env,
        PORT: '3000',
        NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api',
        NEXT_PUBLIC_WS_URL: process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:4000',
      },
    },
  ],
});
