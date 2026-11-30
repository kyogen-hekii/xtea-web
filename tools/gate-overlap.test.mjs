import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { childEnvironment, executeStages, gateStages, runCommand } from './gate-runner.mjs';
import { createSlots } from './gate-slots.mjs';
import {
  executeOverlap,
  OVERLAP,
  overlapAdmission,
  overlapConfiguration,
  windowsJob,
} from './gate-overlap.mjs';

const passed = (name) => ({ name, ok: true, complete: true });
const win = { platform: 'win32', env: {} };
const names = ['runtime', 'tooling', 'check', 'build', 'preflight', 'unit', 'e2e'];

test('strict opt-in uses Windows full only, with independent roots and fixed workers', () => {
  assert.equal(overlapConfiguration(['--full'], win), false);
  assert.equal(overlapConfiguration(['--full', '--overlap'], win), true);
  for (const args of [['--overlap'], ['--overlap', '--full', '--focused']])
    assert.throws(() => overlapConfiguration(args, win), /requires --full/);
  for (const options of [
    { platform: 'linux', env: {} },
    { ...win, env: { XTEA_E2E_DATA_DIR: '' } },
    { ...win, env: { XTEA_TEST_WORKERS: '4' } },
  ])
    assert.throws(() => overlapConfiguration(['--overlap', '--full'], options));
  const host = { cpus: OVERLAP.minLogicalCpus, ram: OVERLAP.minRam, free: OVERLAP.minAvailable };
  assert.doesNotThrow(() => overlapAdmission(host));
  for (const key of Object.keys(host))
    assert.throws(() => overlapAdmission({ ...host, [key]: host[key] - 1 }));
});

test('preflight is the same fail-fast barrier before the overlap pair', async () => {
  for (const fail of [false, true]) {
    const calls = [];
    const tasks = Object.fromEntries(
      names.map((name) => [
        name,
        async () => {
          calls.push(name);
          return { name, ok: name !== 'preflight' || !fail };
        },
      ]),
    );
    const steps = await executeStages(gateStages('full', tasks), {
      overlap: async () => {
        calls.push('pair');
        return [passed('unit'), passed('e2e')];
      },
    });
    assert.deepEqual(
      steps.map((step) => step.name),
      names,
    );
    assert.deepEqual(calls, [...names.slice(0, 5), ...(fail ? [] : ['pair'])]);
    assert.deepEqual(
      steps.slice(-2),
      fail
        ? ['unit', 'e2e'].map((name) => ({ name, ok: false, skipped: 'preflight failed' }))
        : [passed('unit'), passed('e2e')],
    );
  }
});

test('an overlap result cannot omit either stage', async () => {
  const steps = await executeStages(
    [
      { name: 'unit', run: () => assert.fail('sequential unit ran') },
      { name: 'e2e', run: () => assert.fail('sequential e2e ran') },
    ],
    { overlap: async () => [passed('unit')] },
  );
  assert.deepEqual(
    steps.map((step) => step.name),
    ['unit', 'e2e'],
  );
  assert.ok(steps.every((step) => !step.ok && /both unit and e2e/.test(step.error)));
});

test('unit and ordinary browser run together; exclusive waits for successful unit', async () => {
  const ordinary = Promise.withResolvers();
  const order = [];
  const results = await executeOverlap({
    unit: async () => {
      order.push('unit start');
      await ordinary.promise;
      order.push('unit end');
      return passed('unit');
    },
    e2e: async (_signal, waitForUnit) => {
      order.push('ordinary');
      ordinary.resolve();
      await waitForUnit();
      order.push('exclusive');
      return passed('e2e');
    },
  });
  assert.deepEqual(order, ['unit start', 'ordinary', 'unit end', 'exclusive']);
  assert.deepEqual(results, [passed('unit'), passed('e2e')]);
});

test('either failure cancels and drains its sibling, even if the sibling claims a pass', async () => {
  for (const name of ['unit', 'e2e']) {
    let drained = false;
    const bad = async () => ({ name, ok: true, complete: false });
    const peer = name === 'unit' ? 'e2e' : 'unit';
    const results = await executeOverlap({
      [name]: bad,
      [peer]: async (signal) => {
        await new Promise((done) => signal.addEventListener('abort', done, { once: true }));
        await sleep(15);
        drained = true;
        return passed(peer);
      },
    });
    assert.equal(drained, true);
    assert.deepEqual(
      results.map((r) => r.name),
      ['unit', 'e2e'],
    );
    assert.ok(results.every((r) => !r.ok && !r.complete));
  }
});

test('unit failure prevents even an already queued exclusive phase', async () => {
  const results = await executeOverlap({
    unit: async () => {
      throw Error('unit start error');
    },
    e2e: async (_signal, waitForUnit) => {
      await waitForUnit();
      assert.fail('exclusive ran after unit failure');
    },
  });
  assert.match(results[1].error, /unit start error/);
  assert.ok(results.every((result) => !result.ok));
});

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-overlap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function ownedCommand(dir, name, args, signal, bytes = OVERLAP.unitBytes) {
  return runCommand({
    name,
    command: process.execPath,
    args,
    cwd: dir,
    env: childEnvironment(),
    logPath: join(dir, name + '.log'),
    signal,
    job: windowsJob(process.execPath, args, bytes),
  });
}
const windowsOnly = { skip: process.platform !== 'win32', timeout: 25_000 };

test(
  'real job preserves exit, argv and JSON stdout; budget and telemetry are separate',
  windowsOnly,
  async (t) => {
    const dir = folder(t);
    const argv = ['', 'space and trailing slash\\', '引用 " text'];
    const run = await ownedCommand(
      dir,
      'example',
      [
        '-e',
        'console.log(JSON.stringify(process.argv.slice(1))); process.exitCode=7',
        '--',
        ...argv,
      ],
      new AbortController().signal,
    );
    assert.equal(run.exit, 7, readFileSync(run.log, 'utf8'));
    assert.deepEqual(JSON.parse(run.stdout), argv);
    assert.match(
      readFileSync(run.log, 'utf8'),
      /OVERLAP job peakSampledRssBytes=\d+ peakCommitBytes=[1-9]\d* cpuSeconds=/,
    );
    const denied = await ownedCommand(
      dir,
      'tiny',
      ['-e', 'Buffer.alloc(64 * 2 ** 20, 42); console.log("should not reach this")'],
      new AbortController().signal,
      1024 ** 2,
    );
    assert.equal(denied.ok, false);
    assert.doesNotMatch(denied.stdout, /should not reach/);
  },
);

test(
  'aborting a real Windows job drains its grandchild before releasing the shared slot',
  windowsOnly,
  async (t) => {
    const dir = folder(t);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const slot = createSlots({ dir, slots: 1, log() {}, reclaimStale: false });
    const marker = join(dir, 'grandchild.pid');
    const cmd = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`)}], {stdio:'ignore'}); setInterval(() => {}, 1000);`;
    const result = slot.withSlot('unit+e2e', async () => {
      const run = await ownedCommand(dir, 'held', ['-e', cmd], controller.signal);
      assert.equal(existsSync(join(dir, 'slot-0.lock')), true);
      return run;
    });
    try {
      for (let i = 0; i < 150 && !existsSync(marker); i++) {
        await sleep(50);
        if (
          existsSync(join(dir, 'held.log')) &&
          /supervisor failed/.test(readFileSync(join(dir, 'held.log'), 'utf8'))
        )
          break;
      }
      assert.equal(existsSync(marker), true, readFileSync(join(dir, 'held.log'), 'utf8'));
      assert.equal(existsSync(join(dir, 'slot-0.lock')), true);
    } finally {
      controller.abort(Error('unit failed'));
      await result;
    }
    assert.equal((await result).ok, false);
    assert.match((await result).error, /unit failed/);
    assert.throws(() => process.kill(Number(readFileSync(marker, 'utf8')), 0), /ESRCH/);
    assert.equal(existsSync(join(dir, 'slot-0.lock')), false);
  },
);
