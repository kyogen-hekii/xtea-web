import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite-plus';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: fileURLToPath(new URL('./apps/web', import.meta.url)),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:' + (process.env.XTEA_PORT ?? '4317') },
  },
  build: { outDir: '../../dist/web', emptyOutDir: true },
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['packages/**/*.test.{ts,tsx}', 'apps/**/*.test.{ts,tsx}'],
    // SQLite-backed storage tests exceed the 5s default on an 8-thread machine running the full suite.
    // The same load can push a guest script step past its 750ms production budget.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: { XTEA_SCRIPT_BUDGET_MS: '5000' },
    // Eight forks importing quickjs/sqlite at once can exceed Vitest's fixed 60s worker start timeout.
    // Permit bounded workers for evidence runs on shared machines without weakening assertions.
    maxWorkers: Number(process.env.XTEA_TEST_WORKERS ?? 4),
  },
  fmt: { singleQuote: true, ignorePatterns: ['docs/**', 'package-lock.json'] },
  lint: { ignorePatterns: ['docs/**', 'dist/**', 'test-results/**', '.scratch/**'] },
  pack: {
    entry: ['apps/server/src/index.ts'],
    outDir: 'dist/server',
    format: 'esm',
    platform: 'node',
    deps: {
      neverBundle: ['quickjs-emscripten', 'sharp'],
      onlyBundle: [
        'hono',
        '@hono/node-server',
        '@hono/zod-validator',
        'zod',
        'acorn',
        'bwip-js',
        'saxes',
        'xmlchars',
        'node-sql-parser',
        'big-integer',
        'pdf-lib',
        '@pdf-lib/fontkit',
        '@pdf-lib/standard-fonts',
        '@pdf-lib/upng',
        'pako',
        'tslib',
      ],
    },
  },
});
