import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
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
  readerDeclarationMode,
  type Matrix,
  type UnitResults,
} from '../../../tools/o09-comparison';

import {
  auditIds,
  definitionSelectorErrors,
  inspectDefinitionAudits,
  definitionAuditSummary,
  definitionAuditEvidence,
} from '../../../tools/o09-definition-audit';

const root = resolve('.');
// JSON inference adds optional undefined keys across heterogeneous records; runtime guards below
// validate the actual catalog instead of treating that inferred union as a dictionary schema.
const matrix = matrixJson as unknown as Matrix;
const m1 = [...new Set(progress.groups.flatMap((group) => group.capabilities))];
const inspect = (value: Matrix) => inspectMatrix(root, value, ledger, m1);

test.each(['normal', 'failure', 'cancel', 'conflict'] as const)(
  'S30 merge preserves both E18 %s audits without changing native captures',
  (outcome) => {
    const audit = matrix.definitionAudits.find((entry) => entry.id === 'E18')!;
    expect(audit.outcomes[outcome]).toMatchObject({ state: 'exercised', side: 'web-only' });
    const entry = audit.outcomes[outcome];
    if (typeof entry === 'string' || entry.state !== 'exercised')
      throw new Error('Missing E18 audit');
    expect(entry.selectors).toEqual(
      expect.arrayContaining(['publication-e18-' + outcome, 's30-e18-' + outcome]),
    );
    const selector = matrix.definitionSelectors['s30-e18-' + outcome]!;
    expect(selector).toMatchObject({
      file: 'packages/storage/src/application-s30-predicate-outcomes.test.ts',
      definition: 'tests/fixtures/s30-predicate-audit.ts',
      count: 2,
    });
    expect(definitionSelectorErrors(root, selector)).toEqual([]);
  },
);

test('O09 denominator, original cases, versions, reader selectors, M1 definitions and gaps remain explicit', () => {
  expect(inspect(matrix)).toEqual([]);
  expect(matrix.rows.map((row) => row.id)).toEqual(ledger.items.map((item) => item.id));
  expect(matrix.captures).toHaveLength(64);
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
  expect(
    matrix.comparisons
      .filter((comparison) => comparison.outcomes.includes('conflict'))
      .map((comparison) => comparison.id),
  ).toEqual([
    '1111a2-number-overlap-diff',
    '1111a-evaluator-conflict-diff',
    '1113a-system-conflict',
    '1113a-w13-publication-winner',
    '1113a-w13-writer-conflict',
    '1113b-w03-record-data-write-conflict-pending',
    '1113b-w03-record-result-write-conflict-pending',
    '1113b-w03-record-data-write-conflict-prefix',
    '1113b-w03-record-result-write-conflict-prefix',
  ]);
});

test('FIX-1113b keeps repaired IDs ordinary and D16/ADR0009 deliberate differences explicit', () => {
  for (const id of [
    '1113a-system-short-diff',
    '1113a-system-missing-physical-string-diff',
    '1113a-api-warning-clear',
    '1113a-api-session-attributes-failure',
    '1113a-api-fields-installed-oldValue',
    '1113a-api-dynamic-cancel-XF100-markers',
    '1113a-scalar-monthly-malformed',
    '1113a-scalar-annual-malformed-fallback',
    '1113a-scalar-calendar-missing-offset',
    '1113a-scalar-format-pre-era',
    '1113a-scalar-format-date-input-58',
    '1113a-scalar-format-code-input-63',
    '1113a-w14-option-index-3',
    '1113a-w14-option-index-4',
    '1113a-w14-input-emptyList-initial',
    '1113a-w14-input-emptyList-afterAccept',
    '1113a-w14-input-emptyList-afterCancel',
  ]) {
    const comparison = matrix.comparisons.find((c) => c.id === id)!;
    expect(comparison.difference, id).toBeNull();
    expect(comparison.expectedFailure, id).not.toBe(true);
  }
  for (const suffix of [
    'annual-duplicate',
    'monthly-duplicate',
    'tax-duplicate',
    'code-duplicate',
    'tax-int-overflow',
    'tax-ambiguous',
  ]) {
    const comparison = matrix.comparisons.find((c) => c.id === '1113a-scalar-' + suffix)!;
    expect(comparison.difference).toContain('D16(a) category 1');
    expect(comparison.expectedFailure).toBe(false);
  }
  for (const id of [
    '1113a-api-dynamic-recursion-cache',
    '1113a-api-dynamic-recursion-first-failure',
    '1113a-scalar-format-date-input-57',
    '1113a-scalar-format-date-input-61',
    '1113a-w14-input-padded-initial',
    '1113a-w14-input-padded-afterAccept',
    '1113a-w14-input-padded-afterCancel',
  ]) {
    const comparison = matrix.comparisons.find((c) => c.id === id)!;
    expect(comparison.expectedFailure, id).toBe(false);
    expect(comparison.difference, id).toContain('ADR 0009');
    expect(comparison.difference, id).toContain(
      'docs/adr/0009-original-defects-and-resource-limits.md',
    );
  }
  expect(matrix.comparisons.find((c) => c.id === 'field-source')?.pointers).toEqual([
    '/binary/fieldControls/field',
    '/binary/fieldControls/cleared',
  ]);
  expect(matrix.comparisons.find((c) => c.id === 'evaluator-field')?.pointers).toEqual([
    '/binary/evaluatorFieldControls/field',
  ]);
  expect(
    matrix.nonComparisons.some((c) =>
      c.reason.startsWith('FIX-1113b legacy binding/version context:'),
    ),
  ).toBe(true);
});

test('OUT captures retain original payload fingerprints, measured provenance and narrow live reader scopes', () => {
  const expected = [
    [
      'docs/inventory/driver-outputs-1111a-reference.json',
      'c722c54db046f079e32044342094aa24b01a847ab8f3181e17ce99abb5e55726',
    ],
    [
      'docs/inventory/report-boundary-1111a-reference.json',
      '16a2590cf9323c3d0ae2097e244a5d7b6c1e1a097ba724320b21e10e609ffb59',
    ],
  ];
  for (const [file, fingerprint] of expected) {
    const capture = matrix.captures.find((entry) => entry.file === file)!;
    expect(capture?.payloadSha256, file).toBe(fingerprint);
    expect(provenanceErrors(root, json(root, file!)), file).toEqual([]);
  }
  const linked = matrix.comparisons.filter((comparison) => comparison.id.startsWith('out-1111a-'));
  expect(linked.map((comparison) => [comparison.id, comparison.test.count])).toEqual([
    ['out-1111a-pdf-text-and-pages', 4],
    ['out-1111a-excel-numeric', 2],
    ['out-1111a-image-boundary', 8],
  ]);
  expect(
    linked.every(
      (comparison) =>
        comparison.test.file === 'packages/storage/src/application-output-1111a.test.ts',
    ),
  ).toBe(true);
  expect(linked.every((comparison) => comparison.difference === null)).toBe(true);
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
    definitionAudits: matrix.definitionAudits.map((audit) => ({
      ...audit,
      pendingReason: 'Synthetic discovery fixture does not exercise definitions.',
      outcomes: { normal: 'pending', failure: 'pending', cancel: 'pending', conflict: 'pending' },
    })),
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
  const captured = json(root, 'docs/inventory/driver-core-1111a-reference.json');
  return {
    format: captured.format as string,
    environment: captured.environment,
    probeSha256: sha256(bytes),
    jarHashes: { 'original.jar': 'a'.repeat(64) },
    sourceHashes: captured.sourceHashes,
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
      commandFormat: 'argv-json',
      exactCommand: captured.o09Provenance.exactCommand as string,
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
    'invalid argv-json capture command',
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
test.each([
  [
    'empty argv',
    (value: ReturnType<typeof json>) => {
      value.o09Provenance.exactCommand = '[]';
    },
    'invalid argv-json',
  ],
  [
    'wrong argv types',
    (value: ReturnType<typeof json>) => {
      value.o09Provenance.exactCommand = '[null, 5]';
    },
    'invalid argv-json',
  ],
  [
    'outer profile differs',
    (value: ReturnType<typeof json>) => {
      value.o09Provenance.exactCommand = value.o09Provenance.exactCommand.replace(
        '--batch-update-endings',
        '--batch',
      );
    },
    'profile/JDK differs',
  ],
  [
    'pinned JVM profile differs',
    (value: ReturnType<typeof json>) => {
      value.environment.subprocesses.at(-1).args.splice(-1, 1, '--batch');
    },
    'profile/classpath differs',
  ],
  [
    'pinned compile input omitted',
    (value: ReturnType<typeof json>) => {
      value.environment.subprocesses.at(-2).args.pop();
    },
    'compile inputs differ from original source hashes',
  ],
  [
    'compile companion erased from both declarations',
    (value: ReturnType<typeof json>) => {
      const p = value.o09Provenance;
      const path = 'tools/reference-probe/BatchUpdateEndingsProbe.java';
      delete p.inputAssetHashes[path];
      p.inputSnapshots = p.inputSnapshots.filter((input: { path: string }) => input.path !== path);
    },
    'missing hashed compile input and snapshot: tools/reference-probe/BatchUpdateEndingsProbe.java',
  ],
  [
    'legacy free text is not a known command',
    (value: ReturnType<typeof json>) => {
      delete value.o09Provenance.commandFormat;
    },
    'unknown exact capture command',
  ],
] as const)('O09 recorded capture command rejects %s', (_, mutate, error) => {
  const value = json(root, 'docs/inventory/driver-batch-update-endings-1118-reference.json');
  mutate(value);
  expect(provenanceErrors(root, value)).toEqual([expect.stringContaining(error)]);
});
test.each([
  ['distribution choices-only', 'removal-endings', 0, '=choices-only', 'binary'],
  ['pinned choices-only', 'removal-endings', 1, '=choices-only', 'source'],
  ['missing mode', 'removal-endings', 0, '', 'binary'],
  ['extra mode text', 'removal-endings', 1, '=choices=extra', 'source'],
  ['explicit empty mode', 'batch-update-endings', 0, '=', 'binary'],
  ['choices in choice-only profile', 'editor-outcomes', 1, '=choices', 'source'],
] as const)('O09 rejects javaagent mutation: %s', (_, slug, side, suffix, name) => {
  const file =
    slug === 'editor-outcomes'
      ? 'docs/inventory/editor-outcomes-1113b-reference.json'
      : `docs/inventory/driver-${slug}-1118-reference.json`;
  const value = json(root, file);
  const runs = (value.environment.subprocesses as { tool: string; args: string[] }[]).filter(
    (entry) => entry.tool === 'java',
  );
  const args = runs[side]!.args;
  const original = args[0]!;
  expect(original).toMatch(/^-javaagent:/);
  args[0] = original.split('=')[0]! + suffix;
  expect(args[0]).not.toBe(original);
  expect(provenanceErrors(root, value)).toEqual([
    `recorded javaagent path or mode differs from profile: ${name}`,
  ]);
});
test('O09 rejects a second JVM option overriding the recorded headless property', () => {
  const value = json(root, 'docs/inventory/driver-removal-endings-1118-reference.json');
  const args = (value.environment.subprocesses as { tool: string; args: string[] }[]).find(
    (entry) => entry.tool === 'java',
  )!.args;
  args.splice(args.indexOf('-cp'), 0, '-Djava.awt.headless=false');
  expect(provenanceErrors(root, value)).toEqual([
    'recorded JVM options differ from profile: binary',
  ]);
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
    // Only these explicitly measured captures have known commands in this
    // checkout. All sixteen historical unknown commands remain failures.
    if (
      ![
        'docs/inventory/driver-core-1111a-reference.json',
        'docs/inventory/driver-owners-1111a-reference.json',
        'docs/inventory/driver-outputs-1111a-reference.json',
        'docs/inventory/driver-groups-1111a-reference.json',
        'docs/inventory/driver-fonts-1111a-reference.json',
        'docs/inventory/driver-batch-1111a-reference.json',
        'docs/inventory/driver-record-1111a-reference.json',
        'docs/inventory/driver-output-fields-1113a-reference.json',
        'docs/inventory/driver-workbook-owners-1113a-reference.json',
        'docs/inventory/driver-read-events-1113a-reference.json',
        'docs/inventory/driver-system-variants-1113a-reference.json',
        'docs/inventory/driver-record-call-1113a-reference.json',
        'docs/inventory/driver-api-core-1113a-reference.json',
        'docs/inventory/driver-session-scalars-1113a-reference.json',
        'docs/inventory/driver-sql-connections-1113a-reference.json',
        'docs/inventory/driver-interactive-1113a-reference.json',
        'docs/inventory/driver-prompt-call-1113a-reference.json',
        'docs/inventory/driver-owner-outcomes-1113b-reference.json',
        'docs/inventory/driver-batch-dispatch-1113b-reference.json',
        'docs/inventory/driver-record-delete-1113b-reference.json',
        'docs/inventory/editor-outcomes-1113b-reference.json',
        'docs/inventory/driver-external-outcomes-1113b-reference.json',
        'docs/inventory/driver-timer-outcomes-1113b-reference.json',
        'docs/inventory/driver-operational-outcomes-1113b-reference.json',
        'docs/inventory/driver-batch-date-export-1118-reference.json',
        'docs/inventory/driver-header-owner-events-1118-reference.json',
        'docs/inventory/driver-physical-columns-1118-reference.json',
        'docs/inventory/driver-selection-null-1118-reference.json',
        'docs/inventory/driver-numeric-contracts-1118-reference.json',
        'docs/inventory/driver-numeric-programs-1118-reference.json',
        'docs/inventory/driver-header-key-endings-1118-reference.json',
        'docs/inventory/driver-automatic-owner-endings-1118-reference.json',
        'docs/inventory/driver-multi-selection-1118-reference.json',
        'docs/inventory/driver-mixed-write-endings-1118-reference.json',
        'docs/inventory/driver-record-insert-lifecycle-1118-reference.json',
        'docs/inventory/driver-later-owner-endings-1118-reference.json',
        'docs/inventory/driver-reference-phase-endings-1118-reference.json',
        'docs/inventory/driver-selection-null-menu-1118-reference.json',
        'docs/inventory/driver-jdbc-read-endings-1118-reference.json',
        'docs/inventory/driver-single-selection-actions-1118-reference.json',
        'docs/inventory/driver-write-summary-endings-1118-reference.json',
        'docs/inventory/driver-detail-reference-endings-1118-reference.json',
        'docs/inventory/driver-twenty-tab-rows-1118-reference.json',
        'docs/inventory/driver-jdbc-write-endings-1118-reference.json',
        'docs/inventory/driver-check-summary-endings-1118-reference.json',
        'docs/inventory/driver-removal-endings-1118-reference.json',
        'docs/inventory/driver-batch-update-endings-1118-reference.json',
        'docs/inventory/report-boundary-1111a-reference.json',
      ].includes(capture.file)
    )
      expected.push('unknown exact capture command');
    expect(provenanceErrors(root, value), capture.file).toEqual(expected);
  }
});

test('O09 rejects a same-count exchange of failure59 and normal60 raw case pointers', () => {
  const m = structuredClone(matrix);
  const failure = m.comparisons.find((c) => c.id === '1118c-batch-update-59')!;
  const normal = m.comparisons.find((c) => c.id === '1118c-batch-update-60')!;
  for (const side of ['binary', 'pinned']) {
    const a = `/${side}/batchUpdateEndings/2`,
      b = `/${side}/batchUpdateEndings/0`;
    expect(failure.pointers).toContain(a);
    expect(normal.pointers).toContain(b);
    failure.pointers = failure.pointers.map((p) => (p === a ? b : p));
    normal.pointers = normal.pointers.map((p) => (p === b ? a : p));
  }
  expect(inspect(m)).toEqual([
    expect.stringMatching(/case pointer does not match .*1118c-batch-update-59/),
    expect.stringMatching(/case pointer does not match .*1118c-batch-update-60/),
  ]);
});
test('O09 rejects unmeasured twenty-tab outcomes even with consistent feature totals', () => {
  const m = structuredClone(matrix);
  const comparison = m.comparisons.find((c) => c.id === '1118d-twenty-rows')!;
  expect(comparison.outcomes).toEqual(['normal']);
  comparison.outcomes.push('failure', 'cancel');
  for (const row of m.rows) {
    const linked = m.comparisons.filter((c) => c.features.includes(row.id));
    row.outcomes = [...new Set(linked.flatMap((c) => c.outcomes))].sort();
  }
  expect(inspect(m)).toEqual([
    'unmeasured or missing outcome: 1118d-twenty-rows (measured: normal)',
  ]);
});
test('O09 named scopes require mirrored pointers and both authored and imported selectors', () => {
  const m = structuredClone(matrix);
  const normal = m.comparisons.find((c) => c.id === '1118c-batch-update-60')!;
  normal.test.pattern = normal.test.pattern.replace('(false|true)', 'false');
  const twenty = m.comparisons.find((c) => c.id === '1118d-twenty-rows')!;
  twenty.pointers[3] = twenty.pointers[2]!;
  expect(inspect(m)).toEqual([
    'comparison must bind each named case once in both versions: 1118d-twenty-rows',
    expect.stringMatching(/case pointer does not match imported selector.*1118c-batch-update-60/),
  ]);
});
test('O09 aggregation cannot credit an extra selected title in place of the exact imported case', () => {
  const comparison = structuredClone(matrix.comparisons.find((c) => c.id === '1118d-twenty-rows')!);
  comparison.test.pattern = comparison.test.pattern.replace(
    'forward|reverse-revisit',
    'forward|reverse-revisit|unrelated',
  );
  const m = {
    ...matrix,
    comparisons: [comparison],
    captures: matrix.captures.filter((c) => c.file === comparison.capture),
    definitionAudits: [],
  };
  const titles = ['forward', 'reverse-revisit'].flatMap((name) =>
    [false, true].map(
      (imported) =>
        `W14 actual twenty-tab returned rows and retained checks ${name} imported=${imported}`,
    ),
  );
  const run = [
    {
      file: comparison.test.file,
      assertions: titles.map((fullName) => ({ fullName, status: 'passed' })),
    },
  ];
  const verdict = () => aggregate(root, m, run);
  expect(verdict().checks[comparison.id]?.verdict).toBe('match');
  run[0]!.assertions[1]!.fullName = titles[1]!.replace('forward', 'unrelated');
  const report = verdict();
  expect(report.checks[comparison.id]?.verdict).toBe('unread');
  expect(report.features.find((f) => f.id === 'R30')?.outcomes).toEqual([]);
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
  value.definitionAudits = [];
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
test('O09 identifies explicit expected-failure declarations rather than comments or neighboring tests', () => {
  const source =
    "// test.fails('normal',()=>{})\n test('normal',()=>{});test.fails.each([false,true])('native %s',()=>{}); it.fails('alias',async()=>{});";
  expect(readerDeclarationMode(source, 'normal')).toBe('normal');
  expect(readerDeclarationMode(source, 'native %s')).toBe('fails');
  expect(readerDeclarationMode(source, 'alias')).toBe('fails');
});
test('O09 expected-native alarms require explicit catalog classification and cannot become match evidence', () => {
  const resolved = matrix.comparisons.find((c) => c.id === '1111a2-owner-XF100-cancel')!;
  expect(resolved.expectedFailure).toBe(false);
  expect(resolved.difference).toBeNull();
  // The former native alarm is now fixed. Exercise the alarm guard with an
  // explicit test-only inverted reader instead of depending on a product bug.
  mkdirSync(join(root, '.scratch'), { recursive: true });
  const file = join(mkdtempSync(join(root, '.scratch/o09-alarm-')), 'alarm.test.ts');
  writeFileSync(file, `test.fails(${JSON.stringify(resolved.test.name)},()=>{});`);
  const comparison = {
    ...resolved,
    expectedFailure: true,
    difference: 'Synthetic expected-native guard alarm; never compatibility evidence.',
    test: {
      ...resolved.test,
      file: relative(root, file).replaceAll('\\', '/'),
      sha256: sha256(readFileSync(file)),
    },
  };
  const fixture = structuredClone(matrix);
  fixture.comparisons[fixture.comparisons.findIndex((c) => c.id === comparison.id)] = comparison;
  const bad = structuredClone(fixture);
  delete bad.comparisons.find((c) => c.id === comparison.id)!.expectedFailure;
  expect(inspect(bad)).toContain(
    'inverted test.fails cannot be an ordinary comparison reader: ' + comparison.id,
  );
  const wrong = structuredClone(fixture);
  wrong.comparisons.find((c) => c.id === comparison.id)!.difference = null;
  expect(inspect(wrong)).toContain(
    'expected-failure reader must be an explicit recorded test.fails: ' + comparison.id,
  );
  const m = structuredClone(fixture);
  m.definitionAudits = [];
  m.comparisons = [comparison];
  const input = [
    {
      file: comparison.test.file,
      assertions: ['Web', 'imported'].map((route) => ({
        fullName: `O09-1111A-05 ${route} XF100/cancel returns captured native rows and code`,
        status: 'passed',
      })),
    },
  ];
  expect(aggregate(root, m, input).checks[comparison.id]?.verdict).toBe('diff');
  expect(aggregate(root, m, input).checks[comparison.id]?.reason).toContain('inverted test.fails');
  m.comparisons = [{ ...comparison, expectedFailure: false, difference: null }];
  expect(aggregate(root, m, input).checks[comparison.id]?.verdict).toBe('unread');
});

test('D18 original-defect output differences keep ordinary Web readers and remain differences, not matches', () => {
  for (const id of ['1113a-field-large', '1113a-workbook-null-date-clock']) {
    const comparison = matrix.comparisons.find((c) => c.id === id)!;
    expect(comparison.expectedFailure).toBe(false);
    expect(comparison.difference).toContain('ADR 0009 / D18(a)');
    expect(
      readerDeclarationMode(readFileSync(comparison.test.file, 'utf8'), comparison.test.name),
    ).toBe('normal');
    const fixture = { ...matrix, definitionAudits: [], comparisons: [comparison] };
    const names = ['false', 'true'].map((route) => ({
      fullName: comparison.test.name.replace('%s', route),
      status: 'passed',
    }));
    const report = aggregate(root, fixture, [
      { file: resolve(comparison.test.file), assertions: names },
    ]);
    expect(report.checks[id]?.verdict).toBe('diff');
    expect(report.checks[id]?.reason).toContain('ADR 0009');
  }
  const batch = matrix.nonComparisons.find((c) =>
    c.name.includes('BatchFields retain blank under ADR 0009'),
  )!;
  expect(batch.reason).toContain('driver-batch-date-export-1118-reference.json');
  expect(batch.reason).toContain('different retained-workbook inputs');
  expect(batch.reason).toContain('ADR 0009 / D18(a)');
});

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

test.each([
  ['docs/inventory/driver-core-1111a-reference.json', '--core'],
  ['docs/inventory/driver-owners-1111a-reference.json', '--owners'],
  ['docs/inventory/driver-outputs-1111a-reference.json', '--outputs'],
  ['docs/inventory/driver-groups-1111a-reference.json', '--groups'],
  ['docs/inventory/driver-fonts-1111a-reference.json', '--fonts'],
  ['docs/inventory/driver-batch-1111a-reference.json', '--batch'],
  ['docs/inventory/driver-record-1111a-reference.json', '--record'],
])(
  'O09 fresh Temurin capture %s has complete provenance without rewriting old unknown invocations',
  (file, profile) => {
    const value = json(root, file);
    expect(provenanceErrors(root, value)).toEqual([]);
    expect(value.environment.runtime).toBe('Temurin 8u512-b09');
    expect(value.environment.java).toContain('FULL_VERSION="1.8.0_512-b09"');
    expect(value.o09Provenance.probe.snapshot).toBe(
      'tests/fixtures/reference-probe/' + value.probeSha256 + '.java',
    );
    expect(JSON.parse(value.o09Provenance.exactCommand)).toContain(profile);
    if (profile === '--fonts') {
      expect(value.comparedBehaviorEqual).toBe(false);
      expect(value.differences).toEqual(['pdfOutputs']);
      const projection = (side: Record<string, unknown>) => {
        const copy = structuredClone(side);
        copy.version = null;
        for (const entry of copy.pdfOutputs as Record<string, unknown>[]) delete entry.artifact;
        return copy;
      };
      expect(projection(value.binary)).toEqual(projection(value.pinned));
      for (const [file, hash] of Object.entries(value.o09Provenance.inputAssetHashes))
        expect(sha256(readFileSync(file))).toBe(hash);
    } else if (profile !== '--outputs') {
      expect({ ...value.binary, version: null }).toEqual({ ...value.pinned, version: null });
    } else {
      // Raw artifact addresses/bytes preserve creation metadata; no rewriting to claim
      // binary equality. Real file semantics are checked by actual Web output readers.
      expect(value.comparedBehaviorEqual).toBe(false);
      expect(value.differences).toEqual(['imageInput.file', 'pdfOutputs', 'excelOutputs']);
      const projection = (side: Record<string, unknown>) => {
        const copy = structuredClone(side);
        copy.version = null;
        delete (copy.imageInput as Record<string, unknown>).file;
        for (const key of ['pdfOutputs', 'excelOutputs'])
          for (const entry of copy[key] as Record<string, unknown>[]) delete entry.artifact;
        return copy;
      };
      expect(projection(value.binary)).toEqual(projection(value.pinned));
    }
  },
);

test('O09 parameterized original readers reject duplicate expanded names even at the expected count', () => {
  const m = structuredClone(matrix);
  m.definitionAudits = [];
  m.comparisons = m.comparisons.filter((entry) => entry.id === '1111a-evaluator-references');
  const comparison = m.comparisons[0]!;
  const fullName = 'O09 native core Web compares Evaluator reference rows and ordered events';
  const input = [
    {
      file: comparison.test.file,
      assertions: [
        { fullName, status: 'passed' },
        { fullName, status: 'passed' },
      ],
    },
  ];
  expect(aggregate(root, m, input).checks[comparison.id]?.verdict).toBe('unread');
  input[0]!.assertions[1]!.fullName = fullName.replace(' Web ', ' imported ');
  expect(aggregate(root, m, input).checks[comparison.id]?.verdict).toBe('match');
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
test('O09 runner rejects stale/incomplete/skipped/duplicate unit evidence and protects capture paths', async () => {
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
  await expect(
    runComparisons(root, matrix, resolve(root, matrix.captures[0]!.file)),
  ).rejects.toThrow('below .scratch');
});

test('O09 async producer preflight refuses an invalid reader inventory without launching units', async () => {
  const invalid = structuredClone(matrix);
  invalid.captures[0]!.sha256 = 'bad';
  const output = join(mkdtempSync(join(root, '.scratch', 'o09-preflight-')), 'report.json');
  const report = await runComparisons(root, invalid, output);
  expect(report).toMatchObject({
    status: 'failed',
    passed: false,
    scope: { integrationEligible: false },
  });
  expect('unitResult' in report).toBe(false);
}, 90_000); // Real checkout-wide immutable snapshots include captured assets; bounded host I/O, not a guest-script budget.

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
  expect(source).toContain('...(profile ? [profile] : [])');
  expect(source).toContain('referenceProbeOptions(options, lab)');
  expect(source).toContain("join(javaHome, 'bin', tool");
  const probe = readFileSync('tools/reference-probe/DriverProbe.java', 'utf8');
  expect(probe).toContain('if (args.length > 1 && args[1].equals("--outcomes"))');
  expect(probe).toContain('Arrays.asList("normal", "failure", "cancel", "conflict")');
  expect(probe).toContain('int count = evaluator.update(false);');
  expect(probe).toContain('cancel is explicit transaction rollback, not GUI cancellation');
  expect(probe).not.toContain('failure is field length validation');
  expect(probe).toContain('failure is VARCHAR(60) Derby constraint rejection');
  expect(probe).toContain('scenario.equals("failure") ? -1 : scenario.equals("conflict") ? 0 : 1');
  expect(probe).toContain('!error.equals("") || !inside.equals(before)');
});

test('O09 dedicated audit keeps all 75 IDs and four explicit outcomes separate from original comparisons', () => {
  expect(matrix.definitionAudits.map((audit) => audit.id)).toEqual(auditIds);
  expect(auditIds).toHaveLength(75);
  expect(
    inspectDefinitionAudits(root, matrix.definitionAudits, matrix.definitionSelectors),
  ).toEqual([]);
  expect(definitionAuditSummary(matrix.definitionAudits)).toEqual({
    finished: auditIds,
    pending: [],
  });
  const changed = structuredClone(matrix);
  changed.definitionAudits.pop();
  expect(inspect(changed)).toContain('definition audit denominator/order differs');
  const before = aggregate(root, matrix, []);
  const noWebAudit = { ...matrix, definitionAudits: [] };
  const after = aggregate(root, noWebAudit, []);
  expect(before.features).toEqual(after.features);
  expect(before.captures).toEqual(after.captures);
  expect(before.ledgerAcceptanceComplete).toBe(false);
});

test.each(['E18', 'O02', 'O09'])(
  'O09 %s dedicated lifecycle audit has four executable definition outcomes without native promotion',
  (id) => {
    const audit = matrix.definitionAudits.find((entry) => entry.id === id)!;
    expect(definitionAuditSummary(matrix.definitionAudits).finished).toContain(id);
    for (const outcome of ['normal', 'failure', 'cancel', 'conflict'] as const)
      expect(audit.outcomes[outcome]).toMatchObject({ state: 'exercised', side: 'web-only' });
    expect(matrix.rows.find((row) => row.id === id)?.outcomes).toEqual(
      // Native batch/S14/SQL data projections, not promotion of the separate Web publication mechanisms.
      id === 'O09' || id === 'O02'
        ? ['cancel', 'conflict', 'failure', 'normal']
        : ['conflict', 'failure', 'normal'], // No native DialogSQL cancel operation; bundled Statement.cancel is unsupported.
    );
  },
);

test('O09 R30 has four distinct Web-only selectors for both definition routes', () => {
  const audit = matrix.definitionAudits.find((entry) => entry.id === 'R30')!;
  const outcomes = ['normal', 'failure', 'cancel', 'conflict'] as const;
  for (const outcome of outcomes) {
    const id = `r30-${outcome}`;
    expect(audit.outcomes[outcome]).toMatchObject({
      state: 'exercised',
      side: 'web-only',
      selectors: [id],
    });
    const selector = matrix.definitionSelectors[id]!;
    expect(selector).toMatchObject({ name: `O09 R30 ${outcome} authored/imported %s`, count: 2 });
    const match = new RegExp(selector.pattern);
    expect(
      [false, true].map((imported) =>
        match.test(`O09 R30 ${outcome} authored/imported ${imported}`),
      ),
    ).toEqual([true, true]);
    for (const different of outcomes.filter((name) => name !== outcome))
      expect(match.test(`O09 R30 ${different} authored/imported false`)).toBe(false);
  }
});

test.each(['S14', 'R05'])(
  'O09 %s source fixes have dedicated Web-only outcomes, not stale difference reasons',
  (id) => {
    const audit = matrix.definitionAudits.find((entry) => entry.id === id)!;
    expect(definitionAuditSummary(matrix.definitionAudits).finished).toContain(id);
    for (const outcome of id === 'S14'
      ? (['failure', 'cancel'] as const)
      : (['failure'] as const)) {
      expect(audit.outcomes[outcome]).toMatchObject({ state: 'exercised', side: 'web-only' });
      const result = audit.outcomes[outcome];
      if (typeof result === 'string' || result.state !== 'exercised') throw Error('fixture');
      expect(result.selectors).toEqual([
        outcome === 'cancel' ? 'core-cancel' : id === 'S14' ? 'core-failure' : 'list-read-failure',
      ]);
      expect(result.reason).not.toMatch(
        /Pending fix worker|baseline Web failure restores|leaves the child waiting/,
      );
    }
    expect(audit.scope).not.toMatch(/requires disposition|mismatch.*remains open/);
  },
);

test('O09 dedicated selectors reject comments, empty evidence, skipped, refusal-only and owner discovery tests', () => {
  const directory = mkdtempSync(join(tmpdir(), 'o09-selectors-'));
  const file = 'packages/storage/src/exercise.test.ts';
  mkdirSync(join(directory, 'packages/storage/src'), { recursive: true });
  writeFileSync(
    join(directory, file),
    `
    // test('invented', () => expect(result()).toEqual('ok'));
    const definition=newDocument('runtime','authored','Authored');
    const ownerBody=readFileSync('owner.ts','utf8');
    test('normal', () => { const value=runDefinition(); expect(value).toEqual('ok'); });
    describe('namespace', () => { describe('inner', () => { test('namespaced', () => { const value=runDefinition(); expect(value).toEqual('ok'); }); }); });
    test.skip('skipped', () => { expect(runDefinition()).toEqual('ok'); });
    test.fails('known bug', () => { expect(runDefinition()).toEqual('ok'); });
    describe.skip('disabled owner', () => { test('skipped parent', () => { expect(runDefinition()).toEqual('ok'); }); });
    test('refusal', () => { expect(() => runDefinition()).toThrow(); });
    test('discovery', () => { expect(existsSync('owner.ts')).toBe(true); });
    test('source discovery', () => { const source=readFileSync('owner.ts','utf8'); expect(source).toContain('newTable'); });
    test('aliased discovery', () => { const body=readFileSync('owner.ts','utf8'); const alias=body.trim(); expect(alias).toContain('newTable'); });
    test('global discovery', () => { expect(ownerBody).toContain('newTable'); });
  `,
  );
  const selector = {
    file,
    name: 'normal',
    pattern: '^normal$',
    count: 1,
    definition: file,
    assertion: "expect(value).toEqual('ok')",
  };
  expect(definitionSelectorErrors(directory, selector)).toEqual([]);
  const namespaced = { ...selector, name: 'namespaced', pattern: '^namespace inner namespaced$' };
  expect(definitionSelectorErrors(directory, namespaced)).toEqual([]);
  expect(definitionSelectorErrors(directory, { ...namespaced, pattern: '^namespaced$' })).toContain(
    'runtime selector cannot match declaration',
  );
  const appFile = 'apps/web/src/exercise.test.ts';
  // Joined segments: a literal folder path would make the gate treat this test as a reader of the real folder.
  mkdirSync(join(directory, 'apps', 'web', 'src'), { recursive: true });
  writeFileSync(join(directory, appFile), readFileSync(join(directory, file), 'utf8'));
  expect(
    definitionSelectorErrors(directory, { ...selector, file: appFile, definition: appFile }),
  ).toEqual([]);
  for (const name of [
    'invented',
    'skipped',
    'known bug',
    'skipped parent',
    'refusal',
    'discovery',
    'source discovery',
    'aliased discovery',
    'global discovery',
  ])
    expect(
      definitionSelectorErrors(directory, {
        ...selector,
        name,
        pattern: '^' + name + '$',
        assertion: 'expect(',
      }).length,
      name,
    ).toBeGreaterThan(0);
  expect(definitionSelectorErrors(directory, { ...selector, assertion: '' })).toContain(
    'missing assertion excerpt',
  );
  expect(definitionSelectorErrors(directory, { ...selector, pattern: '', count: 0 })).toContain(
    'empty runtime selector',
  );
  expect(definitionSelectorErrors(directory, { ...selector, pattern: '^invented$' })).toContain(
    'runtime selector cannot match declaration',
  );
  for (const file of [
    'packages/../../outside.test.ts',
    'packages/..\\..\\outside.test.ts',
    'packages\\..\\..\\outside.test.ts',
    'packages/../..\\outside.test.ts',
    'packages/storage\\src/exercise.test.ts',
    'apps/web/..\\..\\..\\outside.test.ts',
    'apps/web\\src/exercise.test.ts',
    'C:/outside.test.ts',
    '//server/share/outside.test.ts',
  ])
    expect(definitionSelectorErrors(directory, { ...selector, file })).toEqual(['not a unit test']);
  for (const definition of [
    'tests/fixtures/../../outside.ts',
    'tests/fixtures/..\\..\\outside.ts',
    'tests\\fixtures\\..\\..\\outside.ts',
    'tests/fixtures\\../..\\outside.ts',
    'tests/fixtures-other/outside.ts',
    'C:/outside.ts',
    '//server/share/outside.ts',
  ])
    expect(definitionSelectorErrors(directory, { ...selector, definition })).toEqual([
      'definition is outside declared input roots',
    ]);
  expect(
    definitionSelectorErrors(directory, { ...selector, definition: 'tests/fixtures/missing.ts' }),
  ).toContain('missing dedicated definition');
  const audits = structuredClone(matrix.definitionAudits);
  audits[0]!.outcomes.normal = {
    state: 'exercised',
    side: 'web-only',
    reason: 'Synthetic mutation',
    selectors: [],
  };
  expect(inspectDefinitionAudits(root, audits, matrix.definitionSelectors).join('\n')).toContain(
    'empty or falsely original definition outcome',
  );
  audits[0]!.outcomes.normal = { state: 'not-applicable', reason: '' };
  expect(inspectDefinitionAudits(root, audits, matrix.definitionSelectors).join('\n')).toContain(
    'empty definition outcome',
  );
  audits[0]!.outcomes.normal = {
    state: 'exercised',
    side: 'web-only',
    reason: 'Mutation',
    selectors: ['invented'],
  };
  expect(inspectDefinitionAudits(root, audits, matrix.definitionSelectors).join('\n')).toContain(
    'missing definition selector reference',
  );
});

test('O09 executed definition selectors require every exact expanded case once without skips or missing suites', () => {
  const audit = structuredClone(matrix.definitionAudits[0]!);
  audit.outcomes = {
    normal: {
      state: 'exercised',
      side: 'web-only',
      reason: 'Synthetic runtime fixture',
      selectors: [
        {
          file: 'packages/example.test.ts',
          name: 'authored %s',
          pattern: '^authored (Web|imported)$',
          count: 2,
          definition: 'unused',
          assertion: 'unused',
        },
      ],
    },
    failure: 'pending',
    cancel: 'pending',
    conflict: 'pending',
  };
  const results: UnitResults = [
    {
      file: resolve('packages/example.test.ts'),
      assertions: [
        { fullName: 'authored Web', status: 'passed' },
        { fullName: 'authored imported', status: 'passed' },
      ],
    },
  ];
  const evidence = (input: UnitResults) => definitionAuditEvidence([audit], input)[0]!.passed;
  expect(evidence(results)).toBe(true);
  expect(evidence([])).toBe(false);
  expect(evidence([...results, ...results])).toBe(false);
  // Count two cannot hide a missing imported case behind two passing Web cases.
  expect(
    evidence([
      { ...results[0]!, assertions: [results[0]!.assertions[0]!, results[0]!.assertions[0]!] },
    ]),
  ).toBe(false);
  expect(evidence([{ ...results[0]!, error: 'setup error' }])).toBe(false);
  expect(evidence([{ ...results[0]!, assertions: results[0]!.assertions.slice(1) }])).toBe(false);
  for (const status of ['failed', 'skipped', 'pending', 'todo'])
    expect(
      evidence([
        {
          ...results[0]!,
          assertions: results[0]!.assertions.map((assertion) => ({ ...assertion, status })),
        },
      ]),
    ).toBe(false);
  expect(
    definitionAuditEvidence(
      [audit],
      [
        {
          file: resolve('packages/example.test.ts'),
          assertions: [{ fullName: 'not selected', status: 'passed' }],
        },
      ],
    )[0]!.passed,
  ).toBe(false);
});

test('FIX-1118b records all 24 findings34–41 scopes as ordinary assertions with only the two decided representation/value-loss differences', () => {
  const comparisons = matrix.comparisons.filter((c) =>
    /^1118-w(?:02|12|14)-(?:null-)?(?:3[4-9]|4[01])-/.test(c.id),
  );
  expect(comparisons).toHaveLength(24);
  for (const comparison of comparisons) {
    expect(comparison.expectedFailure, comparison.id).toBe(false);
    if (comparison.id.startsWith('1118-w12-37-'))
      expect(comparison.difference).toContain('ADR0007/D12(c)');
    else if (comparison.id.startsWith('1118-w12-39-'))
      expect(comparison.difference).toContain('ADR0009/D18(a)');
    else expect(comparison.difference, comparison.id).toBeNull();
  }
  expect(comparisons.filter((c) => c.difference)).toHaveLength(8);
});
