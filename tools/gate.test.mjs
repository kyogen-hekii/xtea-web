import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  browserDataEnvironment,
  childEnvironment,
  captureServiceCommand,
  executeStages,
  gateStages,
  runCommand,
  resolveNpmCli,
  validatePreflight,
} from './gate-runner.mjs';
import { findUnitEvidence, saveUnitEvidence, unitFingerprint } from './gate-unit-cache.mjs';

test('only browser commands receive the explicitly supplied E2E data override', () => {
  const source = {
    XTEA_E2E_DATA_DIR: 'disposable-explicit',
    XTEA_E2E_RUN_ROOT: 'must-not-leak',
    UNRELATED_SECRET: 'must-not-leak',
  };
  assert.deepEqual(browserDataEnvironment({}), {});
  assert.deepEqual(browserDataEnvironment(source), { XTEA_E2E_DATA_DIR: 'disposable-explicit' });
  assert.equal(childEnvironment(source).XTEA_E2E_DATA_DIR, undefined);
  const browser = childEnvironment(source, browserDataEnvironment(source));
  assert.equal(browser.XTEA_E2E_DATA_DIR, 'disposable-explicit');
  assert.equal(browser.XTEA_E2E_RUN_ROOT, undefined);
  assert.equal(browser.UNRELATED_SECRET, undefined);
  assert.deepEqual(browserDataEnvironment({ XTEA_E2E_DATA_DIR: '' }), { XTEA_E2E_DATA_DIR: '' });
});

const names = ['runtime', 'tooling', 'check', 'build', 'preflight', 'unit', 'e2e'];
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'gate-regression-'));
  const root = join(parent, 'task');
  mkdirSync(root);
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Offline Gate Test');
  git('config', 'user.email', 'gate-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  put('.gitignore', 'node_modules/\n.scratch/\n.env\n');
  put('package.json', JSON.stringify({ workspaces: ['packages/*'] }));
  put('package-lock.json', '{"lockfileVersion":3}');
  put('packages/example/package.json', '{"name":"example"}');
  put('packages/example/a.test.ts', 'unit source');
  put('tests/fixtures/input.bin', Buffer.from([0, 1, 255]));
  put('tests/e2e/workspace.spec.ts', 'browser only');
  put('docs/inventory/details.json', '{}');
  put('docs/inventory/number-provenance-reference.json', '{}');
  put('docs/tasks/record.md', 'human record');
  put('tools/verify.ts', 'unit tooling');
  put('node_modules/dependency/package.json', '{"version":"1.0.0"}');
  put('node_modules/dependency/runtime.wasm', Buffer.from([0, 0, 4]));
  put('node_modules/.package-lock.json', 'installed identity');
  git('add', '.');
  git('commit', '--quiet', '-m', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const dir = join(parent, '.orchestration/gate-unit');
  const fingerprint = (extra = {}) => unitFingerprint({ root, base, env: {}, ...extra });
  return { root, parent, put, git, base, dir, fingerprint };
}

for (const fail of [...names.slice(0, -1), null]) {
  test(`actual subprocess ordering and fail-fast at ${fail ?? 'success'}`, async (t) => {
    const f = fixture(t);
    const marker = join(f.root, '.scratch/order.txt');
    mkdirSync(dirname(marker), { recursive: true });
    const tasks = Object.fromEntries(
      names.map((name) => [
        name,
        async () =>
          runCommand({
            name,
            command: process.execPath,
            args: [
              '-e',
              `require('node:fs').appendFileSync(${JSON.stringify(marker)},'${name}\\n'); process.exit(${name === fail ? 7 : 0})`,
            ],
            cwd: f.root,
            env: childEnvironment({}),
            logPath: join(f.root, `.scratch/${name}.log`),
          }),
      ]),
    );
    const result = await executeStages(gateStages('quick', tasks));
    const executed = fail ? names.slice(0, names.indexOf(fail) + 1) : names;
    assert.deepEqual(readFileSync(marker, 'utf8').trim().split('\n'), executed);
    assert.deepEqual(
      result.map((r) => r.name),
      names,
    );
    if (fail) {
      assert.equal(result[names.indexOf(fail)].exit, 7);
      assert.ok(
        result.slice(executed.length).every((r) => r.skipped === `${fail} failed` && !r.ok),
      );
    } else assert.ok(result.every((r) => r.ok));
  });
}

test('start errors and thrown tasks produce failed stages and skip all later work', async (t) => {
  const f = fixture(t);
  const result = await executeStages([
    {
      name: 'start',
      run: () =>
        runCommand({
          name: 'start',
          command: join(f.root, 'absent-command'),
          cwd: f.root,
          env: childEnvironment({}),
          logPath: join(f.root, '.start.log'),
        }),
    },
    {
      name: 'later',
      run: () => {
        throw Error('must not run');
      },
    },
  ]);
  assert.equal(result[0].ok, false);
  assert.match(result[0].error, /ENOENT/);
  assert.equal(result[1].skipped, 'start failed');
  assert.match(readFileSync(join(f.root, '.start.log'), 'utf8'), /ENOENT/);
  const thrown = await executeStages([
    {
      name: 'port',
      run: () => {
        throw Error('port unavailable');
      },
    },
    { name: 'unit', run: () => assert.fail('must not run') },
  ]);
  assert.equal(thrown[0].error, 'port unavailable');
  assert.equal(thrown[1].skipped, 'port failed');
  assert.deepEqual(
    gateStages('docs', {}).map((s) => s.name),
    ['runtime', 'check'],
  );
  assert.deepEqual(
    gateStages('docs', {}, { docsUnits: true }).map((s) => s.name),
    ['runtime', 'check', 'unit'],
  );
  assert.deepEqual(
    gateStages('full', {}).map((s) => s.name),
    names,
  );
});

test('preflight rejects absent tests, skips, unexpected passes and retries even with exit zero', () => {
  const good = {
    stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0 },
    errors: [],
    suites: [
      {
        suites: [
          {
            specs: [
              {
                tests: Array.from({ length: 2 }, () => ({
                  expectedStatus: 'passed',
                  status: 'expected',
                  results: [{ status: 'passed' }],
                })),
              },
            ],
          },
        ],
      },
    ],
  };
  const validate = (report) =>
    validatePreflight({ name: 'preflight', ok: true, stdout: JSON.stringify(report) });
  assert.equal(validate(good).ok, true);
  assert.equal(validate({ suites: [] }).ok, false);
  for (const key of ['skipped', 'flaky', 'unexpected']) {
    const report = structuredClone(good);
    report.stats[key] = 1;
    assert.equal(validate(report).ok, false);
  }
  for (const mutate of [
    (test) => {
      test.results.push({ status: 'passed' });
    },
    (test) => {
      test.expectedStatus = 'failed';
    },
    (test) => {
      test.results[0].status = 'skipped';
    },
  ]) {
    const report = structuredClone(good);
    mutate(report.suites[0].suites[0].specs[0].tests[0]);
    assert.equal(validate(report).ok, false);
  }
  assert.equal(validatePreflight({ ok: true, stdout: 'not json' }).ok, false);
  assert.equal(validatePreflight({ ok: false }).ok, false);
});

test('only explicit execution env is inspected; Node prefix is preserved', () => {
  const source = { PATH: 'original-path', TZ: 'UTC', XTEA_TEST_WORKERS: '2' };
  Object.defineProperty(source, 'SECRET_TOKEN', {
    enumerable: true,
    get() {
      throw new Error('secret inspected');
    },
  });
  const env = childEnvironment(source);
  assert.ok(env.PATH.startsWith(dirname(process.execPath)));
  assert.ok(env.PATH.endsWith('original-path'));
  assert.equal(env.TZ, 'UTC');
  assert.equal(env.SECRET_TOKEN, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
});

async function executedUnit(f, request = f.fingerprint(), coverage = request.coverage) {
  mkdirSync(join(f.root, '.scratch'), { recursive: true });
  const logPath = join(f.root, `.scratch/unit-${readdirSync(join(f.root, '.scratch')).length}.log`);
  // This small child is the offline fixture command only; production gates never have a fake mode.
  const result = await runCommand({
    name: 'unit',
    command: process.execPath,
    args: ['-e', 'console.log("Tests  2 passed (2)")'],
    cwd: f.root,
    env: childEnvironment({}),
    logPath,
  });
  const path = saveUnitEvidence({
    root: f.root,
    sha: f.git('rev-parse', 'HEAD'),
    request,
    coverage,
    result,
    dir: f.dir,
  });
  return { result, path };
}

test('same-SHA reuse cites immutable executed results and survives task artifact cleanup', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  assert.equal(request.eligible, true, request.reason);
  const { path, result } = await executedUnit(f, request);
  assert.ok(isAbsolute(path));
  const raw = readFileSync(resolve(f.root, path), 'utf8');
  // A canonical same-SHA gate can be overwritten/removed without affecting the evidence.
  f.put('.scratch/gate/repeated.json', '{}');
  rmSync(join(f.root, '.scratch'), { recursive: true });
  for (let i = 0; i < 2; i++) {
    const hit = findUnitEvidence(f.root, f.fingerprint(), f.dir);
    assert.equal(hit.reused, true);
    assert.equal(hit.provenance.sha, f.base);
    assert.equal(hit.provenance.command, result.command);
    assert.deepEqual(hit.provenance.originalResult.counts, { passed: 2 });
    assert.equal(hit.provenance.evidence, path);
    assert.equal(hit.provenance.originalResult.reused, undefined);
    assert.equal(readFileSync(resolve(f.root, path), 'utf8'), raw);
    assert.equal(
      saveUnitEvidence({
        root: f.root,
        sha: f.base,
        request,
        coverage: request.coverage,
        result: hit,
        dir: f.dir,
      }),
      null,
    );
  }
  assert.equal(findUnitEvidence(f.root, request, f.dir, 'full'), null);
  const changedCoverage = { ...request, coverage: { ...request.coverage, baseTree: 'different' } };
  assert.equal(findUnitEvidence(f.root, changedCoverage, f.dir), null);
  const second = await executedUnit(f, request, { kind: 'full' });
  assert.notEqual(second.path, path);
  const exportedHit = findUnitEvidence(f.root, changedCoverage, f.dir);
  assert.equal(exportedHit.provenance.coverage.kind, 'full');
  const main = join(f.parent, 'workspace', 'main');
  mkdirSync(main, { recursive: true });
  const copiedVerdict = join(main, 'copied-gate.json');
  writeFileSync(copiedVerdict, JSON.stringify({ steps: [exportedHit] }));
  // Delete the whole task checkout: durable source evidence and its log are still present.
  rmSync(f.root, { recursive: true, force: true });
  assert.equal(readFileSync(resolve(f.root, path), 'utf8'), raw);
  const copied = JSON.parse(readFileSync(copiedVerdict, 'utf8')).steps[0];
  assert.ok(isAbsolute(copied.provenance.evidence));
  const evidence = JSON.parse(readFileSync(copied.provenance.evidence, 'utf8'));
  assert.ok(isAbsolute(evidence.result.log));
  assert.match(readFileSync(evidence.result.log, 'utf8'), /Tests  2 passed/);
});

test('npm CLI resolution supports Windows, Unix, distro and invoking npm layouts', (t) => {
  const f = fixture(t);
  for (const [name, executable, cli] of [
    ['windows', 'node.exe', 'node_modules/npm/bin/npm-cli.js'],
    ['unix', 'bin/node', 'lib/node_modules/npm/bin/npm-cli.js'],
    ['distro', 'bin/node', 'share/nodejs/npm/bin/npm-cli.js'],
  ]) {
    const prefix = join(f.parent, name);
    const expected = join(prefix, cli);
    mkdirSync(dirname(expected), { recursive: true });
    writeFileSync(expected, '// fixture only');
    assert.equal(resolveNpmCli(join(prefix, executable), null), realpathSync.native(expected));
  }
  const custom = join(f.parent, 'custom', 'npm-cli.js');
  mkdirSync(dirname(custom), { recursive: true });
  writeFileSync(custom, '// fixture only');
  assert.equal(
    resolveNpmCli(join(f.parent, 'missing', 'node'), custom),
    realpathSync.native(custom),
  );
  assert.throws(
    () => resolveNpmCli(join(f.parent, 'missing', 'node'), null),
    /Cannot locate npm CLI/,
  );
});

test('selector subprocess preserves existing service configuration without changing unit env', async (t) => {
  const f = fixture(t);
  const previous = process.env.GATE_SELECTOR_TEST_SETTING;
  process.env.GATE_SELECTOR_TEST_SETTING = 'configured';
  t.after(() => {
    if (previous === undefined) delete process.env.GATE_SELECTOR_TEST_SETTING;
    else process.env.GATE_SELECTOR_TEST_SETTING = previous;
  });
  assert.equal(childEnvironment().GATE_SELECTOR_TEST_SETTING, undefined);
  const result = await captureServiceCommand(
    process.execPath,
    ['-e', 'process.stdout.write(process.env.GATE_SELECTOR_TEST_SETTING ?? "missing")'],
    { cwd: f.root, timeoutMs: 10_000 },
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'configured');
});

test('browser specs and record-only commits reuse; actual inventory/binary/tool inputs invalidate', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  await executedUnit(f, request);
  for (const path of [
    'tests/e2e/workspace.spec.ts',
    'docs/tasks/record.md',
    'docs/review/report.md',
  ]) {
    f.put(path, 'edited');
    f.git('add', '.');
    f.git('commit', '--quiet', '-m', 'browser/record edit');
    assert.equal(f.fingerprint().fingerprint, request.fingerprint);
    assert.ok(findUnitEvidence(f.root, f.fingerprint(), f.dir));
  }
  for (const path of [
    'packages/example/a.test.ts',
    'tools/verify.ts',
    'docs/inventory/details.json',
    'docs/inventory/number-provenance-reference.json',
    'tests/fixtures/input.bin',
    'package-lock.json',
    'vite.config.ts',
  ]) {
    f.put(path, 'changed effective input');
    assert.equal(f.fingerprint().eligible, false, 'dirty inputs fail closed');
    f.git('add', '.');
    f.git('commit', '--quiet', '-m', 'input change');
    assert.notEqual(f.fingerprint().fingerprint, request.fingerprint, path);
    assert.equal(findUnitEvidence(f.root, f.fingerprint(), f.dir), null);
  }
});

test('runtime, supported env, installed identities, unknown and external inputs miss safely', async (t) => {
  const f = fixture(t);
  const initial = f.fingerprint();
  assert.equal(initial.eligible, true);
  await executedUnit(f, initial);
  for (const extra of [
    { runtime: { node: 'v24.20.0' } },
    { runtime: { sqlite: 'different' } },
    { runtime: { arch: 'different' } },
    { runtime: { platform: 'different' } },
    { env: { TZ: 'Asia/Tokyo' } },
    { env: { XTEA_TEST_WORKERS: '1' } },
    { env: { XTEA_SCRIPT_BUDGET_MS: '1234' } },
    { env: { LANG: 'ja_JP.UTF-8' } },
  ]) {
    assert.notEqual(f.fingerprint(extra).fingerprint, initial.fingerprint);
    assert.equal(findUnitEvidence(f.root, f.fingerprint(extra), f.dir), null);
  }
  const external = f.fingerprint({ env: { XTEA_NATIVE_SAMPLE: join(f.root, '.env') } });
  assert.equal(external.eligible, false);
  f.put('mise.toml', 'user file');
  assert.equal(f.fingerprint().eligible, false);
  rmSync(join(f.root, 'mise.toml'));
  f.put('.env', 'never read');
  assert.equal(f.fingerprint().eligible, false);
  rmSync(join(f.root, '.env'));
  f.put('packages/example/.env', 'never read');
  assert.equal(f.fingerprint().eligible, false);
  rmSync(join(f.root, 'packages/example/.env'));
  f.put('node_modules/dependency/runtime.wasm', Buffer.from([9]));
  assert.notEqual(f.fingerprint().fingerprint, initial.fingerprint);
  f.put('node_modules/.package-lock.json', 'changed installed lock');
  assert.notEqual(f.fingerprint().fingerprint, initial.fingerprint);
});

test('dependency junctions outside approved dependency roots are ineligible', (t) => {
  const f = fixture(t);
  const external = join(f.parent, 'external');
  mkdirSync(external);
  writeFileSync(join(external, '.env'), 'must not be read by the cache');
  const link = join(f.root, 'node_modules/unknown-link');
  symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(f.fingerprint().eligible, false);
  // Unlink the junction explicitly so test cleanup cannot traverse its target on Windows.
  if (process.platform === 'win32') rmdirSync(link);
  else unlinkSync(link);
});

test('corrupt, missing, failed, incomplete and stale evidence never passes', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  const { path, result } = await executedUnit(f, request);
  const absolute = resolve(f.root, path);
  const raw = readFileSync(absolute);
  for (const text of [
    '{bad json',
    JSON.stringify({ schema: 0 }),
    raw.toString().replace('"ok": true', '"ok": false'),
  ]) {
    writeFileSync(absolute, text);
    assert.equal(findUnitEvidence(f.root, request, f.dir), null);
  }
  writeFileSync(absolute, raw);
  const evidence = JSON.parse(raw);
  const log = resolve(f.root, evidence.result.log);
  writeFileSync(log, 'corrupted log');
  assert.equal(findUnitEvidence(f.root, request, f.dir), null);
  rmSync(log);
  assert.equal(findUnitEvidence(f.root, request, f.dir), null);
  rmSync(absolute);
  assert.equal(findUnitEvidence(f.root, request, f.dir), null);
  for (const broken of [
    { ...result, ok: false },
    { ...result, complete: false },
    { ...result, exit: 1 },
    { ...result, counts: {} },
    { ...result, counts: { passed: 2, failed: 1 } },
  ])
    assert.equal(
      saveUnitEvidence({
        root: f.root,
        sha: f.base,
        request,
        coverage: request.coverage,
        result: broken,
        dir: f.dir,
      }),
      null,
    );
});
