import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, toNamespacedPath } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

test('unit temp environment is shared by workers and their child processes', () => {
  const root = tmpdir();
  if (process.env.XTEA_TEMP_MARKER) writeFileSync(process.env.XTEA_TEMP_MARKER, root);
  expect(dirname(root)).toBe(toNamespacedPath(resolve('.scratch', 'unit-tmp')));
  for (const key of ['TMP', 'TEMP', 'TMPDIR']) expect(process.env[key]).toBe(root);
  const directory = mkdtempSync(join(root, 'probe-'));
  try {
    writeFileSync(join(directory, 'file.txt'), 'temporary');
    const child = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(require("node:os").tmpdir())'],
      {
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe(root);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
