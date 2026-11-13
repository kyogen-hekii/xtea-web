import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-read-events-1113a-reference.json';
import { o09ReadEvents, type ReadEventCase } from '../../../tests/fixtures/o09-read-events';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { openDatabase } from './sqlite';
const stores: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const { store, path } of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
test('O09 1113a read-events fixture keeps native/pin agreement, provenance and real-loop boundaries', () => {
  expect(reference.binary.rowReferenceLogs).toEqual(reference.pinned.rowReferenceLogs);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.o09Provenance.probe.revision).toMatch(/^[a-f0-9]{40}$/);
  expect(hash(readFileSync(reference.o09Provenance.probe.snapshot))).toBe(reference.probeSha256);
  expect(reference.binary.rowReferenceLogs).toHaveLength(10);
  for (const item of reference.binary.rowReferenceLogs) {
    expect(item.rowsAfter).toEqual(item.rowsBefore);
    expect(item.scope).toContain('No copied event loop/SQL/row-selection answer');
    expect(item.mainTrace.includes('HELD')).toBe(item.case === 'hit-released');
    if (item.case === 'empty-held') expect(item.mainTrace).toBe('');
  }
});
function rowProjection(values: Record<string, unknown>) {
  return Object.fromEntries(
    ['READ_ROWS.ID', 'READ_ROWS.LOOK_ID', 'READ_ROWS.LABEL', 'READ_ROWS.TRACE', 'LOOK.LABEL'].map(
      (source) => {
        const value = Object.hasOwn(values, source)
          ? values[source]
          : source.startsWith('READ_ROWS.')
            ? values[source.slice('READ_ROWS.'.length)]
            : values[source];
        return [
          source,
          source === 'READ_ROWS.ID' || source === 'READ_ROWS.LOOK_ID'
            ? value == null
              ? value
              : String(value)
            : value,
        ];
      },
    ),
  );
}
async function observe(imported: boolean, item: ReadEventCase) {
  const model = o09ReadEvents(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-read-events-')),
    store = new ProjectStore(path);
  stores.push({ store, path });
  const id = store.create({ name: 'Original row read' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const seeded = await store.startExecution(
    id,
    model.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' +
            q(physicalTable(db, model.document.id, model.table.id)) +
            ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  let state = await store.startExecution(
    id,
    model.target.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  const reply = async (input: Partial<ExecutionReply>) => {
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
  };
  let main: Record<string, unknown>[] = [],
    detail: Record<string, unknown>[] = [];
  if (item.owner === 'XF100') {
    const page = await store.queryExecution(
      id,
      state.id,
      state.pending!.stepId,
      {
        search: '',
        sort: '',
        direction: 'asc',
        offset: 0,
        filters: '{}',
      },
      'owner',
    );
    main = page.records.map((r) => rowProjection(r.values));
  } else {
    let dialog = state.pending!.dialog;
    if (dialog.kind !== 'batch') throw Error('Expected native-equivalent main list');
    if (!dialog.page) {
      await reply({
        action: 'batchQuery',
        query: { search: '', sort: '', direction: 'asc', filters: '{}', offset: 0 },
      });
      dialog = state.pending!.dialog;
    }
    if (dialog.kind !== 'batch' || !dialog.page) throw Error('Missing actual main page');
    main = dialog.page.records.map((r) => rowProjection(r.values));
    if (main.length) {
      await reply({
        action: 'batchSelect',
        selectionDelta: {
          select: true,
          rows: dialog.page.records.map((r) => ({ key: r.key, revision: r.revision })),
        },
      });
      await reply({ action: 'batchButton', source: '0' });
      const edit = state.pending!.dialog;
      if (edit.kind !== 'batch' || edit.stage !== 'edit')
        throw Error('Missing actual selected sublist');
      detail = edit.rows.map((r) => rowProjection(r.values));
    }
  }
  const result = {
    main,
    detail,
    nativeMain: item.mainRows.map(rowProjection),
    nativeDetail: item.detailRows.map(rowProjection),
    before,
    after: snapshot(),
  };
  const directory =
    '.scratch/o09-native/web-read-events/' +
    item.owner +
    '-' +
    item.case +
    '-' +
    (imported ? 'imported' : 'authored');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'definition.json'), JSON.stringify(model.definition, null, 2));
  writeFileSync(join(directory, 'observation.json'), JSON.stringify(result, null, 2));
  expect(result.after).toEqual(before);
  expect(main.map((r) => r['READ_ROWS.ID'])).toEqual(
    result.nativeMain.map((r) => r['READ_ROWS.ID']),
  );
  expect(detail.map((r) => r['READ_ROWS.ID'])).toEqual(
    result.nativeDetail.map((r) => r['READ_ROWS.ID']),
  );
  await store.cancelExecution(id, state.id, 'owner');
  expect(snapshot()).toEqual(before);
  return result;
}
for (const item of reference.binary.rowReferenceLogs)
  test.each([false, true])(
    `O09 1113a read loop ${item.owner}/${item.case} imported=%s`,
    async (imported) => {
      const observed = await observe(imported, item);
      // The full primary/virtual projection includes exact phase traces reading
      // LOOK_LABEL.value at every stage. Raw optional-reference encoding is
      // outside comparison (08); never normalize null to the native empty string.
      const business = (rows: Record<string, unknown>[]) =>
        rows.map((row) =>
          Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'LOOK.LABEL')),
        );
      expect(business(observed.main)).toEqual(business(observed.nativeMain));
      expect(business(observed.detail)).toEqual(business(observed.nativeDetail));
      for (const [actual, native] of [
        [observed.main, observed.nativeMain],
        [observed.detail, observed.nativeDetail],
      ] as const)
        native.forEach((row, index) => {
          if (row['LOOK.LABEL'] !== '')
            expect(actual[index]!['LOOK.LABEL']).toBe(row['LOOK.LABEL']);
        });
    },
  );
for (const item of reference.binary.rowReferenceLogs.filter((item) =>
  item.mainRows.some((row) => row['LOOK.LABEL'] === ''),
)) {
  test.each([false, true])(
    `O09-1113A-08 ${item.owner}/${item.case} optional reference internal encoding is outside comparison imported=%s`,
    async (imported) => {
      const observed = await observe(imported, item);
      // Component strings and JSON row buffers are not a cross-platform raw
      // representation contract. Keep the full script-visible trace and data,
      // including selected-detail results, but do not compare or coerce aliases.
      const publicRows = (rows: Record<string, unknown>[]) =>
        rows.map((row) =>
          Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'LOOK.LABEL')),
        );
      expect(publicRows(observed.main)).toEqual(publicRows(observed.nativeMain));
      expect(publicRows(observed.detail)).toEqual(publicRows(observed.nativeDetail));
      expect(observed.after).toEqual(observed.before);
    },
  );
}
