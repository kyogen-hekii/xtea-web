import { afterEach, expect, test } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  systemVariantOutcome,
  variantRows,
  s14BusinessRows,
  o09VariantBoundary,
  o09VariantRollback,
  type VariantBoundary,
  type VariantGetter,
} from '../../../tests/fixtures/o09-system-variants';
import reference from '../../../docs/inventory/driver-system-variants-1113a-reference.json';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function create() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-variants-')));
  stores.push(store);
  return store;
}
test('W10 native variants fixture qualifies reached outcomes and preserves source/runtime/modal limits', () => {
  expect(reference.binary.systemVariantOutcomes).toEqual(reference.pinned.systemVariantOutcomes);
  expect(reference.binary.systemVariantBoundaries).toEqual(
    reference.pinned.systemVariantBoundaries,
  );
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(
    createHash('sha256').update(readFileSync(reference.o09Provenance.probe.snapshot)).digest('hex'),
  ).toBe(reference.probeSha256);
  for (const item of reference.binary.systemVariantOutcomes) {
    expect(variantRows(item.controlDurable)[0]).toMatchObject({
      TXVALUE: item.case === 'conflict' ? 'winner' : 'changed',
      UPDCOUNTER: '1',
    });
    expect(item.callerDurable).toHaveLength(item.case === 'normal' ? 2 : 0);
    if (item.case !== 'conflict') expect(item.returnMap?.SYSTEM).toBe('changed');
  }
  for (const item of reference.binary.systemVariantBoundaries.filter((c) =>
    ['malformed-integer', 'malformed-float', 'wrong-type', 'missing-table'].includes(c.case),
  )) {
    expect(item.after).toEqual(item.before);
    for (const call of Object.values(item.calls))
      expect(call).toMatchObject({ returned: false, error: 'java.awt.HeadlessException' });
  }
});
for (const [scenario, method] of [
  ['malformed-integer', 'Integer'],
  ['malformed-float', 'Float'],
  ['wrong-type', 'Integer'],
] as const)
  test.each([false, true])(
    `RV07 generated ${scenario} calls captured ${method} getter imported=%s`,
    (imported) => {
      const item = reference.binary.systemVariantBoundaries.find((c) => c.case === scenario)!;
      expect(Object.keys(item.calls)).toEqual([method.toLowerCase()]);
      const model = o09VariantBoundary(imported, item);
      const script = model.document.functions.find((f) => f.id === model.root.id)!.scripts[0]!.text;
      expect(
        [...script.matchAll(/session\.getSystemVariant(String|Integer|Float)\('COUNT'\)/g)].map(
          (match) => match[1],
        ),
      ).toEqual([method]);
    },
  );
test.each([false, true])(
  'RV07 cannot substitute an unrecorded getter for malformed Float imported=%s',
  (imported) => {
    const item = reference.binary.systemVariantBoundaries.find(
      (c) => c.case === 'malformed-float',
    )!;
    expect(() => o09VariantBoundary(imported, item, 'integer')).toThrow(
      'native capture call kinds',
    );
  },
);
async function boundary(imported: boolean, item: VariantBoundary, api?: VariantGetter) {
  const model = o09VariantBoundary(imported, item, api),
    store = create(),
    id = store.create({ name: 'Native S14 boundary' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const form = model.document.functions.find(
    (f) => f.table === model.table.id && f.type === 'XF200',
  )!;
  for (const row of item.before)
    store.writeApplicationRecord(id, form.id, 'create', {
      definitionRevision: 1,
      values: Object.fromEntries(
        Object.entries(row)
          .filter(([k]) => k !== 'UPDCOUNTER')
          .map(([k, v]) => [k, v.trimEnd()]),
      ),
    });
  const db = openDatabase(join(store.root, id, 'data.sqlite3')),
    physical = physicalTable(db, model.document.id, model.table.id),
    hidden = physical + '_unavailable';
  const read = () => db.prepare('SELECT * FROM ' + q(physical) + ' ORDER BY IDVARIANT').all();
  const before = read();
  expect(variantRows(before)).toEqual(variantRows(item.before));
  if (item.case === 'missing-physical')
    db.exec('ALTER TABLE ' + q(physical) + ' RENAME TO ' + q(hidden));
  let state;
  try {
    state = await store.startExecution(
      id,
      model.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  } finally {
    if (item.case === 'missing-physical')
      db.exec('ALTER TABLE ' + q(hidden) + ' RENAME TO ' + q(physical));
  }
  const after = read();
  db.close();
  expect(['completed', 'failed']).toContain(state.status);
  if (!item.case.startsWith('insert-')) {
    expect(after).toEqual(before);
    expect(variantRows(after)).toEqual(variantRows(item.after));
  }
  const directory = '.scratch/o09-native/web-system-variants';
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, item.case + '-' + api + '-' + (imported ? 'imported' : 'authored') + '.json'),
    JSON.stringify({ state, before, after }, null, 2),
  );
  return { state, before, after };
}
for (const item of reference.binary.systemVariantBoundaries.filter(
  (c) => c.case !== 'missing-table' && c.case !== 'missing-physical',
))
  test.each([false, true])(
    `W10 S14 boundary control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await boundary(imported, item);
      if (['malformed-integer', 'malformed-float', 'wrong-type'].includes(item.case)) {
        expect(observed.state.status).toBe('completed');
        expect(observed.state.result?.RETURN_CODE).toBe('99');
        expect(observed.state.logs.length).toBeGreaterThan(0);
      }
      if (item.case === 'typed' || item.case === 'missing-id') {
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(JSON.parse(String(observed.state.result?.value))).toEqual(
          Object.fromEntries(Object.entries(item.calls).map(([key, call]) => [key, call!.value])),
        );
      }
      if (item.case === 'insert-long') {
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(variantRows(observed.after)).toEqual(variantRows(item.after));
      }
    },
  );
const short = reference.binary.systemVariantBoundaries.find((c) => c.case === 'insert-short')!;
test.each([false, true])(
  'O09-1113A-09 short variant insertion has native no-insert data effect imported=%s',
  async (imported) => {
    const observed = await boundary(imported, short);
    expect(observed.state.status).toBe('completed');
    expect(observed.state.result?.RETURN_CODE).toBe('99');
    expect(observed.state.logs.join('\n')).toContain('10文字');
    expect(variantRows(observed.after)).toEqual(variantRows(short.after));
  },
);
const missing = reference.binary.systemVariantBoundaries.find(
  (c) => c.case === 'missing-physical',
)!;
for (const api of ['string', 'integer', 'float'] as const) {
  test.each([false, true])(
    `W10 missing physical control table preserves rows ${api} imported=%s`,
    async (imported) => {
      await boundary(imported, missing, api);
    },
  );
  test.each([false, true])(
    `O09-1113A-10 missing physical variant table returns native ${api} fallback imported=%s`,
    async (imported) => {
      const observed = await boundary(imported, missing, api);
      expect(observed.state.status).toBe('completed');
      expect(observed.state.result?.value).toBe(missing.calls[api]!.value);
    },
  );
}
test.each([false, true])(
  'W10 explicit caller rollback retains native independent variant imported=%s',
  async (imported) => {
    const model = o09VariantRollback(imported),
      store = create(),
      id = store.create({ name: 'S14 rollback' }).id;
    store.saveApplication(id, 0, model.definition);
    store.applyApplication(id, 1, model.document.id);
    const form = model.document.functions.find(
      (f) => f.table === model.variants && f.type === 'XF200',
    )!;
    store.writeApplicationRecord(id, form.id, 'create', {
      definitionRevision: 1,
      values: { IDVARIANT: 'MARK', TXNAME: 'Marker', TXTYPE: 'STRING', TXVALUE: 'before' },
    });
    const state = await store.startExecution(
      id,
      model.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = (table: string) =>
        db.prepare('SELECT * FROM ' + q(physicalTable(db, model.document.id, table))).all();
      expect(variantRows(rows(model.variants))).toEqual(
        variantRows(systemVariantOutcome('rollback').controlDurable),
      );
      expect(s14BusinessRows(rows(model.items))).toEqual(
        s14BusinessRows(systemVariantOutcome('rollback').callerDurable),
      );
    } finally {
      db.close();
    }
  },
);
