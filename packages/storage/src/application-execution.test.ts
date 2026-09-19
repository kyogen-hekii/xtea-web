import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function fixture(prefix = 'Flow', text?: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-execution-')));
  const id = store.create({ name: '対話処理' }).id;
  const model = executionFixture(prefix);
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
