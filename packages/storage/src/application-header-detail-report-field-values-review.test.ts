import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { type ApplicationDefinition, type ExecutionState } from '@xtea/model';
import {
  reportFieldValuesReviewFixture,
  tinyReportDecimal,
} from '../../../tests/fixtures/header-detail-report-field-values-review';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { defaultReportAdapters, formatReportData } from './application-report-adapters';

function setup(mode: 'null' | 'tiny' | 'values', sorted = true, native = false) {
  const f = reportFieldValuesReviewFixture(
    (native ? 'Imported' : 'Web') + mode + (sorted ? 'Sorted' : 'Physical'),
    mode,
    sorted,
  );
  let definition: ApplicationDefinition = f.definition;
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Review',
      files: [
        {
          name: 'review.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const prices: (string | null)[] = [];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-s03-b2-review-')), undefined, {
    ...defaultReportAdapters,
    format(input) {
      if (input.source === f.lines.id + '.PRICE') prices.push(input.value);
      return formatReportData(input);
    },
  });
  const id = store.create({ name: 'S03 B2 review' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const finish = async (state: ExecutionState) => {
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
        'owner',
      );
    return state;
  };
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const statement = db.prepare(
        'SELECT SEQ, QTY, PRICE FROM ' +
          quote(physicalTable(db, definition.documents[0]!.id, f.lines.id)) +
          ' ORDER BY SEQ',
      );
      statement.setReadBigInts(true);
      return statement.all();
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, start, finish, raw, prices };
}

for (const native of [false, true]) {
  test(`RV-S03-B2-01 ${native ? 'imported' : 'Web'} reference-sort display NULL throws without valueChanged, rolls back caller and publishes no PDF`, async () => {
    const f = setup('null', true, native);
    const state = await f.start();
    // XF390:188–201 catches the read exception, rolls back and returns99.
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('NULL');
    expect(state.outputs ?? []).toEqual([]);
    expect(state.commits).toBe(0);
    expect(f.raw()).toEqual([]);
    expect(
      f.store.applicationList(f.id, f.root.id.replace('_Run', '_List'), {}, 'owner').total,
    ).toBe(0);
  });

  test(`RV-S03-B2-01 ${native ? 'imported' : 'Web'} displayed physical Double uses Java string buffer and setter rounding for every sorted output row, not raw DB decimal`, async () => {
    const f = setup('tiny', true, native);
    const state = await f.finish(await f.start());
    expect(state.status, state.error).toBe('completed');
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(pdf.text).toContain('BUFFER=0');
    expect(pdf.text.indexOf('Item 2')).toBeLessThan(pdf.text.indexOf('Item 1'));
    expect(f.prices.length).toBeGreaterThanOrEqual(2);
    expect(f.prices.every((price) => Number(price) === 0)).toBe(true);
    const rows = f.raw();
    expect(rows[0]?.PRICE).toBe(tinyReportDecimal);
    expect(rows[1]?.PRICE).toBe(tinyReportDecimal.slice(0, -1) + '2');
    // A Long's buffer must use exact native identity, not the rounded JS getter.
    expect(rows[0]?.QTY).toBe(9007199254740993n);
    expect(pdf.text).toContain('9,007,199,254,740,994');
  });

  test(`RV-S03-B2-02 ${native ? 'imported' : 'Web'} actual virtual CLOB initializes NULL, throws on NULL change comparison and preserves setter whitespace through wait/sorted replay/PDF`, async () => {
    const f = setup('values', true, native);
    let state = await f.start();
    expect(state.status, state.error).toBe('waiting');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.finish(state);
    expect(state.status, state.error).toBe('completed');
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(pdf.text).toContain('BUFFER=0 CLOB=[ x ]');
    expect(f.raw()[0]?.PRICE).toBe(tinyReportDecimal);
  });
}

test('RV-S03-B2-01 physical-order display NULL is not a sorted buffer failure and still renders an empty external value', async () => {
  const f = setup('null', false);
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(
    f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
  );
  expect(pdf.text).toContain('Selected note');
  expect(f.raw()).toHaveLength(3);
});

test('RV-S03-B2-02 physical-order virtual CLOB also retains untrimmed setter value without a sorted replay', async () => {
  const f = setup('values', false);
  const state = await f.finish(await f.start());
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(
    f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
  );
  expect(pdf.text).toContain('CLOB=[ x ]');
  expect(f.raw()[0]?.PRICE).toBe(tinyReportDecimal);
});
