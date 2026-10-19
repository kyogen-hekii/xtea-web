import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertGateRuntime } from './gate-runtime.mjs';

for (const version of ['24.19.0', '24.19.1', '24.20.0', '24.100.0'])
  test(`gate accepts supported Node ${version}`, () => {
    assert.doesNotThrow(() => assertGateRuntime(version));
  });
for (const version of ['22.20.0', '24.18.9', '25.0.0', '26.10.0', '24.19.0-rc.1', 'invalid'])
  test(`gate refuses unsupported Node ${version} before tests run`, () => {
    assert.throws(
      () => assertGateRuntime(version),
      /Gate requires Node.js.*Select a supported Node runtime/,
    );
  });
