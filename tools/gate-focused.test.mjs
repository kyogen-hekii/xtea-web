import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { childEnvironment, executeStages, gateStages, runCommand } from './gate-runner.mjs';
import {
  broadE2EReason,
  exactSpecFilter,
  focusedPlan,
  focusedSelection,
  gateOutputName,
  gateScope,
  validateFocusedBrowser,
} from './gate-focused.mjs';

const specs = ['tests/e2e/workspace.spec.ts', 'tests/e2e/header-detail.spec.ts'];
const args = ['--focused', '--spec', specs[0], '--reason', 'workspace create/save/reload'];
function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'gate-focused-'));
  assert.ok(root.startsWith(resolve(tmpdir())));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('explicit review scope cannot become full through infrastructure or support changes', () => {
  const plan = focusedPlan(args, specs);
  assert.equal(plan.error, undefined);
  const selected = focusedSelection(plan);
  assert.equal(selected.all, false);
  assert.deepEqual(Object.keys(selected.picked), [specs[0]]);
  assert.equal(selected.selector, null);
  for (const changed of [['apps/server/src/start.ts'], ['tests/e2e/support/runtime-test.ts']]) {
    assert.ok(broadE2EReason('quick', changed));
    assert.equal(broadE2EReason('focused', changed), null);
    assert.equal(broadE2EReason('full', changed), 'full tier');
  }
  assert.equal(gateScope('focused', true).integrationEligible, false);
  assert.equal(gateScope('quick', true).integrationEligible, false);
  assert.equal(gateScope('full', false).integrationEligible, false);
  assert.equal(gateScope('full', true).integrationEligible, true);
});

test('focused scope rejects missing, ambiguous or nonexistent requests before heavy work', () => {
  for (const invalid of [
    ['--focused'],
    [...args, '--full'],
    [...args, '--no-llm'],
    ['--focused', '--spec', specs[0]],
    [...args, '--reason', 'second'],
    [...args, '--spec'],
    [...args, '--spec', '../workspace.spec.ts'],
    [...args, '--spec', 'tests/e2e/.*.spec.ts'],
    [...args, '--grep'],
    [...args, '--grep', ''],
    [...args, '--grep', '['],
    [...args, '--grep', 'one', '--grep', 'two'],
    ['--grep', 'one'],
    ['--reason', 'one'],
  ])
    assert.ok(focusedPlan(invalid, specs).error, JSON.stringify(invalid));
  const plan = focusedPlan([...args, '--grep', 'create|save'], specs);
  assert.equal(plan.error, undefined);
  assert.equal(focusedSelection(plan).grep, 'create|save');
});

test('focused file filters select exact files on Windows and POSIX', () => {
  const filter = new RegExp(exactSpecFilter(specs[0]));
  for (const file of [specs[0], '/repo/' + specs[0], 'C:\\repo\\tests\\e2e\\workspace.spec.ts'])
    assert.equal(filter.test(file), true, file);
  for (const file of [
    '/repo/tests/e2e/workspaceXspecXts',
    '/repo/tests/e2e/my-workspace.spec.ts',
    '/repo/tests/e2e/workspace.spec.ts.extra',
  ])
    assert.equal(filter.test(file), false, file);
});

test('focused verdicts cannot replace a same-SHA full verdict', (t) => {
  const root = temporary(t);
  const sha = 'a'.repeat(40);
  const full = join(root, gateOutputName(sha, false) + '.json');
  const focused = join(root, gateOutputName(sha, true) + '.json');
  writeFileSync(full, JSON.stringify({ tier: 'full', ok: true }));
  writeFileSync(focused, JSON.stringify({ tier: 'focused', scope: gateScope('focused', true) }));
  assert.equal(JSON.parse(readFileSync(full)).tier, 'full');
  assert.equal(JSON.parse(readFileSync(focused)).scope.integrationEligible, false);
});

for (const failure of ['preflight', 'e2e', null]) {
  test('focused subprocesses check browser contracts before units: ' + failure, async (t) => {
    const root = temporary(t);
    const marker = join(root, 'executed');
    const order = ['runtime', 'tooling', 'check', 'build', 'preflight', 'e2e', 'unit'];
    const tasks = Object.fromEntries(
      order.map((name) => [
        name,
        () =>
          runCommand({
            name,
            command: process.execPath,
            args: [
              '-e',
              'require("node:fs").appendFileSync(' +
                JSON.stringify(marker) +
                ',"' +
                name +
                '\\n");process.exit(' +
                (name === failure ? 7 : 0) +
                ')',
            ],
            cwd: root,
            env: childEnvironment({}),
            logPath: join(root, name + '.log'),
          }),
      ]),
    );
    const results = await executeStages(gateStages('focused', tasks));
    assert.deepEqual(
      results.map(({ name }) => name),
      order,
    );
    const expected = failure ? order.slice(0, order.indexOf(failure) + 1) : order;
    assert.deepEqual(readFileSync(marker, 'utf8').trim().split('\n'), expected);
    if (failure) assert.ok(results.at(-1).skipped);
    else assert.ok(results.every(({ ok }) => ok));
    assert.equal(
      gateScope(
        'focused',
        results.every(({ ok }) => ok),
      ).integrationEligible,
      false,
    );
  });
}

test('focused browser evidence requires each requested spec and genuine passing executions', (t) => {
  const root = temporary(t);
  const good = {
    config: { rootDir: resolve(root, 'tests/e2e') },
    stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0 },
    suites: specs.map((file) => ({
      file: file.split('/').at(-1),
      specs: [
        {
          tests: [
            {
              expectedStatus: 'passed',
              status: 'expected',
              results: [{ status: 'passed' }],
            },
          ],
        },
      ],
    })),
  };
  const validate = (report, requested = specs) =>
    validateFocusedBrowser(
      { ok: true, stdout: JSON.stringify(report) },
      { root, specs: requested },
    );
  assert.equal(validate(good).ok, true);
  assert.deepEqual(validate(good).executedSpecs, specs);
  for (const mutate of [
    (report) => {
      report.suites = [];
    },
    (report) => {
      report.suites.pop();
      report.stats.expected = 1;
    },
    (report) => {
      report.suites[0].file = 'other.spec.ts';
    },
    (report) => {
      report.config.rootDir = resolve(root, 'other');
    },
    (report) => {
      report.errors = [{ message: 'setup failure' }];
    },
    (report) => {
      report.stats.skipped = 1;
    },
    (report) => {
      report.stats.flaky = 1;
    },
    (report) => {
      report.stats.unexpected = 1;
    },
    (report) => {
      report.suites[0].specs[0].tests[0].expectedStatus = 'failed';
    },
    (report) => {
      report.suites[0].specs[0].tests[0].results[0].status = 'skipped';
    },
    (report) => {
      report.suites[0].specs[0].tests[0].results.push({ status: 'passed' });
    },
  ]) {
    const report = structuredClone(good);
    mutate(report);
    assert.equal(validate(report).ok, false);
  }
  assert.equal(validate(good, [specs[0]]).ok, false);
  assert.equal(validateFocusedBrowser({ ok: true, stdout: '{}' }, { root, specs }).ok, false);
});
