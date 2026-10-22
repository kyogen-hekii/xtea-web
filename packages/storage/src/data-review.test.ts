import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { RuleExecution, RuleScriptError } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

function definition(imported: boolean): ApplicationDefinition {
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Types',
      files: [
        {
          name: 'Types.xeaf',
          base64: Buffer.from(
            `<System ID="Types" Name="Types"><Table ID="Rows" Name="Rows"><Field ID="CODE" Name="Code" Type="CHAR" Size="12" Nullable="F"/><Field ID="TEXT" Name="Text" Type="CHAR" Size="30"/><Field ID="NOTE" Name="Note" Type="VARCHAR" Size="50"/><Key Type="PK" Fields="CODE"/></Table><Table ID="Empty" Name="Empty"><Field ID="ID" Name="ID" Type="VARCHAR" Size="10" Nullable="F"/><Key Type="PK" Fields="ID"/></Table><Function ID="Edit" Name="Edit" Type="XF200" PrimaryTable="Rows"><Field DataSource="Rows.CODE"/><Field DataSource="Rows.TEXT"/><Field DataSource="Rows.NOTE"/></Function></System>`,
          ).toString('base64'),
        },
      ],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = newDocument('runtime', 'Types', 'Types');
  const table = newTable('Rows', 'Rows');
  table.fields = [
    { ...newField('CODE', 'Code'), type: 'CHAR', size: 12, nullable: false },
    { ...newField('TEXT', 'Text'), type: 'CHAR', size: 30 },
    { ...newField('NOTE', 'Note'), size: 50 },
  ];
  table.keys = [{ type: 'PK', fields: ['CODE'] }];
  const empty = newTable('Empty', 'Empty');
  empty.fields = [{ ...newField('ID', 'ID'), size: 10, nullable: false }];
  empty.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table, empty];
  document.functions = [newFunction('Edit', table, 'XF200')];
  return { formatVersion: 2, documents: [document], mappings: [] };
}

function fixture(imported: boolean) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o07-review-')));
  const id = store.create({ name: 'Review types' }).id;
  const def = definition(imported);
  const document = def.documents[0]!;
  store.saveApplication(id, 0, def);
  store.applyApplication(id, 1, document.id);
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return JSON.stringify(
        db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all()
          .map((t) => {
            const statement = db.prepare('SELECT * FROM ' + q(String(t.name)) + ' ORDER BY rowid');
            statement.setReadBigInts(true);
            return [t.name, statement.all()];
          }),
        (_key, value) => (typeof value === 'bigint' ? String(value) : value),
      );
    } finally {
      db.close();
    }
  };
  return { store, id, def, document, snapshot };
}

for (const message of ['out of memory', 'stack overflow'])
  test(`RV03 ordinary guest Error(${message}) is not misclassified as engine exhaustion`, () => {
    const f = fixture(false);
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const rules = new RuleExecution(db, f.document);
    const script = (text: string) => [
      { id: 'probe', name: 'probe', event: 'LoginScript', phase: '', attributes: {}, text },
    ];
    try {
      expect(() => rules.run(script(`throw Error(${JSON.stringify(message)})`), 'probe')).toThrow(
        RuleScriptError,
      );
      expect(() => rules.run(script('var recovered=1;'), 'recovered')).not.toThrow();
    } finally {
      rules.close();
      db.close();
    }
  });

for (const imported of [false, true]) {
  test(`RV01 ${imported ? 'imported' : 'authored'} CHAR read, update-other-field and restart preserve Unicode suffixes and distinct keys`, () => {
    const f = fixture(imported);
    const table = f.document.tables[0]!;
    table.scripts = [
      {
        id: 'read',
        name: 'read',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: `if(Rows_CODE.value.indexOf('K')!==0 || Rows_CODE.value.length<2 || Rows_TEXT.value!=='日本e\\u0301\\u{2000b}\\u00a0\\u3000') throw Error('Unicode suffix lost in guest load');`,
      },
    ];
    f.store.saveApplication(f.id, 1, f.def);
    f.store.applyApplication(f.id, 2, f.document.id);
    const text = '日本e\u0301\u{2000b}\u00a0\u3000';
    const keys = ['K\u3000', 'K\u00a0', 'K\u00a0\u3000'];
    for (const code of keys) {
      const saved = f.store.writeApplicationRecord(f.id, 'Edit', 'create', {
        definitionRevision: 2,
        values: { CODE: code, TEXT: text, NOTE: 'before' },
      })!;
      expect(saved.key.CODE).toBe(code);
      const read = f.store.applicationRecord(f.id, 'Edit', saved.key);
      expect(read.values['Rows.CODE']).toBe(code);
      expect(read.values['Rows.TEXT']).toBe(text);
      f.store.writeApplicationRecord(f.id, 'Edit', 'update', {
        definitionRevision: 2,
        key: read.key,
        revision: read.revision,
        values: { CODE: code, TEXT: read.values['Rows.TEXT']!, NOTE: 'after' },
      });
    }
    const reopened = new ProjectStore(f.store.root);
    for (const code of keys) {
      const read = reopened.applicationRecord(f.id, 'Edit', { CODE: code });
      expect(read.values).toMatchObject({
        'Rows.CODE': code,
        'Rows.TEXT': text,
        'Rows.NOTE': 'after',
      });
    }
    expect(() => reopened.applicationRecord(f.id, 'Edit', { CODE: 'K' })).toThrow();
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      const rows = db
        .prepare(
          'SELECT CODE,TEXT,NOTE FROM ' +
            q(physicalTable(db, f.document.id, table.id)) +
            ' ORDER BY CODE',
        )
        .all();
      expect(rows).toEqual(
        keys
          .map((code) => ({ CODE: code.padEnd(12), TEXT: text.padEnd(30), NOTE: 'after' }))
          .sort((a, b) => (a.CODE < b.CODE ? -1 : 1)),
      );
    } finally {
      db.close();
    }
  });

  for (const type of ['DECIMAL', 'NUMERIC'])
    for (const [size, scale] of [
      [1, 2],
      [0, 0],
    ])
      test(`RV02 ${imported ? 'imported' : 'authored'} empty nullable ${type}(${size},${scale}) refuses apply without changing prior state`, () => {
        const f = fixture(imported);
        f.store.writeApplicationRecord(f.id, 'Edit', 'create', {
          definitionRevision: 1,
          values: { CODE: 'seed', TEXT: 'prior', NOTE: 'keep' },
        });
        const empty = f.document.tables.find((table) => table.id === 'Empty')!;
        f.store.saveApplication(f.id, 1, f.def);
        f.store.applyApplication(f.id, 2, f.document.id);
        // Lowercase field ID is legal in application metadata: never validate it
        // with the uppercase-only legacy-transfer identifier schema.
        empty.fields.push({
          ...newField('amount', 'Amount'),
          type,
          size: size!,
          scale: scale!,
          nullable: true,
        });
        f.store.saveApplication(f.id, 2, f.def);
        const before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.changes.flatMap((change) => change.errors).join()).toContain('小数の桁数定義');
        expect(() =>
          f.store.applyApplication(f.id, 3, f.document.id, {
            planToken: plan.planToken,
            confirmDestructive: true,
          }),
        ).toThrow('小数の桁数定義');
        expect(f.snapshot()).toBe(before);
        expect(new ProjectStore(f.store.root).application(f.id).activeRevision).toBe(2);
        expect(f.store.applicationRecord(f.id, 'Edit', { CODE: 'seed' }).values['Rows.TEXT']).toBe(
          'prior',
        );
        // A valid >31 scale belongs to application storage, not the transport's
        // scale ceiling. Its lowercase ID must remain accepted too.
        empty.fields.at(-1)!.size = 40;
        empty.fields.at(-1)!.scale = 35;
        f.store.saveApplication(f.id, 3, f.def);
        expect(
          f.store.planApplication(f.id, f.document.id).changes.flatMap((change) => change.errors),
        ).toEqual([]);
        f.store.applyApplication(f.id, 4, f.document.id);
        expect(f.store.application(f.id).activeRevision).toBe(4);
      });
}
