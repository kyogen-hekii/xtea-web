import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createBrowserPlan,
  exactSpecArguments,
  executeBrowserPhases,
  validateBrowserPhase,
} from './gate-browser-phases.mjs';
import { childEnvironment, runCommand } from './gate-runner.mjs';

const ROOT = '/checkout';
const options = { root: ROOT };
const BACKUP = 'project-backup.spec.ts';
function spec(id, file = 'ordinary.spec.ts', projectId = '') {
  return {
    id,
    file,
    title: `case ${id}`,
    line: 8,
    column: 3,
    ok: true,
    tests: [
      {
        projectId,
        projectName: projectId,
        expectedStatus: 'passed',
        status: 'skipped',
        annotations: [],
        results: [],
      },
    ],
  };
}
function allSpecs(report) {
  const specs = [];
  const walk = (suite) => {
    specs.push(...suite.specs);
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites) walk(suite);
  return specs;
}
function inventory(specs = [spec('ordinary')], root = ROOT) {
  const total = specs.reduce((n, entry) => n + entry.tests.length, 0);
  return {
    config: { rootDir: `${root.replaceAll('\\', '/')}/tests/e2e` },
    errors: [],
    stats: { expected: 0, skipped: total, unexpected: 0, flaky: 0 },
    suites: [{ title: 'file suite', file: specs[0]?.file, specs }],
  };
}
function execution(list) {
  const report = structuredClone(list);
  let total = 0;
  for (const entry of allSpecs(report)) {
    for (const testCase of entry.tests) {
      testCase.status = 'expected';
      testCase.results = [{ status: 'passed', retry: 0, errors: [] }];
      total++;
    }
  }
  report.stats = { expected: total, unexpected: 0, skipped: 0, flaky: 0 };
  return report;
}
function validated(report, phase, result = { name: 'browser', ok: true, exit: 0 }) {
  return validateBrowserPhase(result, report, phase, options);
}

for (const selection of ['ordinary', 'backup', 'mixed']) {
  test(`${selection} selection preserves exactly its listed cases and canonical file membership`, () => {
    const ordinary = [
      spec('first', 'nested/a.spec.ts', 'chrome'),
      spec('second', 'nested/a.spec.ts', 'firefox'),
    ];
    const backup = [spec('backup', BACKUP)];
    const selected =
      selection === 'mixed' ? [...backup, ...ordinary] : selection === 'backup' ? backup : ordinary;
    const list = inventory(selected);
    const plan = createBrowserPlan(list, options);
    assert.deepEqual(
      plan.expected.map((entry) => entry.id),
      selected.map((entry) => entry.id),
    );
    assert.equal(plan.phases.length, selection === 'mixed' ? 2 : 1);
    assert.deepEqual(
      plan.phases.map((phase) => phase.name),
      selection === 'backup'
        ? ['exclusive']
        : selection === 'mixed'
          ? ['parallel', 'exclusive']
          : ['parallel'],
    );
    for (const phase of plan.phases) {
      assert.equal(phase.workers, phase.name === 'parallel' ? 4 : 1);
      assert.deepEqual(
        phase.specs,
        phase.name === 'parallel' ? ['tests/e2e/nested/a.spec.ts'] : [`tests/e2e/${BACKUP}`],
      );
      assert.deepEqual(
        phase.expected.map((entry) => entry.id),
        phase.name === 'parallel' ? ['first', 'second'] : ['backup'],
      );
      // Build the corresponding actual report: backup-only must not require ordinary cases.
      const phaseList = inventory(
        selected.filter((entry) => phase.expected.some(({ id }) => id === entry.id)),
      );
      const result = validated(execution(phaseList), phase);
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(result.counts, { passed: phase.expected.length });
      assert.equal(result.complete, true);
    }
    assert.equal(
      list.suites[0].specs[0].tests[0].status,
      'skipped',
      'planning does not mutate list-only status',
    );
  });
}

test('overlap lowers only ordinary worker count, not inventory or backup exclusivity', () => {
  const list = inventory([spec('ordinary'), spec('backup', BACKUP)]);
  const solo = createBrowserPlan(list, options);
  const overlapped = createBrowserPlan(list, options, 3);
  solo.phases[0].workers = 3;
  assert.deepEqual(overlapped, solo);
  assert.throws(() => createBrowserPlan(list, options, 5), /parallel workers/);
});

test('nested suites, repeated file suites and projects retain stable IDs instead of file/title counts', () => {
  const list = inventory([spec('a', 'nested/a.spec.ts', 'chrome')]);
  list.suites[0].specs = [];
  list.suites[0].suites = [
    {
      title: 'describe',
      specs: [spec('a', 'nested/a.spec.ts', 'chrome'), spec('b', 'nested/a.spec.ts', 'firefox')],
    },
    { title: 'second describe', specs: [spec('c', 'nested/a.spec.ts', 'chrome')] },
  ];
  list.suites.push({ title: 'another file suite', specs: [spec('d', 'nested/b.spec.ts')] });
  list.stats.skipped = 4;
  const plan = createBrowserPlan(list, options);
  assert.deepEqual(plan.phases[0].specs, [
    'tests/e2e/nested/a.spec.ts',
    'tests/e2e/nested/b.spec.ts',
  ]);
  assert.deepEqual(
    plan.expected.map(({ id, suiteTitles }) => [id, suiteTitles]),
    [
      ['a', ['file suite', 'describe']],
      ['b', ['file suite', 'describe']],
      ['c', ['file suite', 'second describe']],
      ['d', ['another file suite']],
    ],
  );
  const report = execution(list);
  report.suites.reverse();
  report.suites[1].suites[0].specs.reverse();
  assert.equal(validated(report, plan.phases[0]).ok, true, 'report ordering is not case identity');
});

test('project-specific stable IDs survive identical file, title and location metadata', () => {
  const chrome = spec('chrome-case', 'shared.spec.ts', 'chrome');
  const firefox = spec('firefox-case', 'shared.spec.ts', 'firefox');
  chrome.title = firefox.title = 'same title';
  const list = inventory([chrome, firefox]);
  const plan = createBrowserPlan(list, options);
  assert.deepEqual(
    plan.expected.map(({ id }) => id),
    ['chrome-case', 'firefox-case'],
  );
  const report = execution(list);
  assert.equal(validated(report, plan.phases[0]).ok, true);
  // File/title counts and project counts alone would miss this stable-ID substitution.
  [report.suites[0].specs[0].id, report.suites[0].specs[1].id] = ['firefox-case', 'chrome-case'];
  assert.equal(validated(report, plan.phases[0]).ok, false);
});

test('the explicit backup infrastructure exclusion does not classify similar filenames as exclusive', () => {
  const list = inventory([
    spec('a', 'nested/project-backup.spec.ts'),
    spec('b', 'project-backup-extra.spec.ts'),
    spec('c', BACKUP),
  ]);
  const plan = createBrowserPlan(list, options);
  assert.deepEqual(
    plan.phases[0].expected.map(({ id }) => id),
    ['a', 'b'],
  );
  assert.deepEqual(
    plan.phases[1].expected.map(({ id }) => id),
    ['c'],
  );
});

for (const [label, mutate, message] of [
  ['missing report', () => undefined, /browser report must be an object/],
  ['invalid JSON string', () => '{bad', /browser report must be an object/],
  [
    'empty inventory',
    (r) => {
      r.suites = [];
    },
    /no selected cases/,
  ],
  [
    'empty spec tests',
    (r) => {
      r.suites[0].specs[0].tests = [];
    },
    /empty spec.tests/,
  ],
  [
    'missing suites',
    (r) => {
      delete r.suites;
    },
    /suites must be an array/,
  ],
  [
    'malformed child suites',
    (r) => {
      r.suites[0].suites = {};
    },
    /suite.suites must be an array/,
  ],
  [
    'malformed stats',
    (r) => {
      r.stats.skipped = '1';
    },
    /nonnegative integer/,
  ],
  [
    'missing stable ID',
    (r) => {
      delete r.suites[0].specs[0].id;
    },
    /stable case ID/,
  ],
  [
    'duplicate ID',
    (r) => {
      r.suites[0].specs.push(spec('ordinary', 'other.spec.ts'));
    },
    /duplicate browser case ID/,
  ],
  [
    'ambiguous merged IDs',
    (r) => {
      r.suites[0].specs[0].tests.push({
        ...structuredClone(r.suites[0].specs[0].tests[0]),
        projectId: 'other',
      });
    },
    /duplicate browser case ID/,
  ],
  [
    'setup error',
    (r) => {
      r.errors.push({ message: 'server failed' });
    },
    /setup\/teardown.*error/,
  ],
  [
    'missing errors array',
    (r) => {
      delete r.errors;
    },
    /errors must be an array/,
  ],
  [
    'list counter mismatch',
    (r) => {
      r.stats.skipped = 2;
    },
    /stats.skipped/,
  ],
  [
    'unexpected list cases',
    (r) => {
      r.stats.unexpected = 1;
    },
    /stats.unexpected/,
  ],
  [
    'planned failure',
    (r) => {
      r.suites[0].specs[0].tests[0].expectedStatus = 'failed';
    },
    /planned expectedStatus/,
  ],
  [
    'planned skip',
    (r) => {
      r.suites[0].specs[0].tests[0].expectedStatus = 'skipped';
    },
    /planned expectedStatus/,
  ],
  [
    'skip annotation',
    (r) => {
      r.suites[0].specs[0].tests[0].annotations.push({ type: 'skip' });
    },
    /planned skip/,
  ],
  [
    'fixme annotation',
    (r) => {
      r.suites[0].specs[0].tests[0].annotations.push({ type: 'fixme' });
    },
    /planned fixme/,
  ],
  [
    'execution used as list',
    (r) => {
      r.suites[0].specs[0].tests[0].results.push({ status: 'passed', retry: 0 });
    },
    /list-only/,
  ],
  [
    'flaky list status',
    (r) => {
      r.suites[0].specs[0].tests[0].status = 'flaky';
    },
    /list-only/,
  ],
]) {
  test(`inventory rejects ${label}`, () => {
    let list = inventory();
    const replacement = mutate(list);
    if (label === 'missing report' || label === 'invalid JSON string') list = replacement;
    assert.throws(() => createBrowserPlan(list, options), message);
  });
}

for (const [root, file, expected] of [
  ['/checkout', 'nested/a.spec.ts', 'tests/e2e/nested/a.spec.ts'],
  ['/checkout', '/checkout/tests/e2e/nested/a.spec.ts', 'tests/e2e/nested/a.spec.ts'],
  ['C:\\Work\\checkout', 'nested\\a.spec.ts', 'tests/e2e/nested/a.spec.ts'],
  [
    'C:/Work/checkout',
    'C:\\Work\\checkout\\tests\\e2e\\nested\\a.spec.ts',
    'tests/e2e/nested/a.spec.ts',
  ],
  ['\\\\server\\share\\checkout', 'nested/a.spec.ts', 'tests/e2e/nested/a.spec.ts'],
]) {
  test(`canonical membership for ${root} and ${file}`, () => {
    const list = inventory([spec('a', file)], root);
    assert.deepEqual(createBrowserPlan(list, { root }).phases[0].specs, [expected]);
  });
}

for (const [file, root] of [
  ['../outside.spec.ts', ROOT],
  ['nested/../../outside.spec.ts', ROOT],
  ['/checkout/tests/e2e-sibling/a.spec.ts', ROOT],
  ['/other/tests/e2e/a.spec.ts', ROOT],
  ['C:\\other\\tests\\e2e\\a.spec.ts', ROOT],
  ['a.spec.js', ROOT],
  ['a.test.ts', ROOT],
  ['a.spec.ts\0suffix', ROOT],
  ['D:\\Work\\checkout\\tests\\e2e\\a.spec.ts', 'C:/Work/checkout'],
  ['C:a.spec.ts', 'C:/Work/checkout'],
]) {
  test(`inventory rejects unsupported/outside file ${JSON.stringify(file)}`, () => {
    assert.throws(
      () => createBrowserPlan(inventory([spec('a', file)], root), { root }),
      /spec.file|unsupported spec file/,
    );
  });
}

test('equivalent Windows drive casing and testDir trailing separators retain canonical membership', () => {
  const root = 'C:\\Work\\checkout';
  const list = inventory([spec('a', 'nested/a.spec.ts')], root);
  list.config.rootDir = 'c:/work/checkout/tests/e2e/';
  const phase = createBrowserPlan(list, { root }).phases[0];
  const report = execution(list);
  report.suites[0].specs[0].file = 'C:\\WORK\\checkout\\tests\\e2e\\nested\\a.spec.ts';
  const result = validateBrowserPhase({ ok: true, exit: 0 }, report, phase, { root });
  assert.equal(result.ok, true, result.error);
});

test('inventory requires the configured testDir to be exactly checkout/tests/e2e', () => {
  const list = inventory();
  list.config.rootDir = '/other/tests/e2e';
  assert.throws(() => createBrowserPlan(list, options), /does not match/);
  list.config.rootDir = '/checkout/tests';
  assert.throws(() => createBrowserPlan(list, options), /does not match/);
  assert.throws(() => createBrowserPlan(inventory(), { root: 'relative' }), /absolute checkout/);
});

test('exact file arguments match Windows/POSIX suffixes without substring, sibling or regex expansion', () => {
  const [pattern] = exactSpecArguments(['tests\\e2e\\nested\\[demo]+(a).spec.ts']);
  const regex = new RegExp(pattern);
  for (const file of [
    '/checkout/tests/e2e/nested/[demo]+(a).spec.ts',
    'C:\\checkout\\tests\\e2e\\nested\\[demo]+(a).spec.ts',
    'tests/e2e/nested/[demo]+(a).spec.ts',
  ])
    assert.equal(regex.test(file), true, file);
  for (const file of [
    '/checkout/tests/e2e/nested/[demo]+(a).spec.ts.bak',
    '/checkout/tests/e2e/nested/[demo]+(a).spec.ts\n',
    '/checkout/tests/e2e/nested/[demo]+(a).spec.ts\r\n',
    '/checkout/tests/e2e/nested/prefix[demo]+(a).spec.ts',
    '/checkout/tests/e2e/nested/demoa.spec.ts',
    '/checkout/tests/e2e/nested/[demo]+(a)XspecXts',
    '/checkout/tests/e2e/nested/subdir/[demo]+(a).spec.ts',
    '/checkout/other-tests/e2e/nested/[demo]+(a).spec.ts',
    '/checkout/tests/e2e-sibling/nested/[demo]+(a).spec.ts',
  ])
    assert.equal(regex.test(file), false, file);
  const [ordinary, backup] = exactSpecArguments(['tests/e2e/a.spec.ts', `tests/e2e/${BACKUP}`]);
  assert.equal(new RegExp(ordinary).test(`/checkout/tests/e2e/${BACKUP}`), false);
  assert.equal(new RegExp(backup).test('/checkout/tests/e2e/a.spec.ts'), false);
  assert.throws(() => exactSpecArguments([]), /whole suite/);
  assert.throws(() => exactSpecArguments(['../a.spec.ts']), /unsupported spec/);
  assert.throws(() => exactSpecArguments(['tests/e2e/../a.spec.ts']), /unsupported spec/);
});

const goodList = () => inventory([spec('one'), spec('two')]);
for (const [label, mutate, message] of [
  ['missing report', () => undefined, /browser report must be an object/],
  [
    'missing case',
    (r) => {
      r.suites[0].specs.pop();
      r.stats.expected--;
    },
    /missing.*two/,
  ],
  [
    'unexpected ID',
    (r) => {
      r.suites[0].specs[0].id = 'unplanned';
    },
    /unexpected.*unplanned/,
  ],
  [
    'duplicate ID',
    (r) => {
      r.suites[0].specs[1].id = 'one';
    },
    /duplicate.*one/,
  ],
  [
    'wrong file with correct ID',
    (r) => {
      r.suites[0].specs[0].file = 'wrong.spec.ts';
    },
    /file mismatch/,
  ],
  [
    'wrong title with correct ID',
    (r) => {
      r.suites[0].specs[0].title = 'another title';
    },
    /title mismatch/,
  ],
  [
    'wrong line',
    (r) => {
      r.suites[0].specs[0].line++;
    },
    /line mismatch/,
  ],
  [
    'wrong column',
    (r) => {
      r.suites[0].specs[0].column++;
    },
    /column mismatch/,
  ],
  [
    'wrong project ID',
    (r) => {
      r.suites[0].specs[0].tests[0].projectId = 'other';
    },
    /projectId mismatch/,
  ],
  [
    'wrong project name',
    (r) => {
      r.suites[0].specs[0].tests[0].projectName = 'other';
    },
    /projectName mismatch/,
  ],
  [
    'missing identity field',
    (r) => {
      delete r.suites[0].specs[0].title;
    },
    /title mismatch/,
  ],
  [
    'changed describe identity',
    (r) => {
      r.suites[0].title = 'wrong describe';
    },
    /suite title/,
  ],
  [
    'missing execution',
    (r) => {
      r.suites[0].specs[0].tests[0].results = [];
    },
    /exactly one passing/,
  ],
  [
    'skip',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].status = 'skipped';
    },
    /must be passed/,
  ],
  [
    'flaky',
    (r) => {
      r.suites[0].specs[0].tests[0].status = 'flaky';
    },
    /without skips\/retries\/flaky/,
  ],
  [
    'unexpected result',
    (r) => {
      r.suites[0].specs[0].tests[0].status = 'unexpected';
    },
    /exactly one passing/,
  ],
  [
    'retried passing result',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].retry = 1;
    },
    /retry=0/,
  ],
  [
    'missing retry index',
    (r) => {
      delete r.suites[0].specs[0].tests[0].results[0].retry;
    },
    /retry=0/,
  ],
  [
    'multiple executions',
    (r) => {
      r.suites[0].specs[0].tests[0].results.push({ status: 'passed', retry: 1 });
    },
    /exactly one passing/,
  ],
  [
    'failed result',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].status = 'failed';
    },
    /must be passed/,
  ],
  [
    'timed out result',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].status = 'timedOut';
    },
    /must be passed/,
  ],
  [
    'setup error',
    (r) => {
      r.errors.push({ message: 'global setup failed' });
    },
    /setup\/teardown.*error/,
  ],
  [
    'result error',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].error = { message: 'hook failed' };
    },
    /contains an error/,
  ],
  [
    'result errors',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].errors.push({ message: 'cleanup failed' });
    },
    /contains 1 error/,
  ],
  [
    'step error',
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].steps = [{ error: { message: 'step failed' } }];
    },
    /step contains an error/,
  ],
  [
    'spec not ok',
    (r) => {
      r.suites[0].specs[0].ok = false;
    },
    /exactly one passing/,
  ],
  [
    'runtime skip annotation',
    (r) => {
      r.suites[0].specs[0].tests[0].annotations.push({ type: 'skip' });
    },
    /planned skip/,
  ],
  ...['expected', 'unexpected', 'skipped', 'flaky'].map((key) => [
    `${key} counter mismatch`,
    (r) => {
      r.stats[key]++;
    },
    new RegExp(`stats.${key}`),
  ]),
]) {
  test(`validation rejects ${label} even with command exit zero`, () => {
    const list = goodList();
    const phase = createBrowserPlan(list, options).phases[0];
    let report = execution(list);
    const replacement = mutate(report);
    if (label === 'missing report') report = replacement;
    const result = validated(report, phase);
    assert.equal(result.ok, false);
    assert.equal(result.complete, false);
    assert.match(result.error, message);
  });
}

test('omitted optional identity metadata is allowed only when consistently absent', () => {
  const list = inventory();
  const entry = list.suites[0].specs[0];
  for (const key of ['title', 'line', 'column']) delete entry[key];
  for (const key of ['projectName', 'projectId']) delete entry.tests[0][key];
  const phase = createBrowserPlan(list, options).phases[0];
  assert.equal(validated(execution(list), phase).ok, true);
  const unexpectedIdentity = execution(list);
  unexpectedIdentity.suites[0].specs[0].tests[0].projectId = 'injected';
  assert.equal(validated(unexpectedIdentity, phase).ok, false);
});

test('invalid reports cannot retain stale passing command counts', () => {
  const phase = createBrowserPlan(inventory(), options).phases[0];
  const result = validated(undefined, phase, {
    ok: true,
    exit: 0,
    counts: { passed: 999 },
    complete: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.complete, false);
  assert.deepEqual(result.counts, { passed: 0 });
});

test('passing reports preserve command failure, logs, exit code and original error', () => {
  const list = inventory();
  const phase = createBrowserPlan(list, options).phases[0];
  const report = execution(list);
  for (const command of [
    { ok: false, exit: 7, error: 'command failed', log: '/logs/parallel.log' },
    { ok: true, exit: 7, log: '/logs/parallel.log' },
    { ok: false, exit: null, error: 'ENOENT', log: '/logs/parallel.log' },
  ]) {
    const result = validated(report, phase, command);
    assert.equal(result.ok, false);
    assert.equal(result.complete, false);
    assert.equal(result.exit, command.exit);
    assert.equal(result.log, command.log);
    if (command.error) assert.ok(result.error.includes(command.error));
  }
  const success = validated(report, phase, {
    ok: true,
    exit: 0,
    log: '/logs/parallel.log',
    seconds: 3,
  });
  assert.equal(success.ok, true, success.error);
  assert.deepEqual(success.counts, { passed: 1 });
  assert.equal(success.complete, true);
  assert.equal(success.log, '/logs/parallel.log');
  assert.equal(success.seconds, 3);
  assert.match(success.summary, /1 passed.*parallel.*exact inventory/);
});

for (const mode of ['success', 'command-failure', 'wrong-report', 'missing-report']) {
  test(`real offline subprocess phases are sequential and fail fast: ${mode}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-browser-phases-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const marker = join(dir, 'sequence');
    const list = inventory([spec('ordinary'), spec('backup', BACKUP)]);
    const plan = createBrowserPlan(list, options);
    let active = 0;
    const results = await executeBrowserPhases(plan, async (phase) => {
      assert.equal(active++, 0, 'phases must not overlap');
      try {
        const report = execution(
          inventory(
            allSpecs(list).filter((entry) => phase.expected.some(({ id }) => id === entry.id)),
          ),
        );
        if (mode === 'wrong-report' && phase.name === 'parallel')
          report.suites[0].specs[0].id = 'unplanned';
        const reportFile = join(dir, `${phase.name}.json`);
        const result = await runCommand({
          name: phase.name,
          command: process.execPath,
          args: [
            '-e',
            `
            const fs = require('node:fs');
            fs.appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${phase.name}:start\n`)});
            setTimeout(() => {
              ${mode === 'missing-report' ? '' : `fs.writeFileSync(${JSON.stringify(reportFile)}, ${JSON.stringify(JSON.stringify(report))});`}
              fs.appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(`${phase.name}:end\n`)});
              process.exit(${mode === 'command-failure' && phase.name === 'parallel' ? 7 : 0});
            }, 20);
          `,
          ],
          cwd: dir,
          env: childEnvironment({}),
          logPath: join(dir, `${phase.name}.log`),
        });
        let parsed;
        try {
          parsed = JSON.parse(readFileSync(reportFile, 'utf8'));
        } catch {
          /* missing reports fail closed */
        }
        return validateBrowserPhase(result, parsed, phase, options);
      } finally {
        active--;
      }
    });
    assert.equal(results.length, plan.phases.length);
    assert.deepEqual(
      results.map(({ name }) => name),
      ['parallel', 'exclusive'],
    );
    const expected = ['parallel:start', 'parallel:end'];
    if (mode === 'success') {
      expected.push('exclusive:start', 'exclusive:end');
      assert.ok(results.every(({ ok, complete }) => ok && complete));
    } else {
      assert.equal(results[0].ok, false);
      assert.equal(results[1].skipped, 'parallel failed');
      if (mode === 'command-failure') assert.equal(results[0].exit, 7);
    }
    assert.deepEqual(readFileSync(marker, 'utf8').trim().split('\n'), expected);
  });
}

test('phase exceptions and incomplete runner results fail without retries and account for skipped phases', async () => {
  const plan = createBrowserPlan(inventory([spec('ordinary'), spec('backup', BACKUP)]), options);
  for (const run of [
    () => {
      throw new Error('cannot read JSON');
    },
    async () => {
      throw new Error('async failure');
    },
    () => ({ ok: true }),
    () => ({}),
    () => undefined,
  ]) {
    let calls = 0;
    const results = await executeBrowserPhases(plan, (phase) => {
      calls++;
      return run(phase);
    });
    assert.equal(calls, 1, 'never retries a failed phase');
    assert.equal(results[0].ok, false);
    assert.match(results[0].error, /cannot read JSON|async failure|incomplete|runner result/);
    assert.equal(results[1].skipped, 'parallel failed');
  }
});

test('exclusive-only execution runs no parallel command', async () => {
  const list = inventory([spec('backup', BACKUP)]);
  const plan = createBrowserPlan(list, options);
  const seen = [];
  const results = await executeBrowserPhases(plan, async (phase) => {
    seen.push(phase.name);
    return validated(execution(list), phase);
  });
  assert.deepEqual(seen, ['exclusive']);
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true);
});
