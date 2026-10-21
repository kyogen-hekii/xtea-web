import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { childEnvironment, runCommand } from './gate-runner.mjs';
import {
  CACHE_SCHEMA,
  findUnitEvidence,
  saveUnitEvidence,
  unitFingerprint,
} from './gate-unit-cache.mjs';

function fixture(t) {
  const parent = fs.mkdtempSync(join(tmpdir(), 'gate-browser-boundary-'));
  const root = join(parent, 'repo');
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const put = (path, text) => {
    fs.mkdirSync(dirname(join(root, path)), { recursive: true });
    fs.writeFileSync(join(root, path), text);
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Offline Boundary Test');
  git('config', 'user.email', 'boundary@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  put('.gitignore', 'node_modules/\n.scratch/\n');
  put('package.json', '{"workspaces":["apps/*","packages/*"]}');
  put('apps/example/package.json', '{"name":"app"}');
  put(
    'apps/example/a.test.ts',
    "import { shared } from '../../tests/fixtures/shared'; export const unit = shared;",
  );
  put('packages/example/package.json', '{"name":"example"}');
  put('packages/example/index.ts', 'export const production = true;');
  put('tests/fixtures/shared.ts', 'export const shared = true;');
  put('tests/e2e/main.spec.ts', '// browser');
  put(
    'vite.config.ts',
    "export const root = new URL('.', import.meta.url); export const include = ['apps/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}'];",
  );
  put('node_modules/dependency/package.json', '{"version":"1"}');
  const commit = () => {
    git('add', '.');
    git('commit', '--quiet', '-m', 'offline boundary fixture');
  };
  commit();
  const base = git('rev-parse', 'HEAD');
  const fingerprint = () => unitFingerprint({ root, base, env: {} });
  const dir = join(parent, 'evidence');
  return { parent, root, put, git, commit, base, fingerprint, dir };
}

function assertMetadataRejection(f) {
  const original = fs.readFileSync;
  let reads = 0;
  // A regression must fail without actually opening even a synthetic secret/link target.
  fs.readFileSync = () => {
    reads++;
    throw Error('read before metadata rejection');
  };
  syncBuiltinESMExports();
  try {
    assert.equal(f.fingerprint().eligible, false);
    assert.equal(reads, 0);
  } finally {
    fs.readFileSync = original;
    syncBuiltinESMExports();
  }
}

async function executed(f, request) {
  fs.mkdirSync(join(f.root, '.scratch'), { recursive: true });
  const result = await runCommand({
    name: 'unit',
    command: process.execPath,
    args: ['-e', 'console.log("Tests  2 passed (2)")'],
    cwd: f.root,
    env: childEnvironment({}),
    logPath: join(f.root, '.scratch/unit.log'),
  });
  assert.equal(result.ok, true);
  const path = saveUnitEvidence({
    root: f.root,
    sha: f.base,
    request,
    coverage: request.coverage,
    result,
    dir: f.dir,
  });
  assert.ok(path, request.reason);
  return path;
}

test('committed browser-support add/edit reuses executed provenance and identical changed coverage', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  assert.equal(request.eligible, true, request.reason);
  const evidence = await executed(f, request);
  assert.ok(CACHE_SCHEMA > 2);
  for (const text of ['export const runtime = 1;', 'export const runtime = 2;']) {
    f.put('tests/e2e/support/runtime-test.ts', text);
    f.put('docs/tasks/record.md', text);
    f.put('tests/e2e/main.spec.ts', text);
    f.commit();
    const next = f.fingerprint();
    assert.equal(next.eligible, true, next.reason);
    assert.equal(next.fingerprint, request.fingerprint);
    assert.deepEqual(next.coverage, request.coverage);
    const reused = findUnitEvidence(f.root, next, f.dir);
    assert.equal(reused.reused, true);
    assert.equal(reused.provenance.sha, f.base);
    assert.equal(reused.provenance.evidence, evidence);
    assert.deepEqual(reused.provenance.originalResult.counts, { passed: 2 });
    assert.equal(findUnitEvidence(f.root, next, f.dir, 'full'), null);
  }
});

test('shared fixtures, production, actual units and configs still change both hash and coverage', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  await executed(f, request);
  for (const path of [
    'tests/fixtures/shared.ts',
    'packages/example/index.ts',
    'apps/example/a.test.ts',
    'packages/example/b.test.ts',
    'vite.config.ts',
  ]) {
    f.put(path, 'export const changed = true;');
    assert.equal(f.fingerprint().eligible, false, 'dirty inputs never reuse');
    f.commit();
    const next = f.fingerprint();
    assert.equal(next.eligible, true, next.reason);
    assert.notEqual(next.fingerprint, request.fingerprint);
    assert.ok(next.coverage.affected.includes(path));
    assert.equal(findUnitEvidence(f.root, next, f.dir), null);
  }
});

test('literal dependencies from units, production, shared fixtures and config disallow lookup AND save', async (t) => {
  const f = fixture(t);
  const request = f.fingerprint();
  const evidence = await executed(f, request);
  const executedResult = JSON.parse(fs.readFileSync(evidence, 'utf8')).result;
  const sources = [
    ['apps/example/a.test.ts', "import '../../tests/e2e/support/helper';"],
    ['apps/example/a.test.ts', "export * from '../../tests/e2e/support/helper';"],
    ['apps/example/a.test.ts', "await import('../../tests/e2e/support/helper');"],
    ['apps/example/a.test.ts', "require('../../tests/e2e/support/helper');"],
    ['apps/example/a.test.ts', "fs.readFileSync('tests/e2e/support/helper.ts');"],
    [
      'apps/example/a.test.ts',
      "fs.readFileSync(new URL('../../tests/e2e/support/helper.ts', import.meta.url));",
    ],
    ['packages/example/index.ts', "export { helper } from '../../tests/e2e/support/helper';"],
    ['tests/fixtures/shared.ts', "export * from '../e2e/support/helper';"],
    ['vite.config.ts', "import './tests/e2e/support/helper';"],
    ['config/unit.ts', "export * from '../tests/e2e/support/helper';"],
    ['tsconfig.json', '{"compilerOptions":{"paths":{"browser":["tests/e2e/support/*"]}}}'],
    ['apps/example/a.test.ts', String.raw`import '../../tests/e2e/\u0073upport/helper';`],
    ['apps/example/a.test.ts', "require('tests/e2e/support/../support/helper');"],
    ['apps/example/a.test.ts', "fs.readFileSync('file:///checkout/tests/e2e/support/helper.ts');"],
    ['apps/example/a.test.ts', "fs.readFileSync('tests%2Fe2e%2Fsupport%2Fhelper.ts');"],
    ['apps/example/a.test.ts', String.raw`fs.readFileSync('tests\\e2e\\support\\helper.ts');`],
    ['apps/example/a.test.ts', "fs.readdirSync('tests/e2e');"],
    ['apps/example/a.test.ts', "fs.globSync('tests/e2e/**');"],
    ['apps/example/a.test.ts', "import('../../tests/e2e/' + name);"],
    ['apps/example/a.test.ts', 'import(name);'],
    ['apps/example/a.test.ts', 'require(name);'],
    ['apps/example/a.test.ts', 'import(`../../${name}`);'],
    ['apps/example/a.test.ts', "import '../../tests/e2e/main.spec.ts';"],
    [
      'apps/example/a.test.ts',
      "// don't let comment quotes hide real literals\nimport '../../tests/e2e/support/helper';",
    ],
  ];
  for (const [path, text] of sources) {
    f.put(path, text);
    f.commit();
    const next = f.fingerprint();
    assert.equal(next.eligible, false, `${path}: ${text}`);
    assert.equal(findUnitEvidence(f.root, next, f.dir), null);
    assert.equal(
      saveUnitEvidence({
        root: f.root,
        sha: f.base,
        request: next,
        coverage: request.coverage,
        result: executedResult,
        dir: f.dir,
      }),
      null,
    );
    f.git('reset', '--hard', f.base);
  }
});

for (const specifier of ['bridge.spec', 'bridge.spec.js']) {
  test(`omitted spec resolution rejects unit -> ${specifier} -> support for lookup and save`, async (t) => {
    const f = fixture(t);
    f.put('tests/e2e/bridge.spec.ts', "export { value } from './support/value';");
    f.put('tests/e2e/support/value.ts', 'export const value = 1;');
    f.commit();
    const request = f.fingerprint();
    assert.equal(request.eligible, true, request.reason);
    const evidence = await executed(f, request);
    const executedResult = JSON.parse(fs.readFileSync(evidence, 'utf8')).result;
    assert.equal(findUnitEvidence(f.root, request, f.dir).reused, true);
    const savedFiles = fs.readdirSync(f.dir).sort();

    f.put('apps/example/a.test.ts', `import { value } from '../../tests/e2e/${specifier}';`);
    f.commit();
    for (const supportEdit of [false, true]) {
      if (supportEdit) {
        f.put('tests/e2e/support/value.ts', 'export const value = 2;');
        f.commit();
      }
      const next = f.fingerprint();
      assert.equal(next.eligible, false, `${specifier}, support edited: ${supportEdit}`);
      assert.equal(findUnitEvidence(f.root, next, f.dir), null);
      assert.equal(
        saveUnitEvidence({
          root: f.root,
          sha: f.git('rev-parse', 'HEAD'),
          request: next,
          coverage: request.coverage,
          result: executedResult,
          dir: f.dir,
        }),
        null,
      );
      assert.deepEqual(fs.readdirSync(f.dir).sort(), savedFiles);
    }
  });
}

test('a unit cannot bypass the boundary via a literal local tooling dependency', (t) => {
  const f = fixture(t);
  f.put('apps/example/a.test.ts', "import '../../tools/helper';");
  f.put('tools/helper.ts', "export * from './Nested/Bridge.js';");
  f.put('tools/Nested/Bridge.ts', "export * from '../../tests/e2e/support/helper';");
  f.commit();
  assert.equal(f.fingerprint().eligible, false);
});

test('untracked and ignored browser support remain ineligible, committed support is not opened', (t) => {
  const f = fixture(t);
  const path = 'tests/e2e/support/helper.ts';
  f.put(path, 'export const helper = true;');
  assert.equal(f.fingerprint().eligible, false);
  f.git('add', path);
  assert.equal(f.fingerprint().eligible, false, 'staged is still dirty');
  f.commit();
  const original = fs.readFileSync;
  let opened = false;
  fs.readFileSync = (file, ...args) => {
    if (resolve(String(file)) === resolve(f.root, path)) {
      opened = true;
      throw Error('excluded input read');
    }
    return original(file, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.equal(f.fingerprint().eligible, true);
    assert.equal(opened, false);
  } finally {
    fs.readFileSync = original;
    syncBuiltinESMExports();
  }
  f.put('.gitignore', 'node_modules/\n.scratch/\ntests/e2e/support/ignored.ts\n');
  f.commit();
  f.put('tests/e2e/support/ignored.ts', 'must not be read');
  assert.equal(f.fingerprint().eligible, false);
  fs.rmSync(join(f.root, 'tests/e2e/support/ignored.ts'));
  f.put('tests/e2e/unknown-helper.ts', 'unknown');
  assert.equal(f.fingerprint().eligible, false);
});

test('excluded secret-shaped paths and Git link/unsupported modes fail before content reads', (t) => {
  const f = fixture(t);
  f.put('tests/e2e/support/.env.private', 'must not be opened');
  f.commit();
  assertMetadataRejection(f);
  f.git('reset', '--hard', f.base);
  // Index modes are portable even on Windows checkouts with core.symlinks=false.
  const blob = f.git('hash-object', '-w', '--stdin');
  f.git('update-index', '--add', '--cacheinfo', `120000,${blob},tests/e2e/support/link.ts`);
  f.git('commit', '--quiet', '-m', 'unsupported link');
  assertMetadataRejection(f);
  f.git('reset', '--hard', f.base);
  f.git('update-index', '--add', '--cacheinfo', `160000,${f.base},tests/e2e/support/submodule`);
  f.git('commit', '--quiet', '-m', 'unsupported gitlink');
  assertMetadataRejection(f);
});

test('excluded directory junction cannot escape the checkout', (t) => {
  const f = fixture(t);
  f.put('tests/e2e/support/helper.ts', 'committed helper');
  f.commit();
  const outside = join(f.parent, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(join(outside, 'helper.ts'), 'committed helper');
  const support = join(f.root, 'tests/e2e/support');
  fs.rmSync(support, { recursive: true });
  fs.symlinkSync(outside, support, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    assertMetadataRejection(f);
  } finally {
    if (process.platform === 'win32') fs.rmdirSync(support);
    else fs.unlinkSync(support);
  }
});
