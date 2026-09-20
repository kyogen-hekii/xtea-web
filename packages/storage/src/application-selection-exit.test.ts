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

function setup(parmType: string, alternate = false) {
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
  const start = () =>
    store.startExecution(
      id,
      root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { CONTEXT: 'keep', RETURN_TO: 'ROOT', DISABLED_BUTTON_LIST: '1,2' },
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
  return { store, id, table, start, reply, query, snapshot };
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
