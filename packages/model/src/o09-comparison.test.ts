import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import matrixJson from '../../../docs/inventory/o09-comparisons.json';
import ledger from '../../../docs/inventory/capabilities.json';
import progress from '../../../docs/milestones/progress.json';
import {
  aggregate,
  cases,
  inspectMatrix,
  json,
  pointer,
  provenanceErrors,
  sha256,
  unitEvidence,
  runComparisons,
  type Matrix,
  type UnitResults,
} from '../../../tools/o09-comparison';

const root = resolve('.');
// JSON inference adds optional undefined keys across heterogeneous records; runtime guards below
// validate the actual catalog instead of treating that inferred union as a dictionary schema.
const matrix = matrixJson as unknown as Matrix;
const m1 = [...new Set(progress.groups.flatMap((group) => group.capabilities))];
const inspect = (value: Matrix) => inspectMatrix(root, value, ledger, m1);

test('O09 denominator, original cases, versions, reader selectors, M1 definitions and gaps remain explicit', () => {
  expect(inspect(matrix)).toEqual([]);
  expect(matrix.rows.map((row) => row.id)).toEqual(ledger.items.map((item) => item.id));
  expect(matrix.captures).toHaveLength(16);
  expect(
    matrix.rows
      .filter((row) => !row.captures.length)
      .every((row) => !row.comparisons.length && !row.outcomes.length),
  ).toBe(true);
  for (const capture of matrix.captures) {
    expect(cases(capture, json(root, capture.file)).length, capture.file).toBeGreaterThan(0);
    expect(capture.versions, capture.file).toEqual(json(root, capture.file).o09Provenance.versions);
  }
  // Owner definition discovery is not acceptance evidence. New dedicated outcomes are explicit.
  expect(m1).toHaveLength(78);
  expect(
    matrix.rows
      .filter((row) => m1.includes(row.id))
      .every((row) => row.dedicatedDefinitions.length),
  ).toBe(true);
  for (const id of ['R12', 'R13', 'S09'])
    expect(matrix.rows.find((row) => row.id === id)?.dedicatedDefinitions[0]?.file).toBe(
      'tests/fixtures/o09-record-outcomes.ts',
    );
  expect(matrix.comparisons.every((comparison) => !comparison.outcomes.includes('conflict'))).toBe(
    true,
  );
});

test.each([
  [
    'removed ledger item',
    (m: Matrix) => {
      m.rows.pop();
    },
    'ledger denominator',
  ],
  [
    'extra ledger item',
    (m: Matrix) => {
      m.rows.push(structuredClone(m.rows[0]!));
    },
    'ledger denominator',
  ],
  [
    'missing capture',
    (m: Matrix) => {
      m.captures.pop();
    },
    'capture denominator',
  ],
  [
    'duplicate comparison',
    (m: Matrix) => {
      m.comparisons.push(structuredClone(m.comparisons[0]!));
    },
    'duplicate',
  ],
  [
    'invented outcome without original',
    (m: Matrix) => {
      m.rows.find((row) => !row.captures.length)!.outcomes.push('conflict');
    },
    'outcomes without comparison',
  ],
  [
    'false feature promotion from an unrelated capture',
    (m: Matrix) => {
      m.comparisons[0]!.features.push('M01');
      m.rows[0]!.comparisons.push(m.comparisons[0]!.id);
    },
    'comparison feature/case mapping differs',
  ],
  [
    'invented comparison without capture',
    (m: Matrix) => {
      m.comparisons[0]!.capture = 'docs/inventory/missing.json';
    },
    'comparison without capture',
  ],
  [
    'missing original case',
    (m: Matrix) => {
      m.comparisons[0]!.pointers = ['/binary/numbering/9999'];
    },
    'missing capture/test/selector',
  ],
  [
    'missing test name',
    (m: Matrix) => {
      m.comparisons[0]!.test.name = 'fabricated selector';
    },
    'missing unit selector',
  ],
  [
    'stale expected-value reader audit',
    (m: Matrix) => {
      m.comparisons[0]!.test.sha256 = '0'.repeat(64);
    },
    'stale reader audit',
  ],
  [
    'stale capture',
    (m: Matrix) => {
      m.captures[0]!.sha256 = '0'.repeat(64);
    },
    'stale capture',
  ],
  [
    'hidden original case ID',
    (m: Matrix) => {
      m.captures[0]!.caseIds.pop();
    },
    'capture case IDs differ',
  ],
  [
    'hidden original case root',
    (m: Matrix) => {
      m.captures[0]!.roots.pop();
    },
    'capture case denominator',
  ],
  [
    'hidden captured original',
    (m: Matrix) => {
      m.nonCaptureDocuments.push({ file: m.captures[0]!.file, reason: 'not a comparison' });
    },
    'invalid non-capture classification',
  ],
  [
    'M1 group removed',
    (m: Matrix) => {
      m.m1.pop();
    },
    'M1 group denominator',
  ],
] as const)('O09 rejects %s', (_, mutate, expected) => {
  const changed = structuredClone(matrix);
  mutate(changed);
  expect(inspect(changed).join('\n')).toContain(expected);
});

test('O09 discovers an orphaned original capture outside the inventory directory', () => {
  const directory = mkdtempSync(join(tmpdir(), 'o09-discovery-fixture-'));
  mkdirSync(join(directory, 'docs/compatibility'), { recursive: true });
  const empty: Matrix = {
    ...matrix,
    captures: [],
    comparisons: [],
    nonComparisons: [],
    nonCaptureDocuments: [],
    rows: ledger.items.map((item) => ({
      id: item.id,
      captures: [],
      comparisons: [],
      outcomes: [],
      gap: 'No original comparison yet.',
      dedicatedDefinitions: [],
    })),
  };
  expect(inspectMatrix(directory, empty, ledger, m1)).toEqual([]);
  writeFileSync(
    join(directory, 'docs/compatibility/new-original.json'),
    JSON.stringify({ probeSha256: 'a'.repeat(64) }),
  );
  expect(inspectMatrix(directory, empty, ledger, m1)).toContain('capture denominator differs');
});

test('O09 original result payloads retain the baseline fingerprints after additive provenance', () => {
  for (const capture of matrix.captures) {
    const { o09Provenance: _added, ...result } = json(root, capture.file);
    expect(sha256(JSON.stringify(result)), capture.file).toBe(capture.payloadSha256);
  }
});

function completeProvenance() {
  const bytes = Buffer.from('historical probe bytes');
  return {
    probeSha256: sha256(bytes),
    jarHashes: { 'original.jar': 'a'.repeat(64) },
    sourceHashes: { 'Original.java': 'b'.repeat(64) },
    binary: { version: '1.3.36' },
    pinned: { version: '1.3.34' },
    o09Provenance: {
      versions: { binary: '1.3.36', pinned: '1.3.34' },
      probe: {
        path: 'tools/reference-probe/DriverProbe.java',
        revision: 'a'.repeat(40),
        sha256: sha256(bytes),
      },
      injected: {
        children: 'Fixed child reply maps',
        database: 'Fresh temporary DB',
        display: 'No native window; injected components',
      },
      exactCommand: 'node --import tsx tools/verify-driver-reference.ts lab source output',
      evidence: ['tools/verify-driver-reference.ts:9'],
    },
  };
}
const historicalBytes = () => Buffer.from('historical probe bytes');
test('O09 provenance validates historical bytes, not a hash of the current extended probe', () => {
  expect(provenanceErrors(root, completeProvenance(), historicalBytes)).toEqual([]);
  expect(provenanceErrors(root, {}, historicalBytes)).toEqual(['missing provenance']);
});
test.each([
  [
    'unknown invocation',
    (v: ReturnType<typeof completeProvenance>) => {
      v.o09Provenance.exactCommand = '';
    },
    'unknown exact capture command',
  ],
  [
    'unknown injection',
    (v: ReturnType<typeof completeProvenance>) => {
      v.o09Provenance.injected.children = 'unknown';
    },
    'unknown injected children',
  ],
  [
    'wrong original version',
    (v: ReturnType<typeof completeProvenance>) => {
      v.o09Provenance.versions.binary = '1.3.34';
    },
    'original version differs',
  ],
  [
    'stale probe',
    (v: ReturnType<typeof completeProvenance>) => {
      v.o09Provenance.probe.sha256 = 'f'.repeat(64);
    },
    'stale probe hash',
  ],
  [
    'missing citation',
    (v: ReturnType<typeof completeProvenance>) => {
      v.o09Provenance.evidence = ['docs/inventory/missing.json:1'];
    },
    'missing provenance citation',
  ],
] as const)('O09 provenance fails closed on %s', (_, mutate, error) => {
  const value = completeProvenance();
  mutate(value);
  expect(provenanceErrors(root, value, historicalBytes).join('\n')).toContain(error);
});
test('O09 unavailable historical objects and legacy unknown commands remain explicit failures', () => {
  expect(
    provenanceErrors(root, completeProvenance(), () => {
      throw new Error('absent');
    }),
  ).toContain('missing historical probe bytes');
  for (const capture of matrix.captures) {
    const value = json(root, capture.file),
      provenance = value.o09Provenance;
    const expected = [];
    if (!provenance.probe.revision) expected.push('unknown probe source/hash/revision');
    for (const name of ['children', 'database', 'display'])
      if (provenance.injected[name] === 'unknown') expected.push('unknown injected ' + name);
    expected.push('unknown exact capture command');
    expect(provenanceErrors(root, value), capture.file).toEqual(expected);
  }
});

// Synthetic passing results exercise the aggregation contract, not product compatibility.
function results(): UnitResults {
  return [
    {
      file: resolve('packages/storage/src/application-numbering.test.ts'),
      assertions: [
        {
          fullName:
            'numbering matches original wrap, check characters, rollback and setNextNumber in renamed control tables',
          status: 'passed',
        },
      ],
    },
  ];
}
function oneReader() {
  const value = structuredClone(matrix);
  value.comparisons = value.comparisons.filter((comparison) => comparison.id === 'numbering');
  value.rows = value.rows.map((row) => ({
    ...row,
    comparisons: row.id === 'S16' ? ['numbering'] : [],
    outcomes: row.id === 'S16' ? ['normal', 'cancel'] : [],
  }));
  return value;
}

test('O09 aggregates existing assertion verdicts and exposes unread/provenance errors instead of promoting them', () => {
  const report = aggregate(root, oneReader(), results());
  expect(report.checks.numbering?.verdict).toBe('match');
  expect(report.passed).toBe(false);
  const db = report.captures.find((capture) => capture.file.endsWith('driver-db-reference.json'))!;
  const first = db.cases.find((item) => item.id === '/binary/numbering/0')!;
  expect(first.assertionVerdict).toBe('match');
  expect(first.verdict).toBe('provenance-error');
  expect(db.cases.find((item) => item.id.startsWith('/binary/evaluator/'))?.verdict).toBe('unread');
  expect(report.features.find((feature) => feature.id === 'M01')?.verdict).toBe('uncompared');
});
test.each(['failed', 'pending', 'skipped', 'todo'])(
  'O09 never turns a %s reader into a comparison pass',
  (status) => {
    const input = results();
    input[0]!.assertions[0]!.status = status;
    expect(aggregate(root, oneReader(), input).checks.numbering?.verdict).toBe(
      status === 'failed' ? 'diff' : 'unread',
    );
  },
);
test('O09 missing/duplicate verdicts, reader errors and deliberate product differences fail closed', () => {
  const m = oneReader();
  expect(aggregate(root, m, []).checks.numbering?.verdict).toBe('unread');
  const duplicateSuites = results();
  duplicateSuites.push(structuredClone(duplicateSuites[0]!));
  expect(aggregate(root, m, duplicateSuites).checks.numbering?.verdict).toBe('unread');
  const doubled = results();
  doubled[0]!.assertions.push(doubled[0]!.assertions[0]!);
  expect(aggregate(root, m, doubled).checks.numbering?.verdict).toBe('unread');
  const errored = results();
  errored[0]!.error = 'fixture setup failed';
  expect(aggregate(root, m, errored).checks.numbering?.verdict).toBe('unread');
  m.comparisons[0]!.difference = 'intentional specification difference';
  expect(aggregate(root, m, results()).checks.numbering?.verdict).toBe('diff');
});
test('O09 synthetic complete provenance can pass only when every original case has a passing reader', () => {
  const directory = mkdtempSync(join(tmpdir(), 'o09-aggregate-fixture-'));
  mkdirSync(join(directory, 'docs/inventory'), { recursive: true });
  writeFileSync(join(directory, 'docs/inventory/probe.txt'), 'historical probe bytes');
  const value = {
    ...completeProvenance(),
    binary: { version: '1.3.36', numbering: [{ case: 'normal', value: 'captured' }] },
  };
  value.o09Provenance.evidence = ['docs/inventory/probe.txt:1'];
  const m = oneReader();
  const file = 'capture.json';
  const writeCapture = () => {
    writeFileSync(join(directory, file), JSON.stringify(value));
    const { o09Provenance: _provenance, ...payload } = value;
    m.captures = [
      {
        file,
        sha256: sha256(readFileSync(join(directory, file))),
        payloadSha256: sha256(JSON.stringify(payload)),
        roots: ['/binary/numbering'],
        caseIds: value.binary.numbering.map((_, index) => '/binary/numbering/' + index),
        features: ['S16'],
        featuresByRoot: { '/binary/numbering': ['S16'] },
        versions: value.o09Provenance.versions,
      },
    ];
  };
  writeCapture();
  m.comparisons[0]!.capture = file;
  m.comparisons[0]!.pointers = ['/binary/numbering/0'];
  expect(aggregate(directory, m, results(), historicalBytes).passed).toBe(true);
  value.binary.numbering.push({ case: 'unread', value: 'not inferred from Web' });
  writeCapture();
  expect(aggregate(directory, m, results(), historicalBytes).passed).toBe(false);
  expect(aggregate(directory, m, results(), historicalBytes).captures[0]?.cases[1]?.verdict).toBe(
    'unread',
  );
  m.captures[0]!.file = 'missing.json';
  expect(aggregate(directory, m, results(), historicalBytes).captures[0]?.error).toContain(
    'ENOENT',
  );
});

test('O09 artifact hashes and quoted parameterized names are checked rather than guessed', () => {
  const value = completeProvenance();
  value.sourceHashes['Original.java'] = 'not-a-sha256';
  expect(provenanceErrors(root, value, historicalBytes)).toContain(
    'missing or malformed original artifact/source hashes',
  );
  const routes = matrix.comparisons.find((comparison) => comparison.id === 'routes')!;
  expect(
    new RegExp(routes.test.pattern).test(
      "original 'XF000' callFunction target '' preserves continuation and typed return maps",
    ),
  ).toBe(true);
});

test('O09 auxiliary oracle inputs retain recorded hashes, with snapshots for historical evidence', () => {
  const value = {
    ...completeProvenance(),
    inputSha256: { 'tools/reference-probe/missing.es5': 'a'.repeat(64) },
  };
  expect(provenanceErrors(root, value, historicalBytes)).toContain(
    'missing captured input: tools/reference-probe/missing.es5',
  );
});

test('O09 JSON pointers fail for missing cases, including falsy values and escaped keys', () => {
  expect(pointer({ x: { 'a/b': 0, '~': false, n: null } }, '/x/a~1b')).toBe(0);
  expect(pointer({ x: { '~': false } }, '/x/~0')).toBe(false);
  expect(pointer({ x: null }, '/x')).toBeNull();
  expect(() => pointer({}, '/missing')).toThrow('Missing capture case');
  expect(() => pointer({}, 'relative')).toThrow('absolute JSON pointer');
  const empty = { ...matrix.captures[0]!, roots: ['/binary/empty', '/binary/emptyObject'] };
  expect(cases(empty, { binary: { empty: [], emptyObject: {} } })).toEqual([
    '/binary/empty',
    '/binary/emptyObject',
  ]);
});
test('O09 runner rejects stale/incomplete/skipped/duplicate unit evidence and protects capture paths', () => {
  const file = 'packages/model/src/example.test.ts';
  const source = {
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    numFailedTests: 0,
    numPendingTests: 0,
    testResults: [
      { name: resolve(file), assertionResults: [{ fullName: 'case', status: 'passed' }] },
    ],
  };
  expect(unitEvidence(source, [file]).valid).toBe(true);
  for (const invalid of [
    null,
    {},
    { ...source, success: false },
    { ...source, numPassedTests: 0 },
    { ...source, numPendingTests: 1 },
    { ...source, testResults: [] },
    { ...source, testResults: [source.testResults[0], source.testResults[0]] },
    {
      ...source,
      testResults: [
        { name: resolve(file), assertionResults: [{ fullName: 'case', status: 'skipped' }] },
      ],
    },
    { ...source, testResults: [null] },
  ])
    expect(unitEvidence(invalid, [file]).valid).toBe(false);
  expect(() => runComparisons(root, matrix, resolve(root, matrix.captures[0]!.file))).toThrow(
    'below .scratch',
  );
});

test('O09 new capture producer records actual argv and refuses to attribute uncommitted probe bytes to HEAD', () => {
  const source = readFileSync('tools/verify-driver-reference.ts', 'utf8');
  expect(source.replace(/\s/g, '')).toContain(
    'exactCommand:JSON.stringify([process.execPath,...process.execArgv,...process.argv.slice(1),])',
  );
  expect(source).toContain("update(historicalProbe.stdout).digest('hex') === probeHash");
  expect(source).toContain(
    "if (hash(harness) !== probeHash) throw new Error('Probe source changed during capture.');",
  );
  expect(source).toContain('revision: probeRevision');
  expect(source).toContain("...(outcomeProfile ? ['--outcomes'] : [])");
  expect(source).toContain("option !== '--outcomes'");
  const probe = readFileSync('tools/reference-probe/DriverProbe.java', 'utf8');
  expect(probe).toContain('if (args.length > 1 && args[1].equals("--outcomes"))');
  expect(probe).toContain('Arrays.asList("normal", "failure", "cancel", "conflict")');
  expect(probe).toContain('int count = evaluator.update(false);');
  expect(probe).toContain('cancel is explicit transaction rollback, not GUI cancellation');
});
