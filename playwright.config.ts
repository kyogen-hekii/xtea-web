import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';
import { e2eDataRoot, initializeE2eDataRoot } from './tests/e2e/support/data-root';

// The controller initializes once; Playwright reloads this config in loader/worker processes.
initializeE2eDataRoot();

// XTEA_E2E_PORT lets separate worktrees run E2E at the same time; data stays under each worktree's .scratch.
const port = process.env.XTEA_E2E_PORT ?? '4318';
const origin = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/support/owner-auth-setup.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    // Keep connections alive; never add Connection: close (see "Test HTTP connections" in docs/gate.md).
    baseURL: origin,
    storageState: resolve('.scratch/e2e-auth', `owner-${port}.json`),
    extraHTTPHeaders: { Origin: origin },
    channel: process.env.XTEA_BROWSER_CHANNEL,
    // Gate artifact paths include run IDs; keep Chromium's temporary download names short on Windows.
    launchOptions: { downloadsPath: resolve('.scratch/e2e-downloads') },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node tests/e2e/support/list-scan-server.mjs',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    env: { XTEA_PORT: port, XTEA_DATA_DIR: e2eDataRoot() },
  },
});
