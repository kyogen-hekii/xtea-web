import { expect, test } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { newField } from '@xtea/model';
import {
  authoredApplyDefinition,
  importedApplyDefinition,
} from '../../../tests/fixtures/application-apply';
import { executionFixture } from '../../../tests/fixtures/execution';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import {
  applicationPlanToken,
  applyApplication,
  physicalTable,
  quoteIdentifier as q,
} from './application-store';

function setup(definition = authoredApplyDefinition()) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o02-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'O02' }).id;
  const document = definition.documents.find((doc) => doc.kind === 'runtime')!;
  store.saveApplication(id, 0, definition);
  const first = store.planApplication(id, document.id);
  store.applyApplication(id, 1, document.id, {
    planToken: first.planToken,
    confirmDestructive: true,
  });
  const file = join(root, id, 'data.sqlite3');
  const db = openDatabase(file);
  return { root, store, id, document, definition, file, db, close: () => db.close() };
}
function backupPaths(f: ReturnType<typeof setup>) {
  const directory = join(f.root, f.id, 'backups');
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() && entry.name.startsWith('before-apply-')
      ? [join(directory, entry.name, 'data.sqlite3')]
      : entry.name.endsWith('.sqlite3')
        ? [join(directory, entry.name)]
        : [],
  );
}
function snapshot(db: DatabaseSync) {
  return JSON.parse(
    JSON.stringify(
      {
        schema: db
          .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
          .all(),
        tables: db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all()
          .map((row) => {
            const statement = db.prepare('SELECT * FROM ' + q(String(row.name)));
            statement.setReadBigInts(true);
            return [row.name, statement.all()];
          }),
      },
      (_key, value) => (typeof value === 'bigint' ? String(value) : value),
    ),
  );
}
function rows(db: DatabaseSync, document: string, table: string) {
  return db.prepare('SELECT * FROM ' + q(physicalTable(db, document, table))).all();
}
function save(f: ReturnType<typeof setup>) {
  return f.store.saveApplication(f.id, f.store.application(f.id).revision, f.definition);
}
function apply(f: ReturnType<typeof setup>, confirmDestructive = true) {
  const plan = f.store.planApplication(f.id, f.document.id);
  return f.store.applyApplication(f.id, plan.revision, f.document.id, {
    planToken: plan.planToken,
    confirmDestructive,
  });
}

function seedAuthored(f: ReturnType<typeof setup>) {
  f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-02-29', TITLE: '記録日' },
  });
  f.store.writeApplicationRecord(f.id, 'ENTRY_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-02-29', SEQ: '7', NOTE: '全値\n🫖' },
  });
}

test('authored graph: inspect/cancel, explicit rename, required defaults, keys, removal archives and restart preserve all unrelated state', () => {
  const f = setup();
  try {
    seedAuthored(f);
    f.db.exec(
      "CREATE TABLE unrelated(id TEXT PRIMARY KEY, value BLOB) STRICT; INSERT INTO unrelated VALUES('keep',X'0001FF')",
    );
    f.store.putAsset(f.id, 0, {
      path: 'docs/note.txt',
      name: 'note.txt',
      kind: 'attachment',
      metadata: { owner: 'original' },
      mime: 'text/plain',
      base64: Buffer.from('attachment 🫖').toString('base64'),
    });
    const attachment = f.store.projectAsset(f.id, 'docs/note.txt');
    const beforeRows = rows(f.db, f.document.id, 'ENTRIES');
    const audit = f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    const tokens = f.db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
      .all();
    const parent = f.document.tables.find((table) => table.id === 'DAYS')!;
    parent.id = 'CALENDAR';
    parent.attributes.WebRenameFrom = 'DAYS';
    const child = f.document.tables[0]!;
    child.references[0]!.target = 'CALENDAR';
    const note = child.fields.find((field) => field.id === 'NOTE')!;
    note.id = 'TEXT';
    note.attributes.WebRenameFrom = 'NOTE';
    child.keys[1]!.fields = ['TEXT'];
    child.fields.push({
      ...newField('TAG', '分類'),
      nullable: false,
      attributes: { WebDefault: '保存済み' },
    });
    child.keys[0]!.fields = ['SEQ', 'DAY'];
    child.keys.push({ type: 'SK', fields: ['TEXT'] });
    for (const fn of f.document.functions) {
      if (fn.table === 'DAYS') fn.table = 'CALENDAR';
      for (const field of [...fn.fields, ...fn.columns, ...fn.filters])
        field.source = field.source
          .replace('DAYS.', 'CALENDAR.')
          .replace('ENTRIES.NOTE', 'ENTRIES.TEXT');
    }
    save(f);
    const savedSnapshot = snapshot(f.db);
    const plan = f.store.planApplication(f.id, f.document.id);
    expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
    expect(plan.changes.flatMap((change) => change.differences).join('\n')).toMatch(
      /テーブル改名[\s\S]*|項目改名/,
    );
    expect(snapshot(f.db)).toEqual(savedSnapshot); // inspect then cancel has no DB effect
    expect(rows(f.db, f.document.id, 'ENTRIES')).toEqual(beforeRows);
    expect(f.store.activeApplication(f.id).revision).toBe(1);
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, { planToken: plan.planToken }),
    ).toThrow('明示的に承認');
    expect(snapshot(f.db)).toEqual(savedSnapshot);
    f.store.applyApplication(f.id, 2, f.document.id, {
      planToken: plan.planToken,
      confirmDestructive: true,
    });
    expect(rows(f.db, f.document.id, 'ENTRIES')).toEqual([
      {
        DAY: '2028-02-29',
        SEQ: 7,
        TEXT: '全値\n🫖',
        TAG: '保存済み',
        UPDCOUNTER: beforeRows[0]!.UPDCOUNTER,
      },
    ]);
    expect(rows(f.db, f.document.id, 'CALENDAR')).toEqual([
      { DAY: '2028-02-29', TITLE: '記録日', UPDCOUNTER: 0 },
    ]);
    expect(f.db.prepare('SELECT * FROM unrelated').all()).toEqual([
      { id: 'keep', value: new Uint8Array([0, 1, 255]) },
    ]);
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(audit);
    expect(
      f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
    ).toEqual(tokens);
    expect(f.store.projectAsset(f.id, 'docs/note.txt')).toEqual(attachment);
    expect(f.store.application(f.id).definition.documents[1]).toEqual(f.definition.documents[1]);
    const restarted = new ProjectStore(f.root);
    expect(restarted.application(f.id).activeRevision).toBe(2);
    expect(restarted.activeApplication(f.id).document.attributes.Custom).toBe('保持するメタデータ');
    const beforeInvalidRemoval = snapshot(f.db);
    const invalidRemoval = structuredClone(f.definition);
    invalidRemoval.documents[0]!.tables = invalidRemoval.documents[0]!.tables.filter(
      (table) => table.id !== 'CALENDAR',
    );
    expect(() => f.store.saveApplication(f.id, 2, invalidRemoval)).toThrow(/参照/);
    expect(snapshot(f.db)).toEqual(beforeInvalidRemoval);
    // Remove child then parent together: no ordering-dependent drop or lost values.
    const expectedRemoved = rows(f.db, f.document.id, 'ENTRIES');
    f.document.tables = [];
    f.document.functions = [];
    save(f);
    apply(f);
    expect(
      f.db.prepare('SELECT * FROM xtea_table_bindings WHERE document=?').all(f.document.id),
    ).toEqual([]);
    const archive = f.db
      .prepare('SELECT * FROM xtea_schema_archives WHERE revision=3 AND table_id=?')
      .get('ENTRIES')!;
    expect(f.db.prepare('SELECT * FROM ' + q(String(archive.physical))).all()).toEqual(
      expectedRemoved,
    );
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(audit);
    expect(
      f.db.prepare('SELECT revision FROM xtea_definition_versions ORDER BY revision').all(),
    ).toEqual([{ revision: 1 }, { revision: 2 }, { revision: 3 }]);
    child.references = [];
    for (const field of child.fields) delete field.attributes.WebRenameFrom;
    f.document.tables = [child];
    save(f);
    apply(f);
    expect(rows(f.db, f.document.id, 'ENTRIES')).toEqual([]);
    const recreated = physicalTable(f.db, f.document.id, 'ENTRIES');
    expect(recreated).not.toBe(archive.physical);
    const insert = f.db.prepare('INSERT INTO ' + q(recreated) + '(DAY,SEQ,TEXT) VALUES (?,?,?)');
    insert.run('2028-03-01', 1, 'same');
    expect(() => insert.run('2028-03-01', 2, 'same')).toThrow(/UNIQUE/);
    expect(f.db.prepare('SELECT * FROM ' + q(String(archive.physical))).all()).toEqual(
      expectedRemoved,
    );
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(audit);
  } finally {
    f.close();
  }
});

test('explicit same-type field swaps require a new operation to repeat and archive all original values', () => {
  const definition = authoredApplyDefinition();
  const child = definition.documents[0]!.tables[0]!;
  child.fields.push({
    ...structuredClone(child.fields.find((field) => field.id === 'NOTE')!),
    id: 'OTHER',
    name: 'もう一つ',
  });
  const f = setup(definition);
  try {
    seedAuthored(f);
    f.db
      .prepare('UPDATE ' + q(physicalTable(f.db, f.document.id, child.id)) + ' SET OTHER=?')
      .run('second');
    const before = rows(f.db, f.document.id, child.id);
    const remap = () => {
      child.fields.find((field) => field.id === 'NOTE')!.attributes = {
        WebRenameFrom: 'OTHER',
        WebRenameOperation: randomUUID(),
      };
      child.fields.find((field) => field.id === 'OTHER')!.attributes = {
        WebRenameFrom: 'NOTE',
        WebRenameOperation: randomUUID(),
      };
    };
    remap();
    save(f);
    apply(f);
    expect(rows(f.db, f.document.id, child.id)).toEqual(
      before.map((row) => ({ ...row, NOTE: row.OTHER, OTHER: row.NOTE })),
    );
    apply(f);
    expect(rows(f.db, f.document.id, child.id)).toEqual(
      before.map((row) => ({ ...row, NOTE: row.OTHER, OTHER: row.NOTE })),
    );
    const archive = f.db
      .prepare('SELECT physical FROM xtea_schema_archives WHERE revision=2 AND table_id=?')
      .get(child.id)!;
    expect(f.db.prepare('SELECT * FROM ' + q(String(archive.physical))).all()).toEqual(before);
    remap();
    save(f);
    apply(f);
    expect(rows(f.db, f.document.id, child.id)).toEqual(before);
  } finally {
    f.close();
  }
});

test('occupied-target table rename chains/swaps are order-independent, replay-safe and keep indexes/data/history', () => {
  const f = setup();
  try {
    seedAuthored(f);
    const child = physicalTable(f.db, f.document.id, 'ENTRIES');
    const parent = physicalTable(f.db, f.document.id, 'DAYS');
    const childRows = rows(f.db, f.document.id, 'ENTRIES');
    const parentRows = rows(f.db, f.document.id, 'DAYS');
    const history = f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    const indexes = f.db
      .prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' ORDER BY name")
      .all();
    const rename = (mapping: Record<string, string>) => {
      const mapped = (id: string) => mapping[id] ?? id;
      for (const table of f.document.tables) {
        const from = table.id;
        table.id = mapped(from);
        table.attributes = {
          ...table.attributes,
          WebRenameFrom: from,
          WebRenameOperation: randomUUID(),
        };
        for (const ref of table.references) ref.target = mapped(ref.target);
      }
      for (const fn of f.document.functions) {
        fn.table = mapped(fn.table);
        for (const field of [...fn.fields, ...fn.columns]) {
          const [table, ...rest] = field.source.split('.');
          field.source = [mapped(table!), ...rest].join('.');
        }
      }
    };
    rename({ ENTRIES: 'DAYS', DAYS: 'CALENDAR' });
    save(f);
    apply(f);
    expect(physicalTable(f.db, f.document.id, 'DAYS')).toBe(child);
    expect(physicalTable(f.db, f.document.id, 'CALENDAR')).toBe(parent);
    expect(rows(f.db, f.document.id, 'DAYS')).toEqual(childRows);
    expect(rows(f.db, f.document.id, 'CALENDAR')).toEqual(parentRows);
    apply(f); // Re-inspecting/applying an already consumed source cannot move data again.
    expect(physicalTable(f.db, f.document.id, 'CALENDAR')).toBe(parent);
    rename({ DAYS: 'CALENDAR', CALENDAR: 'DAYS' });
    save(f);
    apply(f);
    expect(physicalTable(f.db, f.document.id, 'CALENDAR')).toBe(child);
    expect(physicalTable(f.db, f.document.id, 'DAYS')).toBe(parent);
    expect(rows(f.db, f.document.id, 'CALENDAR')).toEqual(childRows);
    expect(rows(f.db, f.document.id, 'DAYS')).toEqual(parentRows);
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
    expect(
      f.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' ORDER BY name").all(),
    ).toEqual(indexes);
    expect(f.db.prepare('SELECT * FROM xtea_schema_archives').all()).toEqual([]);
  } finally {
    f.close();
  }
});

test('imported definitions: bigint/decimal/binary/NULL conversions, default SQL and invalid boundaries retain complete state', () => {
  const f = setup(importedApplyDefinition());
  try {
    f.store.writeApplicationRecord(f.id, 'Maintain', 'create', {
      definitionRevision: 1,
      values: { SKU: 'A', QTY: '999999999999999999.12', PHOTO: 'AAH/', MEMO: null },
    });
    const sourceTree = f.document.sourceTree;
    const table = f.document.tables[0]!;
    const quantity = table.fields.find((field) => field.id === 'QTY')!;
    quantity.scale = 3;
    quantity.size = 21;
    table.fields.push({
      ...newField('LIMIT', '上限'),
      type: 'BIGINT',
      nullable: false,
      attributes: { Default: '((+9.223372036854775807e18))' },
    });
    table.fields.push({
      ...newField('DAY', '日付'),
      type: 'DATE',
      size: 10,
      nullable: false,
      attributes: { Default: "DATE '2028-02-29'" },
    });
    save(f);
    apply(f);
    const actual = f.db
      .prepare('SELECT SKU,QTY,PHOTO,MEMO FROM ' + q(physicalTable(f.db, f.document.id, table.id)))
      .get()!;
    // Read BIGINT without Number precision loss.
    const big = f.db.prepare(
      'SELECT "LIMIT" FROM ' + q(physicalTable(f.db, f.document.id, table.id)),
    );
    big.setReadBigInts(true);
    expect(big.get()!.LIMIT).toBe(9223372036854775807n);
    expect(
      f.db.prepare('SELECT DAY FROM ' + q(physicalTable(f.db, f.document.id, table.id))).get()!.DAY,
    ).toBe('2028-02-29');
    expect({ QTY: actual.QTY, PHOTO: actual.PHOTO, MEMO: actual.MEMO }).toEqual({
      QTY: '999999999999999999.120',
      PHOTO: new Uint8Array([0, 1, 255]),
      MEMO: null,
    });
    expect(f.store.application(f.id).definition.documents[0]!.sourceTree).toBe(sourceTree);
    expect(table.attributes.Unrecognized).toBe('keep');
    // Duplicate unique key and PK NULL changes both fail before publication.
    const physical = physicalTable(f.db, f.document.id, table.id);
    f.db
      .prepare('INSERT INTO ' + q(physical) + '(SKU,QTY,PHOTO,MEMO) VALUES(?,?,?,?)')
      .run('B', '999999999999999999.120', null, null);
    table.keys.push({ type: 'SK', fields: ['QTY'] });
    save(f);
    const invalid = snapshot(f.db);
    expect(
      f.store
        .planApplication(f.id, f.document.id)
        .changes.flatMap((c) => c.errors)
        .join(),
    ).toMatch(/ユニークキー/);
    expect(() => apply(f)).toThrow('ユニークキー');
    expect(snapshot(f.db)).toEqual(invalid);
    table.keys.pop();
    table.keys[0]!.fields = ['MEMO'];
    save(f);
    const nullPk = snapshot(f.db);
    expect(() => apply(f)).toThrow(/NULL/);
    expect(snapshot(f.db)).toEqual(nullPk);
    table.keys[0]!.fields = ['SKU'];
    quantity.scale = 1;
    save(f);
    const scale = snapshot(f.db);
    expect(() => apply(f)).toThrow(/小数桁/);
    expect(snapshot(f.db)).toEqual(scale);
    quantity.scale = 3;
    quantity.type = 'SMALLINT';
    save(f);
    const boundary = snapshot(f.db);
    expect(() => apply(f)).toThrow(/型・桁数|入力桁数/);
    expect(snapshot(f.db)).toEqual(boundary);
    expect(f.store.application(f.id).activeRevision).toBe(2);
    const backups = backupPaths(f);
    expect(backups).toHaveLength(2);
    const backup = openDatabase(backups[1]!);
    try {
      expect(backup.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok');
    } finally {
      backup.close();
    }
  } finally {
    f.close();
  }
});

test('plans reject concurrent draft/data/schema/constraint changes and atomically recheck after backup', () => {
  const f = setup();
  try {
    f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: '2028-01-01', TITLE: 'before' },
    });
    f.document.tables[1]!.fields[1]!.size = 100;
    save(f);
    const physical = physicalTable(f.db, f.document.id, 'DAYS');
    for (const mutation of [
      () => f.db.prepare('UPDATE ' + q(physical) + ' SET TITLE=?').run('changed'),
      () => f.db.exec('CREATE INDEX external_index ON ' + q(physical) + '(TITLE)'),
      () =>
        f.db.exec(
          'CREATE TRIGGER external_constraint BEFORE UPDATE ON ' +
            q(physical) +
            " BEGIN SELECT RAISE(ABORT,'blocked'); END",
        ),
    ]) {
      const plan = f.store.planApplication(f.id, f.document.id);
      mutation();
      const changed = snapshot(f.db);
      expect(() =>
        f.store.applyApplication(f.id, 2, f.document.id, {
          planToken: plan.planToken,
          confirmDestructive: true,
        }),
      ).toThrow(/差分確認後/);
      expect(snapshot(f.db)).toEqual(changed);
    }
    const plan = f.store.planApplication(f.id, f.document.id);
    const original = DatabaseSync.prototype.exec;
    let injected = false;
    let begins = 0;
    DatabaseSync.prototype.exec = function (sql) {
      if (!injected && sql === 'BEGIN IMMEDIATE' && ++begins === 2) {
        injected = true;
        f.db.exec('CREATE TABLE raced(value TEXT)');
      }
      return original.call(this, sql);
    };
    try {
      expect(() =>
        f.store.applyApplication(f.id, 2, f.document.id, {
          planToken: plan.planToken,
          confirmDestructive: true,
        }),
      ).toThrow('DBが変更');
    } finally {
      DatabaseSync.prototype.exec = original;
    }
    expect(injected).toBe(true);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    const stale = f.store.planApplication(f.id, f.document.id);
    save(f);
    const afterSave = snapshot(f.db);
    expect(() =>
      f.store.applyApplication(f.id, stale.revision, f.document.id, {
        planToken: stale.planToken,
        confirmDestructive: true,
      }),
    ).toThrow('版が変わっています');
    expect(snapshot(f.db)).toEqual(afterSave);
  } finally {
    f.close();
  }
});

test('late publication failure rolls back schema, all values, bindings, active and histories; backup restores the pre-apply checkpoint', () => {
  const f = setup();
  try {
    f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: '2028-01-01', TITLE: 'original' },
    });
    f.document.tables[1]!.fields[1]!.type = 'CHAR';
    f.document.tables[1]!.fields[1]!.size = 10;
    f.document.tables[0]!.fields.push({
      ...newField('ADDED', '追加'),
      nullable: false,
      attributes: { WebDefault: 'keep' },
    });
    save(f);
    f.db.exec(
      "CREATE TRIGGER fail_publish BEFORE UPDATE OF active ON xtea_application BEGIN SELECT RAISE(ABORT,'injected late failure'); END",
    );
    const before = snapshot(f.db);
    const plan = f.store.planApplication(f.id, f.document.id);
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: plan.planToken,
        confirmDestructive: true,
      }),
    ).toThrow('injected late failure');
    expect(snapshot(f.db)).toEqual(before);
    expect(new ProjectStore(f.root).application(f.id).activeRevision).toBe(1);
    const recovered = backupPaths(f).map((file) => openDatabase(file));
    try {
      expect(recovered.some((db) => JSON.stringify(snapshot(db)) === JSON.stringify(before))).toBe(
        true,
      );
    } finally {
      recovered.forEach((db) => db.close());
    }
    f.db.exec('DROP TRIGGER fail_publish');
    apply(f);
    expect(rows(f.db, f.document.id, 'DAYS')[0]!.TITLE).toBe('original  ');
    expect(f.store.application(f.id).activeRevision).toBe(2);
  } finally {
    f.close();
  }
});

test('retained parent/child input waits reject draft/apply before mutation and keep the original immutable fields and rules', async () => {
  const model = executionFixture('Frozen');
  const f = setup(model.definition);
  try {
    model.child.scripts[0]!.text = "throw Error('replacement must not run')";
    model.table.fields.push(newField('NEW', '下書きだけ'));
    f.store.saveApplication(f.id, 1, model.definition);
    const plan = f.store.planApplication(f.id, model.document.id);
    const first = await f.store.startExecution(
      f.id,
      model.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(first.status, first.error).toBe('waiting');
    expect(() =>
      f.store.applyApplication(f.id, 2, model.document.id, {
        planToken: plan.planToken,
        confirmDestructive: true,
      }),
    ).toThrow('入力待ち');
    expect(() => f.store.saveApplication(f.id, 2, model.definition)).toThrow('入力待ち');
    const child = await f.store.replyExecution(
      f.id,
      first.id,
      { stepId: first.pending!.stepId, choice: 0, cancel: false, values: {} },
      'owner',
    );
    expect(child.pending!.dialog.title).toBe('更新内容');
    expect(rows(f.db, model.document.id, model.table.id)).toEqual([]);
    const result = await f.store.replyExecution(
      f.id,
      first.id,
      { stepId: child.pending!.stepId, cancel: false, values: { '0': '7', '1': 'original child' } },
      'owner',
    );
    expect(result.status, result.error).toBe('completed');
    expect(rows(f.db, model.document.id, model.table.id)).toEqual([
      { ID: 1, COUNT: 7, NOTE: 'original child', UPDCOUNTER: 0 },
    ]);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect(f.store.application(f.id).revision).toBe(2);
  } finally {
    f.close();
  }
}, 20000);

test('valid composite PK and exact decimal/integer boundary conversions are applied; one out-of-range value rejects the entire migration', () => {
  const f = setup(importedApplyDefinition());
  try {
    for (const [SKU, QTY] of [
      ['low', '-32768.00'],
      ['high', '32767.00'],
    ])
      f.store.writeApplicationRecord(f.id, 'Maintain', 'create', {
        definitionRevision: 1,
        values: { SKU: SKU!, QTY: QTY!, PHOTO: null, MEMO: SKU! },
      });
    const table = f.document.tables[0]!;
    const quantity = table.fields.find((field) => field.id === 'QTY')!;
    quantity.type = 'SMALLINT';
    quantity.scale = 0;
    quantity.size = 5;
    table.keys[0]!.fields = ['QTY', 'SKU'];
    save(f);
    apply(f);
    expect(
      rows(f.db, f.document.id, table.id).map(({ SKU, QTY, PHOTO, MEMO, UPDCOUNTER }) => ({
        SKU,
        QTY,
        PHOTO,
        MEMO,
        UPDCOUNTER,
      })),
    ).toEqual([
      { SKU: 'low', QTY: -32768, PHOTO: null, MEMO: 'low', UPDCOUNTER: 0 },
      { SKU: 'high', QTY: 32767, PHOTO: null, MEMO: 'high', UPDCOUNTER: 0 },
    ]);
    quantity.type = 'BIGINT';
    save(f);
    apply(f);
    const physical = physicalTable(f.db, f.document.id, table.id);
    f.db.prepare('UPDATE ' + q(physical) + ' SET QTY=32768 WHERE SKU=?').run('high');
    quantity.type = 'SMALLINT';
    save(f);
    const before = snapshot(f.db);
    expect(() => apply(f)).toThrow(/型・桁数/);
    expect(snapshot(f.db)).toEqual(before);
    expect(new ProjectStore(f.root).application(f.id).activeRevision).toBe(3);
  } finally {
    f.close();
  }
});

test('numbering lineage, all journal events, counters, audit and assets survive apply and the paired pre-apply backup', async () => {
  const model = numberingFixture('NumberedApply');
  const f = setup(model.definition);
  try {
    const physical = physicalTable(f.db, model.document.id, model.numbers.id);
    f.db
      .prepare(
        'INSERT INTO ' +
          q(physical) +
          '(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,?,?,?,?)',
      )
      .run('PLAIN'.padEnd(16), 41, 4, 'N', 'F');
    const result = await f.store.startExecution(
      f.id,
      model.launch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'number-owner',
    );
    expect(result.status, result.error).toBe('completed');
    const numbers = rows(f.db, model.document.id, model.numbers.id);
    expect(numbers[0]!.NRCURRENT).toBe(42);
    const log = new DatabaseSync(f.file + '.numbers');
    const journal = snapshot(log);
    log.close();
    model.rows.fields.push(newField('EXTRA', '追加'));
    f.store.saveApplication(f.id, 1, model.definition);
    const before = snapshot(f.db);
    const plan = f.store.planApplication(f.id, model.document.id);
    f.store.applyApplication(f.id, 2, model.document.id, {
      planToken: plan.planToken,
      confirmDestructive: true,
    });
    expect(rows(f.db, model.document.id, model.numbers.id)).toEqual(numbers);
    const after = new DatabaseSync(f.file + '.numbers');
    try {
      expect(snapshot(after)).toEqual(journal);
    } finally {
      after.close();
    }
    let found = false;
    for (const file of backupPaths(f)) {
      const db = openDatabase(file);
      try {
        if (JSON.stringify(snapshot(db)) !== JSON.stringify(before)) continue;
        const sidecar = new DatabaseSync(file + '.numbers');
        try {
          expect(snapshot(sidecar)).toEqual(journal);
          found = true;
        } finally {
          sidecar.close();
        }
      } finally {
        db.close();
      }
    }
    expect(found).toBe(true);
  } finally {
    f.close();
  }
}, 20000);

test('external connections and unowned physical constraints are visible blockers, never silently dropped or normalized', () => {
  const f = setup();
  try {
    const physical = physicalTable(f.db, f.document.id, 'DAYS');
    f.db.exec(
      'ALTER TABLE ' +
        q(physical) +
        " ADD COLUMN extension TEXT CHECK(extension IS NULL OR extension='keep')",
    );
    // Changing SQL NOT NULL still requires reconstruction; widening alone does not.
    f.document.tables[1]!.fields[1]!.nullable = false;
    save(f);
    const before = snapshot(f.db);
    const plan = f.store.planApplication(f.id, f.document.id);
    expect(plan.changes.flatMap((change) => change.errors).join()).toMatch(/管理外の物理CHECK/);
    expect(() => apply(f)).toThrow(/管理外の物理CHECK/);
    expect(snapshot(f.db)).toEqual(before);
    const external = {
      ...f.document.tables[1]!,
      id: 'REMOTE',
      attributes: { DB: 'external-provider' },
    };
    f.document.tables = [external];
    f.document.functions = [];
    save(f);
    const externalBefore = snapshot(f.db);
    expect(
      f.store
        .planApplication(f.id, f.document.id)
        .changes.flatMap((change) => change.errors)
        .join(),
    ).toMatch(/サブDB.*external-provider/);
    expect(() => apply(f)).toThrow(/サブDB.*external-provider/);
    expect(snapshot(f.db)).toEqual(externalBefore);
  } finally {
    f.close();
  }
});

// Exercise the low-level publication boundary without an HTTP/session wrapper.
test('invalid definitions cannot be published even with a fresh physical snapshot token', () => {
  const f = setup();
  try {
    const duplicate = structuredClone(f.definition);
    duplicate.documents[0]!.tables[0]!.fields[1]!.type = 'HYPOTHETICAL';
    f.store.saveApplication(f.id, 1, duplicate);
    const before = snapshot(f.db);
    expect(() =>
      applyApplication(f.db, f.definition, 2, f.document.id, join(f.root, f.id), {
        planToken: applicationPlanToken(f.db, 2, f.document.id),
        confirmDestructive: true,
      }),
    ).toThrow(/未対応/);
    expect(snapshot(f.db)).toEqual(before);
    const invalidFunction = structuredClone(f.definition);
    invalidFunction.documents[0]!.functions[0]!.table = 'MISSING';
    f.store.saveApplication(f.id, 2, invalidFunction);
    const functionBefore = snapshot(f.db);
    expect(f.store.planApplication(f.id, f.document.id).blockingIssues.length).toBeGreaterThan(0);
    expect(() => apply(f)).toThrow(/テーブル/);
    expect(snapshot(f.db)).toEqual(functionBefore);
    expect(f.store.application(f.id).activeRevision).toBe(1);
  } finally {
    f.close();
  }
});
