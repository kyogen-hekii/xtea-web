import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newDocument, newField, newFunction, newTable, type AggregateWrite } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { compileFixedWhere } from './application-fixed-where';
import { bindSession, newRuntimeSession } from './application-session';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function expressionFixture() {
  const db = new DatabaseSync(':memory:');
  const document = newDocument('runtime', 'EXPR', '条件式');
  const table = newTable('RECORDS', '記録');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('FLAG', '印'), type: 'CHAR', size: 3 },
    { ...newField('TEXT', '文字列'), size: 500 },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('OTHER', '別の金額'), type: 'DECIMAL', size: 20, scale: 3 },
    { ...newField('ENABLED', '真偽'), type: 'BOOLEAN', size: 5 },
    { ...newField('VIRTUAL', '計算'), virtual: true },
  ];
  document.tables = [table];
  const session = newRuntimeSession(db, document, 1);
  session.attributes = { Cutoff: '2028-02-29', Minimum: '2', Text: "x' OR ID > 0 --" };
  bindSession(db, session, document);
  db.exec(
    'CREATE TABLE records (ID INTEGER, FLAG TEXT, TEXT TEXT, DAY TEXT, AMOUNT TEXT, OTHER TEXT, ENABLED TEXT)',
  );
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?,?)');
  insert.run(1, 'T  ', 'Alpha%_*?[x]', null, '-999999999999999999.12', '0.000', 'true');
  insert.run(2, '   ', 'alpha', '2028-02-29', '-0.00', '0.000', 'false');
  insert.run(3, 'F  ', "x' OR ID > 0 --", '2028-03-01', '999999999999999999.12', '1.000', 'true');
  insert.run(4, null, null, null, '999999999999999999.13', '2.000', null);
  const run = (text: string) => {
    const compiled = compileFixedWhere(db, table, text, 'r');
    return db
      .prepare('SELECT ID FROM records AS r WHERE ' + compiled.sql + ' ORDER BY ID')
      .all(...compiled.params)
      .map((row) => row.ID);
  };
  return { db, table, run, session };
}

test('fixed predicates preserve SQL precedence, null logic, CHAR padding, exact decimals and typed field comparisons', () => {
  const { db, run } = expressionFixture();
  try {
    expect(run("FLAG = 'T' OR ID >= 3 AND NOT (ID = 4)")).toEqual([1, 3]);
    expect(run("(FLAG = 'T' OR ID >= 3) AND ID != 3")).toEqual([1, 4]);
    expect(run("FLAG = ''")).toEqual([2]);
    expect(run("FLAG = '   '")).toEqual([2]);
    expect(run('FLAG IS NULL')).toEqual([4]);
    expect(run('FLAG = NULL')).toEqual([]);
    expect(run("FLAG <> 'T'")).toEqual([2, 3]);
    expect(run('NOT (FLAG = NULL)')).toEqual([]);
    expect(run('ID IN (1,3,NULL)')).toEqual([1, 3]);
    expect(run('ID NOT IN (1,NULL)')).toEqual([]);
    expect(run('records.id BETWEEN +002 AND 3')).toEqual([2, 3]);
    expect(run('ID NOT BETWEEN 2 AND 3')).toEqual([1, 4]);
    expect(run('AMOUNT > 999999999999999999.12')).toEqual([4]);
    expect(run('AMOUNT IN (0.00,999999999999999999.13)')).toEqual([2, 4]);
    expect(run('AMOUNT < OTHER')).toEqual([1]);
    expect(run('AMOUNT = OTHER')).toEqual([2]);
    expect(run('AMOUNT > ID')).toEqual([3, 4]);
    expect(run('ENABLED = TRUE')).toEqual([1, 3]);
    expect(run('ID >= -0')).toEqual([1, 2, 3, 4]);
  } finally {
    db.close();
  }
});

test('LIKE wildcards/escape and session attributes remain bound values even when they contain SQL syntax', () => {
  const { db, run } = expressionFixture();
  try {
    expect(run("TEXT LIKE 'Alpha%'")).toEqual([1]);
    expect(run("TEXT LIKE 'alpha%'")).toEqual([2]);
    expect(run("TEXT LIKE 'Alpha!%!_*?[x]' ESCAPE '!'")).toEqual([1]);
    expect(run("TEXT NOT LIKE 'alpha%'")).toEqual([1, 3]);
    expect(run("TEXT LIKE '_____'")).toEqual([2]);
    expect(run('FLAG = "T"')).toEqual([1]);
    expect(run("TEXT = 'x'' OR ID > 0 --'")).toEqual([3]);
    expect(run("TEXT = 'SESSION_ATTRIBUTE:Text'")).toEqual([3]);
    expect(run("DAY >= 'SESSION_ATTRIBUTE:Cutoff' AND ID >= SESSION_ATTRIBUTE:Minimum")).toEqual([
      2, 3,
    ]);
    expect(() => run("DAY >= 'SESSION_ATTRIBUTE:Missing'")).toThrow('初期化');
    expect(() => run('ID = USER_ATTRIBUTE:EmployeeNo')).toThrow('初期化');
  } finally {
    db.close();
  }
});

test('fixed USER_ATTRIBUTE uses named session attributes, not login properties, and stays parameterized', () => {
  const { db, run, session } = expressionFixture();
  try {
    session.user = { ID: '1', EmployeeNo: '1' };
    session.attributes.EmployeeNo = '2';
    session.attributes.Scope = "x' OR ID > 0 --";
    expect(run('ID = USER_ATTRIBUTE:EmployeeNo')).toEqual([2]);
    expect(run("TEXT = 'USER_ATTRIBUTE:Scope'")).toEqual([3]);
    expect(run('ID = SESSION_ATTRIBUTE:EmployeeNo')).toEqual([2]);
    delete session.attributes.EmployeeNo;
    expect(() => run('ID = USER_ATTRIBUTE:EmployeeNo')).toThrow('初期化');
    // A trusted identity is not a fallback for an absent fixed-where attribute.
  } finally {
    db.close();
  }
});

test('unsupported expressions never become executable SQL or lose a restrictive condition', () => {
  const { db, table } = expressionFixture();
  try {
    for (const expression of [
      'ID = 1; DELETE FROM records',
      'ID = 1 -- comment',
      'ID = 1 /* comment */',
      'ID IN (SELECT ID FROM records)',
      'ID = ABS(1)',
      'ID + 1 > 2',
      'ID = 1 OR',
      'ID IN ()',
      'ID BETWEEN 1 OR 2',
      'other.ID = 1',
      'VIRTUAL = 1',
      "TEXT = 'open",
      'ID = 1 UNION SELECT 2',
      'AMOUNT = TEXT',
      'ID LIKE 1',
      "TEXT LIKE 'a!' ESCAPE '!'",
      'ID = 1e2',
      'ID NOT = 1',
      '('.repeat(33) + 'ID = 1' + ')'.repeat(33),
    ])
      expect(() => compileFixedWhere(db, table, expression)).toThrow('固定検索条件');
    expect(() => compileFixedWhere(db, table, 'ID=1 '.repeat(4000))).toThrow('16000');
    expect(() => compileFixedWhere(db, table, Array(200).fill('ID=1').join(' OR '))).toThrow('512');
    expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()!.n).toBe(4);
  } finally {
    db.close();
  }
});

function setup(prefix = 'SCOPE', count = 60) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-fixed-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: prefix }).id;
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const table = document.tables[1]!;
  const list = newFunction(prefix + '_FILTERED', table, 'XF100');
  list.attributes = { FixedWhere: "OWNER = 'A' AND SEQ >= 10", OrderBy: 'SEQ(A)' };
  const edit = newFunction(prefix + '_FILTERED_EDIT', table, 'XF200');
  edit.attributes.FixedWhere = "OWNER = 'A' AND SEQ >= 10";
  document.functions.push(list, edit);
  document.functions[1]!.attributes.FixedWhere = "CODE = 'A'";
  document.functions[1]!.details[0]!.attributes.FixedWhere = "SEQ >= 10 OR OWNER = 'B'";
  document.functions[5]!.attributes.HeaderFixedWhere = "CODE = 'A'";
  document.functions[5]!.details[0]!.attributes.FixedWhere = "SEQ >= 10 AND LABEL <> 'closed'";
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
    });
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const insert = db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, prefix, table.id)) +
      ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
  );
  transaction(db, () => {
    for (const code of ['A', 'B'])
      for (let seq = 1; seq <= count; seq++)
        insert.run(2026, code.padEnd(8), seq, '行' + seq, '12.34');
  });
  db.close();
  return { store, id, root, definition };
}

test('fixed predicates precede totals and pagination and cannot be bypassed by search, parent OR, or direct record keys', () => {
  const { store, id } = setup('RENAMED');
  const first = store.applicationList(id, 'RENAMED_FILTERED', { readAll: true });
  expect(first.total).toBe(51);
  expect(first.records).toHaveLength(50);
  expect(first.records[0]!.key.SEQ).toBe('10');
  expect(
    store.applicationList(id, 'RENAMED_FILTERED', { offset: 50 }).records.map((row) => row.key.SEQ),
  ).toEqual(['60']);
  expect(
    store
      .applicationList(id, 'RENAMED_FILTERED', { search: '行1' })
      .records.every((row) => Number(row.key.SEQ) >= 10 && row.key.OWNER === 'A'),
  ).toBe(true);
  expect(store.applicationList(id, 'RENAMED_FILTERED', { search: "' OR 1=1 --" }).total).toBe(0);
  const key = { TENANT: '2026', CODE: 'A' };
  const detail = store.applicationDetail(id, 'RENAMED_INQUIRY', 'tasks', key, {});
  expect(detail.total).toBe(51);
  expect(detail.records.every((row) => row.key.OWNER === 'A')).toBe(true);
  expect(store.applicationList(id, 'RENAMED_INQUIRY', {}).total).toBe(1);
  expect(() => store.applicationRecord(id, 'RENAMED_INQUIRY', { ...key, CODE: 'B' })).toThrow(
    '見つかりません',
  );
  expect(() =>
    store.applicationDetail(id, 'RENAMED_INQUIRY', 'tasks', { ...key, CODE: 'B' }, {}),
  ).toThrow('見つかりません');
  expect(() =>
    store.applicationRecord(id, 'RENAMED_FILTERED_EDIT', { YEAR: '2026', OWNER: 'B', SEQ: '10' }),
  ).toThrow('見つかりません');
});

test('updates/deletes enforce the stored record scope; a valid update may leave the read condition', () => {
  const { store, id, definition } = setup('SCOPE', 12);
  const hidden = store.applicationRecord(id, 'SCOPE_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'B',
    SEQ: '10',
  });
  for (const operation of ['update', 'delete'] as const)
    expect(() =>
      store.writeApplicationRecord(id, 'SCOPE_FILTERED_EDIT', operation, {
        definitionRevision: 1,
        key: hidden.key,
        revision: hidden.revision,
        values: {},
      }),
    ).toThrow('見つかりません');
  expect(store.applicationRecord(id, 'SCOPE_TASK_EDIT', hidden.key).revision).toBe(hidden.revision);
  definition.documents[0]!.functions.at(-1)!.attributes.FixedWhere += " AND LABEL <> 'closed'";
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'SCOPE');
  const visible = store.applicationRecord(id, 'SCOPE_FILTERED_EDIT', { ...hidden.key, OWNER: 'A' });
  store.writeApplicationRecord(id, 'SCOPE_FILTERED_EDIT', 'update', {
    definitionRevision: 2,
    key: visible.key,
    revision: visible.revision,
    values: { LABEL: 'closed' },
  });
  expect(() => store.applicationRecord(id, 'SCOPE_FILTERED_EDIT', visible.key)).toThrow(
    '見つかりません',
  );
  expect(
    store.applicationRecord(id, 'SCOPE_TASK_EDIT', visible.key).values['SCOPE_TASK.LABEL'],
  ).toBe('closed');
});

test('header/detail BR scripts can initialize dynamic fixed conditions before the corresponding SQL read', () => {
  const { store, id, definition } = setup('DYNAMIC', 12);
  const fn = definition.documents[0]!.functions[1]!;
  fn.attributes.FixedWhere = "CODE = 'SESSION_ATTRIBUTE:Owner'";
  fn.scripts.push({
    id: 'owner',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "session.setAttribute('Owner', 'A');",
  });
  fn.details[0]!.attributes.FixedWhere = 'SEQ >= SESSION_ATTRIBUTE:Minimum';
  fn.details[0]!.scripts.push({
    id: 'minimum',
    name: '',
    event: 'BR',
    phase: '',
    attributes: { ReadScope: 'QUERY' },
    text: "session.setAttribute('Minimum', '10');",
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'DYNAMIC');
  expect(store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {}).total).toBe(
    3,
  );
});

test('XF310 header and detail predicates independently bound the atomic edit set and reject hidden row writes', () => {
  const { store, id } = setup('BATCH', 12);
  expect(store.applicationList(id, 'BATCH_BATCH', {}).total).toBe(1);
  expect(() =>
    store.applicationAggregate(id, 'BATCH_BATCH', { TENANT: '2026', CODE: 'B' }),
  ).toThrow('見つかりません');
  const current = store.applicationAggregate(id, 'BATCH_BATCH', { TENANT: '2026', CODE: 'A' });
  expect(current.rows.map((row) => row.key.SEQ)).toEqual(['10', '11', '12']);
  const write: AggregateWrite = {
    definitionRevision: 1,
    key: current.header.key,
    revision: current.revision,
    header: {},
    rows: current.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'closed' },
    })),
  };
  const hidden = store.applicationRecord(id, 'BATCH_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'A',
    SEQ: '1',
  });
  const forged = structuredClone(write);
  forged.header = { TITLE: '拒否される変更' };
  forged.rows.push({ operation: 'delete', key: hidden.key, revision: hidden.revision, values: {} });
  expect(() => store.writeApplicationAggregate(id, 'BATCH_BATCH', forged)).toThrow('属さない');
  expect(store.applicationAggregate(id, 'BATCH_BATCH', current.header.key).revision).toBe(
    current.revision,
  );
  store.writeApplicationAggregate(id, 'BATCH_BATCH', write);
  expect(store.applicationAggregate(id, 'BATCH_BATCH', current.header.key).rows).toHaveLength(0);
  expect(store.applicationRecord(id, 'BATCH_TASK_EDIT', hidden.key).revision).toBe(hidden.revision);
  expect(
    store.applicationRecord(id, 'BATCH_TASK_EDIT', { ...hidden.key, OWNER: 'B', SEQ: '10' }).values[
      'BATCH_TASK.LABEL'
    ],
  ).toBe('行10');
});
