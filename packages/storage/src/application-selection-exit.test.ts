import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  executeQuerySchema,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-selection-exit-reference.json', import.meta.url),
    'utf8',
  ),
);

function setup(parmType: string, alternate = false, detail = false) {
  const prefix = alternate ? 'Other' : 'Exit';
  const document = newDocument('runtime', prefix, '一覧の終了');
  const table = newTable(prefix + '_Rows', '対象');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false },
    newField('LABEL', '名称'),
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 10, scale: 2 },
    ...(alternate ? [newField('ALT', '代替キー')] : []),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const pending = newTable(prefix + '_Pending', '親の先行変更');
  pending.fields = [{ ...newField('ID', '番号'), type: 'INTEGER', nullable: false }];
  pending.keys = [{ type: 'PK', fields: ['ID'] }];
  const list = newFunction(prefix + '_List', table, 'XF100');
  list.attributes = {
    ParmType: parmType,
    OrderBy: 'AMOUNT',
    ...(alternate ? { KeyFields: 'ALT' } : {}),
  };
  // Keys and ordering fields still belong to COLUMNS when they have no explicit column.
  list.columns = list.columns.filter((column) => column.source === table.id + '.LABEL');
  list.scripts = [
    {
      id: 'read',
      name: 'read',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `${table.id}_ID.value='rule changed'; ${table.id}_LABEL.value=null; ${alternate ? table.id + "_ALT.value='changed alternate';" : ''}`,
    },
  ];
  const root = newFunction(prefix + '_Start', table, 'XF000');
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var op=instance.createTableOperator('Insert','${pending.id}'); op.setValueOf('ID',7); op.execute();
    instance.callFunction('${list.id}');
    instance.rollback();
  `,
    },
  ];
  document.tables = [table, pending];
  document.functions = [root, list];
  if (detail) {
    const child = newFunction(prefix + '_Detail', table, 'XF000');
    child.table = '';
    child.scripts = [
      {
        id: 'detail',
        name: 'detail',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.returnMap.put('SEEN_ID', instance.parmMap.get('ID'));
        instance.returnMap.put('SEEN_ADDITIONAL', instance.parmMap.get('EXTRA'));
        instance.returnMap.put('SEEN_CONTEXT', instance.parmMap.get('CONTEXT'));
        instance.returnMap.put('RETURN_MESSAGE', 'detail returned');
        if(instance.parmMap.get('CHILD_CODE'))
          instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE'));
        if(instance.parmMap.get('CHILD_ROUTE'))
          instance.returnMap.put('RETURN_TO', instance.parmMap.get('CHILD_ROUTE'));
        if(instance.parmMap.get('CHILD_WRITE')){
          var op=instance.createTableOperator('Insert','${pending.id}');
          op.setValueOf('ID',8);op.execute();
        }
        if(instance.parmMap.get('CHILD_THROW'))throw new Error('detail exception');`,
      },
    ];
    document.functions.push(child);
    list.attributes.DetailFunction = child.id;
    list.attributes.ParmAdditional = 'EXTRA:fixed;CONTEXT:overwritten;EMPTY:;BAD:a:b';
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-selection-exit-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const rows = quote(physicalTable(db, document.id, table.id));
  db.prepare(
    'INSERT INTO ' + rows + (alternate ? ' (ID,ALT) VALUES (?,?)' : ' (ID) VALUES (?)'),
  ).run(...(alternate ? ['A', ' alt '] : ['A']));
  db.close();
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return db
        .prepare('SELECT ID FROM ' + quote(physicalTable(db, document.id, pending.id)))
        .all();
    } finally {
      db.close();
    }
  };
  const start = (direct = false, parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      direct ? list.id : root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {
          CONTEXT: 'keep',
          RETURN_TO: 'ROOT',
          DISABLED_BUTTON_LIST: '1,2',
          ...parameters,
        },
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const query = (state: ExecutionState) =>
    store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  return { store, id, table, list, start, reply, query, snapshot };
}

test.each(['KEYS', 'COLUMNS'])(
  'single selection and close preserve original maps and child commits: %s',
  async (parmType) => {
    expect(original.binary.xf100SingleSelectionExits).toEqual(
      original.pinned.xf100SingleSelectionExits,
    );
    for (const action of ['row', 'close']) {
      const f = setup(parmType);
      const state = await f.start();
      const row = f.query(state).records[0]!;
      expect(f.snapshot()).toEqual([]);
      const input =
        action === 'close'
          ? { cancel: true }
          : {
              selection: { key: row.key, revision: row.revision },
              values: { ID: 'forged', [f.table.id + '.ID']: 'forged' },
            };
      const done = await f.reply(state, input);
      expect(done.status, done.error).toBe('completed');
      const evidence = original.binary.xf100SingleSelectionExits.find(
        (item: { parmType: string; action: string }) =>
          item.parmType === parmType && item.action === action,
      );
      const mapped = Object.fromEntries(
        Object.entries(done.result!).map(([key, value]) => [
          key.replace(f.table.id + '.', 'ROWS.'),
          value,
        ]),
      );
      expect(mapped).toEqual(evidence.returnMap);
      expect(done.commits).toBe(1);
      expect(f.snapshot()).toEqual(evidence.afterRollback);
      expect(await f.reply(state, input)).toEqual(done);
      expect(f.snapshot()).toEqual(evidence.afterRollback);
    }
  },
);

test('an empty selection cannot commit, and whole-execution cancellation rolls back the pending parent', async () => {
  const f = setup('KEYS');
  const state = await f.start();
  f.query(state);
  expect(() => f.reply(state, {})).toThrow('選び直し');
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  expect(f.snapshot()).toEqual([]);
  const cancelled = await f.store.cancelExecution(f.id, state.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.commits).toBe(0);
  expect(f.snapshot()).toEqual([]);
});

test('imported and renamed XF100 definition selects through the same retained execution', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-single-')));
  const prefix = 'Unrelated_42';
  const file = {
    name: 'renamed.xeaf',
    base64: Buffer.from(`<?xml version="1.0"?><System Name="Renamed">
    <Table ID="${prefix}_TABLE" Name="Records"><Field ID="PART" Name="Part" Type="VARCHAR" Size="20" Nullable="F"/><Field ID="SEQ" Name="Sequence" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="PART;SEQ"/></Table>
    <Function ID="${prefix}_LIST" Name="Choices" Type="XF100" PrimaryTable="${prefix}_TABLE" ParmType="KEYS"/>
  </System>`).toString('base64'),
  };
  const id = store.importLegacy({ name: 'Imported selection', files: [file] }).id;
  const imported = store.application(id);
  const doc = imported.definition.documents[0]!;
  store.saveApplication(id, imported.revision, imported.definition);
  store.applyApplication(id, imported.revision + 1, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, doc.id, prefix + '_TABLE')) +
      ' (PART, SEQ) VALUES (?, ?)',
  ).run('key', 7);
  db.close();
  const state = await store.startExecution(
    id,
    prefix + '_LIST',
    {
      requestId: randomUUID(),
      definitionRevision: imported.revision + 1,
      parameters: {},
    },
    'owner',
  );
  const row = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner').records[0]!;
  const done = await store.replyExecution(
    id,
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
  expect(done.result).toMatchObject({ PART: 'key', SEQ: '7', RETURN_CODE: '00' });
});

test.each(['KEYS', 'COLUMNS'])(
  'direct XF100 row reply is the same read-key/rule-column map as a nested list: %s',
  async (parmType) => {
    const f = setup(parmType, true);
    const state = await f.start(true);
    const row = f.query(state).records[0]!;
    const done = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('00');
    if (parmType === 'KEYS') expect(done.result?.ALT).toBe('alt');
    else expect(done.result?.[f.table.id + '.ALT']).toBe('changed alternate');
    expect(done.commits).toBe(1);
  },
);

test.each(['KEYS', 'COLUMNS'])(
  'detail calls use row values, caller precedence, and retain the list on 00: %s',
  async (parmType) => {
    const f = setup(parmType, false, true);
    const state = await f.start(true, { EXTRA: 'caller extra', RETURN_TO: f.list.id });
    const row = f.query(state).records[0]!;
    const after = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
    expect(after.pending?.dialog.kind).toBe('selection');
    expect(after.pending?.dialog.kind === 'selection' && after.pending.dialog.message).toBe(
      'detail returned',
    );
    expect(after.pending?.stepId).not.toBe(state.pending?.stepId);
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          selection: { key: { ID: 'forged' }, revision: row.revision },
        },
        'intruder',
      ),
    ).toThrow();
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          selection: { key: row.key, revision: 'stale' },
        },
        'owner',
      ),
    ).toThrow();
    const page = f.store.queryExecution(f.id, state.id, after.pending!.stepId, {}, 'owner');
    expect(page.records[0]?.key).toEqual(row.key);
    const closed = await f.reply(after, { cancel: true });
    expect(closed.status, closed.error).toBe('completed');
    expect(closed.result?.RETURN_CODE).toBe('00');
    expect(closed.result?.SEEN_ADDITIONAL).toBe('caller extra');
    expect(closed.result?.SEEN_CONTEXT).toBe('keep');
    expect(closed.result?.SEEN_ID).toBe(parmType === 'KEYS' ? 'A' : null);
  },
);

test.each(['10', '20', '30', '01', '99'])(
  'detail child code %s preserves the list frame and does not accept stale replies',
  async (code) => {
    const f = setup('KEYS', false, true);
    const state = await f.start(true, { RETURN_TO: f.list.id, CHILD_CODE: code });
    const row = f.query(state).records[0]!;
    const next = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
    expect(next.pending?.dialog.kind, next.error).toBe('selection');
    expect(next.pending?.stepId).not.toBe(state.pending?.stepId);
    if (code === '99')
      expect(next.pending?.dialog.kind === 'selection' && next.pending.dialog.message).toBe(
        'detail returned',
      );
    if (['10', '20', '30'].includes(code)) {
      // Source refresh precedes RETURN_TO processing, including a self route.
      // The retained page is already materialized; redraw must not repeat its rules.
      if (next.pending?.dialog.kind !== 'selection') throw new Error(next.error);
      expect(next.pending.dialog.page?.records).toHaveLength(1);
      expect(
        f.store.queryExecution(
          f.id,
          state.id,
          next.pending.stepId,
          executeQuerySchema.parse(next.pending.dialog.lastQuery ?? {}),
          'owner',
        ),
      ).toEqual(next.pending.dialog.page);
    }
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: next.pending!.stepId,
          cancel: false,
          values: {},
          selection: { key: row.key, revision: 'stale' },
        },
        'owner',
      ),
    ).toThrow('選び直し');
    const done = await f.reply(next, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    if (code === '99') {
      expect(done.result?.RETURN_CODE).toBe('99');
      expect(done.commits).toBe(0);
    }
  },
);

test('XF000 child exception returns a 99 map and follows its inherited MENU route', async () => {
  const f = setup('KEYS', false, true);
  const state = await f.start(true, { RETURN_TO: 'MENU', CHILD_THROW: 'yes' });
  const row = f.query(state).records[0]!;
  const next = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  // XF000.java:349–357,579–627; Session.java:2992–2999: exceptions return
  // the current Map99, including inherited RETURN_TO, not a thrown call failure.
  expect(next.status, next.error).toBe('completed');
  expect(next.result?.RETURN_CODE).toBe('99');
  expect(next.result?.RETURN_TO).toBe('MENU');
  expect(next.logs.join(' ')).toContain('detail exception');
  expect(next.commits).toBe(0);
});

test.each(['MENU', 'ANCESTOR'])(
  'normal detail 99 with RETURN_TO=%s returns map without committing as an exception',
  async (route) => {
    const f = setup('KEYS', false, true);
    const state = await f.start(true, {
      RETURN_TO: f.list.id,
      CHILD_CODE: '99',
      CHILD_ROUTE: route,
      CHILD_WRITE: 'yes',
    });
    const row = f.query(state).records[0]!;
    const done = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(0);
    expect(f.snapshot()).toEqual([]); // A routed 99 cannot commit its pending child write.
    expect(done.result).toMatchObject({
      RETURN_CODE: '99',
      RETURN_TO: route,
      RETURN_MESSAGE: 'detail returned',
    });
  },
);

test.each(['KEYS', 'COLUMNS'])(
  'alternate keys use raw table values while implicit columns use read-rule values: %s',
  async (parmType) => {
    const f = setup(parmType, true);
    const state = await f.start();
    const row = f.query(state).records[0]!;
    expect(row.key).toEqual({ ID: 'A' });
    const done = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
    expect(done.status, done.error).toBe('completed');
    if (parmType === 'KEYS') {
      expect(done.result?.ALT).toBe('alt');
      expect(done.result).not.toHaveProperty('ID');
    } else {
      expect(done.result).toMatchObject({
        [f.table.id + '.ALT']: 'changed alternate',
        [f.table.id + '.LABEL']: null,
        [f.table.id + '.AMOUNT']: '0.0',
      });
      expect(done.result).not.toHaveProperty(f.table.id + '.ID');
    }
  },
);
