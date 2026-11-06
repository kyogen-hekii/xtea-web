import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, newFunction, newTable } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { compileReferencePredicate } from './application-reference-predicate';
import { FIXED_WHERE_ALIAS } from './application-fixed-where';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

test('S08 paired reference predicate keeps FixedWhere independent of dormant metadata and DB routing', () => {
  const db = new DatabaseSync(':memory:');
  const target = newTable('AnyTarget', 'Target');
  target.fields = [newField('STATE', 'State')];
  const ref = {
    id: 'ref',
    target: target.id,
    alias: 'r',
    fields: ['STATE'],
    targetFields: ['STATE'],
    displayFields: [],
    enforce: false,
    attributes: { FixedWhere: "STATE = 'allowed'" },
  };
  try {
    db.exec("CREATE TABLE data(STATE TEXT); INSERT INTO data VALUES ('allowed'),('other')");
    const plain = compileReferencePredicate(db, target, ref);
    Object.assign(target.attributes, { ActiveWhere: "STATE = 'unterminated", RangeKey: ';' });
    const annotated = compileReferencePredicate(db, target, ref);
    expect(annotated).toEqual(plain);
    expect(
      db
        .prepare(
          'SELECT STATE FROM data AS ' + quote(FIXED_WHERE_ALIAS) + ' WHERE ' + annotated.sql,
        )
        .all(...annotated.params),
    ).toEqual([{ STATE: 'allowed' }]);
    ref.attributes.FixedWhere = 'STATE = (SELECT 1)';
    expect(() => compileReferencePredicate(db, target, ref)).toThrow('固定検索条件');
    ref.attributes.FixedWhere = "STATE = 'allowed'";
    target.attributes.DB = 'remote';
    expect(compileReferencePredicate(db, target, ref)).toEqual(plain);
  } finally {
    db.close();
  }
});

test('S08 legacy non-XML text remains readable and repairable but new invalid text is rejected', () => {
  const definition = headerDetailFixture('HistoricalText');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's08-text-')));
  const id = store.create({ name: 'Historical text' }).id;
  store.saveApplication(id, 0, definition);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const stored = store.application(id).definition;
    stored.documents[0]!.tables[0]!.attributes.RangeKey = '\u0000';
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
      JSON.stringify(stored),
    );
  } finally {
    db.close();
  }
  const old = store.application(id);
  expect(old.definition.documents[0]!.tables[0]!.attributes.RangeKey).toBe('\u0000');
  old.definition.documents[0]!.name = 'Unrelated edit';
  store.saveApplication(id, 1, old.definition);
  const repaired = store.application(id).definition;
  repaired.documents[0]!.tables[0]!.attributes.RangeKey = ';';
  store.saveApplication(id, 2, repaired);
  const invalid = store.application(id).definition;
  invalid.documents[0]!.tables[0]!.attributes.ActiveWhere = '\u0000';
  expect(() => store.saveApplication(id, 3, invalid)).toThrow('XML');
  expect(store.application(id).revision).toBe(3);
});

test.each([
  { RangeKey: ';' },
  { ActiveWhere: "MISSING = 'unterminated" },
  { RangeKey: ';', ActiveWhere: "MISSING = 'unterminated" },
])('S08 inspect/apply primary metadata independently: %o', (attributes) => {
  const definition = headerDetailFixture('Separate');
  const document = definition.documents[0]!;
  expect(document.tables[0]!.references).toEqual([]);
  Object.assign(document.tables[0]!.attributes, attributes);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's08-separate-')));
  const id = store.create({ name: 'Separate metadata' }).id;
  store.saveApplication(id, 0, definition);
  expect(store.planApplication(id, document.id).blockingIssues).toEqual([]);
  expect(() => store.applyApplication(id, 1, document.id)).not.toThrow();
  expect(store.applicationList(id, 'Separate_LIST', {}).records).toEqual([]);
});

test('S08 paired apply, primary/detail contexts and referenced filter/order preserve rows and audit', () => {
  const definition = headerDetailFixture('PairContext');
  const doc = definition.documents[0]!;
  const [header, detail] = doc.tables;
  const list = newFunction('PairChildList', detail!, 'XF100');
  list.columns.push({ source: 'project.TITLE', caption: 'Parent', visible: true, options: '' });
  list.filters = [
    { source: 'project.TITLE', caption: 'Parent filter', visible: true, options: 'SCAN' },
  ];
  list.attributes.FixedWhere = "LABEL <> 'excluded'";
  doc.functions.push(list);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's08-context-')));
  const id = store.create({ name: 'Paired context' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const create = (fn: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
  create('PairContext_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'first parent' });
  create('PairContext_PROJECT_EDIT', { TENANT: '2026', CODE: 'B', TITLE: 'second parent' });
  create('PairContext_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'A',
    SEQ: '1',
    LABEL: 'visible',
    COST: '1.00',
  });
  create('PairContext_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'A',
    SEQ: '2',
    LABEL: 'excluded',
    COST: '2.00',
  });
  const key = { TENANT: '2026', CODE: 'A' };
  const capture = () => ({
    primary: store.applicationList(id, 'PairContext_LIST', {}).records.map((r) => r.values),
    detail: store
      .applicationDetail(id, 'PairContext_INQUIRY', 'tasks', key, {})
      .records.map((r) => r.values),
    referenced: store
      .applicationList(id, list.id, {
        filters: '{"0":"first"}',
        sort: 'project.TITLE',
        direction: 'asc',
      })
      .records.map((r) => r.values),
  });
  const data = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: doc.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, doc.id, table.id)) + ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        schema: db
          .prepare(
            "SELECT type,name,sql FROM sqlite_schema WHERE type IN ('table','index') ORDER BY type,name",
          )
          .all(),
      };
    } finally {
      db.close();
    }
  };
  const plain = capture();
  expect(plain.primary).toHaveLength(2);
  expect(plain.detail).toHaveLength(2);
  expect(plain.referenced).toHaveLength(1);
  const before = data();
  const backupDir = join(store.root, id, 'backups');
  const existingBackups = new Set(readdirSync(backupDir));
  for (const table of [header!, detail!])
    Object.assign(table.attributes, { ActiveWhere: "NO_SUCH_FIELD = 'never'", RangeKey: ';' });
  store.saveApplication(id, 1, definition);
  expect(() => store.applyApplication(id, 2, doc.id)).not.toThrow();
  expect(store.application(id).activeRevision).toBe(2);
  expect(capture()).toEqual(plain);
  expect(data()).toEqual(before);
  // Reopening an already-active definition needs no apply or migration.
  const state = store.application(id);
  const reopened = new ProjectStore(store.root);
  expect(reopened.application(id)).toEqual(state);
  expect(reopened.applicationList(id, 'PairContext_LIST', {}).records.map((r) => r.values)).toEqual(
    plain.primary,
  );
  expect(
    reopened
      .applicationDetail(id, 'PairContext_INQUIRY', 'tasks', key, {})
      .records.map((r) => r.values),
  ).toEqual(plain.detail);
  expect(reopened.application(id)).toEqual(state);
  expect(data()).toEqual(before);
  const added = readdirSync(backupDir).filter((name) => !existingBackups.has(name));
  expect(added).toHaveLength(1);
  const backup = openDatabase(join(backupDir, added[0]!, 'data.sqlite3'));
  try {
    expect(backup.prepare('SELECT active FROM xtea_application').get()!.active).toBe(1);
    const old = JSON.parse(
      String(
        backup.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
          .definition,
      ),
    );
    expect(old.documents[0].tables[0].attributes).not.toHaveProperty('RangeKey');
  } finally {
    backup.close();
  }
  const stale = store.planApplication(id, doc.id);
  doc.name = 'Changed draft';
  store.saveApplication(id, 2, definition);
  expect(() =>
    store.applyApplication(id, 3, doc.id, { planToken: stale.planToken, confirmDestructive: true }),
  ).toThrow(/差分確認後/);
  detail!.references[0]!.targetFields = ['TENANT'];
  store.saveApplication(id, 3, definition);
  expect(() => store.applyApplication(id, 4, doc.id)).toThrow(/対応数/);
  expect(store.application(id).activeRevision).toBe(2);
  expect(data()).toEqual(before);
  detail!.references[0]!.targetFields = ['TENANT', 'CODE'];
  detail!.references[0]!.attributes.FixedWhere = 'TITLE = (SELECT 1)';
  store.saveApplication(id, 4, definition);
  expect(() => store.applyApplication(id, 5, doc.id)).toThrow('固定検索条件');
  expect(store.application(id).activeRevision).toBe(2);
  expect(data()).toEqual(before);
  detail!.references[0]!.attributes.FixedWhere = '';
  detail!.references[0]!.target = 'MissingTarget';
  store.saveApplication(id, 5, definition);
  expect(() => store.applyApplication(id, 6, doc.id)).toThrow(/参照先/);
  expect(store.application(id).activeRevision).toBe(2);
  expect(data()).toEqual(before);
  detail!.references[0]!.target = header!.id;
  detail!.references[0]!.targetFields = ['CODE', 'TENANT'];
  store.saveApplication(id, 6, definition);
  expect(() => store.applyApplication(id, 7, doc.id)).toThrow(/型/);
  expect(store.application(id).activeRevision).toBe(2);
  expect(data()).toEqual(before);
});
