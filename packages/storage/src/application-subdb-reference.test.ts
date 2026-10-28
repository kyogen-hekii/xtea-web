import { test, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { recordListCandidates } from './application-record-controls';
import { filterPromptLists } from './application-prompt-list';
import { validateReferences } from './application-record-values';
import { subDbPath } from './subdb';

function setup() {
  const f = promptListFixture('IndependentRef');
  f.document.editorSystem!.subDBs = [{ id: 'REMOTE', attributes: { ID: 'REMOTE' } }];
  f.list.columns.push({
    source: 'names.TITLE',
    caption: 'Remote name',
    visible: true,
    options: '',
  });
  f.detail.columns.push({
    source: 'names.TITLE',
    caption: 'Remote name',
    visible: true,
    options: '',
  });
  const root = mkdtempSync(join(tmpdir(), 'i04-reference-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'separate references' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (table: string) => quote(physicalTable(db, f.document.id, table));
  const localLookup = physical(f.lookup.id);
  db.prepare(
    'INSERT INTO ' +
      physical(f.codes.id) +
      ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
  ).run('STATE'.padEnd(16), 'A'.padEnd(8), 'Accepted', 1);
  db.prepare('INSERT INTO ' + localLookup + ' (ID,TITLE) VALUES (?,?)').run(1, 'local shadow');
  db.prepare('INSERT INTO ' + physical(f.header.id) + ' (ID) VALUES (?)').run('H'.padEnd(8));
  db.prepare(
    'INSERT INTO ' +
      physical(f.rows.id) +
      ' (ID,OWNER,TERM,STATE,CHANNEL,REF) VALUES (?,?,?,?,?,?)',
  ).run('1'.padEnd(8), 'H'.padEnd(8), 'Alpha', 'A'.padEnd(8), 'beta', 1);
  const source = join(root, 'reference.sqlite3');
  const writer = new DatabaseSync(source);
  writer.exec(
    "CREATE TABLE remote_lookup(ID INTEGER PRIMARY KEY,TITLE TEXT,secret TEXT); INSERT INTO remote_lookup VALUES(1,'Remote first','hidden'),(2,'Remote second','hidden')",
  );
  writer.close();
  const binding = store.bindSubDb(id, 'REMOTE', source, f.document.id);
  // A synthetic pre-I04 applied binding exercises runtime routing only; it is not
  // evidence that new remote definitions can be applied/migrated yet.
  f.lookup.attributes = { DB: 'REMOTE', ModuleID: 'remote_lookup' };
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(f.definition),
  );
  db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
    JSON.stringify(f.lookup),
    f.document.id,
    f.lookup.id,
  );
  const snapshot = join(store.root, id, subDbPath(binding));
  return { ...f, store, id, db, snapshot, source, localLookup };
}

test('main screen and reference prompts resolve a bound remote target, not the local shadow', () => {
  const f = setup();
  try {
    const before = readFileSync(f.snapshot);
    const expected = ['Remote first', 'Remote second'];
    const modes = structuredClone(f.list);
    modes.filters = ['PROMPT_LIST0', 'PROMPT_LIST1', 'PROMPT_LIST2'].map((options) => ({
      ...f.list.filters[3]!,
      options,
    }));
    const prompts = filterPromptLists(f.db, f.document, f.rows, modes);
    expect(Object.values(prompts).map((prompt) => prompt.mode)).toEqual([
      'assist',
      'optional',
      'required',
    ]);
    for (const prompt of Object.values(prompts))
      expect(prompt.items.map((item) => item.label)).toEqual(expected);
    const options = f.store.applicationFieldOptions(f.id, f.list.id).filterMetadata!;
    expect(options.filterPromptLists?.['3']?.items.map((item) => item.label)).toEqual(expected);
    const reference = f.store.applicationReference(
      f.id,
      f.list.id,
      f.rows.references[0]!.id,
      'second',
      0,
    );
    expect(reference.records.map((row) => row.values.TITLE)).toEqual(['Remote second']);
    expect(reference.records[0]!.values).not.toHaveProperty('secret');
    const page = f.store.applicationList(f.id, f.list.id, {
      filters: '{"2":"beta","3":"Remote first"}',
    });
    expect(page.records.map((row) => row.values['names.TITLE'])).toEqual(['Remote first']);
    expect(
      f.store.applicationList(f.id, f.list.id, { filters: '{"2":"beta","3":"Remote second"}' })
        .total,
    ).toBe(0);
    const detail = f.store.applicationDetail(
      f.id,
      f.inquiry.id,
      'items',
      { ID: 'H' },
      { filters: '{"2":"beta","3":"Remote first"}' },
    );
    expect(detail.filterPromptLists?.['3']?.items.map((item) => item.label)).toEqual(expected);
    expect(detail.records.map((row) => row.values['names.TITLE'])).toEqual(['Remote first']);
    const edit = f.document.functions.find((fn) => fn.id === f.document.id + '_Edit')!;
    const controls = {
      [f.rows.id + '.REF']: {
        editable: true,
        selectable: true,
        enabled: true,
        warning: '',
        error: '',
        color: '',
      },
    };
    const candidates = recordListCandidates(
      f.db,
      f.document,
      f.rows,
      edit,
      'names.TITLE',
      {},
      controls,
    );
    expect(candidates.map((item) => item.label)).toEqual(['', ...expected]);
    expect(candidates[2]!.key[f.rows.id + '.REF']).toBe('2');
    expect(() =>
      validateReferences(f.db, f.document, f.rows, { REF: '2', OWNER: 'H' }),
    ).not.toThrow();
    expect(() => validateReferences(f.db, f.document, f.rows, { REF: '99', OWNER: 'H' })).toThrow();
    const values = { ID: '2', OWNER: 'H', TERM: 'Beta', STATE: 'A', CHANNEL: 'beta', REF: '2' };
    expect(() =>
      f.store.writeApplicationRecord(f.id, edit.id, 'create', { definitionRevision: 1, values }),
    ).not.toThrow();
    expect(() =>
      f.store.writeApplicationRecord(f.id, edit.id, 'create', {
        definitionRevision: 1,
        values: { ...values, ID: '3', REF: '99' },
      }),
    ).toThrow();
    expect(
      f.db
        .prepare(
          'SELECT COUNT(*) AS n FROM ' + quote(physicalTable(f.db, f.document.id, f.rows.id)),
        )
        .get()!.n,
    ).toBe(2);
    expect(f.db.prepare('SELECT TITLE FROM ' + f.localLookup).get()!.TITLE).toBe('local shadow');
    expect(readFileSync(f.snapshot)).toEqual(before);
  } finally {
    f.db.close();
  }
});

test('unbound and unsupported reference targets fail explicitly even when an optional key is null', () => {
  const f = setup();
  try {
    f.lookup.fields.find((field) => field.id === 'TITLE')!.attributes.PhysicalID = 'renamed';
    expect(() => filterPromptLists(f.db, f.document, f.rows, f.list)).toThrow(/PhysicalID/);
    delete f.lookup.fields.find((field) => field.id === 'TITLE')!.attributes.PhysicalID;
    f.db.exec('UPDATE ' + quote(physicalTable(f.db, f.document.id, f.rows.id)) + ' SET REF=NULL');
    f.store.unbindSubDb(f.id, 'REMOTE', f.document.id);
    expect(() => f.store.applicationList(f.id, f.list.id, {})).toThrow(/サブDB/);
    expect(() => f.store.applicationFieldOptions(f.id, f.list.id)).toThrow(/サブDB/);
    expect(() =>
      f.store.applicationReference(f.id, f.list.id, f.rows.references[0]!.id, '', 0),
    ).toThrow(/サブDB/);
    expect(() =>
      recordListCandidates(
        f.db,
        f.document,
        f.rows,
        f.document.functions.find((fn) => fn.id.endsWith('_Edit'))!,
        'names.TITLE',
        {},
        {},
      ),
    ).toThrow(/サブDB/);
    expect(f.db.prepare('SELECT TITLE FROM ' + f.localLookup).get()!.TITLE).toBe('local shadow');
  } finally {
    f.db.close();
  }
});
