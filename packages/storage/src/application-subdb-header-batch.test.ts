import { expect, test } from 'vitest';
import reference from '../../../docs/inventory/driver-sql-connections-1113a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { nativeConnectionCase, sqlRows } from '../../../tests/fixtures/o09-sql-connections';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction, type ExecutionState } from '@xtea/model';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { subDbPath } from './subdb';

function setup(mode: 'header' | 'detail' | 'both', correlatedViews = false) {
  const f = promptListFixture('Remote' + mode);
  f.document.editorSystem!.subDBs = [
    { id: 'HEAD', attributes: { ID: 'HEAD' } },
    { id: 'ROWS', attributes: { ID: 'ROWS' } },
  ];
  f.header.fields.push(newField('TITLE', 'Header title'));
  const title = {
    source: f.header.id + '.TITLE',
    caption: 'Header title',
    options: '',
    visible: true,
  };
  f.inquiry.fields.push(title);
  f.document.functions.find((fn) => fn.id === f.document.id + '_HeaderEdit')!.fields.push(title);
  const batch = newFunction(f.document.id + '_Batch', f.rows, 'XF110');
  f.document.functions.push(batch);
  f.start.scripts[0]!.text = `var pending=instance.createTableOperator('Insert','${f.lookup.id}');pending.setValueOf('ID',99);pending.setValueOf('TITLE','pending parent');pending.execute();instance.parmMap.put('ID','H');instance.callFunction('${f.inquiry.id}');`;
  f.rows.scripts.push({
    id: 'denyBU',
    name: '',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: "throw Error('REMOTE BU RULE RAN');",
  });
  const root = mkdtempSync(join(tmpdir(), 'i04-xf300-110-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Read-only inquiry' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const create = (suffix: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, f.document.id + suffix, 'create', {
      definitionRevision: 1,
      values,
    });
  create('_CodesEdit', {
    IDUSERKUBUN: 'STATE',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: 'Active',
    SQLIST: '1',
  });
  create('_HeaderEdit', { ID: 'H', TITLE: 'Local header' });
  create('_LookupEdit', { ID: '7', TITLE: 'Main reference' });
  create('_Edit', {
    ID: '1',
    OWNER: 'H',
    TERM: 'Local row',
    STATE: 'A',
    CHANNEL: 'beta',
    REF: '7',
  });
  const mainPath = join(store.root, id, 'data.sqlite3');
  const main = new DatabaseSync(mainPath);
  const headerShadow = physicalTable(main, f.document.id, f.header.id);
  const rowShadow = physicalTable(main, f.document.id, f.rows.id);
  const baseline = {
    header: main.prepare('SELECT * FROM ' + quote(headerShadow)).all(),
    rows: main.prepare('SELECT * FROM ' + quote(rowShadow)).all(),
  };
  main.close();
  const source = join(root, 'source.sqlite');
  const remote = new DatabaseSync(source);
  remote.exec(
    'CREATE TABLE remote_header(ID TEXT NOT NULL PRIMARY KEY,TITLE TEXT,PRIVATE TEXT); CREATE TABLE remote_rows(ID TEXT NOT NULL PRIMARY KEY,OWNER TEXT NOT NULL,TERM TEXT,STATE TEXT,CHANNEL TEXT,REF INTEGER,PRIVATE TEXT)',
  );
  remote
    .prepare('INSERT INTO remote_header VALUES(?,?,?)')
    .run('H'.padEnd(8), 'Snapshot header', 'hidden');
  remote
    .prepare('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,?)')
    .run('1'.padEnd(8), 'H'.padEnd(8), 'Snapshot row', 'A'.padEnd(8), 'beta', 7, 'hidden');
  if (correlatedViews) {
    remote
      .prepare('INSERT INTO remote_header VALUES(?,?,?)')
      .run('H2'.padEnd(8), 'Forbidden header', 'hidden');
    remote
      .prepare('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,?)')
      .run('2'.padEnd(8), 'H2'.padEnd(8), 'Forbidden row', 'A'.padEnd(8), 'beta', 7, 'hidden');
    remote.exec(
      'ALTER TABLE remote_header RENAME TO base_header; ALTER TABLE remote_rows RENAME TO base_rows; CREATE VIEW remote_header AS SELECT ID,TITLE FROM base_header; CREATE VIEW remote_rows AS SELECT ID,OWNER,TERM,STATE,CHANNEL,REF FROM base_rows',
    );
    const headerCondition = `EXISTS (SELECT 1 FROM ${f.rows.id} r WHERE r.OWNER=${f.header.id}.ID AND r.ID='1')`;
    const rowCondition = `EXISTS (SELECT 1 FROM ${f.header.id} h WHERE h.ID=${f.rows.id}.OWNER AND h.ID='H')`;
    f.inquiry.attributes.FixedWhere = headerCondition;
    f.document.functions.find(
      (fn) => fn.id === f.document.id + '_HeaderEdit',
    )!.attributes.FixedWhere = headerCondition;
    f.document.functions.find((fn) => fn.id === f.document.id + '_Edit')!.attributes.FixedWhere =
      rowCondition;
    f.rows.references[1]!.attributes = { Optional: 'T', FixedWhere: headerCondition };
    f.rows.references[1]!.displayFields = ['TITLE'];
    for (const [table, db, physical] of [
      [f.header, 'HEAD', 'base_header'],
      [f.rows, 'ROWS', 'base_rows'],
    ] as const)
      f.document.tables.push({
        ...structuredClone(table),
        id: table.id + '_Backing',
        name: table.name + ' backing',
        references: [],
        scripts: [],
        attributes: { DB: db, ModuleID: physical },
      });
  }
  remote.close();
  if (mode !== 'detail')
    f.header.attributes = {
      DB: 'HEAD',
      ModuleID: 'remote_header',
      ActiveWhere: 'bad inert',
      RangeKey: ';',
    };
  if (mode !== 'header')
    f.rows.attributes = {
      DB: 'ROWS',
      ModuleID: 'remote_rows',
      ActiveWhere: 'bad inert',
      RangeKey: ';',
    };
  store.saveApplication(id, 1, f.definition);
  const bindings = [];
  if (mode !== 'detail') bindings.push(store.bindSubDb(id, 'HEAD', source, f.document.id));
  if (mode !== 'header') bindings.push(store.bindSubDb(id, 'ROWS', source, f.document.id));
  const applied = store.applyApplication(id, 2, f.document.id, { confirmDestructive: true });
  expect(applied.activeRevision).toBe(2);
  const snapshots = bindings.map((binding) => join(store.root, id, subDbPath(binding)));
  const bytes = snapshots.map((path) => readFileSync(path));
  const untouched = () => {
    const db = new DatabaseSync(mainPath);
    try {
      expect(db.prepare('SELECT * FROM ' + quote(headerShadow)).all()).toEqual(baseline.header);
      expect(db.prepare('SELECT * FROM ' + quote(rowShadow)).all()).toEqual(baseline.rows);
      expect(snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      db.close();
    }
  };
  return { ...f, batch, store, id, mainPath, rowShadow, untouched };
}

test('RV-S30-1106B-04 correlated outer sub-DB views work through rawRecord, loadHeader, detail and reference reads', async () => {
  const f = setup('both', true);
  const row = f.store.applicationRecord(f.id, f.document.id + '_Edit', { ID: '1' });
  expect(row.values[f.rows.id + '.TERM']).toBe('Snapshot row');
  expect(row.values['owner.TITLE']).toBe('Snapshot header');
  expect(() => f.store.applicationRecord(f.id, f.document.id + '_Edit', { ID: '2' })).toThrow(
    'レコードが見つかりません',
  );
  const header = f.store.applicationRecord(f.id, f.document.id + '_HeaderEdit', { ID: 'H' });
  expect(header.values[f.header.id + '.TITLE']).toBe('Snapshot header');
  expect(() =>
    f.store.applicationRecord(f.id, f.document.id + '_HeaderEdit', { ID: 'H2' }),
  ).toThrow('レコードが見つかりません');
  const inquiry = f.store.applicationRecord(f.id, f.inquiry.id, { ID: 'H' });
  expect(inquiry.values[f.header.id + '.TITLE']).toBe('Snapshot header');
  expect(() => f.store.applicationRecord(f.id, f.inquiry.id, { ID: 'H2' })).toThrow(
    '見出しレコードが見つかりません',
  );
  const detail = f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {});
  expect(detail.records.map((item) => item.values[f.rows.id + '.TERM'])).toEqual(['Snapshot row']);
  const state = await f.store.startExecution(
    f.id,
    f.inquiry.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: { ID: 'H' } },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  f.untouched();
});

for (const mode of ['header', 'detail', 'both'] as const)
  test(
    'XF300 reads ' + mode + ' from the applied snapshot while preserving main shadows',
    async () => {
      const f = setup(mode);
      const page = f.store.applicationDetail(
        f.id,
        f.inquiry.id,
        'items',
        { ID: 'H' },
        { filters: '{"2":"beta"}' },
      );
      expect(page.records.map((row) => row.values[f.rows.id + '.TERM'])).toEqual([
        mode === 'header' ? 'Local row' : 'Snapshot row',
      ]);
      expect(page.records[0]!.values).not.toHaveProperty('PRIVATE');
      const state = await f.store.startExecution(
        f.id,
        f.inquiry.id,
        { requestId: randomUUID(), definitionRevision: 2, parameters: { ID: 'H' } },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      if (state.pending?.dialog.kind !== 'header') throw Error(JSON.stringify(state));
      expect(state.pending.dialog.header.values[f.header.id + '.TITLE']).toBe(
        mode === 'detail' ? 'Local header' : 'Snapshot header',
      );
      await f.store.cancelExecution(f.id, state.id, 'owner');
      f.untouched();
      f.store.unbindSubDb(f.id, mode === 'detail' ? 'ROWS' : 'HEAD', f.document.id);
      expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
        /サブDB/,
      );
    },
  );

test('nested XF300 snapshot reads survive the parent wait; cancellation rolls back only main work', async () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  const f = setup('both');
  const state = await f.store.startExecution(
    f.id,
    f.start.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header') throw Error(JSON.stringify(state));
  expect(state.pending.dialog.header.values[f.header.id + '.TITLE']).toBe('Snapshot header');
  const native = nativeConnectionCase('header-read-rollback');
  expect(state.pending.dialog.header.values[f.header.id + '.TITLE']).toBe(
    native.heldRead![0]!.TITLE,
  );
  const entries = Reflect.get(f.store, 'executions') as Map<string, { execution: object }>,
    owned = Reflect.get(entries.get(state.id)!.execution, 'db') as DatabaseSync;
  expect(
    sqlRows(
      owned
        .prepare(
          'SELECT ID,TITLE FROM ' +
            quote(physicalTable(owned, f.document.id, f.lookup.id)) +
            ' ORDER BY ID',
        )
        .all(),
      ['ID', 'TITLE'],
    ),
  ).toEqual(native.inside);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  await f.store.cancelExecution(f.id, state.id, 'owner');
  const db = new DatabaseSync(f.mainPath);
  try {
    const table = quote(physicalTable(db, f.document.id, f.lookup.id));
    expect(db.prepare('SELECT TITLE FROM ' + table + ' WHERE ID=99').get()).toBeUndefined();
    expect(
      sqlRows(db.prepare('SELECT ID,TITLE FROM ' + table + ' ORDER BY ID').all(), ['ID', 'TITLE']),
    ).toEqual(native.afterRollback);
  } finally {
    db.close();
  }
  f.untouched();
});

test('an unbound XF300 detail fails before a header read rule can run', async () => {
  const f = setup('both');
  f.header.scripts.push({
    id: 'mustNotRun',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "throw Error('HEADER RULE MUST NOT RUN');",
  });
  const db = new DatabaseSync(f.mainPath);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2').run(
    JSON.stringify(f.definition),
  );
  db.close();
  f.store.unbindSubDb(f.id, 'ROWS', f.document.id);
  expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
    /ROWS/,
  );
  f.untouched();
});

test('an unbound XF300 detail reference fails before a header read rule can run', () => {
  const f = setup('both');
  f.document.editorSystem!.subDBs.push({ id: 'MISSING', attributes: { ID: 'MISSING' } });
  f.lookup.attributes = { DB: 'MISSING', ModuleID: 'missing_lookup' };
  f.header.scripts.push({
    id: 'mustNotRun',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "throw Error('HEADER RULE MUST NOT RUN');",
  });
  const db = new DatabaseSync(f.mainPath);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2').run(
    JSON.stringify(f.definition),
  );
  db.close();
  expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
    /MISSING/,
  );
  f.untouched();
});

test('XF310 direct and transitive unbound references fail before header BR/BU', () => {
  const f = setup('header');
  f.header.attributes = {};
  f.document.editorSystem!.subDBs.push({ id: 'MISSING', attributes: { ID: 'MISSING' } });
  f.lookup.attributes = { DB: 'MISSING', ModuleID: 'missing_lookup' };
  f.inquiry.type = 'XF310';
  f.header.scripts.push({
    id: 'mustNotRun',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "throw Error('HEADER RULE MUST NOT RUN');",
  });
  const db = new DatabaseSync(f.mainPath);
  const save = () =>
    db
      .prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2')
      .run(JSON.stringify(f.definition));
  save();
  expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
    /MISSING/,
  );
  f.lookup.attributes = {};
  const nested = structuredClone(f.lookup);
  nested.id += '_Nested';
  nested.attributes = { DB: 'MISSING' };
  nested.references = [];
  f.document.tables.push(nested);
  f.lookup.references.push({
    id: 'nested',
    target: nested.id,
    alias: 'nested',
    fields: ['ID'],
    targetFields: ['ID'],
    displayFields: [],
    enforce: false,
    attributes: {},
  });
  save();
  expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
    /MISSING/,
  );
  f.lookup.references[0]!.target = 'Absent';
  save();
  expect(() => f.store.applicationDetail(f.id, f.inquiry.id, 'items', { ID: 'H' }, {})).toThrow(
    /参照先.*Absent/,
  );
  db.close();
  f.untouched();
});

test('XF310 remote details are refused before any header BR or BU rule while the owner remains unrouted', () => {
  const f = setup('detail');
  const aggregate = structuredClone(f.inquiry);
  aggregate.id = f.document.id + '_Aggregate';
  aggregate.type = 'XF310';
  aggregate.details = [aggregate.details[0]!];
  f.document.functions.push(aggregate);
  f.header.scripts.push({
    id: 'mustNotRun',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "throw Error('HEADER RULE MUST NOT RUN');",
  });
  const db = new DatabaseSync(f.mainPath);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2').run(
    JSON.stringify(f.definition),
  );
  db.close();
  expect(() => f.store.applicationAggregate(f.id, aggregate.id, { ID: 'H' })).toThrow(/ROWS/);
  f.untouched();
});

test('XF310 remote header owner is refused before header BR/BU', () => {
  const f = setup('header');
  const aggregate = {
    ...structuredClone(f.inquiry),
    id: f.document.id + '_Aggregate',
    type: 'XF310',
    details: [f.inquiry.details[0]!],
  };
  f.document.functions.push(aggregate);
  f.header.scripts.push({
    id: 'mustNotRun',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "throw Error('HEADER RULE MUST NOT RUN');",
  });
  const db = new DatabaseSync(f.mainPath);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2').run(
    JSON.stringify(f.definition),
  );
  db.close();
  expect(() => f.store.applicationAggregate(f.id, aggregate.id, { ID: 'H' })).toThrow(/HEAD/);
  f.untouched();
});

test('a remote incoming reference blocks main delete even when the local shadow is empty', () => {
  const f = setup('detail');
  const db = new DatabaseSync(f.mainPath);
  db.exec('DELETE FROM ' + quote(f.rowShadow));
  const beforeHistory = db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
  db.close();
  const edit = f.document.functions.find((fn) => fn.id === f.document.id + '_HeaderEdit')!;
  const record = f.store.applicationRecord(f.id, edit.id, { ID: 'H' });
  const request = { definitionRevision: 2, key: record.key, revision: record.revision, values: {} };
  expect(() => f.store.writeApplicationRecord(f.id, edit.id, 'delete', request)).toThrow(/参照/);
  f.header.scripts.push({
    id: 'denyBD',
    name: '',
    event: 'BD',
    phase: 'BR()',
    attributes: {},
    text: "throw Error('BD MUST NOT RUN');",
  });
  const update = new DatabaseSync(f.mainPath);
  update
    .prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2')
    .run(JSON.stringify(f.definition));
  update.close();
  f.store.unbindSubDb(f.id, 'ROWS', f.document.id);
  expect(() => f.store.writeApplicationRecord(f.id, edit.id, 'delete', request)).toThrow(/ROWS/);
  const after = new DatabaseSync(f.mainPath);
  try {
    expect(after.prepare('SELECT * FROM ' + quote(f.rowShadow)).all()).toEqual([]);
    expect(after.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(
      beforeHistory,
    );
    expect(
      after
        .prepare('SELECT * FROM ' + quote(physicalTable(after, f.document.id, f.header.id)))
        .all(),
    ).toHaveLength(1);
  } finally {
    after.close();
  }
});

function batch(state: ExecutionState) {
  if (state.pending?.dialog.kind !== 'batch') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}

test('a main XF310 can list and select a remote addition source with FixedWhere and inert S08 metadata', async () => {
  const f = rowAdditionFixture('RemoteAddition');
  f.document.editorSystem!.subDBs = [{ id: 'SOURCE', attributes: { ID: 'SOURCE' } }];
  const root = mkdtempSync(join(tmpdir(), 'i04-addition-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Remote addition source' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  store.writeApplicationRecord(id, f.dictionary.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { STATE: 'Y', DESCRIPTION: 'main category' },
  });
  const source = join(root, 'addition.sqlite');
  const remote = new DatabaseSync(source);
  remote.exec(
    'CREATE TABLE source_add(YEAR INTEGER NOT NULL,ACCOUNT TEXT NOT NULL,CODE TEXT NOT NULL,VER INTEGER NOT NULL,NAME TEXT,STATE TEXT,QTY TEXT,PRIVATE TEXT,PRIMARY KEY(YEAR,ACCOUNT,CODE,VER))',
  );
  const insert = remote.prepare('INSERT INTO source_add VALUES(?,?,?,?,?,?,?,?)');
  transaction(remote, () => {
    for (let i = 0; i < 4; i++)
      insert.run(
        2026,
        'A'.padEnd(8),
        ('P' + i).padEnd(8),
        i + 1,
        'Snapshot ' + i,
        i === 3 ? 'N' : 'Y',
        '12.50',
        'hidden',
      );
  });
  remote.close();
  f.source.attributes = {
    DB: 'SOURCE',
    ModuleID: 'source_add',
    ActiveWhere: "STATE='N'",
    RangeKey: ';',
  };
  store.saveApplication(id, 1, f.definition);
  const binding = store.bindSubDb(id, 'SOURCE', source, f.document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  const before = readFileSync(snapshot);
  store.applyApplication(id, 2, f.document.id, { confirmDestructive: true });
  let state = await store.startExecution(
    id,
    f.edit.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: f.key },
    'owner',
  );
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  const revision = state.pending.dialog.snapshot.revision;
  const reply = async (input: object) =>
    (state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    ));
  await reply({
    action: 'aggregateAddition',
    aggregateAddition: {
      key: f.key,
      revision,
      action: 'list',
      draft: { header: { ...f.key, TITLE: 'before' }, rows: [] },
      query: { offset: 0 },
    },
  });
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  const offer = state.pending.dialog.snapshot.rowAddition!;
  expect(offer.candidates?.map((item) => item.values[f.source.id + '.NAME'])).toEqual([
    'Snapshot 0',
    'Snapshot 1',
    'Snapshot 2',
  ]);
  await reply({
    action: 'aggregateAddition',
    aggregateAddition: {
      key: f.key,
      revision,
      action: 'select',
      offerId: offer.offerId,
      selections: offer.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
    },
  });
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  expect(state.pending.dialog.snapshot.rowAddition?.added).toHaveLength(1);
  await store.cancelExecution(id, state.id, 'owner');
  expect(readFileSync(snapshot)).toEqual(before);
  const main = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      main
        .prepare(
          'SELECT COUNT(*) AS n FROM ' + quote(physicalTable(main, f.document.id, f.detail.id)),
        )
        .get()!.n,
    ).toBe(0);
  } finally {
    main.close();
  }
});

test('XF110 grouped NEXT rejects a remote batch target before main-detail BU or numbering', async () => {
  const f = batchGroupingFixture('RemoteBatchTarget');
  f.document.editorSystem!.subDBs = [{ id: 'GROUP', attributes: { ID: 'GROUP' } }];
  const root = mkdtempSync(join(tmpdir(), 'i04-group-preflight-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Remote batch target' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const seeded = await store.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  f.table.scripts.push({
    id: 'forbiddenBU',
    name: '',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: "throw Error('DETAIL BU MUST NOT RUN');",
  });
  f.header.attributes = { DB: 'GROUP', ModuleID: 'source_batch' };
  store.saveApplication(id, 1, f.definition);
  const source = join(root, 'group.sqlite');
  const remote = new DatabaseSync(source);
  remote.exec(
    'CREATE TABLE source_batch(ID INTEGER PRIMARY KEY,TENANT TEXT NOT NULL,"GROUP" TEXT NOT NULL,COMMENT TEXT NOT NULL)',
  );
  remote.close();
  const binding = store.bindSubDb(id, 'GROUP', source, f.document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  const before = readFileSync(snapshot);
  store.applyApplication(id, 2, f.document.id, { confirmDestructive: true });
  const path = join(store.root, id, 'data.sqlite3');
  const inspect = () => {
    const db = new DatabaseSync(path);
    try {
      return {
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        numbers: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.numbers.id)))
          .all(),
        details: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
          .all(),
      };
    } finally {
      db.close();
    }
  };
  const baseline = inspect();
  let state = await store.startExecution(
    id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  if (batch(state).page === undefined)
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchQuery',
        query: { search: '', offset: 0, direction: 'asc', filters: '{}' },
      },
      'owner',
    );
  const dialog = batch(state),
    row = dialog.page!.records[0]!;
  const next = dialog.buttons.find((button) => button.action === 'NEXT')!;
  const result = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      action: 'batchButton',
      source: next.id,
      values: {},
      cancel: false,
      selections: [{ key: row.key, revision: row.revision }],
    },
    'owner',
  );
  expect(JSON.stringify(result)).toContain('GROUP');
  expect(JSON.stringify(result)).not.toContain('DETAIL BU MUST NOT RUN');
  if (result.status === 'waiting') await store.cancelExecution(id, result.id, 'owner');
  expect(inspect()).toEqual(baseline);
  expect(readFileSync(snapshot)).toEqual(before);
});

test('XF110 lists the real snapshot but rejects NEXT before BU rules or writes', async () => {
  const f = setup('detail');
  const listing = f.store.applicationList(f.id, f.batch.id, {});
  expect(listing.records.map((row) => row.values[f.rows.id + '.TERM'])).toEqual(['Snapshot row']);
  const state = await f.store.startExecution(
    f.id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  const dialog = batch(state);
  const row = dialog.page!.records[0]!;
  const next = dialog.buttons.find((button) => button.action === 'NEXT')!;
  const result = await f.store.replyExecution(
    f.id,
    state.id,
    {
      stepId: state.pending!.stepId,
      action: 'batchButton',
      source: next.id,
      values: {},
      cancel: false,
      selections: [{ key: row.key, revision: row.revision }],
    },
    'owner',
  );
  expect(JSON.stringify(result)).toContain('ROWS');
  expect(JSON.stringify(result)).not.toContain('REMOTE BU RULE RAN');
  if (result.status === 'waiting') await f.store.cancelExecution(f.id, result.id, 'owner');
  f.untouched();
});
