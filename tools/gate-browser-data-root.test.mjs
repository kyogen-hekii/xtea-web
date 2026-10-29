import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { childEnvironment } from './gate-runner.mjs';

// The actual tests and helper stay under the browser-only boundary. The gate's tooling phase
// executes them freshly as an external process; they are not added to Vitest's unit input set.
test('browser data-root support tests execute in gate tooling', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      '--test-concurrency=1',
      '--test-reporter=tap',
      'tests/e2e/support/data-root.unit.ts',
    ],
    { cwd: root, env: childEnvironment(), encoding: 'utf8', timeout: 60_000 },
  );
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 0, output);
  assert.match(output, /^# tests [1-9]\d*$/m);
  assert.match(output, /^# fail 0$/m);
  console.log(output);
});
