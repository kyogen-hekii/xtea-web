import { test, expect } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newTable, newField, newFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const types = ['CHAR', 'VARCHAR', 'INTEGER', 'BIGINT', 'DECIMAL', 'DATE', 'TIME', 'TIMESTAMP'];
const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-column-value-reference.json', import.meta.url),
    'utf8',
  ),
);
function setup(
  mode: string,
  prefix = 'Columns',
  selection = false,
  detail = false,
  detailScript?: string,
) {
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
  if (selection) fn.attributes.ParmType = 'COLUMNS';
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
  if (detail) {
    const child = newFunction(prefix + '_Detail', table, 'XF000');
    child.table = '';
    child.scripts = [
      {
        id: 'numeric',
        name: 'numeric',
        event: 'execute',
        phase: '',
        attributes: {},
        text:
          detailScript ??
          `var n=instance.parmMap.get('${table.id}.F4');
        if(typeof n!=='number' || n!==1e18)throw new Error('numeric caller value is not boxed Double');
        instance.returnMap.put('VALUE',n);instance.returnMap.put('RETURN_TO','OUTER');`,
      },
    ];
    fn.attributes.DetailFunction = child.id;
    document.functions.push(child);
  }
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
  return { store, id, fn, table, physical, snapshot };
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

test.each(['initialize', 'read-null', 'read-value', 'set-null'])(
  'single-selection API keeps column type and virtual values: %s',
  async (mode) => {
    const f = setup(mode, 'Selected_' + mode.replace('-', '_'), true);
    const state = await f.store.startExecution(
      f.id,
      f.fn.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    const row = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner')
      .records[0]!;
    const done = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        selection: { key: row.key, revision: row.revision },
      },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    for (const [index, type] of types.entries()) {
      const source = f.table.id + '.F' + index;
      const native = original.binary.xf100ColumnValues.find(
        (entry: { type: string; mode: string }) => entry.type === type && entry.mode === mode,
      );
      expect(done.result?.[source], type + '/' + mode).toBe(native.value);
      if (mode === 'read-value' && type === 'DECIMAL')
        expect(row.replyValues?.[source]).toBe(native.input); // DB/display text remains exact.
    }
    expect(f.snapshot()[0]?.F4).toBe(
      mode === 'read-value' ? '999999999999999999.99' : mode === 'initialize' ? undefined : null,
    );
  },
);

test('a detail child receives a boxed numeric column without changing stored decimal text', async () => {
  const f = setup('read-value', 'NumericDetail', true, true);
  const state = await f.store.startExecution(
    f.id,
    f.fn.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    },
    'owner',
  );
  const row = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner')
    .records[0]!;
  const done = await f.store.replyExecution(
    f.id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: row.key, revision: row.revision },
    },
    'owner',
  );
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ VALUE: 1e18, RETURN_TO: 'OUTER' });
  expect(f.snapshot()[0]?.F4).toBe('999999999999999999.99');
});

test('XF100 Long retains boxed identity while ordinary JS arithmetic uses source Double coercion', async () => {
  const f = setup(
    'read-value',
    'ExactLong',
    true,
    true,
    `const n=instance.parmMap.get('ExactLong_Rows.F3');
     if (typeof n !== 'object' || String(n) !== '9007199254740993') throw Error('Long lost identity');
     instance.returnMap.put('COPIED',n);
     instance.returnMap.put('SUM',n+1);
     instance.returnMap.put('DIVIDED',n/2);
     instance.returnMap.put('GREATER',n>9007199254740992);
     instance.returnMap.put('RETURN_TO','OUTER');`,
  );
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  db.prepare('UPDATE ' + f.physical + ' SET F3=?').run('9007199254740993');
  db.close();
  const state = await f.store.startExecution(
    f.id,
    f.fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const row = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner')
    .records[0]!;
  expect(row.replyValues?.[f.table.id + '.F3']).toBe('9007199254740993');
  const done = await f.store.replyExecution(
    f.id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: row.key, revision: row.revision },
    },
    'owner',
  );
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({
    COPIED: { $xteaLong: '9007199254740993' },
    SUM: 9007199254740992,
    DIVIDED: 4503599627370496,
    GREATER: false,
  });
  const verify = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  expect(
    (
      verify.prepare('SELECT CAST(F3 AS TEXT) AS value FROM ' + f.physical).get() as {
        value: string;
      }
    ).value,
  ).toBe('9007199254740993');
  verify.close();
});

test('reference columns distinguish a NULL row, a missing row and a rule assignment across rows', async () => {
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
    transaction(db, () => {
      for (const [key, reference] of [
        ['A', 'P'],
        ['B', 'missing'],
        ['C', 'missing'],
        ['D', 'P'],
        ['E', null],
      ])
        insert.run(key!, reference ?? null);
    });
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
    fn.attributes.ParmType = 'COLUMNS';
    // The applied definition is a snapshot: update it through the same Web editor save/apply path.
    const updated = store.application(id);
    updated.definition.documents[0]!.functions[0]!.attributes.ParmType = 'COLUMNS';
    store.saveApplication(id, updated.revision, updated.definition);
    store.applyApplication(id, updated.revision + 1, document.id);
    const state = await store.startExecution(
      id,
      fn.id,
      {
        requestId: randomUUID(),
        definitionRevision: updated.revision + 1,
        parameters: {},
      },
      'owner',
    );
    const offered = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    const chosen = offered.records.find((record) => record.key.ID === 'C')!;
    const done = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        selection: { key: chosen.key, revision: chosen.revision },
      },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ 'owner.LABEL': 'fallback', 'owner.AMOUNT': '' });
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
