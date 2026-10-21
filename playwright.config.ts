import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';

// XTEA_E2E_PORT lets separate worktrees run E2E at the same time; data stays under each worktree's .scratch.
const port = process.env.XTEA_E2E_PORT ?? '4318';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    // APIRequestContext otherwise pools sockets with no transport retries;
    // close test connections consistently across runtime and design-only specs.
    extraHTTPHeaders: { Connection: 'close' },
    baseURL: `http://127.0.0.1:${port}`,
    channel: process.env.XTEA_BROWSER_CHANNEL,
    // Gate artifact paths include run IDs; keep Chromium's temporary download names short on Windows.
    launchOptions: { downloadsPath: resolve('.scratch/e2e-downloads') },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node dist/server/index.mjs',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    env: { XTEA_PORT: port, XTEA_DATA_DIR: resolve('.scratch/e2e-projects') },
  },
});
