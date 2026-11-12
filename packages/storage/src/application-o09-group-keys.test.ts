import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BatchDialog, ExecutionReply } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { o09GroupKeys } from '../../../tests/fixtures/o09-group-keys';
import reference from '../../../docs/inventory/driver-groups-1111a-reference.json';
const entries: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const e of entries.splice(0)) {
    await e.store.closeExecutions();
    rmSync(e.path, { recursive: true, force: true });
  }
});
async function observe(imported: boolean, name: string) {
  const original = reference.binary.groupKeys.find((c) => c.case === name)!,
    f = o09GroupKeys(imported, original.databaseRows),
    path = mkdtempSync(join(tmpdir(), 'xtea-o09-typed-groups-')),
    store = new ProjectStore(path);
  entries.push({ store, path });
  const id = store.create({ name: 'Typed native keys' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const seeded = await store.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  let state = await store.startExecution(
    id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const dialog = () => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('batch');
    return state.pending!.dialog as BatchDialog;
  };
  const reply = async (input: Partial<ExecutionReply>) => {
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
    return state;
  };
  const snapshot = () => {
    const db = openDatabase(join(path, id, 'data.sqlite3'));
    try {
      const table = (table: string) =>
        db
          .prepare('SELECT * FROM ' + q(physicalTable(db, f.document.id, table)) + ' ORDER BY ID')
          .all();
      return {
        details: table(f.table.id),
        headers: table(f.header.id),
        numbers: db
          .prepare('SELECT * FROM ' + q(physicalTable(db, f.document.id, f.numbers.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  await reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
  const page = dialog().page!;
  expect(page.records).toHaveLength(original.databaseRows.length);
  const before = snapshot(),
    definition = store.application(id);
  const selections = original.selected.map((index) => {
    const expected = original.databaseRows[index]!;
    const row = page.records.find((r) => r.key.ID === expected.ID)!;
    expect(row).toBeDefined();
    return { key: row.key, revision: row.revision };
  });
  if (!selections.length) {
    await reply({ cancel: true });
    expect(snapshot()).toEqual(before);
    return;
  }
  await reply({
    action: 'batchButton',
    source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
    selections,
  });
  if (name === 'precision' || name === 'composite') {
    expect(dialog().stage).toBe('main');
    expect(dialog().message).toContain('有効桁数が15桁を超え');
    expect(dialog().message).toContain('D16(a)仕様差');
    expect(dialog().message).toContain(
      f.batch.id + ' BatchWithKeyFields[2] ' + f.table.id + '.GROUP',
    );
    expect(dialog().message).toContain(name === 'precision' ? '第1行' : '第3行');
    expect(dialog().message).toContain('"ID":"3"');
    expect(snapshot()).toEqual(before);
    expect(store.application(id)).toEqual(definition);
    await reply({ cancel: true });
    expect(state.result?.BU_CALLS).toBeUndefined();
    expect(state.result?.BC_CALLS).toBeUndefined();
    const editable = structuredClone(definition.definition);
    editable.documents[0]!.functions.find((fn) => fn.id === f.batch.id)!.name += ' editable';
    store.saveApplication(id, definition.revision, editable);
    expect(store.application(id).revision).toBe(2);
    expect(snapshot()).toEqual(before);
    return;
  }
  expect(dialog().stage).toBe('edit');
  await reply({ action: 'batchCheck' });
  expect(dialog().message).toContain('全行');
  expect(snapshot()).toEqual(before);
  const done = await reply({
    action: 'batchButton',
    source: dialog().buttons.find((b) => b.action === 'UPDATE')!.id,
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('20');
  const after = snapshot();
  expect(after.details.map((r) => r.GROUP)).toEqual(before.details.map((r) => r.GROUP));
  const groups = after.headers.map((header) =>
    after.details.filter((row) => row.BATCH_ID === header.ID).map((row) => String(row.ID)),
  );
  for (const side of ['binary', 'pinned'] as const) {
    const native = reference[side].groupKeys.find((c) => c.case === name)!;
    expect(native.databaseRows).toEqual(original.databaseRows);
    expect(groups).toEqual(native.groups);
  }
}
test.each([false, true])('O09 typed group empty authored/imported %s', (imported) =>
  observe(imported, 'empty'),
);
test.each([false, true])('O09 typed group single authored/imported %s', (imported) =>
  observe(imported, 'single'),
);
test.each([false, true])(
  'O09-1111A-10 typed NULL zero native membership authored/imported %s',
  (imported) => observe(imported, 'null-zero'),
);
test.each([false, true])(
  'O09-1111A-11 typed precision positional refusal authored/imported %s',
  (imported) => observe(imported, 'precision'),
);
test.each([false, true])(
  'O09-1111A-10/11 typed composite positional refusal authored/imported %s',
  (imported) => observe(imported, 'composite'),
);
