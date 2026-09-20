import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState, RecordDialog, ExecutionReply } from '@xtea/model';
import { recordContinuationFixture } from '../../../tests/fixtures/record-continuation';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  prefix = 'Continued',
  configure?: (f: ReturnType<typeof recordContinuationFixture>) => void,
) {
  const f = recordContinuationFixture(prefix);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-continue-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.seed.id, 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '9', NRNUMDIGIT: '1', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY ID',
          )
          .all(),
        log: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.log.id)) + ' ORDER BY ID',
          )
          .all(),
        numbers: db
          .prepare('SELECT NRCURRENT FROM ' + quote(physicalTable(db, f.document.id, f.numbers.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (functionId = f.root.id, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...f, store, id, start, reply, snapshot, source: f.table.id + '.' };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

test('continuous insertion commits before the choice, retains field objects and inputs, and makes replies idempotent', async () => {
  for (const prefix of ['Continued', 'OtherShape']) {
    const f = setup(prefix),
      s = f.source;
    const baseline = f.snapshot();
    let state = await f.start();
    expect(record(state).message).toBe('名称を入力してください。');
    expect(record(state).values[s + 'TRACE']).toBe('1');
    state = await f.reply(state, { action: 'check', values: { [s + 'LABEL']: 'kept' } });
    expect(record(state).values[s + 'TRACE']).toBe('2');
    expect(f.snapshot()).toEqual(baseline);
    const savedInput = state;
    state = await f.reply(state, { action: 'save' });
    expect(state.pending?.dialog.kind).toBe('option');
    expect(state.commits).toBe(1);
    const firstSaved = f.snapshot();
    expect(firstSaved.rows.map((r) => String(r.ID).trim())).toEqual(['N9']);
    expect(firstSaved.log.map((r) => r.ID)).toEqual(['N9', 'PARENT']);
    expect(await f.reply(savedInput, { action: 'save' })).toEqual(state);
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(state);
    const choice = state;
    state = await f.reply(state, { choice: 1 });
    expect(record(state).values).toMatchObject({
      [s + 'LABEL']: 'kept',
      [s + 'ID']: null,
      [s + 'TRACE']: '3',
    });
    expect(await f.reply(choice, { choice: 1 })).toEqual(state);
    expect(() => f.reply(choice, { choice: 0 })).toThrow('同じ入力ID');
    state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'reject' } });
    expect(record(state).message).toContain('登録できません');
    expect(f.snapshot()).toEqual(firstSaved);
    state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'second' } });
    expect(state.commits).toBe(2);
    state = await f.reply(state, { choice: 1 });
    expect(record(state).values[s + 'TRACE']).toBe('5');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '11', ID: 'N1' });
    expect(
      f
        .snapshot()
        .rows.map((r) => r.LABEL)
        .sort(),
    ).toEqual(['kept', 'second']);
    expect(f.snapshot().numbers).toEqual([{ NRCURRENT: 2 }]);
  }
});

test('closing the continue choice returns insertion success; stopping the whole run preserves committed insertion', async () => {
  for (const exit of ['choice', 'dismiss', 'stop']) {
    const f = setup('Exit' + exit);
    let state = await f.start();
    state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
    const saved = f.snapshot();
    state =
      exit === 'stop'
        ? await f.store.cancelExecution(f.id, state.id, 'owner')
        : await f.reply(state, exit === 'dismiss' ? { cancel: true } : { choice: 0 });
    expect(state.status, state.error).toBe(exit === 'stop' ? 'cancelled' : 'completed');
    if (exit !== 'stop') expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
    expect(state.commits).toBe(1);
    expect(f.snapshot()).toEqual(saved);
  }
});

test('continuous addition preserves a manually entered key and detects duplicates before another commit', async () => {
  const f = setup('Manual', (m) => {
    m.table.fields[0]!.attributes = {};
  });
  let state = await f.start();
  state = await f.reply(state, {
    action: 'save',
    values: {
      [f.source + 'ID']: 'first',
      [f.source + 'LABEL']: 'kept',
    },
  });
  state = await f.reply(state, { choice: 1 });
  expect(record(state).values[f.source + 'ID']).toBe('first');
  const saved = f.snapshot();
  state = await f.reply(state, { action: 'save' });
  expect(record(state).message).toBeTruthy();
  expect(state.commits).toBe(1);
  expect(f.snapshot()).toEqual(saved);
  state = await f.reply(state, { action: 'save', values: { [f.source + 'ID']: 'second' } });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'second' });
  expect(state.commits).toBe(2);
  expect(f.snapshot().rows).toHaveLength(2);
});

test('FunctionAfterInsert takes priority over ContinueAdd, receives saved keys, and child cancellation returns parent success', async () => {
  const f = setup('Child', (m) => {
    m.form.attributes.FunctionAfterInsert = m.child.id;
  });
  let state = await f.start();
  state = await f.reply(state, {
    action: 'save',
    values: { [f.source + 'LABEL']: 'parent saved' },
  });
  expect(record(state).functionId).toBe(f.child.id);
  expect(record(state).mode).toBe('DISPLAY');
  expect(record(state).values[f.source + 'LABEL']).toBe('parent saved');
  expect(state.commits).toBe(1);
  const saved = f.snapshot();
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
  expect(f.snapshot()).toEqual(saved);
});

test('a failing post-insert child loses only pending work and reports the committed parent before returning', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-record-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf200InsertActions).toEqual(original.pinned.xf200InsertActions);
  for (const failure of ['throw', 'code', 'after-commit', 'missing']) {
    const f = setup('Failed', (m) => {
      m.form.attributes.FunctionAfterInsert = failure === 'missing' ? 'Absent' : m.child.id;
      m.child.type = 'XF000';
      m.child.scripts = [
        {
          id: 'run',
          name: 'run',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
        if(instance.parmMap.get('ID')!=='N9') throw new Error('key missing');
        var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','CHILD');op.execute();
        ${failure === 'after-commit' ? "instance.commit();op=instance.createTableOperator('Insert','" + m.log.id + "');op.addValue('ID','PENDING');op.execute();" : ''}
        ${failure === 'code' ? "instance.returnMap.put('RETURN_CODE','99');" : "throw new Error('child failed');"}
      `,
        },
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
    expect(state.pending?.dialog.title).toBe('登録後の処理');
    expect(state.pending?.dialog.message).toContain('登録は完了');
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe(
      original.binary.xf200InsertActions.find(
        (v: { case: string }) => v.case === 'after-failure-code',
      ).returnMap.RETURN_CODE,
    );
    expect(state.commits).toBe(failure === 'after-commit' ? 2 : 1);
    expect(f.snapshot().rows.map((r) => r.LABEL)).toEqual(['saved']);
    expect(f.snapshot().log.map((r) => r.ID)).toEqual(
      failure === 'after-commit' ? ['CHILD', 'N9', 'PARENT'] : ['N9', 'PARENT'],
    );
  }
});
