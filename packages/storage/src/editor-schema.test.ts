import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ApplicationDefinition } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { subDbPath } from './subdb';
import { physicalTable, quoteIdentifier as q } from './application-store';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-editor-schema-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Schema' }).id;
  const document = newDocument('runtime', 'DOC', 'Schema');
  const spare = newDocument('runtime', 'OTHER', 'Other');
  const table = newTable('ENTRIES', 'Entries');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    newField('VALUE', 'Value'),
    newField('DROP_ME', 'Removal'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document, spare],
    mappings: [],
  };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const name = physicalTable(db, document.id, table.id);
  db.prepare(`INSERT INTO ${q(name)} (ID, VALUE, DROP_ME) VALUES (?,?,?)`).run(
    'X',
    '123',
    'archive',
  );
  return {
    store,
    id,
    document,
    spare,
    table,
    definition,
    db,
    name,
    root,
    close: () => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('read-only schema comparison reports distinct differences and offers only proven missing field definitions', () => {
  const f = fixture();
  try {
    f.db.exec(
      `DROP TABLE ${q(f.name)};
       CREATE TABLE ${q(f.name)} (ID TEXT NOT NULL PRIMARY KEY, VALUE TEXT, DROP_ME VARCHAR(8), EXTRA VARCHAR(8), BAD VARCHAR(1), DEFAULTED INTEGER DEFAULT 1 CHECK (DEFAULTED IN (1, 2)), FOREIGN KEY(ID) REFERENCES ${q(f.name)}(ID));
       INSERT INTO ${q(f.name)} (ID, VALUE, DROP_ME, EXTRA, BAD) VALUES ('X','123','archive','keep','long');
       CREATE INDEX local_expression ON ${q(f.name)}(length(VALUE)) WHERE VALUE IS NOT NULL;`,
    );
    f.table.fields[1]!.type = 'INTEGER';
    f.table.fields.push(
      { ...newField('DEFAULTED', 'Default'), type: 'INTEGER', size: 32 },
      newField('MISSING', 'New'),
      newField('BAD_AS_FIELD', 'New'),
    );
    f.table.keys.push({
      type: 'XK',
      fields: ['VALUE'],
      components: [{ field: 'VALUE', ascDesc: 'D' }],
    });
    f.store.saveApplication(f.id, 1, f.definition);
    const result = f.store.inspectEditorSchema(f.id, f.document.id, 2).tables[0]!;
    expect(result.differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: '型', field: 'VALUE' }),
        expect.objectContaining({ kind: '宣言桁', field: 'DROP_ME' }),
        expect.objectContaining({ kind: 'DB項目不足', field: 'MISSING' }),
        expect.objectContaining({ kind: '索引不足・不一致' }),
        expect.objectContaining({
          kind: '定義外の物理索引',
          actual: expect.stringMatching(/local_expression.*PARTIAL[\s\S]*WHERE VALUE IS NOT NULL/),
        }),
        expect.objectContaining({ kind: '物理外部キー', actual: expect.stringContaining('ID → ') }),
        expect.objectContaining({ kind: 'DEFAULT不一致', field: 'DEFAULTED', actual: '1' }),
        expect.objectContaining({ kind: '物理CHECK制約', actual: 'CHECK (DEFAULTED IN (1, 2))' }),
        expect.objectContaining({ kind: '自動補完不可', field: 'BAD' }),
      ]),
    );
    expect(result.suggestions).toMatchObject([{ id: 'EXTRA', type: 'VARCHAR', size: 8 }]);
    expect(result.fieldCorrections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'VALUE', type: 'LONG VARCHAR' }),
        expect.objectContaining({ id: 'DROP_ME', type: 'VARCHAR', size: 8 }),
        expect.objectContaining({
          id: 'DEFAULTED',
          attributes: expect.objectContaining({ Default: '1' }),
        }),
      ]),
    );
    expect(result.fieldCorrections?.some((field) => field.id === 'BAD')).toBe(false);
    expect(f.db.prepare(`SELECT EXTRA, BAD FROM ${q(f.name)}`).get()).toMatchObject({
      EXTRA: 'keep',
      BAD: 'long',
    });
    expect(f.store.authorizationDefinition(f.id).revision).toBe(1);
    expect(() => f.store.inspectEditorSchema(f.id, f.document.id, 1)).toThrow(/保存版が変更/);
  } finally {
    f.close();
  }
});

test('SQLite sub-DB reports connection failure separately and compares a pinned snapshot without changing its bytes', () => {
  const f = fixture();
  try {
    f.spare.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const table = newTable('REMOTE', 'Remote');
    table.fields = ['A', 'B'].map((id) => ({
      ...newField(id, id),
      type: 'INTEGER',
      nullable: false,
    }));
    table.fields[0]!.attributes.PhysicalID = 'phys_a';
    table.keys = [{ type: 'PK', fields: ['A', 'B'] }];
    table.attributes = { DB: 'READ', ModuleID: 'native_rows', UpdateCounter: '*NONE' };
    f.spare.tables = [table];
    f.store.saveApplication(f.id, 1, f.definition);
    const inspect = () => f.store.inspectEditorSchema(f.id, f.spare.id, 2).tables[0]!;
    expect(inspect()).toMatchObject({
      connection: 'READ',
      error: expect.stringContaining('SQLite'),
    });
    const source = join(f.root, 'snapshot.sqlite3');
    const writer = new DatabaseSync(source);
    try {
      writer.exec(
        "CREATE TABLE native_rows(PHYS_A INTEGER NOT NULL,B INTEGER NOT NULL,N VARCHAR(18),PRIMARY KEY(B,PHYS_A)); INSERT INTO native_rows VALUES(1,2,'legacy');",
      );
    } finally {
      writer.close();
    }
    const binding = f.store.bindSubDb(f.id, 'READ', source, f.spare.id);
    const pinned = join(f.root, f.id, subDbPath(binding));
    const before = readFileSync(pinned);
    expect(inspect()).toMatchObject({
      connection: 'READ',
      physical: 'native_rows',
      archivable: false,
      differences: expect.arrayContaining([
        { kind: '主キー（順序）', expected: 'A;B', actual: 'B;A' },
      ]),
      suggestions: [{ id: 'N', type: 'VARCHAR', size: 18 }],
      primaryCorrection: ['B', 'A'],
    });
    const correction = inspect();
    expect(correction.differences.some((difference) => difference.field === 'A')).toBe(false);
    table.keys[0]!.fields = correction.primaryCorrection!;
    table.fields.push(...correction.suggestions);
    f.store.saveApplication(f.id, 2, f.definition);
    f.store.applyApplication(f.id, 3, f.spare.id);
    expect(f.store.inspectEditorSchema(f.id, f.spare.id, 3).tables[0]?.differences).toEqual([]);
    expect(readFileSync(pinned)).toEqual(before);
  } finally {
    f.close();
  }
});

test('preview/revalidate explicit rename, type conversion and removal or leave all rows and the active revision unchanged', () => {
  const f = fixture();
  try {
    f.table.id = 'RENAMED';
    f.table.attributes.WebRenameFrom = 'ENTRIES';
    const value = f.table.fields[1]!;
    value.id = 'AMOUNT';
    value.type = 'INTEGER';
    value.size = 32;
    value.attributes.WebRenameFrom = 'VALUE';
    f.table.fields.pop();
    f.store.saveApplication(f.id, 1, f.definition);
    const inspect = () => f.store.planApplication(f.id, f.document.id);
    const first = inspect();
    expect(first.changes[0]?.differences.join(' ')).toMatch(/テーブル改名.*項目改名.*項目除去/);
    expect(first.changes[0]?.errors).toEqual([]);
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).toMatchObject({
      VALUE: '123',
      DROP_ME: 'archive',
    });
    f.db.prepare(`UPDATE ${q(f.name)} SET VALUE=?`).run('not convertible');
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: first.planToken,
        confirmDestructive: true,
      }),
    ).toThrow(/差分確認後/);
    const invalid = inspect();
    expect(invalid.changes[0]?.errors.length).toBeGreaterThan(0);
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: invalid.planToken,
        confirmDestructive: true,
      }),
    ).toThrow();
    expect(f.store.authorizationDefinition(f.id).revision).toBe(1);
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).toMatchObject({
      VALUE: 'not convertible',
      DROP_ME: 'archive',
    });
    f.db.prepare(`UPDATE ${q(f.name)} SET VALUE=?`).run('123');
    const valid = inspect();
    f.store.applyApplication(f.id, 2, f.document.id, {
      planToken: valid.planToken,
      confirmDestructive: true,
    });
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).toMatchObject({
      ID: 'X',
      AMOUNT: 123,
    });
    const archived = f.db
      .prepare("SELECT physical FROM xtea_schema_archives WHERE table_id='ENTRIES'")
      .get();
    expect(f.db.prepare(`SELECT * FROM ${q(String(archived?.physical))}`).get()).toMatchObject({
      VALUE: '123',
      DROP_ME: 'archive',
    });
  } finally {
    f.close();
  }
});

test('active module removal stops Driver only after session closure and an explicit confirmation; standalone creation does not republish Driver', async () => {
  const f = fixture();
  try {
    f.spare.tables = [newTable('UNRELATED', 'Unrelated')];
    f.spare.tables[0]!.fields = [{ ...newField('ID', 'Identifier'), nullable: false }];
    f.spare.tables[0]!.keys = [{ type: 'PK', fields: ['ID'] }];
    f.store.saveApplication(f.id, 1, f.definition);
    const archive = () => f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 2);
    const commitArchive = (token: string) =>
      f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 2, token, true);
    f.store.activeApplication(f.id);
    expect(() => commitArchive(archive().token)).toThrow(/セッションをすべて終了/);
    await f.store.endApplicationSession(f.id);
    commitArchive(archive().token);
    expect(f.store.application(f.id)).toMatchObject({
      revision: 2,
      activeRevision: null,
      activeDocument: null,
    });
    expect(() => f.store.activeApplication(f.id)).toThrow(/実行に適用/);
    const create = (token?: string) =>
      f.store.createEditorModule(f.id, f.document.id, f.table.id, 2, token);
    const planned = create();
    expect(() => physicalTable(f.db, f.document.id, f.table.id)).toThrow();
    expect(planned.physical).not.toBe(f.name);
    expect(create(planned.token).physical).toBe(planned.physical);
    expect(f.db.prepare(`SELECT VALUE FROM ${q(f.name)}`).get()).toMatchObject({ VALUE: '123' });
    expect(f.db.prepare(`SELECT * FROM ${q(planned.physical)}`).all()).toEqual([]);
    expect(f.store.application(f.id).activeRevision).toBeNull();
    expect(() => physicalTable(f.db, f.spare.id, 'UNRELATED')).toThrow();
  } finally {
    await f.store.closeExecutions();
    f.close();
  }
});

test('standalone nullable column append previews, rejects stale tokens and preserves the active revision', () => {
  const f = fixture();
  try {
    f.store.applyApplication(f.id, 1, f.spare.id);
    f.table.fields.push(newField('ADDED', 'Added'), {
      ...newField('FILLED', 'Filled'),
      nullable: false,
      attributes: { WebDefault: 'backfill' },
    });
    f.store.saveApplication(f.id, 1, f.definition);
    const alter = (token?: string) =>
      f.store.createEditorModule(f.id, f.document.id, f.table.id, 2, token, 'alter');
    const preview = alter();
    expect(preview.differences).toEqual([
      '追加: ADDED TEXT (NULL)',
      "追加: FILLED TEXT NOT NULL DEFAULT 'backfill'",
    ]);
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).not.toHaveProperty('ADDED');
    f.db.exec(`UPDATE ${q(f.name)} SET VALUE='preserved'`);
    expect(() => alter(preview.token)).toThrow('差分確認後');
    alter(alter().token);
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).toMatchObject({
      VALUE: 'preserved',
      ADDED: null,
      FILLED: 'backfill',
    });
    expect(f.store.inspectEditorSchema(f.id, f.document.id, 2).tables[0]?.differences).toEqual([]);
    expect(f.store.authorizationDefinition(f.id).document.id).toBe(f.spare.id);
    expect(() => alter()).toThrow('単独変更');
  } finally {
    f.close();
  }
});

test('standalone rename, removal and unique key migrate one stopped binding; the original module can be restored', () => {
  const f = fixture();
  try {
    f.store.applyApplication(f.id, 1, f.spare.id);
    f.table.fields = [
      f.table.fields[0]!,
      { ...f.table.fields[1]!, id: 'RENAMED', attributes: { WebRenameFrom: 'VALUE' } },
    ];
    f.table.keys.push({ type: 'SK', fields: ['RENAMED'] });
    f.store.saveApplication(f.id, 1, f.definition);
    const alter = (token?: string) =>
      f.store.createEditorModule(f.id, f.document.id, f.table.id, 2, token, 'alter');
    f.db.exec(`INSERT INTO ${q(f.name)} VALUES ('duplicate','123','other')`);
    expect(() => alter()).toThrow(/UNIQUE/);
    f.db.exec(`DELETE FROM ${q(f.name)} WHERE ID='duplicate'`);
    const preview = alter();
    expect(preview.differences.join('\n')).toMatch(
      /項目改名: VALUE → RENAMED[\s\S]*項目除去[\s\S]*キー・索引変更/,
    );
    expect(physicalTable(f.db, f.document.id, f.table.id)).toBe(f.name);
    const changed = alter(preview.token);
    expect(changed.physical).not.toBe(f.name);
    expect(f.db.prepare(`SELECT * FROM ${q(changed.physical)}`).get()).toEqual({
      ID: 'X',
      RENAMED: '123',
    });
    expect(() => f.db.exec(`INSERT INTO ${q(changed.physical)} VALUES ('Y','123')`)).toThrow(
      /UNIQUE/,
    );
    const restore = f.store
      .inspectEditorSchema(f.id, f.document.id, 2)
      .archives.find((row) => row.physical === f.name)!;
    expect(restore.restorable).toBe(false);
    const archive = f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 2);
    f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 2, archive.token);
    const recovery = f.store.changeEditorArchive(f.id, f.document.id, restore.id, 2, 'restore');
    f.store.changeEditorArchive(f.id, f.document.id, restore.id, 2, 'restore', recovery.token);
    expect(physicalTable(f.db, f.document.id, f.table.id)).toBe(f.name);
    expect(f.db.prepare(`SELECT * FROM ${q(f.name)}`).get()).toEqual({
      ID: 'X',
      VALUE: '123',
      DROP_ME: 'archive',
    });
    expect(f.store.authorizationDefinition(f.id).document.id).toBe(f.spare.id);
  } finally {
    f.close();
  }
});

test('standalone alteration refuses to conflate an existing column with SQLite row identity', () => {
  const f = fixture();
  try {
    f.store.applyApplication(f.id, 1, f.spare.id);
    f.table.fields.push({
      ...newField('NUM', 'Number'),
      type: 'INTEGER',
      size: 9,
      nullable: false,
      attributes: { Default: '123' },
    });
    f.store.saveApplication(f.id, 1, f.definition);
    const preview = f.store.createEditorModule(
      f.id,
      f.document.id,
      f.table.id,
      2,
      undefined,
      'alter',
    );
    f.store.createEditorModule(f.id, f.document.id, f.table.id, 2, preview.token, 'alter');
    f.table.keys[0] = { type: 'PK', fields: ['NUM'] };
    f.store.saveApplication(f.id, 2, f.definition);
    expect(() =>
      f.store.createEditorModule(f.id, f.document.id, f.table.id, 3, undefined, 'alter'),
    ).toThrow(/行IDの別名/);
    expect(f.db.prepare(`SELECT rowid, NUM FROM ${q(f.name)}`).get()).toEqual({
      rowid: 1,
      NUM: 123,
    });
  } finally {
    f.close();
  }
});

test('schema comparison proposes portable unmanaged indexes but never rewrites physical constraints', () => {
  const f = fixture();
  try {
    f.db.exec(`CREATE UNIQUE INDEX local_unique ON ${q(f.name)}(VALUE);
      CREATE INDEX local_order ON ${q(f.name)}(VALUE DESC, DROP_ME);
      CREATE INDEX local_nonbinary ON ${q(f.name)}(DROP_ME COLLATE NOCASE);
      CREATE INDEX local_partial ON ${q(f.name)}(DROP_ME) WHERE VALUE IS NOT NULL;
      CREATE INDEX local_expression ON ${q(f.name)}(length(DROP_ME));`);
    const result = f.store.inspectEditorSchema(f.id, f.document.id, 1).tables[0]!;
    expect(result.indexCorrections).toHaveLength(2);
    expect(result.indexCorrections).toEqual(
      expect.arrayContaining([
        { name: 'local_unique', type: 'SK', fields: ['VALUE'], descending: [false] },
        {
          name: 'local_order',
          type: 'XK',
          fields: ['VALUE', 'DROP_ME'],
          descending: [true, false],
        },
      ]),
    );
    expect(f.db.prepare(`PRAGMA index_list(${q(f.name)})`).all()).toHaveLength(6);
  } finally {
    f.close();
  }
});

test('direct physical drop is restricted to inactive managed bindings and preserves a verified checkpoint', () => {
  const f = fixture();
  try {
    const drop = (token?: string) =>
      f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 1, token, false, 'drop');
    expect(() => drop()).toThrow('有効な実行定義');
    f.store.applyApplication(f.id, 1, f.spare.id);
    const before = drop();
    expect(before).toMatchObject({ physical: f.name, mode: 'drop', count: 1 });
    f.db.exec(`UPDATE ${q(f.name)} SET VALUE='new'`);
    expect(() => drop(before.token)).toThrow('差分確認後');
    f.db.exec(`CREATE VIEW dependent AS SELECT VALUE FROM ${q(f.name)}`);
    expect(() => drop()).toThrow('ビュー');
    f.db.exec('DROP VIEW dependent');
    drop(drop().token);
    expect(
      f.db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE name=?`).get(f.name),
    ).toBeUndefined();
    expect(f.store.authorizationDefinition(f.id).document.id).toBe(f.spare.id);
    expect(f.store.inspectEditorSchema(f.id, f.document.id, 1).tables[0]?.creatable).toBe(true);
    expect(
      readdirSync(join(f.root, f.id, 'backups')).some((name) =>
        name.startsWith('before-module-drop-'),
      ),
    ).toBe(true);
  } finally {
    f.close();
  }
});

test('module-only removal requires active confirmation, detects DB changes, and archives an inactive binding without dropping physical objects', () => {
  const f = fixture();
  try {
    const archive = (token?: string) =>
      f.store.archiveEditorModule(f.id, f.document.id, f.table.id, 1, token);
    const active = archive();
    expect(active.deactivates).toBe(true);
    expect(() => archive(active.token)).toThrow(/明示的に確認/);
    f.store.applyApplication(f.id, 1, f.spare.id);
    f.db.exec(`CREATE VIEW keep_view AS SELECT ID, VALUE FROM ${q(f.name)}`);
    const plan = archive();
    expect(physicalTable(f.db, f.document.id, f.table.id)).toBe(plan.physical);
    f.db.exec(`UPDATE ${q(f.name)} SET VALUE='after preview'`);
    expect(() => archive(plan.token)).toThrow(/差分確認後/);
    archive(archive().token);
    expect(() => physicalTable(f.db, f.document.id, f.table.id)).toThrow(/適用されていない/);
    expect(f.db.prepare('SELECT * FROM keep_view').get()).toMatchObject({
      ID: 'X',
      VALUE: 'after preview',
    });
    expect(f.store.application(f.id).definition.documents[0]?.tables[0]?.id).toBe(f.table.id);
    expect(f.store.authorizationDefinition(f.id).document.id).toBe(f.spare.id);
    const [item] = f.store.inspectEditorSchema(f.id, f.document.id, 1).archives;
    const change = (action: 'restore' | 'drop', token?: string) =>
      f.store.changeEditorArchive(f.id, f.document.id, item!.id, 1, action, token);
    const restore = change('restore');
    expect(restore.count).toBe(1);
    expect(() => change('drop')).toThrow('ビュー');
    f.db.exec(`UPDATE ${q(f.name)} SET VALUE='new archived value'`);
    expect(() => change('restore', restore.token)).toThrow('差分確認後');
    change('restore', change('restore').token);
    expect(physicalTable(f.db, f.document.id, f.table.id)).toBe(plan.physical);
    expect(f.db.prepare('SELECT * FROM keep_view').get()).toMatchObject({
      VALUE: 'new archived value',
    });
    expect(f.store.inspectEditorSchema(f.id, f.document.id, 1).archives).toEqual([]);
    f.db.exec('DROP VIEW keep_view');
    archive(archive().token);
    const [next] = f.store.inspectEditorSchema(f.id, f.document.id, 1).archives;
    const drop = (token?: string) =>
      f.store.changeEditorArchive(f.id, f.document.id, next!.id, 1, 'drop', token);
    const deletion = drop();
    expect(deletion.count).toBe(1);
    drop(deletion.token);
    expect(
      f.db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(plan.physical),
    ).toBeUndefined();
    expect(f.store.authorizationDefinition(f.id).document.id).toBe(f.spare.id);
    expect(
      readdirSync(join(f.root, f.id, 'backups')).some((name) =>
        name.startsWith('before-module-archive-'),
      ),
    ).toBe(true);
  } finally {
    f.close();
  }
});
