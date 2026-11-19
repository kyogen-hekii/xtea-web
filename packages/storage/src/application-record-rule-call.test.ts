import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type ExecutionState,
  type ExecutionReply,
  type RecordDialog,
} from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';
import { recordRuleCallFixture } from '../../../tests/fixtures/record-rule-call';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { TableEvaluators } from './application-table-evaluator';
import { isTransactionCheckpointProhibited } from './application-transaction-preview';

function setup(
  prefix = 'Rules',
  configure?: (f: ReturnType<typeof recordRuleCallFixture>) => void,
) {
  const f = recordRuleCallFixture(prefix);
  configure?.(f);
  // Type changes in these call fixtures must retain a valid owning definition.
  if (['XF000', 'XF100'].includes(f.child.type)) f.child.fields = [];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rule-call-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, f.document.id, f.table.id)) +
      ' (ID,LABEL,AMOUNT) VALUES (?,?,?)',
  ).run('A', '保存前', '999999999999999999.99');
  db.close();
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
          .all(),
        log: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.log.id)) + ' ORDER BY ID',
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = () =>
    store.startExecution(
      id,
      f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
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
  return { ...f, store, id, start, reply, snapshot, source: f.table.id + '.' };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

test('RV-R02-E-02: a clean CHECK preview refuses a timer child, retains its draft and checkpoint, then permits correction', async () => {
  const parentId = 'PreviewTimer_Parent';
  const f = setup('PreviewTimer', (m) => {
    m.child.type = 'XF000';
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts = [m.script('execute', '', "throw Error('timer must not run');")];
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
      if(${m.table.id}_LABEL.value==='needs correction') {
        var d=session.getOptionDialog();d.addOption('Attempt timer');d.request('Inside clean CHECK preview');
        session.setAttribute('PreviewOnly','discard');
        instance.callFunction('${m.child.id}');
      }
    `,
      ),
    ];
    m.document.functions.push({
      ...newFunction(parentId, m.table, 'XF000'),
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [
        m.script(
          'execute',
          '',
          `
        var op=instance.createTableOperator('Insert','${m.log.id}');op.setValueOf('ID','CHECKPOINT');op.setValueOf('TEXT','durable');op.execute();
        session.setAttribute('Checkpoint','kept');instance.commit();
        session.setAttribute('ParentDraft','kept');instance.callFunction('${m.form.id}');
        instance.returnMap.put('PARENT_CONTINUED',session.getAttribute('ParentDraft'));
      `,
        ),
      ],
    });
  });
  const first = await f.store.startExecution(
    f.id,
    parentId,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  expect(record(first).values[f.source + 'LABEL']).toBe('保存前');
  expect(first.commits).toBe(1);
  const checkpoint = f.snapshot();
  expect(checkpoint.log.map((row) => row.ID)).toEqual(['CHECKPOINT']);
  const paused = await f.reply(first, {
    action: 'check',
    values: { [f.source + 'LABEL']: 'needs correction' },
  });
  expect(paused.pending?.dialog.kind, paused.error).toBe('option');
  expect(paused.pending?.dialog.title).toBe('Inside clean CHECK preview');
  expect(paused.console).toBeUndefined();
  const execution = (
    f.store as unknown as {
      executions: Map<
        string,
        {
          execution: {
            previewDepth: number;
            dirty: boolean;
            db: DatabaseSync;
            session: { attributes: Record<string, unknown> };
          };
        }
      >;
    }
  ).executions.get(first.id)!.execution;
  expect(execution.previewDepth).toBeGreaterThan(0);
  expect(execution.dirty).toBe(false);
  expect(TableEvaluators.inOperation(execution.db)).toBe(false);
  expect(isTransactionCheckpointProhibited(execution.db)).toBe(true);
  expect(execution.session.attributes).toMatchObject({ Checkpoint: 'kept', ParentDraft: 'kept' });
  const refused = await f.reply(paused, { choice: 0 });
  const draft = record(refused);
  expect(refused.console).toBeUndefined();
  expect(draft.message).toContain('未確定の親処理があるため子のタイマー・コンソールを開けません');
  expect(draft.values[f.source + 'LABEL']).toBe('needs correction');
  expect(refused.commits).toBe(1);
  expect(f.snapshot()).toEqual(checkpoint);
  expect(execution.session.attributes).toMatchObject({ Checkpoint: 'kept', ParentDraft: 'kept' });
  expect(execution.session.attributes.PreviewOnly).toBe('discard');
  expect(execution.previewDepth).toBe(0);
  const checked = await f.reply(refused, {
    action: 'check',
    values: { [f.source + 'LABEL']: 'corrected' },
  });
  expect(record(checked).message).toContain('まだ保存していません');
  expect(record(checked).values[f.source + 'LABEL']).toBe('corrected');
  expect(checked.commits).toBe(1);
  expect(f.snapshot()).toEqual(checkpoint);
  const done = await f.reply(checked, {
    action: 'save',
    values: { [f.source + 'LABEL']: 'corrected' },
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.PARENT_CONTINUED).toBe('kept');
  expect(f.snapshot().rows[0]!.LABEL).toBe('corrected');
  expect(f.snapshot().log.map((row) => row.ID)).toEqual(['CHECKPOINT']);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
    Checkpoint: 'kept',
    ParentDraft: 'kept',
  });
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.PreviewOnly).toBe('discard');
});

test('RV-R02-E-02: an ordinary child failure is not reclassified as a recoverable preview refusal even with the same message', async () => {
  const f = setup('PreviewOtherFailure', (m) => {
    m.child.type = 'XF000';
    m.child.scripts = [
      m.script(
        'execute',
        '',
        "throw Error('未確定の親処理があるため子のタイマー・コンソールを開けません。');",
      ),
    ];
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `if(${m.table.id}_LABEL.value==='trigger')instance.callFunction('${m.child.id}');`,
      ),
    ];
  });
  const initial = await f.start();
  const before = f.snapshot();
  const failed = await f.reply(initial, {
    action: 'check',
    values: { [f.source + 'LABEL']: 'trigger' },
  });
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定の親処理があるため');
  expect(failed.console).toBeUndefined();
  expect(f.snapshot()).toEqual(before);
});

test('RV-R02-E-02: a caught preview refusal does not hide an unrelated later script failure', async () => {
  const f = setup('PreviewCaught', (m) => {
    m.child.type = 'XF000';
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts = [m.script('execute', '', '')];
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `if(${m.table.id}_LABEL.value==='trigger'){try{instance.callFunction('${m.child.id}');}catch(e){}throw Error('different rule failure');}`,
      ),
    ];
  });
  const initial = await f.start();
  const before = f.snapshot();
  const failed = await f.reply(initial, {
    action: 'check',
    values: { [f.source + 'LABEL']: 'trigger' },
  });
  expect(failed.status).toBe('completed');
  expect(failed.result?.RETURN_CODE).toBe('99');
  expect(failed.logs.join('\n')).toContain('different rule failure');
  expect(failed.console).toBeUndefined();
  expect(f.snapshot()).toEqual(before);
});

test('screen call return-map replacement and field retention agree with the original method probe', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-record-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf200RuleCalls).toEqual(original.pinned.xf200RuleCalls);
  const f = setup('Return', (m) => {
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
      var field=${m.table.id}_LABEL;instance.setVariant('held',field);
      instance.returnMap.put('PARENT_ONLY','old');instance.parmMap.clear();instance.parmMap.put('ID','source');
      instance.callFunction('${m.child.id}');
      if(instance.returnMap.containsKey('PARENT_ONLY') || instance.getVariant('held')!==field) throw new Error('state differs');
      ${m.table.id}_TRACE.value=instance.returnMap.get('VALUE');
    `,
      ),
    ];
    m.child.type = 'XF000';
    m.child.scripts = [
      m.script(
        'execute',
        '',
        "var control='child value';if(instance.parmMap.get('ID')!=='source') throw new Error('argument');instance.returnMap.put('VALUE',control);",
      ),
    ];
  });
  const state = await f.start();
  expect(record(state).values[f.source + 'TRACE']).toBe(
    original.binary.xf200RuleCalls[0].returnMap.VALUE,
  );
  await f.reply(state, { cancel: true });
});

test.each(
  ['Rules', 'Other'].flatMap((prefix) => [false, true].map((saveChild) => ({ prefix, saveChild }))),
)(
  'a suspended $prefix record rule preserves fields and cancellation boundaries (child save=$saveChild)',
  async ({ prefix, saveChild }) => {
    const f = setup(prefix);
    let state = await f.start();
    expect(state.pending?.dialog.kind).toBe('input');
    expect(f.snapshot().log).toEqual([]);
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(state);
    // The human wait must not consume the QuickJS phase's CPU deadline.
    await new Promise((resolve) => setTimeout(resolve, 800));
    const input = state;
    state = await f.reply(state, { values: { '0': '回答' } });
    expect(record(state).functionId).toBe(f.child.id);
    expect(await f.reply(input, { values: { '0': '回答' } })).toEqual(state);
    state = await f.reply(
      state,
      saveChild
        ? {
            action: 'save',
            values: { [f.log.id + '.ID']: 'CHILD', [f.log.id + '.TEXT']: '子の入力' },
          }
        : { cancel: true },
    );
    expect(record(state).functionId).toBe(f.form.id);
    expect(record(state).values[f.source + 'TRACE']).toBe(
      '回答 / ' + (saveChild ? '10' : '11') + ' / 1',
    );
    expect(record(state).values[f.source + 'AMOUNT']).toBe('999999999999999999.99');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    // XF200.closeFunction keeps a child's non-00 code; EXIT is not cancelWithMessage.
    expect(state.result?.RETURN_CODE).toBe(saveChild ? '10' : '11');
    expect(state.commits).toBe(saveChild ? 1 : 0);
    expect(f.snapshot().log.map((r) => r.ID)).toEqual(saveChild ? ['BEFORE', 'CHILD'] : []);
    expect(f.snapshot().rows[0]!.LABEL).toBe('保存前');
  },
);

test('dialogs during validation retain the submitted draft and resume the same phase without repeating writes', async () => {
  const f = setup('Validate', (m) => {
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
    var n=(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===2) {
      var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','ONCE');op.execute();
      var dialog=session.getOptionDialog();dialog.addOption('確認');dialog.request('保存前の確認');
      if(${m.table.id}_LABEL.value!=='未保存の入力' || ${m.table.id}_LABEL.oldValue!=='保存前') throw new Error('draft lost');
    }
    ${m.table.id}_TRACE.value=String(n);
  `,
      ),
    ];
  });
  let state = await f.start();
  record(state);
  state = await f.reply(state, {
    action: 'check',
    values: { [f.source + 'LABEL']: '未保存の入力' },
  });
  expect(state.pending?.dialog.kind).toBe('option');
  const choice = state;
  state = await f.reply(state, { choice: 0 });
  expect(record(state).values[f.source + 'LABEL']).toBe('未保存の入力');
  expect(record(state).values[f.source + 'TRACE']).toBe('2');
  expect(f.snapshot().log).toEqual([]);
  expect(f.snapshot().history).toEqual([]);
  expect(await f.reply(choice, { choice: 0 })).toEqual(state);
  state = await f.reply(state, { action: 'save' });
  expect(state.status, state.error).toBe('completed');
  expect(f.snapshot().rows[0]!.LABEL).toBe('未保存の入力');
  expect(f.snapshot().history).toHaveLength(1);
});

test('explicit screen-rule commit and rollback rebase every active cancellation boundary', async () => {
  const f = setup('Boundary', (m) => {
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
    for(var key of ['KEPT','ROLLED','CANCELLED']) {
      var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID',key);op.execute();
      if(key==='KEPT') instance.commit();
      if(key==='ROLLED') session.rollback();
    }
  `,
      ),
    ];
  });
  let state = await f.start();
  record(state);
  expect(state.commits).toBe(1);
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(f.snapshot().log.map((r) => r.ID)).toEqual(['KEPT']);
});

test('an after-update child commit followed by failure preserves both parent data and its audit', async () => {
  const f = setup('After', (m) => {
    m.form.scripts = [m.script('AU', '', `instance.callFunction('${m.child.id}');`)];
    m.child.type = 'XF000';
    m.child.scripts = [
      m.script(
        'execute',
        '',
        `
      var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','CHILD');op.execute();
      instance.commit();throw new Error('failure after commit');
    `,
      ),
    ];
  });
  let state = await f.start();
  record(state);
  state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: '確定済み' } });
  // XF000.java:349–357,579–627 returns Map99 and resumes the AU caller;
  // XF200.java:1685–1704 completes its successful UPDATE with20 afterwards.
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('20');
  expect(state.logs.join(' ')).toContain('failure after commit');
  expect(state.commits).toBe(2); // child explicit commit, then XF200 successful UPDATE close
  expect(f.snapshot().rows[0]!.LABEL).toBe('確定済み');
  expect(f.snapshot().history).toHaveLength(2);
  const parent = f.snapshot().history.find((r) => r.function_id === f.form.id)!;
  expect(JSON.parse(String(parent.after_json)).values.LABEL).toBe('確定済み');
});

test('a child editing the same parent row is detected before the suspended parent can overwrite it', async () => {
  const f = setup('Conflict', (m) => {
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
      if(instance.getVariant('opened')) instance.callFunction('${m.child.id}');
      instance.setVariant('opened',true);
    `,
      ),
    ];
    m.child.type = 'XF000';
    m.child.scripts = [
      m.script(
        'execute',
        '',
        `
      var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('ID','A');op.addValue('LABEL','子の変更');op.execute();instance.commit();
    `,
      ),
    ];
  });
  let state = await f.start();
  record(state);
  state = await f.reply(state, {
    action: 'save',
    values: { [f.source + 'LABEL']: '古い親の変更' },
  });
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('子の処理でレコード');
  expect(state.commits).toBe(1);
  expect(f.snapshot().rows[0]!.LABEL).toBe('子の変更');
  expect(f.snapshot().history).toHaveLength(1);
});

test('check-only refuses a nested commit and cancellation while a rule is waiting leaves no pending writes', async () => {
  for (const scenario of ['check', 'cancel']) {
    const f = setup('Guard', (m) => {
      m.form.scripts = [
        m.script(
          'BU',
          'BR()',
          `
      var n=(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      if(n===2) {
        var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','PENDING');op.execute();
        ${scenario === 'check' ? 'instance.commit();' : "session.getInputDialog().request('待機中');"}
      }
    `,
        ),
      ];
    });
    let state = await f.start();
    record(state);
    state = await f.reply(state, { action: scenario === 'check' ? 'check' : 'save' });
    if (scenario === 'cancel') state = await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(state.status).toBe(scenario === 'check' ? 'completed' : 'cancelled');
    if (scenario === 'check') {
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toContain('入力確認中');
    }
    expect(state.commits).toBe(0);
    expect(f.snapshot().log).toEqual([]);
    expect(f.snapshot().history).toEqual([]);
  }
});

test('a checklist in an XF200 rule retains field objects and initial selections through reload and preview', async () => {
  const f = setup('Checks', (m) => {
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
      if(!instance.getVariant('chosen')) {
        var held=${m.table.id}_LABEL;
        var list=session.getCheckListDialog();list.clear();list.addRow('B','Beta',true);list.addRow('A','Alpha');list.sortList();
        var answer=list.request('Record choices');
        if(held!==${m.table.id}_LABEL || held.oldValue!=='保存前') throw new Error('field lost');
        instance.setVariant('chosen',answer===0?list.getListSelected():'cancel');
      }
      ${m.table.id}_TRACE.value=instance.getVariant('chosen');
    `,
      ),
    ];
  });
  const before = f.snapshot();
  let state = await f.start();
  expect(state.pending?.dialog.kind).toBe('checklist');
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await f.reply(state, { checked: ['A', 'B'] });
  expect(record(state).values[f.source + 'TRACE']).toBe('A;B');
  state = await f.reply(state, { action: 'check' });
  expect(record(state).values[f.source + 'TRACE']).toBe('A;B');
  await f.reply(state, { cancel: true });
  expect(f.snapshot()).toEqual(before);
});

test('RETURN_ROWS closes into a suspended record rule and commits the shared work before parent cancellation', async () => {
  const f = setup('Many', (m) => {
    m.child.type = 'XF100';
    m.child.buttons = [{ caption: '返信', action: 'RETURN_ROWS' }];
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `
      var field=${m.table.id}_LABEL;
      var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','BEFORE');op.addValue('TEXT','kept');op.execute();
      instance.parmMap.clear();instance.parmMap.put('RETURN_TO',instance.getFunctionID());
      instance.callFunction('${m.child.id}');
      if(field!==${m.table.id}_LABEL || field.oldValue!=='保存前') throw new Error('parent lost');
      ${m.table.id}_TRACE.value=instance.returnMap.get('${m.log.id}.ID')+' / '+instance.returnMap.get('RETURN_CODE');
    `,
      ),
    ];
  });
  let state = await f.start();
  expect(state.pending?.dialog.kind).toBe('selection');
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  state = await f.reply(state, {
    action: 'returnRows',
    selections: page.records.map(({ key, revision }) => ({ key, revision })),
  });
  expect(state.commits).toBe(1);
  expect(record(state).values[f.source + 'TRACE']).toBe('BEFORE / 10');
  await f.reply(state, { cancel: true });
  expect(f.snapshot().log).toHaveLength(1);
  expect(f.snapshot().log[0]!.ID).toBe('BEFORE');
  expect(f.snapshot().rows[0]!.LABEL).toBe('保存前');
});
