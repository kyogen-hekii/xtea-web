import { defineConfig } from 'vite-plus';
import { fileURLToPath } from 'node:url';
/** Explicit single fixed fixture, not selected by the ordinary project unit glob. */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('../../', import.meta.url)),
    include: ['tests/fixtures/o09-producer-tree.case.ts'],
    globalSetup: ['./tools/unit-temp-setup.mjs'],
    pool: 'forks',
    maxWorkers: 1,
    testTimeout: 120000,
    hookTimeout: 30000,
    env: { XTEA_SCRIPT_BUDGET_MS: '5000' },
  },
});
