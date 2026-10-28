import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, toNamespacedPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { childEnvironment, resolveNpmCli } from './gate-runner.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vp = join(root, 'node_modules', 'vite-plus', 'bin', 'vp');
const comparablePath = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);

function runUnit(args, extra) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: childEnvironment(process.env, { ...extra, XTEA_TEST_WORKERS: '1' }),
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolveResult({ code, output }));
  });
}

test('concurrent unit runs isolate tmpdir and clean up after success, failure and open SQLite', async () => {
  const scratch = join(root, '.scratch');
  mkdirSync(scratch, { recursive: true });
  const fixture = mkdtempSync(join(scratch, 'unit-temp-check-'));
  try {
    const spec = join(fixture, 'probe.test.mjs');
    const config = join(fixture, 'vitest.config.mjs');
    const markerA = join(fixture, 'a.json');
    const markerB = join(fixture, 'b.json');
    writeFileSync(
      config,
      `export default ${JSON.stringify({
        root,
        test: {
          root,
          include: [spec.replaceAll('\\', '/')],
          globalSetup: [join(root, 'tools', 'unit-temp-setup.mjs').replaceAll('\\', '/')],
        },
      })};\n`,
    );
    writeFileSync(
      spec,
      `import { test } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const held = [];
test('temporary worker directory', async () => {
  const root = tmpdir();
  const deep = join(root, 'deep-' + 'a'.repeat(140));
  mkdirSync(deep, { recursive: true });
  const db = new DatabaseSync(join(deep, 'open.sqlite'));
  db.exec('CREATE TABLE probe (id INTEGER)');
  held.push(db); // deliberately left open through global teardown
  writeFileSync(process.env.XTEA_TEMP_MARKER, JSON.stringify({ root, vars: [process.env.TMP, process.env.TEMP, process.env.TMPDIR] }));
  // Each run remains alive until the other has published its root.
  while (!existsSync(process.env.XTEA_TEMP_PEER)) await new Promise(resolve => setTimeout(resolve, 20));
  if (process.env.XTEA_TEMP_FAIL === '1') throw Error('intentional failure');
});
`,
    );
    const args = [vp, 'test', 'run', '--config', config, '--maxWorkers=1'];
    const [a, b] = await Promise.all([
      runUnit(args, { XTEA_TEMP_MARKER: markerA, XTEA_TEMP_PEER: markerB, XTEA_TEMP_FAIL: '0' }),
      runUnit(args, { XTEA_TEMP_MARKER: markerB, XTEA_TEMP_PEER: markerA, XTEA_TEMP_FAIL: '1' }),
    ]);
    assert.equal(a.code, 0, a.output);
    assert.notEqual(b.code, 0, b.output);
    assert.match(b.output, /intentional failure/);
    const dataA = JSON.parse(readFileSync(markerA, 'utf8'));
    const dataB = JSON.parse(readFileSync(markerB, 'utf8'));
    const parent = toNamespacedPath(join(root, '.scratch', 'unit-tmp'));
    for (const data of [dataA, dataB]) {
      assert.equal(comparablePath(dirname(data.root)), comparablePath(parent));
      assert.deepEqual(data.vars, [data.root, data.root, data.root]);
      assert.equal(existsSync(data.root), false, `unit root was not removed: ${data.root}`);
    }
    assert.notEqual(dataA.root, dataB.root);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('two workers in one unit run share their root until teardown', async () => {
  const scratch = join(root, '.scratch');
  mkdirSync(scratch, { recursive: true });
  const fixture = mkdtempSync(join(scratch, 'unit-temp-workers-'));
  try {
    const config = join(fixture, 'vitest.config.mjs');
    writeFileSync(
      config,
      `export default ${JSON.stringify({
        root,
        test: {
          root,
          include: [join(fixture, '*.test.mjs').replaceAll('\\', '/')],
          globalSetup: [join(root, 'tools', 'unit-temp-setup.mjs').replaceAll('\\', '/')],
        },
      })};\n`,
    );
    const spec = `import { test } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const held = [];
test('worker root', async () => {
  const root = tmpdir();
  const db = new DatabaseSync(join(root, 'worker-' + process.pid + '.sqlite'));
  db.exec('CREATE TABLE probe (id INTEGER)');
  held.push(db);
  writeFileSync(join(process.env.XTEA_TEMP_MARKER, process.pid + '.json'), JSON.stringify({root, pid: process.pid}));
  // Both worker processes must have published before either may finish.
  while (readdirSync(process.env.XTEA_TEMP_MARKER).filter(file => /^\\d+\\.json$/.test(file)).length < 2)
    await new Promise(resolve => setTimeout(resolve, 20));
});
`;
    writeFileSync(join(fixture, 'first.test.mjs'), spec);
    writeFileSync(join(fixture, 'second.test.mjs'), spec);
    const run = await runUnit([vp, 'test', 'run', '--config', config, '--maxWorkers=2'], {
      XTEA_TEMP_MARKER: fixture,
    });
    assert.equal(run.code, 0, run.output);
    const markers = readdirSync(fixture).filter((file) => /^\d+\.json$/.test(file));
    assert.equal(markers.length, 2, run.output);
    const [first, second] = markers.map((file) =>
      JSON.parse(readFileSync(join(fixture, file), 'utf8')),
    );
    assert.notEqual(first.pid, second.pid);
    assert.equal(first.root, second.root);
    assert.equal(
      comparablePath(dirname(first.root)),
      comparablePath(toNamespacedPath(join(root, '.scratch', 'unit-tmp'))),
    );
    assert.equal(existsSync(first.root), false, `unit root was not removed: ${first.root}`);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('npm test and the gate unit invocation both load the real temp setup', async () => {
  const scratch = join(root, '.scratch');
  mkdirSync(scratch, { recursive: true });
  const fixture = mkdtempSync(join(scratch, 'unit-temp-entry-'));
  try {
    const markerA = join(fixture, 'npm.txt');
    const markerB = join(fixture, 'gate.txt');
    const spec = 'packages/storage/src/unit-temp.test.ts';
    const [npm, gate] = await Promise.all([
      runUnit([resolveNpmCli(), 'run', 'test', '--', spec, '--maxWorkers=1'], {
        XTEA_TEMP_MARKER: markerA,
      }),
      runUnit([vp, 'test', 'run', spec, '--maxWorkers=1'], { XTEA_TEMP_MARKER: markerB }),
    ]);
    assert.equal(npm.code, 0, npm.output);
    assert.equal(gate.code, 0, gate.output);
    const roots = [markerA, markerB].map((file) => readFileSync(file, 'utf8'));
    for (const directory of roots) {
      assert.equal(
        comparablePath(dirname(directory)),
        comparablePath(toNamespacedPath(join(root, '.scratch', 'unit-tmp'))),
      );
      assert.equal(existsSync(directory), false, `unit root was not removed: ${directory}`);
    }
    assert.notEqual(roots[0], roots[1]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
