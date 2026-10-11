import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  newTable,
  type AggregateDialog,
  type ApplicationDefinition,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});
function harness(definition: ApplicationDefinition) {
  const document = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-callers-')));
  const id = store.create({ name: 'Evaluator callers' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const options = async (state: ExecutionState, before: ReturnType<typeof snapshot>) => {
    let s = state;
    let count = 0;
    while (s.pending?.dialog.kind === 'option') {
      expect(snapshot()).toEqual(before);
      expect(store.executionState(id, s.id, 'owner')).toEqual(s);
      const input = { choice: 0 };
      const previous = s;
      s = await reply(s, input);
      expect(await reply(previous, input)).toEqual(s);
      if (++count > 10) throw Error('unexpected rule replay');
    }
    return { state: s, count };
  };
  return { store, id, start, reply, snapshot, options };
}

for (const mode of ['preview', 'save', 'lateFailure', 'childFailure', 'cancel'] as const)
  test(`Evaluator atomic suspension: XF000 child VM, nested writes, session and ${mode}`, async () => {
    const f = executionFixture('Suspended_' + mode);
    const t = f.table.id;
    f.table.scripts = [
      script(
        'nested',
        'BC',
        'BR()',
        `
        if(${t}_ID.value===1) {
          instance.callFunction('${f.child.id}');
          if(${t}_ID.value!==1) throw Error('lost evaluator binding');
        }`,
      ),
      script(
        'late',
        'AC',
        '',
        mode === 'lateFailure'
          ? `if(${t}_ID.value===1) throw Error('late evaluator failure');`
          : '',
      ),
    ];
    f.child.scripts[0]!.text = `
      for(var action of ['commit','rollback']) {
        var denied=false; try { instance[action](); } catch(e) { denied=e.message.includes('TableEvaluator'); }
        if(!denied) throw Error('child destroyed atomic boundary');
      }
      var nested=instance.createTableEvaluator('${t}');
      nested.setValueOf('${t}_ID',2);nested.setValueOf('${t}_COUNT',20);
      if(nested.insert()!==1) throw Error('nested insert');
      var op=instance.createTableOperator('Insert','${t}');op.setValueOf('ID',3);op.setValueOf('COUNT',30);op.execute();
      session.setAttribute('AtomicChild','pending');
      var option=session.getOptionDialog();option.addOption('Continue');
      if(option.request('Evaluator child wait')!==0) throw Error('cancelled child');
      ${mode === 'childFailure' ? "throw Error('failed atomic child');" : ''}
      instance.returnMap.put('CHILD','resumed');`;
    f.root.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${t}');
      ev.setValueOf('${t}_ID',1);ev.setValueOf('${t}_COUNT',10);
      var count=-1;
      try { count=ev.insert(${mode === 'preview'}); } catch(e) { instance.returnMap.put('ERROR',e.message); }
      instance.returnMap.put('COUNT',count);
      if(${mode === 'save'}) instance.commit();`;
    const h = harness(f.definition);
    const before = h.snapshot();
    const waiting = await h.start(f.root.id);
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.pending?.dialog.title).toBe('Evaluator child wait');
    expect(h.snapshot()).toEqual(before);
    if (mode === 'cancel') {
      await h.store.cancelExecution(h.id, waiting.id, 'owner');
      expect(h.snapshot()).toEqual(before);
      expect(
        h.store.activeApplication(h.id, 'owner').session.attributes.AtomicChild,
      ).toBeUndefined();
      return;
    }
    const { state: done, count } = await h.options(waiting, before);
    expect(count).toBe(1);
    if (mode === 'childFailure') {
      // A caught failed child cannot turn the shared invocation into a success.
      expect(done.status).toBe('failed');
      expect(h.snapshot()).toEqual(before);
      expect(
        h.store.activeApplication(h.id, 'owner').session.attributes.AtomicChild,
      ).toBeUndefined();
      return;
    }
    expect(done.status, done.error).toBe('completed');
    if (mode === 'save') {
      expect(done.result?.COUNT).toBe(1);
      expect(done.commits).toBe(1);
      const after = h.snapshot();
      expect(after.tables[0]).toHaveLength(3);
      expect(after.history).toHaveLength(3);
      expect(after.versions).toHaveLength(3);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.AtomicChild).toBe(
        'pending',
      );
    } else {
      expect(done.result?.COUNT).toBe(mode === 'preview' ? 0 : -1);
      if (mode === 'lateFailure') expect(done.result?.ERROR).toBe('late evaluator failure');
      expect(done.commits).toBe(0);
      expect(h.snapshot()).toEqual(before);
      expect(
        h.store.activeApplication(h.id, 'owner').session.attributes.AtomicChild,
      ).toBeUndefined();
    }
  });

for (const preview of [true, false])
  test(`Evaluator owns XF200 child close commit across an interactive wait (preview=${preview})`, async () => {
    const f = executionFixture(preview ? 'ScreenPreviewEval' : 'ScreenSavedEval');
    const t = f.table.id;
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    f.table.scripts = [
      script(
        'screen',
        'BC',
        'BR()',
        `
      if(${t}_ID.value===1) instance.callFunction('${edit.id}');
    `,
      ),
    ];
    f.root.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${t}');
      ev.setValueOf('${t}_ID',1);ev.setValueOf('${t}_COUNT',10);
      if(ev.insert(${preview})!==${preview ? 0 : 1}) throw Error('count');
      ${preview ? '' : 'instance.commit();'}`;
    const h = harness(f.definition);
    const before = h.snapshot();
    const waiting = await h.start(f.root.id);
    expect(waiting.pending?.dialog.kind).toBe('record');
    expect(h.snapshot()).toEqual(before);
    const done = await h.reply(waiting, {
      action: 'save',
      values: {
        [t + '.ID']: '2',
        [t + '.COUNT']: '20',
        [t + '.NOTE']: 'child screen',
      },
    });
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(preview ? 0 : 1);
    if (preview) expect(h.snapshot()).toEqual(before);
    else {
      expect(h.snapshot().tables[0]).toHaveLength(2);
      expect(h.snapshot().history).toHaveLength(2);
      expect(h.snapshot().versions).toHaveLength(2);
    }
  });

for (const outcome of ['readOnly', 'write', 'throw'] as const)
  test(`RV-S08-01: FunctionAfterInsert inside Evaluator preserves prior parent writes (${outcome})`, async () => {
    const f = executionFixture('AfterAtomic_' + outcome);
    const t = f.table.id;
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    edit.attributes.FunctionAfterInsert = f.child.id;
    f.table.scripts = [
      script(
        'screen',
        'BC',
        'BR()',
        `
      if(${t}_ID.value===1) instance.callFunction('${edit.id}');`,
      ),
    ];
    f.child.scripts[0]!.text = `
      if(Number(instance.parmMap.get('ID'))!==2) throw Error('saved key lost');
      ${outcome === 'readOnly' ? '' : `var op=instance.createTableOperator('Insert','${t}');op.addValue('ID',3);op.addValue('COUNT',30);op.execute();`}
      ${outcome === 'throw' ? "throw Error('after insert failed');" : ''}`;
    f.root.scripts[0]!.text = `
      var prior=instance.createTableOperator('Insert','${t}');prior.addValue('ID',9);prior.addValue('COUNT',90);prior.execute();
      var ev=instance.createTableEvaluator('${t}');ev.setValueOf('${t}_ID',1);ev.setValueOf('${t}_COUNT',10);
      if(ev.insert()!==1) throw Error('outer insert');instance.commit();`;
    const h = harness(f.definition);
    const before = h.snapshot();
    const waiting = await h.start(f.root.id);
    expect(waiting.pending?.dialog.kind).toBe('record');
    expect(h.snapshot()).toEqual(before);
    let done = await h.reply(waiting, {
      action: 'save',
      values: {
        [t + '.ID']: '2',
        [t + '.COUNT']: '20',
      },
    });
    if (outcome === 'throw') {
      expect(done.pending?.dialog.title).toBe('登録後の処理');
      expect(done.pending?.dialog.message).toContain('after insert failed');
      expect(h.snapshot()).toEqual(before);
      done = await h.reply(done, { choice: 0 });
    }
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    const after = h.snapshot();
    const ids = outcome === 'write' ? [1, 2, 3, 9] : [1, 2, 9];
    expect(after.tables[0]!.map((row) => row.ID)).toEqual(ids);
    expect(after.history).toHaveLength(ids.length);
    expect(after.versions).toHaveLength(ids.length);
    expect(
      after.history
        .flatMap((row) => {
          const value = JSON.parse(String(row.after_json));
          return (value.rows ?? [value.values]).map((record: { ID: unknown }) => Number(record.ID));
        })
        .sort((a: number, b: number) => a - b),
    ).toEqual(ids);
    expect(
      after.versions
        .map((row) => Number(JSON.parse(String(row.record_key))[0]))
        .sort((a, b) => a - b),
    ).toEqual(ids);
  });

for (const failure of ['quota', 'interrupt'] as const)
  test(`RV-S08-02: retained XF310 retires ${failure} VM and a fresh invocation can commit`, async () => {
    const prefix = 'Retired_' + failure;
    const definition = headerDetailFixture(prefix);
    const document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    const side = sideEffects(prefix).table;
    document.tables.push(side);
    side.scripts = [
      script(
        'exhaust',
        'BC',
        'BR()',
        `
      if(${side.id}_VALUE.value===1) {
        var op=instance.createTableOperator('Insert','${side.id}');op.addValue('ID',2);op.addValue('VALUE',2);op.execute();
        session.setAttribute('Exhausted','discard');
        ${failure === 'quota' ? 'for(var i=0;i<1001;i++) session.getToday();' : 'while(true) {}'}
      }`,
      ),
    ];
    fn.scripts = [
      script(
        'effect',
        'BU',
        'AR()',
        `
      if(${prefix}_PROJECT_TITLE.value!=='before') {
        var ev=instance.createTableEvaluator('${side.id}');ev.setValueOf('${side.id}_ID',1);
        ev.setValueOf('${side.id}_VALUE',${prefix}_PROJECT_TITLE.value==='exhaust' ? 1 : 3);ev.insert();
      }`,
      ),
    ];
    const h = harness(definition);
    h.store.writeApplicationRecord(h.id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    const before = h.snapshot();
    const start = () => h.start(fn.id, { TENANT: '2026', CODE: 'A' });
    const save = (s: ExecutionState, title: string) => {
      expect(s.pending?.dialog.kind).toBe('aggregate');
      const snapshot = (s.pending!.dialog as AggregateDialog).snapshot;
      return h.reply(s, {
        action: 'save',
        aggregate: {
          definitionRevision: 1,
          key: snapshot.header.key,
          revision: snapshot.revision,
          header: { TITLE: title },
          rows: [],
        },
      });
    };
    const failed = await save(await start(), 'exhaust');
    expect(failed.status, failed.error ?? failed.pending?.dialog.message).toBe('failed');
    expect(failed.error).toContain(failure === 'quota' ? 'API呼出回数' : '実行時間');
    expect(h.snapshot()).toEqual(before);
    expect(h.store.activeApplication(h.id, 'owner').session.attributes.Exhausted).toBeUndefined();
    const saved = await save(await start(), 'accepted');
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.commits).toBe(1);
    const after = h.snapshot();
    expect(after.tables[3]).toMatchObject([{ ID: 1, VALUE: 3 }]);
    expect(after.history.length - before.history.length).toBe(2);
    expect(after.versions.length - before.versions.length).toBe(1);
  });

for (const failure of ['quota', 'interrupt'] as const)
  test(`RV-S08-02: child XF000 VM ${failure} unwinds inner and outer Evaluators before frame rollback`, async () => {
    const f = executionFixture('ChildExhaust_' + failure);
    const t = f.table.id;
    f.table.scripts = [
      script(
        'nested',
        'BC',
        'BR()',
        `
      if(${t}_ID.value===1) instance.callFunction('${f.child.id}');
      if(${t}_ID.value===2 && instance.parmMap.get('FAIL')) {
        var op=instance.createTableOperator('Insert','${t}');op.addValue('ID',3);op.addValue('COUNT',3);op.execute();
        session.setAttribute('ChildExhausted','discard');
        ${failure === 'quota' ? 'for(var i=0;i<10001;i++) session.getToday();' : 'while(true) {}'}
      }`,
      ),
    ];
    f.child.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${t}');ev.setValueOf('${t}_ID',2);ev.setValueOf('${t}_COUNT',20);ev.insert();`;
    f.root.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${t}');ev.setValueOf('${t}_ID',1);ev.setValueOf('${t}_COUNT',10);ev.insert();instance.commit();`;
    const h = harness(f.definition);
    const before = h.snapshot();
    const failed = await h.start(f.root.id, { FAIL: true });
    expect(failed.status, failed.error).toBe('failed');
    expect(failed.error).toContain(failure === 'quota' ? 'API呼出回数' : 'interrupted');
    expect(failed.error).not.toContain('復帰順序');
    expect(failed.error).not.toContain('no such savepoint');
    expect(h.snapshot()).toEqual(before);
    expect(
      h.store.activeApplication(h.id, 'owner').session.attributes.ChildExhausted,
    ).toBeUndefined();
    const done = await h.start(f.root.id, { FAIL: false });
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(h.snapshot().tables[0]).toMatchObject([
      { ID: 1, COUNT: 10 },
      { ID: 2, COUNT: 20 },
    ]);
    expect(h.snapshot().history).toHaveLength(2);
    expect(h.snapshot().versions).toHaveLength(2);
  });

function sideEffects(prefix: string) {
  const table = newTable(prefix + '_Side', 'Rule effects');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('VALUE', 'Value'), type: 'INTEGER', nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newFunction(prefix + '_RuleChild', table, 'XF000');
  child.table = '';
  child.scripts = [
    script(
      'effect',
      'execute',
      '',
      `
    var ev=instance.createTableEvaluator('${table.id}');
    ev.setValueOf('${table.id}_ID',Number(instance.parmMap.get('EFFECT'))+1000);
    ev.setValueOf('${table.id}_VALUE',42);if(ev.insert()!==1) throw Error('nested effect');
    session.setAttribute('CallerEffect','pending');
    var option=session.getOptionDialog();option.addOption('Continue');option.request('Caller rule wait');`,
    ),
  ];
  table.scripts = [
    script(
      'child',
      'BC',
      'BR()',
      `
    if(${table.id}_ID.value<1000) {
      instance.parmMap.put('EFFECT',${table.id}_ID.value);
      instance.callFunction('${child.id}');
      if(${table.id}_ID.value>=1000) throw Error('lost outer effect field');
    }`,
    ),
  ];
  const insert = (key: string) => `
    var ev=instance.createTableEvaluator('${table.id}');
    ev.setValueOf('${table.id}_ID',${key});ev.setValueOf('${table.id}_VALUE',7);
    if(ev.insert()!==1) throw Error('outer effect');`;
  return { table, child, insert };
}

for (const childCaller of [false, true])
  test(`XF110 ${childCaller ? 'common child' : 'ordinary'} Evaluator BU wait, CHECK, later AU failure, retry and audit`, async () => {
    const f = batchFixture(childCaller ? 'BatchChildEval' : 'BatchOrdinaryEval');
    const effects = sideEffects(f.document.id);
    f.document.tables.push(effects.table);
    f.document.functions.push(effects.child);
    f.batch.scripts = [
      script(
        'effect',
        'BU',
        'AR()',
        `
        if(${f.table.id}_COUNT.value>=10) {
          var original=${f.table.id}_ID;
          ${effects.insert(`${f.table.id}_ID.value`)}
          if(${f.table.id}_ID!==original) throw Error('caller column not restored');
        }`,
      ),
      script(
        'failure',
        'AU',
        '',
        `if(${f.table.id}_COUNT.value===13) throw Error('later caller failure');`,
      ),
    ];
    const h = harness(f.definition);
    expect((await h.start(f.seed.id)).status).toBe('completed');
    let s = await h.start(childCaller ? f.root.id : f.batch.id);
    const batch = (state: ExecutionState) => {
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('batch');
      return state.pending!.dialog as BatchDialog;
    };
    const enter = async (state: ExecutionState) => {
      state = await h.reply(state, {
        action: 'batchQuery',
        query: { offset: 0, direction: 'asc', search: '' },
      });
      return h.reply(state, {
        action: 'batchButton',
        source: batch(state).buttons.find((b) => b.action === 'NEXT')!.id,
        selections: batch(state)
          .page!.records.filter((r) => r.key.ID !== '3')
          .map(({ key, revision }) => ({ key, revision })),
      });
    };
    s = await enter(s);
    const before = h.snapshot();
    const edits = (state: ExecutionState, failure: boolean) =>
      batch(state).rows.map((row, index) => ({
        key: row.key,
        revision: row.revision,
        values: { [f.table.id + '.COUNT']: failure && index === 1 ? '13' : '12' },
      }));
    let result = await h.options(
      await h.reply(s, { action: 'batchCheck', edits: edits(s, true) }),
      before,
    );
    expect(result.count).toBe(2);
    s = result.state;
    expect(batch(s).message).toContain('全行');
    expect(h.snapshot()).toEqual(before);
    result = await h.options(
      await h.reply(s, {
        action: 'batchButton',
        source: batch(s).buttons.find((b) => b.action === 'UPDATE')!.id,
      }),
      before,
    );
    s = result.state;
    expect(s.status).toBe(childCaller ? 'failed' : 'completed');
    expect(s.error ?? s.result?.RETURN_MESSAGE).toContain('later caller failure');
    if (!childCaller) expect(s.result?.RETURN_CODE).toBe('99');
    expect(h.snapshot()).toEqual(before);
    s = await enter(await h.start(childCaller ? f.root.id : f.batch.id));
    result = await h.options(
      await h.reply(s, { action: 'batchCheck', edits: edits(s, false) }),
      before,
    );
    s = result.state;
    expect(batch(s).message).toContain('全行');
    result = await h.options(
      await h.reply(s, {
        action: 'batchButton',
        source: batch(s).buttons.find((b) => b.action === 'UPDATE')!.id,
      }),
      before,
    );
    expect(result.state.status, result.state.error).toBe('completed');
    const after = h.snapshot();
    expect(after.tables[2]).toHaveLength(4);
    expect(after.history.length - before.history.length).toBe(childCaller ? 7 : 6);
    expect(after.versions.length - before.versions.length).toBe(4);
  });

for (const childCaller of [false, true])
  test(`XF310 ${childCaller ? 'common child' : 'ordinary'} Evaluator BU wait, CHECK, later detail failure and atomic save`, async () => {
    const prefix = childCaller ? 'AggregateChildEval' : 'AggregateOrdinaryEval';
    const definition = headerDetailFixture(prefix);
    const document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    const effects = sideEffects(prefix);
    document.tables.push(effects.table);
    document.functions.push(effects.child);
    fn.scripts = [
      script(
        'effect',
        'BU',
        'AR()',
        `
      if(${prefix}_PROJECT_TITLE.value==='after') {
        var original=${prefix}_PROJECT_TITLE;
        ${effects.insert('1')}
        if(${prefix}_PROJECT_TITLE!==original) throw Error('caller header not restored');
      }`,
      ),
    ];
    fn.details[0]!.scripts = [
      script(
        'failure',
        'AU',
        '',
        `if(${prefix}_TASK_LABEL.value==='reject') throw Error('later detail failure');`,
      ),
    ];
    const root = newFunction(prefix + '_Root', document.tables[0]!, 'XF000');
    root.table = '';
    root.scripts = [script('call', 'execute', '', `instance.callFunction('${fn.id}');`)];
    document.functions.push(root);
    const h = harness(definition);
    h.store.writeApplicationRecord(h.id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    h.store.writeApplicationRecord(h.id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
    });
    const before = h.snapshot();
    let s = await h.start(childCaller ? root.id : fn.id, { TENANT: '2026', CODE: 'A' });
    const aggregate = (state: ExecutionState) => {
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('aggregate');
      return state.pending!.dialog as AggregateDialog;
    };
    const input = () => {
      const snap = aggregate(s).snapshot;
      return {
        key: snap.header.key,
        revision: snap.revision,
        definitionRevision: 1,
        header: { TITLE: 'after' },
        rows: [
          {
            operation: 'update' as const,
            key: snap.rows[0]!.key,
            revision: snap.rows[0]!.revision,
            values: { LABEL: 'reject' },
          },
        ],
      };
    };
    let request = input();
    let result = await h.options(await h.reply(s, { action: 'check', aggregate: request }), before);
    expect(result.count).toBe(1);
    s = result.state;
    expect(aggregate(s).message).toContain('まだ保存していません');
    expect(h.snapshot()).toEqual(before);
    result = await h.options(await h.reply(s, { action: 'save', aggregate: request }), before);
    s = result.state;
    expect(aggregate(s).message).toContain('later detail failure');
    expect(h.snapshot()).toEqual(before);
    request = input();
    request.rows[0]!.values.LABEL = 'accepted';
    result = await h.options(await h.reply(s, { action: 'save', aggregate: request }), before);
    expect(result.state.status, result.state.error).toBe('completed');
    expect(result.state.commits).toBe(1);
    const after = h.snapshot();
    expect(after.tables[3]).toHaveLength(2);
    expect(after.history.length - before.history.length).toBe(4);
    expect(after.versions.length - before.versions.length).toBe(2);
  });
