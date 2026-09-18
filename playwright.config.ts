import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:4318',
    channel: process.env.XTEA_BROWSER_CHANNEL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node dist/server/index.mjs',
    url: 'http://127.0.0.1:4318/api/health',
    reuseExistingServer: false,
    env: { XTEA_PORT: '4318', XTEA_DATA_DIR: resolve('.scratch/e2e-projects') },
  },
});
