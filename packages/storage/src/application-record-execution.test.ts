import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState, RecordDialog } from '@xtea/model';
import { recordExecutionFixture } from '../../../tests/fixtures/record-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-record-reference.json', import.meta.url),
    'utf8',
  ),
);

function setup(prefix = 'Entry', rootText?: string, attributes: Record<string, string> = {}) {
  const model = recordExecutionFixture(prefix);
  Object.assign(model.form.attributes, attributes);
  if (rootText) model.root.scripts[0]!.text = rootText;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-record-run-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.form.id, 'create', {
    definitionRevision: 1,
    values: {
      ID: 'A',
      TITLE: 'before',
      LOCKED: 'old server',
      STATE: 'new',
      EXACT: '999999999999999999.99',
    },
  });
  const rows = (table = model.table) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' + quote(physicalTable(db, model.document.id, table.id)) + ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const start = (functionId = model.root.id, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    action: 'save' | 'check' | 'edit' | 'copy' | 'delete',
    values: Record<string, unknown> = {},
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, values },
      'owner',
    );
  return { ...model, store, id, rows, start, reply };
}
function record(state: ExecutionState): RecordDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

test('a child XF200 retains its server state across validation, reload and save, then resumes its parent once', async () => {
  for (const prefix of ['Entry', 'Unrelated']) {
    const f = setup(prefix),
      source = f.table.id + '.';
    const first = await f.start(),
      dialog = record(first);
    expect(dialog.values[source + 'TRACE']).toBe('read=1; checks=1');
    expect(dialog.controls[source + 'LOCKED']!.editable).toBe(false);
    expect(dialog.choices[source + 'STATE']!.items.map((item) => item.value)).toEqual([
      'new',
      'done',
    ]);
    expect(f.rows(f.log)).toEqual([]);
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(first);
    expect(() => f.store.executionState(f.id, first.id, 'another')).toThrow('見つかりません');
    expect(() =>
      f.reply(first, 'save', { [source + 'LOCKED']: 'forged', [source + 'TITLE']: 'bad' }),
    ).toThrow('変更できない');
    expect(record(f.store.executionState(f.id, first.id, 'owner')).values[source + 'TITLE']).toBe(
      'before',
    );
    const rejected = await f.reply(first, 'save', { [source + 'TITLE']: 'reject' });
    expect(record(rejected).message).toContain('登録できません');
    expect(record(rejected).values[source + 'TITLE']).toBe('reject');
    expect(f.rows(f.log)).toEqual([]);
    const invalidChoice = await f.reply(rejected, 'save', {
      [source + 'TITLE']: 'accepted',
      [source + 'STATE']: 'unknown',
    });
    expect(record(invalidChoice).message).toContain('候補');
    const checked = await f.reply(invalidChoice, 'check', { [source + 'STATE']: 'done' });
    expect(record(checked).message).toContain('まだ保存していません');
    expect(record(checked).values[source + 'TRACE']).toBe('read=1; checks=4');
    expect(f.rows()[0]!.TITLE).toBe('before');
    const input = {
      stepId: checked.pending!.stepId,
      cancel: false,
      action: 'save' as const,
      values: {},
    };
    const saved = await f.store.replyExecution(f.id, first.id, input, 'owner');
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.result?.RETURN_CODE).toBe('20');
    expect(saved.result?.RETURN_CODE).toBe(
      original.binary.xf200Actions.find((item: { case: string }) => item.case === 'save')
        .returnCode,
    );
    expect(original.binary.xf200Actions).toEqual(original.pinned.xf200Actions);
    expect(saved.commits).toBe(1);
    expect(saved.result?.RETURN_MESSAGE).toBe('単票から戻りました');
    expect(await f.store.replyExecution(f.id, first.id, input, 'owner')).toEqual(saved);
    expect(() =>
      f.store.replyExecution(
        f.id,
        first.id,
        { ...input, values: { [source + 'TITLE']: 'different' } },
        'owner',
      ),
    ).toThrow('同じ入力ID');
    expect(f.rows()[0]).toMatchObject({
      TITLE: 'accepted',
      STATE: 'done',
      LOCKED: 'server',
      EXACT: '999999999999999999.99',
    });
    expect(f.rows(f.log).map((row) => row.ID)).toEqual(['AFTER', 'PARENT', 'READ']);
  }
});

test.each(['commit', 'rollback'] as const)(
  'XF200 read cancellation leaves pending read effects for the caller to %s',
  async (ending) => {
    const f = setup(
      'Cancel',
      `
    instance.setVariant('parent','kept');
    var op=instance.createTableOperator('Insert','Cancel_Log');op.addValue('ID','PARENT');op.execute();
    instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('Cancel_Form');
    if(instance.getVariant('parent')!=='kept') throw new Error('parent');
    var reads=instance.createTableOperator('Select','Cancel_Log'); reads.addKeyValue('ID','READ');
    if(!reads.next()) throw Error('native child read effects must remain visible before caller resolution');
    instance.${ending}();
  `,
    );
    const first = await f.start();
    record(first);
    const done = await f.store.replyExecution(
      f.id,
      first.id,
      { stepId: first.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('21');
    expect(f.rows(f.log).map((row) => row.ID)).toEqual(
      ending === 'commit' ? ['PARENT', 'READ'] : [],
    );
    expect(done.commits).toBe(ending === 'commit' ? 1 : 0);
    expect(f.rows()[0]!.TITLE).toBe('before');
  },
);

test('a saved child commits the shared transaction before a later parent failure; child rule failure commits nothing', async () => {
  for (const failChild of [false, true]) {
    const f = setup(
      'Commit',
      `
      var op=instance.createTableOperator('Insert','Commit_Log');op.addValue('ID','PARENT');op.execute();
      instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('Commit_Form');
      throw new Error('parent failure after child');
    `,
    );
    const first = await f.start();
    record(first);
    const result = await f.reply(first, 'save', {
      'Commit_Rows.TITLE': failChild ? 'fatal' : 'saved',
    });
    expect(result.status).toBe('completed');
    expect(result.result?.RETURN_CODE).toBe('99');
    expect(result.logs.join('\n')).toContain('parent failure after child');
    expect(result.commits).toBe(failChild ? 0 : 1);
    expect(f.rows()[0]!.TITLE).toBe(failChild ? 'before' : 'saved');
    expect(f.rows(f.log).length).toBe(failChild ? 0 : 3);
  }
});

test('direct record calls support add, inspect, copy and delete with mode guards and original return codes', async () => {
  const f = setup('Modes');
  const unsupported = await f.start(f.form.id, {
    ID: 'A',
    INSTANCE_MODE: 'EDIT',
    DISABLED_TAB_LIST: '1',
  });
  expect(unsupported.status).toBe('failed');
  expect(unsupported.error).toContain('DISABLED_TAB_LISTのタブ番号が範囲外');
  const keyedAdd = await f.start(f.form.id, { ID: 'A', INSTANCE_MODE: 'ADD' });
  expect(record(keyedAdd).mode).toBe('ADD');
  expect(record(keyedAdd).values['Modes_Rows.TITLE']).toBe('before');
  await f.store.cancelExecution(f.id, keyedAdd.id, 'owner');
  let state = await f.start(f.form.id, { TITLE: 'supplied' });
  expect(record(state).controls['Modes_Rows.TITLE']!.editable).toBe(false);
  expect(() => f.reply(state, 'delete')).toThrow('実行できない');
  state = await f.reply(state, 'save', { 'Modes_Rows.ID': 'B', 'Modes_Rows.STATE': 'new' });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('10');
  state = await f.start(f.form.id, { ID: 'B', INSTANCE_MODE: 'INQ' });
  expect(record(state).actions).toEqual([]);
  expect(() => f.reply(state, 'edit')).toThrow('実行できない');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  state = await f.start(f.form.id, { ID: 'B' });
  record(state);
  state = await f.reply(state, 'copy');
  expect(record(state).mode).toBe('COPY');
  expect(record(state).values['Modes_Rows.ID']).toBe('B');
  state = await f.reply(state, 'save', { 'Modes_Rows.ID': 'C' });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('10');
  // The AR probe uses one log key; remove the previous comparison log before opening another invocation.
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  db.exec('DELETE FROM ' + quote(physicalTable(db, f.document.id, f.log.id)));
  db.close();
  state = await f.start(f.form.id, { ID: 'C' });
  record(state);
  state = await f.reply(state, 'delete');
  expect(state.pending?.dialog.kind).toBe('option');
  state = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('30');
  expect(f.rows().map((row) => row.ID)).toEqual(['A', 'B']);
});

test('insert-only features do not block an existing record edit or inquiry', async () => {
  const f = setup('Later', undefined, { ContinueAdd: 'T', FunctionAfterInsert: 'Later_Start' });
  let state = await f.start(f.form.id, { ID: 'A', INSTANCE_MODE: 'EDIT' });
  expect(record(state).mode).toBe('EDIT');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  state = await f.start(f.form.id, { ID: 'A' });
  expect(record(state).mode).toBe('DISPLAY');
  state = await f.reply(state, 'copy');
  expect(record(state).mode).toBe('COPY');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  const add = await f.start(f.form.id);
  expect(record(add).mode).toBe('ADD');
  await f.store.cancelExecution(f.id, add.id, 'owner');
});
