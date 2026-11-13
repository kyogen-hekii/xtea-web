import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  capacityDefinition,
  capacityRow,
  sampleStatistics,
} from '../../../tools/capacity-workload';

test('capacity data is deterministic, distinct, Unicode and valid at the 100000-row boundary', () => {
  expect(capacityRow(0)).toEqual({
    ID: '1',
    TITLE: '測定 e\u0301\u{2000b} 000001',
    AMOUNT: '0.25',
  });
  expect(capacityRow(99_999)).toEqual({
    ID: '100000',
    TITLE: '測定 e\u0301\u{2000b} 100000',
    AMOUNT: '9999.25',
  });
  expect(capacityRow(99_999)).toEqual(capacityRow(99_999));
  expect(capacityRow(100_000).ID).toBe('100001');
  for (const bad of [-1, 0.5, NaN, Infinity, 2_000_000_000])
    expect(() => capacityRow(bad)).toThrow();
  const definition = capacityDefinition();
  expect(definition.documents[0]!.functions.map((f) => f.type)).toEqual([
    'XF100',
    'XF110',
    'XF200',
    'XF300',
    'XF310',
  ]);
  expect(definition.documents[0]!.functions[0]!.attributes.InitialReadCount).toBe('50');
  expect(capacityDefinition(true).documents[0]!.functions[0]!.attributes.InitialReadCount).toBe(
    '0',
  );
});

test.each(['scripted', 'filtered'] as const)(
  'capacity %s adds generic shared/row rules without changing read-all or physical data',
  (mode) => {
    const document = capacityDefinition(true, mode).documents[0]!;
    expect(document.scripts[0]).toMatchObject({ event: 'ScriptFunctions' });
    expect(document.tables[0]!.scripts[0]).toMatchObject({ event: 'AR', phase: 'BR()' });
    for (const fn of document.functions.filter((fn) => ['XF100', 'XF110'].includes(fn.type))) {
      expect(fn.attributes.InitialReadCount).toBe('0');
      expect(fn.filters).toHaveLength(mode === 'filtered' ? 1 : 0);
    }
    expect(
      document.tables[0]!.fields.filter((field) => !field.virtual).map((field) => field.id),
    ).toEqual(['ID', 'TITLE', 'AMOUNT']);
    const { bundle, sources } = importLegacyFiles({
      name: 'Rules roundtrip',
      files: [
        {
          name: 'rules.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    const imported = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
    expect(imported.scripts.map((script) => script.text)).toEqual(
      document.scripts.map((script) => script.text),
    );
    expect(
      imported.tables[0]!.scripts.map((script) => [script.event, script.phase, script.text]),
    ).toEqual(
      document.tables[0]!.scripts.map((script) => [script.event, script.phase, script.text]),
    );
    expect(imported.tables[0]!.fields.map((field) => [field.id, field.virtual])).toEqual(
      document.tables[0]!.fields.map((field) => [field.id, field.virtual]),
    );
  },
);

test('HTTP first-page samples generate a refresh identity inside each measured action and retain correctness checks', () => {
  const source = readFileSync('tools/measure-capacity.ts', 'utf8');
  const firstPages = source.slice(
    source.indexOf("for (const fn of ['LIST', 'BATCH', 'INQUIRY'])"),
    source.indexOf("await measure(project.kind, 'LIST-sparse-first-page'"),
  );
  // The UUID must be evaluated in the action invoked for every sample, not once
  // per workload. This tool is standalone and must not be imported (it starts a server).
  expect(firstPages).toMatch(/fn \+ '-http-list', 2000, async \(\) => \{/);
  expect(firstPages).toContain("endpoint(fn) + '/records?refresh=' + crypto.randomUUID()");
  expect(firstPages).not.toContain("endpoint(fn) + '/records'");
  expect(firstPages).toContain('checkPage(page, rows)');
  expect(firstPages).toContain('readCount: page.readCount');
  const check = source.slice(
    source.indexOf('const checkPage ='),
    source.indexOf('async function idle'),
  );
  for (const assertion of [
    'page.total !== expectedTotal',
    'page.records.length !== 50',
    "page.records[0]?.key.ID !== '1'",
    "page.records[49]?.key.ID !== '50'",
    'row.fieldStates',
    'row.values',
  ])
    expect(check).toContain(assertion);
});

test('standalone sparse samples call the behavior-tested validator and record both scan bounds; read-all has no D6 target', () => {
  const source = readFileSync('tools/measure-capacity.ts', 'utf8');
  const sparse = source.slice(
    source.indexOf("await measure(project.kind, 'LIST-sparse-first-page'"),
    source.indexOf("await measure(project.kind, 'LIST-read-all'"),
  );
  expect(source).toContain("import { assertSparseCapacityPage } from './capacity-sparse-page'");
  expect(sparse).toContain('assertSparseCapacityPage(page, rows, sparseEvery, listRules, ms)');
  expect(sparse).toContain('scanLimit: LIST_READ_SCAN_LIMIT');
  expect(sparse).toContain('scanBudgetMs: LIST_READ_SCAN_BUDGET_MS');
  expect(source).toContain("await measure(project.kind, 'LIST-read-all', null");
});

test('statistics use median and nearest-rank p95 without mutating samples or dropping outliers', () => {
  const values = [20, 0, 10, 30];
  expect(sampleStatistics(values)).toEqual({
    count: 4,
    medianMs: 15,
    p95Ms: 30,
    minMs: 0,
    maxMs: 30,
  });
  expect(values).toEqual([20, 0, 10, 30]);
  expect(sampleStatistics([1])).toMatchObject({ medianMs: 1, p95Ms: 1 });
  expect(sampleStatistics([1, 3, 2])).toMatchObject({ medianMs: 2, p95Ms: 3 });
  expect(sampleStatistics(Array.from({ length: 20 }, (_, i) => i + 1))).toMatchObject({
    medianMs: 10.5,
    p95Ms: 19,
  });
  for (const bad of [[], [-1], [NaN], [Infinity]]) expect(() => sampleStatistics(bad)).toThrow();
});
