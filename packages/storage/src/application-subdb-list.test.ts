import { test, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newFunction } from '@xtea/model';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { subDbPath } from './subdb';

function setup() {
  const f = promptListFixture('SeparateList');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  f.list.columns.push({ source: 'names.TITLE', caption: 'Reference', options: '', visible: true });
  const batch = newFunction(f.document.id + '_Batch', f.rows, 'XF110');
  f.document.functions.push(batch);
  const root = mkdtempSync(join(tmpdir(), 'i04-list-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Separate list connection' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (table: string) => quote(physicalTable(db, f.document.id, table));
  const localRows = physical(f.rows.id);
  db.prepare(
    'INSERT INTO ' +
      physical(f.codes.id) +
      ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
  ).run('STATE'.padEnd(16), 'A'.padEnd(8), 'Accepted', 1);
  db.prepare('INSERT INTO ' + physical(f.header.id) + ' (ID) VALUES (?)').run('H'.padEnd(8));
  db.prepare('INSERT INTO ' + physical(f.lookup.id) + ' (ID,TITLE) VALUES (?,?)').run(
    7,
    'Main reference',
  );
  db.prepare(
    'INSERT INTO ' + localRows + ' (ID,OWNER,TERM,STATE,CHANNEL,REF) VALUES (?,?,?,?,?,?)',
  ).run('9'.padEnd(8), 'H'.padEnd(8), 'Local shadow', 'A'.padEnd(8), 'beta', 7);
  const source = join(root, 'list.sqlite3');
  const writer = new DatabaseSync(source);
  writer.exec(
    'CREATE TABLE remote_rows(ID TEXT NOT NULL PRIMARY KEY,OWNER TEXT NOT NULL,TERM TEXT,STATE TEXT,CHANNEL TEXT,REF INTEGER,PRIVATE TEXT)',
  );
  const insert = writer.prepare('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,?)');
  insert.run('1'.padEnd(8), 'H'.padEnd(8), 'Snapshot one', 'A'.padEnd(8), 'beta', 7, 'hidden');
  insert.run('2'.padEnd(8), 'H'.padEnd(8), 'Snapshot two', 'A'.padEnd(8), 'alpha', 7, 'hidden');
  writer.close();
  const binding = store.bindSubDb(id, 'READ', source, f.document.id);
  // Synthetic applied metadata tests routing only, not publication/migration.
  f.rows.attributes = { DB: 'READ', ModuleID: 'remote_rows' };
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(f.definition),
  );
  db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
    JSON.stringify(f.rows),
    f.document.id,
    f.rows.id,
  );
  return {
    ...f,
    batch,
    root,
    store,
    id,
    db,
    localRows,
    snapshot: join(store.root, id, subDbPath(binding)),
  };
}

test('XF100 reads and filters the sub-DB primary, references main and revalidates a retained selection', async () => {
  const f = setup();
  try {
    const snapshot = readFileSync(f.snapshot);
    const meta = f.store.applicationFieldOptions(f.id, f.list.id).filterMetadata!;
    expect(meta.filterPromptLists?.['0']?.items.map((item) => item.label)).toEqual([
      'Snapshot one',
      'Snapshot two',
    ]);
    const list = f.store.applicationList(f.id, f.list.id, {
      filters: '{"2":"beta","3":"Main reference"}',
    });
    expect(list.records).toHaveLength(1);
    expect(list.records[0]!.key).toEqual({ ID: '1' });
    expect(list.records[0]!.values['names.TITLE']).toBe('Main reference');
    expect(list.records[0]!.values).not.toHaveProperty('PRIVATE');
    const state = await f.store.startExecution(
      f.id,
      f.start.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    const page = f.store.queryExecution(
      f.id,
      state.id,
      state.pending.stepId,
      { filters: '{"2":"beta"}' },
      'owner',
    );
    expect(page.records.map((row) => row.key)).toEqual([{ ID: '1' }]);
    const selected = page.records[0]!;
    const done = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending.stepId,
        cancel: false,
        values: {},
        selection: { key: selected.key, revision: selected.revision },
      },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(f.db.prepare('SELECT TERM FROM ' + f.localRows).get()!.TERM).toBe('Local shadow');
    expect(readFileSync(f.snapshot)).toEqual(snapshot);
  } finally {
    f.db.close();
  }
});

test('switched XF100 validates a legacy bound primary key and offers only snapshot rows', async () => {
  const f = setup();
  try {
    const snapshot = readFileSync(f.snapshot);
    f.store.enableSessionWorkspaceRoots();
    const state = await f.store.startExecution(
      f.id,
      f.start.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection')
      throw Error(state.error ?? JSON.stringify(state));
    expect(
      state.pending.dialog.metadata?.filterPromptLists?.['0']?.items.map(({ label }) => label),
    ).toEqual(['Snapshot one', 'Snapshot two']);
    const queried = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending.stepId,
        cancel: false,
        values: {},
        action: 'selectionQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: '{"2":"beta"}',
          offset: 0,
          refresh: randomUUID(),
        },
      },
      'owner',
    );
    const dialog = queried.pending?.dialog;
    if (dialog?.kind !== 'selection' || !dialog.page) throw Error(JSON.stringify(queried));
    const page = dialog.page;
    expect(page.records.map(({ key }) => key)).toEqual([{ ID: '1' }]);
    expect(page.records[0]!.values['names.TITLE']).toBe('Main reference');
    expect(page.records[0]!.values).not.toHaveProperty('PRIVATE');
    expect(f.db.prepare('SELECT TERM FROM ' + f.localRows).get()!.TERM).toBe('Local shadow');
    expect(readFileSync(f.snapshot)).toEqual(snapshot);
  } finally {
    await f.store.closeExecutions();
    f.db.close();
  }
});

test('XF200 reads a remote primary and picker in read-only mode; attempted editing is denied before write rules', async () => {
  const f = setup();
  try {
    const snapshot = readFileSync(f.snapshot);
    const edit = f.document.id + '_Edit';
    for (const event of ['BC', 'BU', 'BD'])
      f.rows.scripts.push({
        id: 'deny-' + event,
        name: '',
        event,
        phase: 'BR()',
        attributes: {},
        text: "throw Error('write rule must not run');",
      });
    f.db
      .prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1')
      .run(JSON.stringify(f.definition));
    const record = f.store.applicationRecord(f.id, edit, { ID: '1' }, 'owner');
    expect(record.values[f.rows.id + '.TERM']).toBe('Snapshot one');
    expect(record.values['names.TITLE']).toBe('Main reference');
    expect(
      f.store.applicationPicker(f.id, edit, {}, 'owner').records.map((row) => row.key),
    ).toEqual([{ ID: '1' }, { ID: '2' }]);
    const input = (parameters: Record<string, unknown>) => ({
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters,
    });
    const display = await f.store.startExecution(f.id, edit, input({ ID: '1' }), 'owner');
    if (display.pending?.dialog.kind !== 'record') throw Error(display.error);
    expect(display.pending.dialog.values[f.rows.id + '.TERM']).toBe('Snapshot one');
    expect(display.pending.dialog.buttonsWritable).toBe(false);
    for (const action of ['edit', 'copy', 'delete', 'save', 'check'])
      expect(display.pending.dialog.actions).not.toContain(action);
    await f.store.cancelExecution(f.id, display.id, 'owner');
    for (const mode of ['ADD', 'EDIT']) {
      const editing = await f.store.startExecution(
        f.id,
        edit,
        input({ ID: '1', INSTANCE_MODE: mode }),
        'other',
      );
      expect(editing.status).toBe('failed');
      expect(editing.error).toContain('READ');
      expect(editing.error).not.toContain('write rule must not run');
    }
    const history = f.db.prepare('SELECT * FROM xtea_app_history').all();
    const versions = f.db.prepare('SELECT * FROM xtea_app_versions').all();
    for (const action of ['create', 'update', 'delete'] as const)
      expect(() =>
        f.store.writeApplicationRecord(f.id, edit, action, {
          definitionRevision: 1,
          key: record.key,
          revision: record.revision,
          values: { ID: '3', OWNER: 'H', TERM: 'forbidden', STATE: 'A', CHANNEL: 'beta', REF: '7' },
        }),
      ).toThrow(/READ/);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(history);
    expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(versions);
    expect(f.db.prepare('SELECT TERM FROM ' + f.localRows).get()!.TERM).toBe('Local shadow');
    expect(readFileSync(f.snapshot)).toEqual(snapshot);
  } finally {
    f.db.close();
  }
});

test('XF100 and XF110 missing bindings fail before query BR; a bound XF110 reaches its read rule', () => {
  const f = setup();
  try {
    f.rows.scripts.push({
      id: 'query',
      name: '',
      event: 'BR',
      phase: '',
      attributes: { ReadScope: 'QUERY' },
      text: "throw Error('query BR must not run');",
    });
    // Publish only the synthetic test definition after adding a query-time rule.
    f.db
      .prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1')
      .run(JSON.stringify(f.definition));
    expect(() => f.store.applicationList(f.id, f.batch.id, {})).toThrow('query BR must not run');
    f.store.unbindSubDb(f.id, 'READ', f.document.id);
    expect(() => f.store.applicationList(f.id, f.list.id, {})).toThrow(/READ/);
    expect(() => f.store.applicationList(f.id, f.batch.id, {})).toThrow(/READ/);
    expect(f.db.prepare('SELECT TERM FROM ' + f.localRows).get()!.TERM).toBe('Local shadow');
  } finally {
    f.db.close();
  }
});
