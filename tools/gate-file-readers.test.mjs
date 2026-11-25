import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { configModule, fileReaders, unitArguments } from './gate-file-readers.mjs';

const sources = {
  'packages/model/src/ledger.test.ts':
    "import ledger from '../../../docs/inventory/ledger.json';\nexpect(ledger.items).toHaveLength(2);",
  'packages/storage/src/reference.test.ts':
    "readFileSync(new URL('../../../docs/inventory/reference.json', import.meta.url), 'utf8');",
  'packages/storage/src/cwd.test.ts': "readFileSync(resolve('docs/inventory/oracle.json'));",
  'packages/storage/src/scan.test.ts':
    "const root = fileURLToPath(new URL('../../../', import.meta.url));\nfor (const dir of ['apps/server/src', 'packages/storage/src']) scan(resolve(root, dir));",
  'tests/fixtures/legacy/data.ts':
    "export const bytes = readFileSync(new URL('./department-data.xeaf', import.meta.url));",
  'apps/web/src/noise.test.ts':
    "value.split('.'); join('/'); color('#0080ff'); query('?'); path(''); write('./');",
  'apps/web/src/Escaped.test.tsx': "readFileSync('docs\\\\inventory\\\\escaped.json');",
  'tools/verify.mjs': "readFileSync('docs/inventory/tool-input.json');",
  'tests/e2e/spec.spec.ts': "readFileSync('docs/inventory/reference.json');",
  'tests/e2e/support/helper.ts': "readFileSync('docs/inventory/reference.json');",
  'vite.config.ts':
    "root: './apps/web', globalSetup: ['./tools/unit-temp-setup.mjs'], data: readFileSync('docs/inventory/config-input.json')",
  'apps/web/vitest.config.mts': "alias('./src/stub.ts'); include: ['src/nested']",
  'playwright.config.ts':
    "globalSetup: './tests/e2e/global-setup.ts', data: readFileSync('docs/inventory/reference.json')",
  'docs/notes.md': "'docs/inventory/reference.json'",
};
const select = (changed) =>
  fileReaders({ tracked: Object.keys(sources), changed, read: (path) => sources[path] });

test('modules that read a changed file by path are selected, whatever the literal form', () => {
  assert.deepEqual(select(['docs/inventory/ledger.json']), ['packages/model/src/ledger.test.ts']);
  assert.deepEqual(select(['docs/inventory/reference.json']), [
    'packages/storage/src/reference.test.ts',
  ]);
  assert.deepEqual(select(['docs/inventory/oracle.json']), ['packages/storage/src/cwd.test.ts']);
  assert.deepEqual(select(['docs/inventory/escaped.json']), ['apps/web/src/Escaped.test.tsx']);
  // Case-only differences (Windows checkouts) still match.
  assert.deepEqual(select(['docs/Inventory/Reference.json']), [
    'packages/storage/src/reference.test.ts',
  ]);
});

test('shared fixtures and tools that read a changed file are selected for their importers', () => {
  assert.deepEqual(select(['tests/fixtures/legacy/department-data.xeaf']), [
    'tests/fixtures/legacy/data.ts',
  ]);
  assert.deepEqual(select(['docs/inventory/tool-input.json']), ['tools/verify.mjs']);
});

test('a directory literal selects its scanner for any file below it, but not for neighbours', () => {
  for (const changed of ['apps/server/src/new-route.ts', 'packages/storage/src/deep/a.ts'])
    assert.deepEqual(select([changed]), ['packages/storage/src/scan.test.ts']);
  assert.deepEqual(select(['apps/server/srcx/a.ts']), []);
  assert.deepEqual(select(['apps/server/package.json']), []);
});

test('dot, slash, color and query literals, the checkout root and non-unit files select nothing', () => {
  assert.deepEqual(select(['apps/web/src/AggregateEditor.tsx']), []);
  assert.deepEqual(select(['README.md', 'docs/adr/0007.md']), []);
  assert.deepEqual(select([]), []);
});

test('a config reads only the files it names, and a config reader runs every unit', () => {
  assert.deepEqual(select(['tools/unit-temp-setup.mjs']), ['vite.config.ts']);
  assert.deepEqual(select(['docs/inventory/config-input.json']), ['vite.config.ts']);
  assert.deepEqual(select(['apps/web/src/stub.ts']), ['apps/web/vitest.config.mts']);
  // Build roots and include directories are covered by the import graph.
  assert.deepEqual(select(['apps/web/src/nested/a.ts']), []);
  // Browser configuration never feeds units.
  assert.deepEqual(select(['tests/e2e/global-setup.ts']), []);
  assert.ok(configModule('vite.config.ts') && configModule('apps/web/vitest.config.mts'));
  assert.ok(!configModule('apps/web/src/config.ts'));
  assert.deepEqual(
    unitArguments({
      full: false,
      changed: ['tools/unit-temp-setup.mjs'],
      readers: ['vite.config.ts'],
    }),
    ['run'],
  );
});

test('unit arguments: related changed files and readers, or every unit', () => {
  assert.deepEqual(unitArguments({ full: true, changed: ['a/b.ts'], readers: [] }), ['run']);
  assert.deepEqual(
    unitArguments({ full: false, changed: ['docs/x.json'], readers: ['packages/a/src/x.test.ts'] }),
    ['related', 'docs/x.json', 'packages/a/src/x.test.ts', '--run', '--passWithNoTests'],
  );
  const many = Array.from({ length: 700 }, (_, i) => `packages/storage/src/file-${i}-name.ts`);
  assert.deepEqual(unitArguments({ full: false, changed: many, readers: [] }), ['run']);
});

test('this checkout: known file readers are selected for their inputs', () => {
  const root = resolve(import.meta.dirname, '..');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const real = (changed) =>
    fileReaders({ tracked, changed, read: (path) => readFileSync(resolve(root, path), 'utf8') });
  // Batch 1102b: a new production file failed the dormant-attribute scan only in the full gate.
  assert.ok(
    real(['packages/storage/src/new-file.ts']).includes(
      'packages/storage/src/dormant-attributes-boundary.test.ts',
    ),
  );
  // FIX-1124b 1a (review r1): the origin classifier's no-production-caller scan
  // names every production root by an explicit literal, so a new caller in any
  // storage/apps source file selects the scan, not only a changed bridge file.
  for (const changed of [
    'packages/storage/src/new-file.ts',
    'packages/storage/src/deep/nested/new-file.tsx',
    'packages/model/src/new-file.ts',
    'packages/legacy-import/src/new-file.ts',
    'apps/server/src/new-file.ts',
    'apps/web/src/new-file.tsx',
  ])
    assert.ok(
      real([changed]).includes('packages/storage/src/application-table-operator-origin.test.ts'),
      changed,
    );
  assert.ok(
    real(['docs/inventory/capabilities.json']).includes('packages/model/src/o01-evidence.test.ts'),
  );
  assert.ok(
    real(['docs/inventory/driver-record-reference.json']).includes(
      'packages/storage/src/application-record-execution.test.ts',
    ),
  );
  assert.ok(
    real(['tests/fixtures/legacy/department-data.xeaf']).includes('tests/fixtures/legacy/data.ts'),
  );
  // This file names the record itself; no unit module or fixture reads it.
  const record = real(['docs/adr/0007-web-numbers-without-java-boxing.md']);
  assert.deepEqual(record, ['tools/gate-file-readers.test.mjs']);
  // An ordinary component change adds only the source scans, never a config module.
  assert.deepEqual(
    real(['apps/web/src/AggregateEditor.tsx']).filter((path) => !path.startsWith('tools/')),
    [
      'packages/storage/src/application-table-operator-origin.test.ts',
      'packages/storage/src/dormant-attributes-boundary.test.ts',
    ],
  );
  // Vitest's globalSetup is outside its graph and its rerun triggers: the config selects it.
  assert.ok(real(['tools/unit-temp-setup.mjs']).includes('vite.config.ts'));
});
