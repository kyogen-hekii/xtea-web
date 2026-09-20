import { test, expect } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newTable, newField, newFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const types = ['CHAR', 'VARCHAR', 'INTEGER', 'BIGINT', 'DECIMAL', 'DATE', 'TIME', 'TIMESTAMP'];
const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-column-value-reference.json', import.meta.url),
    'utf8',
  ),
);
function setup(mode: string, prefix = 'Columns') {
  const document = newDocument('runtime', prefix, '一覧のNULL');
  const table = newTable(prefix + '_Rows', '対象');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false },
    ...types.map((type, index) => ({
      ...newField('F' + index, type),
      type,
      size: type === 'DECIMAL' ? 20 : 40,
      scale: type === 'DECIMAL' ? 2 : 0,
      virtual: mode === 'initialize',
    })),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction(prefix + '_List', table, 'XF100');
  if (mode.startsWith('set'))
    fn.scripts = [
      {
        id: 'set',
        name: 'set',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: types
          .map((type, index) => {
            const value = original.binary.xf100ColumnValues.find(
              (x: { type: string; mode: string }) => x.type === type && x.mode === mode,
            ).input;
            return table.id + '_F' + index + '.value=' + JSON.stringify(value) + ';';
          })
          .join('\n'),
      },
    ];
  document.tables = [table];
  document.functions = [fn];
  document.menus = [{ id: 'menu', name: 'menu', functions: [fn.id] }];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-columns-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const physical = quote(physicalTable(db, document.id, table.id));
  const fields = table.fields.filter((field) => !field.virtual);
  const values = fields.map((field) =>
    field.id === 'ID'
      ? 'A'
      : mode.startsWith('read')
        ? original.binary.xf100ColumnValues.find(
            (x: { type: string; mode: string }) => x.type === field.type && x.mode === mode,
          ).input
        : null,
  );
  db.prepare(
    'INSERT INTO ' +
      physical +
      ' (' +
      fields.map((field) => quote(field.id)).join(',') +
      ') VALUES (' +
      fields.map(() => '?').join(',') +
      ')',
  ).run(
    ...values.map((value, index) =>
      value === '' && ['INTEGER', 'BIGINT'].includes(fields[index]!.type) ? null : value,
    ),
  );
  db.close();
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return db.prepare('SELECT * FROM ' + physical).all();
    } finally {
      db.close();
    }
  };
  return { store, id, fn, table, snapshot };
}

test.each([
  'initialize',
  'read-null',
  'read-empty',
  'set-null',
  'set-empty',
  'read-value',
  'set-value',
])('XF100 column returns retain original NULL/empty/trim behavior: %s', (mode) => {
  expect(original.binary.xf100ColumnValues).toEqual(original.pinned.xf100ColumnValues);
  const f = setup(mode);
  const before = f.snapshot();
  const page = f.store.applicationList(f.id, f.fn.id, {});
  expect(page.total).toBe(1);
  const values = page.records[0]!.replyValues!;
  for (const [index, type] of types.entries()) {
    const expected = original.binary.xf100ColumnValues.find(
      (x: { type: string; mode: string }) => x.type === type && x.mode === mode,
    );
    // The old Java Double loses precision; the Web decimal contract keeps the exact source.
    if (mode.endsWith('value') && type === 'DECIMAL') {
      expect(expected.replyText).toBe('1.0E18');
      expect(values[f.table.id + '.F' + index]).toBe(expected.input);
    } else expect(values[f.table.id + '.F' + index], type + '/' + mode).toBe(expected.replyText);
  }
  expect(f.snapshot()).toEqual(before);
});

test('reference columns distinguish a NULL row, a missing row and a rule assignment across rows', () => {
  const document = newDocument('runtime', 'References', '参照列のNULL');
  const owner = newTable('Owners', '参照先');
  owner.fields = [
    { ...newField('ID', '番号'), nullable: false },
    newField('LABEL', '名称'),
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 10, scale: 2 },
  ];
  owner.keys = [{ type: 'PK', fields: ['ID'] }];
  const table = newTable('Entries', '行');
  table.fields = [{ ...newField('ID', '番号'), nullable: false }, newField('OWNER', '参照先')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  table.references = [
    {
      id: 'owner',
      target: owner.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['LABEL', 'AMOUNT'],
      enforce: false,
      attributes: {},
    },
  ];
  const fn = newFunction('ReadReferences', table, 'XF100');
  fn.columns.push(
    ...['LABEL', 'AMOUNT'].map((field) => ({
      source: 'owner.' + field,
      caption: field,
      visible: true,
      options: '',
    })),
  );
  fn.scripts = [
    {
      id: 'before',
      name: 'before',
      event: 'AR',
      phase: 'BR(owner)',
      attributes: {},
      text: `if(Entries_ID.value==='C' || Entries_ID.value==='D') {
      owner_LABEL.value='fallback'; owner_AMOUNT.value=null;
    }`,
    },
  ];
  document.tables = [owner, table];
  document.functions = [fn];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-column-reference-')));
  const id = store.create({ name: 'References' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const rows = quote(physicalTable(db, document.id, table.id));
    const owners = quote(physicalTable(db, document.id, owner.id));
    db.prepare('INSERT INTO ' + owners + ' (ID,LABEL,AMOUNT) VALUES (?,?,?)').run('P', null, null);
    const insert = db.prepare('INSERT INTO ' + rows + ' (ID,OWNER) VALUES (?,?)');
    for (const [key, reference] of [
      ['A', 'P'],
      ['B', 'missing'],
      ['C', 'missing'],
      ['D', 'P'],
      ['E', null],
    ])
      insert.run(key!, reference ?? null);
    const before = db.prepare('SELECT * FROM ' + rows + ' ORDER BY ID').all();
    const page = store.applicationList(id, fn.id, {});
    expect(
      page.records.map((record) => [
        record.key.ID,
        record.replyValues!['owner.LABEL'],
        record.replyValues!['owner.AMOUNT'],
      ]),
    ).toEqual([
      ['A', '', '0.0'],
      ['B', '', '0'],
      ['C', 'fallback', ''],
      ['D', '', '0.0'],
      ['E', '', '0'],
    ]);
    expect(db.prepare('SELECT * FROM ' + rows + ' ORDER BY ID').all()).toEqual(before);
    expect(db.prepare('SELECT AMOUNT FROM ' + owners).get()?.AMOUNT).toBeNull();
  } finally {
    db.close();
  }
});

test('column rules observe normalized read NULLs while raw values remain unchanged', () => {
  const f = setup('read-null', 'Other');
  const definition = f.store.application(f.id).definition;
  const fn = definition.documents[0]!.functions[0]!;
  fn.scripts = [
    {
      id: 'observe',
      name: 'observe',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    if(${f.table.id}_F2.value!=='0' || ${f.table.id}_F4.value!=='0.0' || ${f.table.id}_F0.value!=='') throw new Error('wrong null sentinel');
  `,
    },
  ];
  f.store.saveApplication(f.id, 1, definition);
  f.store.applyApplication(f.id, 2, definition.documents[0]!.id);
  const before = f.snapshot();
  const page = f.store.applicationList(f.id, fn.id, {});
  expect(page.records[0]!.values[f.table.id + '.F2']).toBeNull();
  expect(page.records[0]!.values[f.table.id + '.F4']).toBeNull();
  expect(f.snapshot()).toEqual(before);
});
