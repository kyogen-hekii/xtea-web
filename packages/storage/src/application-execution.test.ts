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

test('child Evaluator updates participate in the parent transaction with TableOperator writes', async () => {
  for (const commit of [true, false]) {
    const modelFactory = (prefix = 'Flow') => {
      const model = executionFixture(prefix);
      model.child.scripts[0]!.text = `
        const ev=instance.createTableEvaluator('${model.table.id}'); ev.addKeyValue('ID',1);
        if (!ev.next() || ev.getValueOf('${model.table.id}_COUNT')!==2) throw new Error('親の未確定行が見えない');
        ev.setValueOf('${model.table.id}_COUNT',3);
        if (ev.update()!==1) throw new Error('子の更新失敗');
      `;
      return model;
    };
    const { rows, start } = fixture(
      'NestedEval',
      `
      const op=instance.createTableOperator('Insert','$TABLE'); op.setValueOf('ID',1); op.setValueOf('COUNT',2); op.execute();
      instance.callFunction('NestedEval_Child');
      const ev=instance.createTableEvaluator('$TABLE'); ev.addKeyValue('ID',1); ev.next();
      instance.returnMap.put('COUNT',ev.getValueOf('$TABLE_COUNT'));
      instance.${commit ? 'commit' : 'rollback'}();
    `,
      modelFactory,
    );
    const result = await start();
    expect(result.status, result.error).toBe('completed');
    expect(result.result?.COUNT).toBe(3);
    expect(rows()).toEqual(commit ? [{ ID: 1, COUNT: 3, NOTE: null }] : []);
  }
});

test('a caught failed Evaluator with nested rule writes leaves no pending change or lost caller fields', async () => {
  const modelFactory = (prefix = 'Flow') => {
    const model = executionFixture(prefix);
    model.table.scripts.push({
      id: 'side',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `
      if (${model.table.id}_ID.value===1) {
        const nested=instance.createTableEvaluator('${model.table.id}');
        nested.setValueOf('${model.table.id}_ID',2); nested.setValueOf('${model.table.id}_COUNT',5); nested.insert();
        if (${model.table.id}_ID.value!==1) throw new Error('呼出元フィールドが失われた');
        throw new Error('検査で失敗');
      }
    `,
    });
    return model;
  };
  const { rows, start } = fixture(
    'NestedRollback',
    `
    const ev=instance.createTableEvaluator('$TABLE'); ev.setValueOf('$TABLE_ID',1); ev.setValueOf('$TABLE_COUNT',2);
    try { ev.insert(); } catch(e) { instance.returnMap.put('ERROR',e.message); }
  `,
    modelFactory,
  );
  const result = await start();
  expect(result.status, result.error).toBe('completed');
  expect(result.result?.ERROR).toBe('検査で失敗');
  expect(rows()).toEqual([]);
});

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

test('XF000 executeScript suspends in its own VM and resumes with retained global and variant', async () => {
  const dynamic = `
    var liveGlobal=17;
    instance.setVariant('live',{value:liveGlobal});
    if(instance.getFieldObjectByID('ANY','FIELD')!==null) throw Error('XF000 has no field bindings');
    var dialog=session.getInputDialog();dialog.addField('Label','KANJI');
    if(dialog.request('Dynamic input')!==0) instance.cancelWithMessage('cancelled');
    instance.returnMap.put('DYNAMIC',instance.getVariant('live').value+1);
  `;
  const { store, id, start } = fixture(
    'DynamicRoot',
    `
    instance.executeScript(${JSON.stringify(dynamic)});
    if(liveGlobal!==17 || instance.getVariant('live').value!==17) throw Error('lost VM');
    instance.returnMap.put('RESUMED',instance.returnMap.get('DYNAMIC'));
  `,
  );
  const first = await start();
  expect(first.status, first.error).toBe('waiting');
  expect(first.pending?.dialog.title).toBe('Dynamic input');
  const done = await store.replyExecution(
    id,
    first.id,
    {
      stepId: first.pending!.stepId,
      cancel: false,
      values: {},
    },
    'owner',
  );
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RESUMED).toBe(18);
});

test('XF100 search and child relist keep variants and dynamic globals until function exit', async () => {
  const create = (prefix = 'SearchVM') => {
    const m = selectionExecutionFixture(prefix);
    m.selection.scripts.push({
      id: 'retained',
      name: 'retained',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
        var count=(instance.getVariant('runs')||0)+1;
        if(count===1) instance.executeScript("var retainedGlobal=41");
        if(retainedGlobal!==41) throw Error('search lost dynamic global');
        instance.setVariant('runs',count);
        ${m.table.id}_NOTE.setValue(String(count));
      `,
    });
    return m;
  };
  const { store, id, start } = fixture('SearchVM', undefined, create);
  const first = await start();
  expect(first.status, first.error).toBe('waiting');
  const step = first.pending!.stepId;
  const readCount = (search: string) => {
    const page = store.queryExecution(id, first.id, step, { search }, 'owner');
    expect(page.records).toHaveLength(1);
    return Number(page.records[0]!.values['SearchVM_Rows.NOTE']);
  };
  expect(readCount('')).toBe(1);
  expect(readCount('対象')).toBe(2);
  expect(readCount('')).toBe(3);
  const ended = await store.replyExecution(
    id,
    first.id,
    { stepId: step, cancel: true, values: {} },
    'owner',
  );
  expect(ended.status, ended.error).toBe('completed');
  const other = await start();
  expect(other.status, other.error).toBe('waiting');
  expect(
    store.queryExecution(id, other.id, other.pending!.stepId, {}, 'owner').records.length,
  ).toBe(1);
  await store.replyExecution(
    id,
    other.id,
    { stepId: other.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
});

test('XF100 relists after detail child return without discarding its script VM', async () => {
  const create = (prefix = 'ChildRelist') => {
    const m = selectionExecutionFixture(prefix);
    m.selection.attributes.DetailFunction = m.child.id;
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','10');";
    m.selection.scripts.push({
      id: 'hold',
      name: 'hold',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
      var n=(instance.getVariant('reads')||0)+1;
      if(n===1) instance.executeScript("var childRelistGlobal=23");
      if(childRelistGlobal!==23) throw Error('relist lost VM');
      instance.setVariant('reads',n);
    `,
    });
    return m;
  };
  const { store, id, start } = fixture('ChildRelist', undefined, create);
  let state = await start();
  const first = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  expect(first.records).toHaveLength(1);
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: first.records[0]!.key, revision: first.records[0]!.revision },
    },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  expect(
    store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner').records,
  ).toHaveLength(1);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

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
    expect(done.commits).toBe(2);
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

test('selection close returns 00 and commits; later input cancellation keeps only already committed rows', async () => {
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
  expect(cancelled.result?.RETURN_CODE).toBe('00');
  expect(cancelled.commits).toBe(1);
  const committed = [
    { ID: 1, COUNT: 1, NOTE: '対象1' },
    { ID: 2, COUNT: 2, NOTE: '対象2' },
  ];
  expect(rows()).toEqual(committed);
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
  // XF000.cancelWithMessage does not interrupt the script: its following
  // explicit commit remains durable, then close publishes99/rolls back the tail.
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('99');
  expect(done.commits).toBe(2);
  expect(rows()).toEqual(
    committed.map((row) => ({
      ...row,
      ...(row.ID === Number(selected.key.ID) ? { COUNT: 5 } : {}),
    })),
  );
  expect(store.applicationList(id, model.document.functions.at(-1)!.id, {}, 'owner').total).toBe(1);
});

test('cancellation releases the project, rolls back pending DB changes and retains Session memory', async () => {
  const { store, id, rows, start } = fixture();
  const pending = await start();
  expect(pending.status, pending.error).toBe('waiting');
  const done = await store.cancelExecution(id, pending.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(rows()).toEqual([]);
  expect(store.activeApplication(id, 'owner').session.attributes.Runs).toBe('1');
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

test('guest cancellation continues the body and does not undo its following explicit commit', async () => {
  const sample = fixture(
    'CatchFailure',
    `var op=instance.createTableOperator('Insert','$TABLE');
    op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
    try { instance.cancelWithMessage('失敗'); } catch(e) {}
    instance.commit();`,
  );
  const result = await sample.start();
  expect(result.status).toBe('completed');
  expect(result.result?.RETURN_CODE).toBe('99');
  expect(result.logs.join('\n')).toContain('失敗');
  expect(result.commits).toBe(1);
  expect(sample.rows()).toEqual([{ ID: 1, COUNT: 1, NOTE: null }]);
});

test('dialog cancel continues into the child and child99 discards pending data before the parent closes99', async () => {
  const { store, id, rows, start } = fixture();
  const pending = await start();
  const child = await store.replyExecution(
    id,
    pending.id,
    { stepId: pending.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(child.status).toBe('waiting');
  expect(child.pending?.dialog.kind).toBe('input');
  const done = await store.replyExecution(
    id,
    child.id,
    {
      stepId: child.pending!.stepId,
      cancel: true,
      values: {},
    },
    'owner',
  );
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('99');
  expect(done.logs.join('\n')).toContain('登録を取り消しました');
  expect(done.logs.join('\n')).toContain('入力を取り消しました');
  expect(rows()).toEqual([]);
});

test('uncommitted root writes are disposed after its map return; errors preserve explicit checkpoints', async () => {
  const insert = `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',4);op.execute();`;
  const uncommitted = fixture('Uncommitted', insert);
  const failed = await uncommitted.start();
  expect(failed.status).toBe('completed');
  expect(failed.result?.RETURN_CODE).toBe('00');
  expect(uncommitted.rows()).toEqual([]);
  const committed = fixture(
    'Committed',
    insert + `instance.commit(); op.setValueOf('ID',2);op.execute();throw new Error('後半失敗');`,
  );
  const partial = await committed.start();
  expect(partial.status).toBe('completed');
  expect(partial.result?.RETURN_CODE).toBe('99');
  expect(partial.logs.join('\n')).toContain('後半失敗');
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
