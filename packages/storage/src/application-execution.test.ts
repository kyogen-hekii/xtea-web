import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionFixture, selectionExecutionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function fixture(prefix = 'Flow', text?: string, create = executionFixture) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-execution-')));
  const id = store.create({ name: '対話処理' }).id;
  const model = create(prefix);
  if (text) model.root.scripts[0]!.text = text.replaceAll('$TABLE', model.table.id);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const rows = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT ID,COUNT,NOTE FROM ' +
            quoteIdentifier(physicalTable(db, model.document.id, model.table.id)) +
            ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const start = (client = 'owner') =>
    store.startExecution(
      id,
      model.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { INITIAL: 'kept' } },
      client,
    );
  return { store, id, model, rows, start };
}

test('XF000 suspends nested original-style scripts without replay and publishes only explicit commits', async () => {
  for (const prefix of ['Flow', 'Unrelated']) {
    const { store, id, rows, start } = fixture(prefix);
    const first = await start();
    expect(first.status, first.error).toBe('waiting');
    expect(first.pending!.dialog.title).toBe('処理の選択');
    expect(store.activeApplication(id, 'owner').execution?.id).toBe(first.id);
    expect(store.application(id).activeRevision).toBe(1);
    expect(rows()).toEqual([]);
    expect(() => store.activeApplication(id, 'another')).toThrow('入力待ち');
    expect(() => store.executionState(id, first.id, 'another')).toThrow('見つかりません');
    const reply = { stepId: first.pending!.stepId, cancel: false, choice: 0, values: {} };
    const second = await store.replyExecution(id, first.id, reply, 'owner');
    expect(second.status, second.error).toBe('waiting');
    expect(second.pending!.dialog.title).toBe('更新内容');
    expect(await store.replyExecution(id, first.id, reply, 'owner')).toEqual(second);
    expect(() =>
      store.replyExecution(
        id,
        first.id,
        { stepId: second.pending!.stepId, cancel: false, values: { '0': 'bad' } },
        'owner',
      ),
    ).toThrow('数量');
    const done = await store.replyExecution(
      id,
      first.id,
      { stepId: second.pending!.stepId, cancel: false, values: { '0': '7', '1': '日本語と入力' } },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(done.result).toMatchObject({
      INITIAL: 'kept',
      UPDATED: 1,
      PARENT: '親の状態',
      PARAMETER: '子からの値',
    });
    expect(rows()).toEqual([{ ID: 1, COUNT: 7, NOTE: '日本語と入力' }]);
    expect(store.activeApplication(id, 'owner').session.attributes.Runs).toBe('1');
  }
}, 20000);

test('script selection sees staged writes, returns server columns, and commits both tables after input', async () => {
  for (const prefix of ['Select', 'Different']) {
    const { store, id, model, start, rows } = fixture(prefix, undefined, selectionExecutionFixture);
    const first = await start();
    expect(first.status, first.error).toBe('waiting');
    expect(first.pending!.dialog.kind).toBe('selection');
    const stepId = first.pending!.stepId;
    expect(() =>
      store.queryExecution(
        id,
        first.id,
        stepId,
        { filters: JSON.stringify({ '0': '1' }) },
        'owner',
      ),
    ).toThrow('変更不可');
    const page = store.queryExecution(
      id,
      first.id,
      stepId,
      {
        parameters: JSON.stringify({ [model.table.id + '.COUNT']: '1' }),
      },
      'owner',
    );
    expect(page.total).toBe(1);
    expect(page.records[0]!.key).toEqual({ ID: '2' });
    expect(rows()).toEqual([]);
    const selected = page.records[0]!;
    for (const selection of [
      { key: { ID: '1' }, revision: selected.revision },
      { key: selected.key, revision: 'stale' },
    ])
      expect(() =>
        store.replyExecution(
          id,
          first.id,
          { stepId, cancel: false, selection, values: {} },
          'owner',
        ),
      ).toThrow('選び直し');
    expect(() => store.queryExecution(id, first.id, stepId, {}, 'outsider')).toThrow(
      '見つかりません',
    );
    // A changed search invalidates rows from the previous page.
    store.queryExecution(id, first.id, stepId, { search: '該当なし' }, 'owner');
    const reply = {
      stepId,
      cancel: false,
      selection: { key: selected.key, revision: selected.revision },
      values: { [model.table.id + '.NOTE']: '改ざん' },
    };
    expect(() => store.replyExecution(id, first.id, reply, 'owner')).toThrow('選び直し');
    store.queryExecution(id, first.id, stepId, {}, 'owner');
    const second = await store.replyExecution(id, first.id, reply, 'owner');
    expect(second.status, second.error).toBe('waiting');
    expect(second.pending!.dialog.kind).toBe('input');
    expect(() => store.queryExecution(id, first.id, stepId, {}, 'owner')).toThrow('終了');
    const done = await store.replyExecution(
      id,
      first.id,
      { stepId: second.pending!.stepId, cancel: false, values: { '0': '7' } },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(done.result).toMatchObject({
      CONTEXT: { message: '保持する引数' },
      [model.table.id + '.NOTE']: '対象2',
    });
    expect(rows()).toEqual([
      { ID: 1, COUNT: 1, NOTE: '対象1' },
      { ID: 2, COUNT: 7, NOTE: '対象2' },
    ]);
    const output = store.applicationList(id, prefix + '_Results', {}, 'owner');
    expect(output.total).toBe(1);
    expect(output.records[0]!.values[prefix + '_Receipts.NOTE']).toBe('対象2');
    expect(output.records[0]!.values[prefix + '_Receipts.COUNT']).toBe('7');
  }
});

test('selection cancel returns 01 and the parent can roll back; later input cancel discards both tables', async () => {
  const { store, id, model, start, rows } = fixture(
    'CancelSelect',
    undefined,
    selectionExecutionFixture,
  );
  const first = await start();
  const cancelled = await store.replyExecution(
    id,
    first.id,
    { stepId: first.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(cancelled.status, cancelled.error).toBe('completed');
  expect(cancelled.result?.RETURN_CODE).toBe('01');
  expect(rows()).toEqual([]);
  const again = await start();
  const page = store.queryExecution(id, again.id, again.pending!.stepId, {}, 'owner');
  const selected = page.records[0]!;
  const input = await store.replyExecution(
    id,
    again.id,
    {
      stepId: again.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: selected.key, revision: selected.revision },
    },
    'owner',
  );
  const done = await store.replyExecution(
    id,
    again.id,
    { stepId: input.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(done.status).toBe('failed');
  expect(rows()).toEqual([]);
  expect(store.applicationList(id, model.document.functions.at(-1)!.id, {}, 'owner').total).toBe(0);
});

test('cancellation releases the project and rolls back pending DB and session changes', async () => {
  const { store, id, rows, start } = fixture();
  const pending = await start();
  expect(pending.status, pending.error).toBe('waiting');
  const done = await store.cancelExecution(id, pending.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(rows()).toEqual([]);
  expect(store.activeApplication(id, 'owner').session.attributes.Runs).toBeUndefined();
  expect(await store.cancelExecution(id, pending.id, 'owner')).toEqual(done);
});

test('a retried start is idempotent and an existing request ID cannot name another invocation', async () => {
  const { store, id, model, rows } = fixture();
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const first = await store.startExecution(id, model.root.id, input, 'owner');
  expect((await store.startExecution(id, model.root.id, input, 'owner')).id).toBe(first.id);
  expect(() => store.startExecution(id, model.child.id, input, 'owner')).toThrow('異なる処理');
  expect(() =>
    store.startExecution(id, model.root.id, { ...input, requestId: randomUUID() }, 'owner'),
  ).toThrow('入力待ち');
  await store.cancelExecution(id, first.id, 'owner');
  expect(rows()).toEqual([]);
});

test('a caught cancellation or failed child cannot be committed by the parent', async () => {
  const sample = fixture(
    'CatchFailure',
    `var op=instance.createTableOperator('Insert','$TABLE');
    op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
    try { instance.cancelWithMessage('失敗'); } catch(e) {}
    instance.commit();`,
  );
  const result = await sample.start();
  expect(result.status).toBe('failed');
  expect(result.commits).toBe(0);
  expect(sample.rows()).toEqual([]);
});

test('dialog cancel follows the script cancellation branch and does not commit', async () => {
  const { store, id, rows, start } = fixture();
  const pending = await start();
  const done = await store.replyExecution(
    id,
    pending.id,
    { stepId: pending.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(done.status).toBe('failed');
  expect(done.error).toContain('登録を取り消しました');
  expect(rows()).toEqual([]);
});

test('uncommitted writes fail visibly; errors after an explicit commit preserve that checkpoint', async () => {
  const insert = `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',4);op.execute();`;
  const uncommitted = fixture('Uncommitted', insert);
  const failed = await uncommitted.start();
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定');
  expect(uncommitted.rows()).toEqual([]);
  const committed = fixture(
    'Committed',
    insert + `instance.commit(); op.setValueOf('ID',2);op.execute();throw new Error('後半失敗');`,
  );
  const partial = await committed.start();
  expect(partial.status).toBe('failed');
  expect(partial.commits).toBe(1);
  expect(committed.rows()).toEqual([{ ID: 1, COUNT: 4, NOTE: null }]);
});

test('unsupported and recursive calls fail safely and stale definition requests do not run', async () => {
  const { store, id, start, model } = fixture(
    'Recursion',
    `instance.callFunction('Recursion_Start');`,
  );
  expect(() =>
    store.startExecution(
      id,
      model.root.id,
      { requestId: randomUUID(), definitionRevision: 99, parameters: {} },
      'owner',
    ),
  ).toThrow('変更');
  const recursive = await start();
  expect(recursive.status).toBe('failed');
  expect(recursive.error).toContain('深さ');
  expect(store.activeApplication(id, 'owner').revision).toBe(1);
}, 20000);
