import { test, expect } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  newField,
  type AggregateDialog,
  type AggregateWrite,
  type AppAggregate,
  type ExecutionState,
  type ModelScript,
  type RecordValues,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import { OwnerClose } from './application-owner-close';
import { RegisteredOfferProjection } from './application-offer-projection';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { executeTableOperator } from './application-table-operator';
import {
  ApplicationTransactionCoordinator,
  type CheckpointPreparation,
} from './application-transaction-coordinator';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function script(id: string, event: string, phase: string, text: string): ModelScript {
  return { id, name: id, event, phase, text, attributes: {} };
}
function fixture() {
  const definition = headerDetailFixture('Review');
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-review-')));
  const id = store.create({ name: 'R20 review' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const key = { TENANT: '2026', CODE: 'A' };
  store.writeApplicationRecord(id, 'Review_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'before' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, 'Review_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq, COST: '0' },
    });
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, definition);
    store.applyApplication(id, revision + 1, document.id);
  };
  const raw = (view?: DatabaseSync) => {
    const db = view ?? openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, document.tables[0]!.id)))
          .all(),
        rows: db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, document.id, document.tables[1]!.id)) +
              ' ORDER BY SEQ',
          )
          .all(),
        notes: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, document.tables[2]!.id)))
          .all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      if (!view) db.close();
    }
  };
  const start = (functionId = fn.id, parameters: Record<string, unknown> = key) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: store.application(id).activeRevision!,
        parameters,
      },
      'owner',
    );
  const reply = async (
    state: ExecutionState,
    aggregate: AggregateWrite,
    action: 'save' | 'check' = 'save',
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, aggregate, values: {} },
      'owner',
    );
  const parent = (parameters: RecordValues = key) => {
    const entry = newFunction('Review_ENTRY', document.tables[0]!, 'XF000');
    entry.scripts = [
      script(
        'child',
        'execute',
        '',
        `var p=new instance.parmMap.constructor();
      ${Object.entries(parameters)
        .map(([key, value]) => `p.put(${JSON.stringify(key)},${JSON.stringify(value)});`)
        .join('\n')}
      var r=session.executeFunction(${JSON.stringify(fn.id)},p);
      instance.returnMap.put('CHILD_CODE',r.get('RETURN_CODE'));
      instance.returnMap.put('CONTINUED',true);`,
      ),
    ];
    document.functions.push(entry);
    return entry;
  };
  return { definition, document, fn, store, id, key, apply, raw, start, reply, parent };
}
function dialog(state: ExecutionState): AggregateDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(snapshot: AppAggregate): AggregateWrite {
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

test('4b keeps the live aggregate field/Map across wait and rewind without exporting projection SQL', async () => {
  const f = fixture();
  const table = f.document.tables[0]!;
  f.fn.scripts.push(
    script(
      'install',
      'AR',
      'AR()',
      `
      globalThis.held=instance.returnMap; globalThis.reads=0; globalThis.armed=false;
      Object.defineProperty(Review_PROJECT_TITLE,'warning',{get(){
        if(!armed) return '';
        armed=false; reads++;
        const read=()=>{const op=instance.createTableOperator('Select','Review_PROJECT');if(!op.next())throw Error('missing row');return op.getValueOf('TITLE');};
        const title=read();
        const count=instance.createTableOperator("UPDATE Review_PROJECT SET TITLE='getter only' WHERE CODE='A'").execute();
        const reread=read();
        if(count!==1 || reread!=='getter only') throw Error('getter SQL did not share its disposable image: '+count+' / '+reread);
        if(instance.createTableOperator('DELETE FROM Review_TASK WHERE SEQ=2').execute()!==1 ||
           instance.createTableOperator('SELECT COUNT(*) FROM Review_TASK WHERE SEQ=2').execute()!==0)
          throw Error('getter DELETE is not visible in its own image');
        held.put('GETTER',title+':'+reads);
        if(held.get('THROW')) throw Error('ordinary recovery getter');
        return title+':'+reads;
      }});`,
    ),
    script(
      'suspend',
      'BU',
      'AS()',
      `instance.setStatusMessage('wait'); held.put('RESUMED',held===instance.returnMap);`,
    ),
  );
  f.apply();
  const definitionRevision = f.store.application(f.id).activeRevision!;
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, definitionRevision);
  bindSession(db, session, f.document);
  const prefix = f.raw();
  const identity = {
    sessionId: session.id,
    projectId: f.id,
    definitionId: f.document.id,
    definitionRevision,
  };
  const { port, calls, receipts } = testApplicationWorkspacePort(db, identity);
  let prepare: ((borrow: CheckpointPreparation<DatabaseSync>) => void) | undefined;
  const tx = new ApplicationTransactionCoordinator(port, identity, {
    prepare: (_, borrow) => prepare?.(borrow),
  });
  const admitted = tx.borrow(f.fn.id);
  if (admitted.kind !== 'owned') throw Error('workspace admission');
  const { owner } = admitted;
  const projection = new RegisteredOfferProjection(tx, owner, f.document);
  const close = new OwnerClose('XF310', () => {}, { coordinator: tx, owner });
  const rules = new RuleExecution(
    db,
    f.document,
    f.fn.id,
    {},
    undefined,
    undefined,
    { main: close },
    projection,
  );
  const values = { ...f.key, TITLE: 'before' };
  const scope = Object.fromEntries(
    Object.entries(values).map(([id, value]) => [table.id + '.' + id, value]),
  );
  const live = () => tx.manual(owner, f.raw);
  const update = (title: string) =>
    tx.manual(owner, (view) =>
      expect(
        executeTableOperator(view, f.document, {
          operation: 'update',
          table: table.id,
          sqlConstructor: true,
          order: '',
          fields: '',
          distinct: false,
          keys: [],
          sqlText: `UPDATE Review_PROJECT SET TITLE='${title}' WHERE CODE='A'`,
        }),
      ).toBe(1),
    );
  const arm = (fail: boolean) =>
    rules.run([script('arm', 'execute', '', `armed=true;held.put('THROW',${fail});`)], 'arm');
  let markWaiting!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((ready) => {
    markWaiting = ready;
  });
  const resume = new Promise<void>((ready) => {
    release = ready;
  });
  let suspended: Promise<RecordValues> | undefined;
  try {
    await rules.enableAsync(async (input) => {
      expect(input.action).toBe('status');
      expect(tx.wait(owner, { stepId: 'resume-projection' }).kind).toBe('waiting');
      markWaiting();
      await resume;
      return null;
    });
    await rules.evaluateAsync(table, f.fn, values, 'AR', 'AR()', undefined, scope);
    update('pending A');
    const a = live();
    arm(false);
    expect(rules.states(scope).Review_PROJECT_TITLE!.warning).toBe('pending A:1');
    expect(live()).toEqual(a);
    expect(f.raw()).toEqual(prefix);
    expect(receipts).toEqual([]);

    suspended = rules.evaluateAsync(table, f.fn, values, 'BU', 'AS()', undefined, scope);
    await Promise.race([waiting, suspended]);
    expect(calls).toEqual(['trial', 'wait']);
    expect(f.raw()).toEqual(prefix);
    expect(tx.resume(owner, { stepId: 'resume-projection', epoch: admitted.epoch }).kind).toBe(
      'resumed',
    );
    expect(live()).toEqual(a);
    const rewound = tx.rewind(owner);
    expect(rewound.kind).toBe('rewound');
    if (rewound.kind === 'rewound') expect(rewound.epoch).not.toBe(admitted.epoch);
    expect(live()).toEqual(prefix);
    release();
    await suspended;
    rules.signalOwnerClose(close, {
      origin: 'operator-constructor',
      diagnostic: 'host-classified constructor result',
    });
    expect(rules.returnMap()).toMatchObject({
      RESUMED: true,
      RETURN_CODE: '99',
      GETTER: 'pending A:1',
    });
    expect(close.lastSignal?.origin).toBe('operator-constructor');

    arm(true);
    expect(() => rules.states(scope)).toThrow('ordinary recovery getter');
    expect(rules.returnMap()).toMatchObject({ GETTER: 'before:2', RETURN_CODE: '99' });
    expect(live()).toEqual(prefix);
    update('real B');
    tx.manual(owner, (view) =>
      expect(
        executeTableOperator(view, f.document, {
          operation: 'delete',
          table: 'Review_TASK',
          sqlConstructor: true,
          order: '',
          fields: '',
          distinct: false,
          keys: [],
          sqlText: 'DELETE FROM Review_TASK WHERE SEQ=1',
        }),
      ).toBe(1),
    );
    const b = live();
    expect(b.rows).toEqual(prefix.rows.filter((row) => row.SEQ !== 1));
    const removedKey = (row: (typeof b.versions)[number]) =>
      row.table_id === 'Review_TASK' && row.record_key === '["2026","A","1"]';
    const retained = (row: (typeof b.versions)[number]) =>
      !removedKey(row) && row.table_id !== table.id;
    expect(b.versions.filter(retained)).toEqual(prefix.versions.filter(retained));
    expect(b.versions.find(removedKey)?.token).toEqual(expect.any(String));
    expect(b.versions.find(removedKey)?.token).not.toBe(prefix.versions.find(removedKey)?.token);
    expect(b.versions).toHaveLength(prefix.versions.length);
    expect(f.raw()).toEqual(prefix);
    expect(b.audit.slice(prefix.audit.length)).toMatchObject([
      {
        operation: 'operator-update',
        before_json: expect.stringContaining('before'),
        after_json: expect.stringContaining('real B'),
      },
      {
        operation: 'operator-delete',
        before_json: expect.stringContaining('before 1'),
        after_json: JSON.stringify({ table: 'Review_TASK', rows: [] }),
      },
    ]);
    expect(b.audit.slice(0, prefix.audit.length)).toEqual(prefix.audit);
    arm(false);
    prepare = (borrow) =>
      projection.preflight(borrow, () => {
        expect(rules.states(scope).Review_PROJECT_TITLE!.warning).toBe('real B:3');
        expect(rules.snapshotMaps().returnMap).toMatchObject({
          GETTER: 'real B:3',
          RETURN_CODE: '99',
        });
      });
    expect(tx.checkpoint(owner, 'real-B', { kind: 'explicit', permitted: true })).toMatchObject({
      kind: 'committed',
      receipt: { auditRows: 2, outputIds: [] },
    });
    expect(f.raw()).toEqual(b);
    arm(false);
    expect(rules.states(scope).Review_PROJECT_TITLE!.warning).toBe('real B:4');
    projection.close();
    projection.close();
    expect(tx.retire(owner)).toEqual({ kind: 'returned' });
    expect(calls).toEqual([
      'trial',
      'wait',
      'resume',
      'rewind',
      'trial',
      'trial',
      'commit',
      'rebase',
      'trial',
    ]);
    expect(receipts).toHaveLength(1);
    expect(f.raw()).toEqual(b);
  } finally {
    release();
    await suspended?.catch(() => {});
    rules.close();
    db.close();
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test.each(['session named', 'session SQL', 'resume failure'] as const)(
  '4b RuleExecution %s does not settle pending work or disclose it',
  async (scenario) => {
    const f = fixture();
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const identity = {
      sessionId: session.id,
      projectId: f.id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const { port, calls, receipts, failNextResume } = testApplicationWorkspacePort(db, identity);
    const tx = new ApplicationTransactionCoordinator(port, identity);
    const admitted = tx.borrow(f.fn.id);
    if (admitted.kind !== 'owned') throw Error('workspace admission');
    const { owner, epoch } = admitted;
    const projection = new RegisteredOfferProjection(tx, owner, f.document);
    const close = new OwnerClose('XF310', () => {}, { coordinator: tx, owner });
    const rules = new RuleExecution(
      db,
      f.document,
      f.fn.id,
      {},
      undefined,
      undefined,
      { main: close },
      projection,
    );
    const step = { stepId: 'registered-projection', revision: 'offered' };
    try {
      const prefix = f.raw();
      tx.manual(owner, (view) =>
        expect(
          executeTableOperator(view, f.document, {
            operation: 'update',
            table: 'Review_PROJECT',
            sqlConstructor: true,
            order: '',
            fields: '',
            distinct: false,
            keys: [],
            sqlText: "UPDATE Review_PROJECT SET TITLE='A' WHERE CODE='A'",
          }),
        ).toBe(1),
      );
      const pending = tx.manual(owner, f.raw);
      expect(pending.header).toMatchObject([{ TITLE: 'A' }]);
      expect(pending.audit).toHaveLength(prefix.audit.length + 1);
      expect(pending.versions).not.toEqual(prefix.versions);
      expect(f.raw()).toEqual(prefix);
      if (scenario === 'resume failure') {
        expect(rules.snapshotMaps().returnMap).toMatchObject({ RETURN_CODE: '00' });
        const parked = tx.wait(owner, step);
        if (parked.kind !== 'waiting') throw Error('projection did not wait');
        const failure = new Error('validated resume failed');
        failNextResume(failure);
        expect(tx.resume(owner, { ...step, epoch, revision: 'stale' })).toEqual({
          kind: 'refused',
          reason: 'stale',
        });
        expect(f.raw(db)).toEqual(pending);
        expect(tx.resume(owner, { ...step, epoch })).toEqual({
          kind: 'terminal',
          fault: { kind: 'failed', cause: failure },
        });
        expect(f.raw(db)).toEqual(prefix);
        expect(tx.resume(owner, { ...step, epoch })).toEqual({ kind: 'refused', reason: 'stale' });
        const successor = tx.borrow('successor');
        if (successor.kind !== 'owned') throw Error('fresh epoch did not admit');
        expect(successor.epoch).not.toBe(epoch);
        const next = tx.wait(successor.owner, step);
        if (next.kind !== 'waiting') throw Error('successor did not wait');
        expect(port.returnBorrow(parked.retained)).toEqual({ kind: 'returned' });
        expect(tx.resume(successor.owner, { ...step, epoch: successor.epoch }).kind).toBe(
          'resumed',
        );
        expect(port.returnBorrow(next.retained)).toEqual({ kind: 'returned' });
        expect(tx.manual(successor.owner, f.raw)).toEqual(prefix);
        expect(() => rules.snapshotMaps()).toThrow('no active owner use-right');
        expect(tx.manual(successor.owner, f.raw)).toEqual(prefix);
        expect(calls).toEqual(['wait', 'resume', 'wait', 'resume']);
      } else {
        const args =
          scenario === 'session named'
            ? "'Select','Review_PROJECT'"
            : "'SELECT TITLE FROM Review_PROJECT'";
        rules.run(
          [
            script(
              'getter',
              'execute',
              '',
              `
          const held=instance.returnMap;
          Object.defineProperty(instance,'returnMap',{get(){
            try {const read=session.createTableOperator(${args}); if(read.next())held.put('LEAK',read.getValueOf('TITLE'));} catch(e) {}
            return held;
          }});`,
            ),
          ],
          'Session factory',
        );
        expect(() => rules.snapshotMaps()).toThrow(
          'Webの画面表示中は実行できません: Session TableOperator factory',
        );
        expect(tx.checkpoint(owner, 'forbidden', { kind: 'explicit', permitted: true })).toEqual({
          kind: 'refused',
          reason: 'stale',
        });
        expect(f.raw(db)).toEqual(prefix);
        expect(calls).toEqual(['discard']); // no scratch acquisition or independent SQL
      }
      expect(f.raw()).toEqual(prefix);
      expect(receipts).toEqual([]);
    } finally {
      rules.close();
      db.close();
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

test('RV-ACC-1111A-02 XF310 header/detail native empty numeric setters preserve CHECK and write zero', async () => {
  const f = fixture();
  try {
    const header = f.document.tables[0]!;
    header.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 20, scale: 2 });
    f.fn.fields.push({ source: header.id + '.AMOUNT', caption: '', options: '', visible: true });
    f.fn.scripts.push(
      script('empty-header', 'BU', 'AS()', "Review_PROJECT_AMOUNT.setValue('');"),
      script(
        'after-empty-header',
        'AU',
        '',
        "if(Review_PROJECT_AMOUNT.raw!=='')throw Error('header SQL transfer leaked to AU');",
      ),
    );
    f.fn.details[0]!.scripts.push(
      script('empty-detail', 'BU', 'AS()', "Review_TASK_COST.setValue('');"),
      script(
        'after-empty-detail',
        'AU',
        '',
        "if(Review_TASK_COST.getValue()!=='')throw Error('detail SQL transfer leaked to AU');",
      ),
    );
    f.apply();
    const snapshot = f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    const before = f.raw();
    expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toEqual({
      checked: true,
    });
    expect(f.raw()).toEqual(before);
    expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().header[0]!.AMOUNT).toBe('0.00');
    expect(f.raw().rows.map((row) => row.COST)).toEqual(['0.00', '0.00']);
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  for (const failure of [false, true]) {
    test(`RV-01 ${mode}: calculated values/variants/oldValue survive ${failure ? 'later AU rollback and correction' : 'CHECK, restoration and stale input echo'}`, async () => {
      const f = fixture();
      f.fn.scripts.push(
        script(
          'calculate-header',
          'BU',
          'AS()',
          `
        if(Review_PROJECT_TITLE.getOldValue()!=='before') throw new Error('header oldValue changed');
        if(!instance.getVariant('headerCalc') && Review_PROJECT_TITLE.value==='input header') {
          Review_PROJECT_TITLE.setValue('computed header'); instance.setVariant('headerCalc',1);
        }
        if(instance.getVariant('headerCalc')) {
          Review_PROJECT_TITLE.setEnabled(false);
          Review_PROJECT_TITLE.setWarning('header:'+instance.getVariant('headerCalc'));
        }`,
        ),
      );
      f.fn.details[0]!.scripts.push(
        script(
          'calculate-row',
          'BU',
          'AS()',
          `
        var seq=Review_TASK_SEQ.value;
        if(Review_TASK_LABEL.getOldValue()!=='before '+seq) throw new Error('row oldValue changed');
        if(!instance.getVariant('rowCalc'+seq) && Review_TASK_LABEL.value==='input row') {
          Review_TASK_LABEL.setValue('computed row'); instance.setVariant('rowCalc'+seq,1);
        }
        if(instance.getVariant('rowCalc'+seq)) {
          Review_TASK_LABEL.setEnabled(false);
          Review_TASK_LABEL.setWarning('row:'+instance.getVariant('rowCalc'+seq));
        }`,
        ),
      );
      if (failure)
        f.fn.details[0]!.scripts.push(
          script(
            'later-rejection',
            'AU',
            '',
            `
        if(Review_TASK_SEQ.value===2 && Review_TASK_COST.value===1.25) Review_TASK_COST.setError('correct second row');`,
          ),
        );
      const entry = mode === 'child' ? f.parent() : f.fn;
      f.apply();
      const before = f.raw();
      let state = mode === 'legacy' ? undefined : await f.start(entry.id);
      const snapshot = state
        ? dialog(state).snapshot
        : f.store.applicationAggregate(f.id, f.fn.id, f.key);
      const request = input(snapshot);
      request.header = { TITLE: 'input header' };
      request.rows[0]!.values = { LABEL: 'input row' };
      // Composite identities are value-based, never dependent on JSON property order.
      request.rows[0]!.key = Object.fromEntries(Object.entries(request.rows[0]!.key!).reverse());
      request.rows[1]!.values = { COST: failure ? '1.25' : '0' };
      if (state) state = await f.reply(state, request, failure ? 'save' : 'check');
      else if (failure)
        expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, request)).toThrow(
          'correct second row',
        );
      else
        expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toEqual({
          checked: true,
        });
      expect(f.raw()).toEqual(before);
      const restored = state ? f.store.executionState(f.id, state.id, 'owner') : undefined;
      const offer = restored
        ? dialog(restored).snapshot
        : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
      expect(offer.header.values['Review_PROJECT.TITLE']).toBe('computed header');
      expect(offer.rows[0]!.values['Review_TASK.LABEL']).toBe('computed row');
      expect(offer.header.fieldStates!['Review_PROJECT.TITLE']).toMatchObject({
        enabled: false,
        warning: 'header:1',
      });
      expect(offer.rows[0]!.fieldStates!['Review_TASK.LABEL']).toMatchObject({
        enabled: false,
        warning: 'row:1',
      });
      if (restored) {
        expect(dialog(restored).input!.header.TITLE).toBe('computed header');
        expect(dialog(restored).input!.rows[0]!.values.LABEL).toBe('computed row');
        if (failure) expect(dialog(restored).message).toContain('correct second row');
      }
      // A forged disabled value is not a new trusted baseline, even after a failed attempt.
      const forged = structuredClone(request);
      forged.header.TITLE = 'forged';
      if (restored) {
        state = await f.reply(restored, forged);
        expect(dialog(state).message).toContain('変更できない');
        expect(dialog(state).input!.header.TITLE).toBe('computed header');
      } else
        expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, forged)).toThrow(
          '変更できない',
        );
      expect(f.raw()).toEqual(before);
      // Deliberately echo the pre-calculation accepted text: it must not reload guest cells.
      if (failure) request.rows[1]!.values = { COST: '2.50' };
      if (state) {
        const saved = await f.reply(state, request);
        expect(saved.status, saved.error).toBe('completed');
        expect(saved.result?.[mode === 'child' ? 'CHILD_CODE' : 'RETURN_CODE']).toBe('20');
      } else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
      const saved = f.raw();
      expect(saved.header[0]!.TITLE).toBe('computed header');
      expect(saved.rows[0]!.LABEL).toBe('computed row');
      expect(saved.rows).toHaveLength(2);
    });
  }

  test(`RV-02 ${mode}: BD rejects CHECK/save before AD; rows, audit and versions remain unchanged`, async () => {
    const f = fixture();
    f.fn.details[0]!.scripts.push(
      script(
        'reject-delete',
        'BD',
        'AR()',
        `Review_TASK_LABEL.setError('cannot remove current row');`,
      ),
      script(
        'clear-after-delete',
        'AD',
        '',
        `Review_TASK_LABEL.setError(false); instance.setVariant('adRan',true);`,
      ),
    );
    f.fn.scripts.push(
      script(
        'check-ad',
        'BU',
        'AS()',
        `Review_PROJECT_TITLE.setWarning(instance.getVariant('adRan')?'AD ran':'AD absent');`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const before = f.raw();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const request = input(
      state ? dialog(state).snapshot : f.store.applicationAggregate(f.id, f.fn.id, f.key),
    );
    request.rows[0]!.operation = 'delete';
    for (const check of [true, false]) {
      if (state) {
        state = await f.reply(state, request, check ? 'check' : 'save');
        expect(dialog(state).message).toContain('cannot remove current row');
        expect(dialog(state).snapshot.header.fieldStates!['Review_PROJECT.TITLE']?.warning).toBe(
          'AD absent',
        );
      } else {
        expect(() =>
          check
            ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
            : f.store.writeApplicationAggregate(f.id, f.fn.id, request),
        ).toThrow('cannot remove current row');
        expect(
          f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true).header.fieldStates![
            'Review_PROJECT.TITLE'
          ]?.warning,
        ).toBe('AD absent');
      }
      expect(f.raw()).toEqual(before);
    }
    request.rows[0]!.operation = 'update';
    if (state) expect((await f.reply(state, request)).status).toBe('completed');
    else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().rows).toHaveLength(2);
  });
}

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  test(`RV-01 ${mode}: explicit NULL input preserves setter semantics through CHECK, restoration and save`, async () => {
    const f = fixture();
    f.document.tables[1]!.fields.push(newField('MEMO', 'Memo'));
    f.fn.details[0]!.columns.push({
      source: 'Review_TASK.MEMO',
      caption: 'Memo',
      visible: true,
      options: '',
    });
    f.fn.details[0]!.scripts.push(
      script(
        'explicit-null',
        'BU',
        'BR()',
        `
      if(Review_TASK_SEQ.value===1) {
        if(instance.getVariant('nullOffered')) {
          if(Review_TASK_MEMO.getValue()!==null || Review_TASK_COST.getValue()!=='' ||
              Review_TASK_MEMO.getOldValue()!=='' || Review_TASK_COST.getOldValue()!=='0.0')
            throw Error('explicit NULL input lost setter semantics');
          Review_TASK_MEMO.setWarning('setter input');
        } else if(Review_TASK_MEMO.getValue()!=='' || Review_TASK_COST.getValue()!=='0.0')
          throw Error('DB NULL did not use read semantics');
      }`,
      ),
    );
    f.fn.details[0]!.scripts.push(
      script(
        'mark-null-offer',
        'BU',
        'AR()',
        `
      if(Review_TASK_SEQ.value===1) instance.setVariant('nullOffered',true);`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const row = f.store.applicationRecord(f.id, 'Review_TASK_EDIT', {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: '1',
    });
    f.store.writeApplicationRecord(f.id, 'Review_TASK_EDIT', 'update', {
      definitionRevision: f.store.application(f.id).activeRevision!,
      key: row.key,
      revision: row.revision,
      values: { COST: null },
    });
    const before = f.raw();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const snapshot = state
      ? dialog(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    request.rows[0]!.values = { MEMO: null, COST: null };
    if (state) state = await f.reply(state, request, 'check');
    else f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
    const restored = state
      ? dialog(f.store.executionState(f.id, state.id, 'owner')).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
    expect(restored.rows[0]!.values['Review_TASK.MEMO']).toBeNull();
    expect(restored.rows[0]!.fieldStates!['Review_TASK.MEMO']?.warning).toBe('setter input');
    expect(f.raw()).toEqual(before);
    if (state) expect((await f.reply(state, request)).status).toBe('completed');
    else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().rows[0]!.MEMO).toBeNull();
    expect(f.raw().rows[0]!.COST).toBeNull();
  });
}

for (const mode of ['ordinary', 'child'] as const) {
  test(`RV-03 ${mode}: numbered disabled UPDATE is offered as unavailable and rejects direct save replies`, async () => {
    const f = fixture();
    f.fn.buttons[0]!.number = '7';
    f.fn.buttons[0]!.position = 0;
    const parameters = { ...f.key, DISABLED_BUTTON_LIST: '7' };
    const entry = mode === 'child' ? f.parent(parameters) : f.fn;
    f.apply();
    const before = f.raw();
    const state = await f.start(entry.id, parameters);
    expect(dialog(state).operations?.save).toBe(false);
    const request = input(dialog(state).snapshot);
    request.header.TITLE = 'forged save';
    await expect(f.reply(state, request)).rejects.toThrow('UPDATE');
    expect(f.raw()).toEqual(before);
    expect(f.store.executionState(f.id, state.id, 'owner').pending!.stepId).toBe(
      state.pending!.stepId,
    );
    const checked = await f.reply(state, request, 'check');
    expect(dialog(checked).message).toContain('まだ保存していません');
    expect(dialog(checked).operations?.save).toBe(false);
    expect(f.raw()).toEqual(before);
    const cancelled = await f.store.replyExecution(
      f.id,
      checked.id,
      { stepId: checked.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(cancelled.status).toBe('completed');
    expect(f.raw()).toEqual(before);
  });
}

for (const target of ['header', 'row', 'summary'] as const) {
  test(`RV-05: initial ${target} BU field errors open a correctable offer; CHECK/save reject until corrected`, async () => {
    const f = fixture();
    const rules = target !== 'row' ? f.fn.scripts : f.fn.details[0]!.scripts;
    const binding = target !== 'row' ? 'Review_PROJECT_TITLE' : 'Review_TASK_LABEL';
    rules.push(
      script(
        'initial-rejection',
        'BU',
        target === 'summary' ? 'AS()' : 'AR()',
        `if(${binding}.value.indexOf('before')===0) ${binding}.setError('correct loaded value');`,
      ),
    );
    f.apply();
    const before = f.raw();
    let state = await f.start();
    const offer = dialog(state).snapshot;
    expect(
      (target !== 'row' ? offer.header : offer.rows[0]!).fieldStates![
        binding.replace('_PROJECT_', '_PROJECT.').replace('_TASK_', '_TASK.')
      ]?.error,
    ).toBe('correct loaded value');
    const request = input(offer);
    for (const action of ['check', 'save'] as const) {
      state = await f.reply(state, request, action);
      expect(dialog(state).message).toContain('correct loaded value');
      expect(f.raw()).toEqual(before);
    }
    if (target !== 'row') request.header.TITLE = 'corrected';
    else for (const row of request.rows) row.values.LABEL = 'corrected';
    state = await f.reply(state, request, 'check');
    expect(dialog(state).message).toContain('まだ保存していません');
    expect(f.raw()).toEqual(before);
    expect((await f.reply(state, request)).status).toBe('completed');
  });
}

test('RV-05: initial script exceptions remain fatal, not editable field diagnostics', async () => {
  const f = fixture();
  f.fn.scripts.push(script('fatal', 'BU', 'AR()', `throw new Error('fatal initial script');`));
  f.apply();
  const before = f.raw();
  const state = await f.start();
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('fatal initial script');
  expect(f.raw()).toEqual(before);
});

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  test(`RV-06 ${mode}: new-row BC shares an authorized unsaved header draft and preserves header oldValue on restore`, async () => {
    const f = fixture();
    f.fn.details[0]!.scripts.push(
      script(
        'draft-default',
        'BC',
        'AR()',
        `
      if(Review_PROJECT_TITLE.getOldValue()!=='before') throw new Error('preview changed header oldValue');
      Review_TASK_LABEL.setValue(Review_PROJECT_TITLE.value);
      Review_TASK_LABEL.setEnabled(false);
      Review_TASK_COST.setValueList(Review_PROJECT_TITLE.value==='draft header'?['1.25']:['2.50']);`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const before = f.raw();
    const rowId = randomUUID();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const snapshot = state
      ? dialog(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    request.header.TITLE = 'draft header';
    request.rows.push({ operation: 'create', rowId, values: { SEQ: '3' } });
    if (state) {
      state = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version: 1, values: { SEQ: '3' } },
          values: {},
        },
        'owner',
      );
      state = f.store.executionState(f.id, state.id, 'owner');
    } else
      f.store.previewAggregateRow(f.id, f.fn.id, {
        key: f.key,
        revision: snapshot.revision,
        rowId,
        version: 1,
        values: { SEQ: '3' },
        header: request.header,
      });
    const preview = state
      ? dialog(state).previews[rowId]!
      : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true).previews![rowId]!;
    expect(preview.values['Review_TASK.LABEL']).toBe('draft header');
    expect(preview.fieldStates!['Review_TASK.LABEL']?.enabled).toBe(false);
    expect(preview.fieldStates!['Review_TASK.COST']?.valueList).toEqual(['1.25']);
    expect(f.raw()).toEqual(before);
    // Primary-key spoofing cannot enter shared header cells during a preview.
    if (state) {
      const forged = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateRow',
          aggregate: { ...request, header: { CODE: 'B' } },
          row: { rowId, version: 2, values: { SEQ: '3' } },
          values: {},
        },
        'owner',
      );
      expect(dialog(forged).message).toContain('変更できない');
      state = forged;
    } else
      expect(() =>
        f.store.previewAggregateRow(f.id, f.fn.id, {
          key: f.key,
          revision: snapshot.revision,
          rowId,
          version: 2,
          values: { SEQ: '3' },
          header: { CODE: 'B' },
        }),
      ).toThrow('変更できない');
    expect(f.raw()).toEqual(before);
    if (state) {
      state = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version: 3, values: { SEQ: '3', OWNER: 'B' } },
          values: {},
        },
        'owner',
      );
      expect(dialog(state).message).toContain('別の見出し');
    } else
      expect(() =>
        f.store.previewAggregateRow(f.id, f.fn.id, {
          key: f.key,
          revision: snapshot.revision,
          rowId,
          version: 3,
          values: { SEQ: '3', OWNER: 'B' },
        }),
      ).toThrow('別の見出し');
    expect(f.raw()).toEqual(before);
    request.rows.at(-1)!.values = { SEQ: '3', COST: '1.25' };
    if (state) expect((await f.reply(state, request)).status).toBe('completed');
    else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    const saved = f.raw();
    expect(saved.header[0]!.TITLE).toBe('draft header');
    expect(saved.rows[2]!.LABEL).toBe('draft header');
  });
}

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  test(`RV-02 ${mode}: header BD/AS veto also gates current-row removal before an error-clearing AD`, async () => {
    const f = fixture();
    f.fn.scripts.push(
      script(
        'delete-summary-veto',
        'BD',
        'AS()',
        `Review_PROJECT_TITLE.setError('header delete summary veto');`,
      ),
      script(
        'ad-state',
        'BU',
        'AS()',
        `Review_PROJECT_TITLE.setWarning(instance.getVariant('adRan')?'AD ran':'AD absent');`,
      ),
    );
    f.fn.details[0]!.scripts.push(
      script(
        'ad-clear',
        'AD',
        '',
        `
      Review_PROJECT_TITLE.setError(false); Review_TASK_LABEL.setError(false); instance.setVariant('adRan',true);`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const before = f.raw();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const request = input(
      state ? dialog(state).snapshot : f.store.applicationAggregate(f.id, f.fn.id, f.key),
    );
    request.rows[0]!.operation = 'delete';
    for (const action of ['check', 'save'] as const) {
      if (state) {
        state = await f.reply(state, request, action);
        expect(dialog(state).message).toContain('header delete summary veto');
      } else
        expect(() =>
          action === 'check'
            ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
            : f.store.writeApplicationAggregate(f.id, f.fn.id, request),
        ).toThrow('header delete summary veto');
      const offer = state
        ? dialog(state).snapshot
        : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
      expect(offer.header.fieldStates!['Review_PROJECT.TITLE']).toMatchObject({
        invalid: true,
        warning: 'AD absent',
      });
      expect(f.raw()).toEqual(before);
    }
    request.rows[0]!.operation = 'update';
    if (state) expect((await f.reply(state, request)).status).toBe('completed');
    else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().rows).toHaveLength(2);
  });
}

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  for (const access of ['lookup', 'global'] as const) {
    for (const errorTarget of ['header', 'detail'] as const) {
      test(`RV-08 ${mode}/${access}/${errorTarget}: header BD/AS retains the deleted row, references, oldValue, changes and diagnostics`, async () => {
        const f = fixture();
        f.fn.details[0]!.scripts.push(
          script(
            'stage-delete-row',
            'BD',
            'AR()',
            `
          Review_TASK_LABEL.setValue('detail staged '+Review_TASK_SEQ.getValue());
          Review_TASK_LABEL.setWarning('detail BD');
          project_TITLE.setWarning('reference BD');`,
          ),
          script(
            'after-delete',
            'AD',
            '',
            `
          if(Review_TASK_SEQ.getValue()!==2) throw Error('AD ran on rejected row');
          if(Review_TASK_LABEL.getValue()!=='summary staged 2' ||
              Review_TASK_LABEL.getOldValue()!=='before 2' ||
              Review_TASK_LABEL.getWarning()!=='detail BD summary BD' ||
              project_TITLE.getWarning()!=='reference BD summary reference')
            throw Error('AD lost header BD row state');
          instance.setVariant('adRan',2);
          var op=instance.createTableOperator('Insert','Review_NOTE');
          op.addValue('DAY','2026-10-12'); op.addValue('REF','A');
          op.addValue('TEXT',Review_TASK_LABEL.getValue()); op.execute();`,
          ),
        );
        const row =
          access === 'lookup'
            ? `instance.getFieldObjectByID('Review_TASK','SEQ')`
            : 'Review_TASK_SEQ';
        const label =
          access === 'lookup'
            ? `instance.getFieldObjectByID('Review_TASK','LABEL')`
            : 'Review_TASK_LABEL';
        const reference =
          access === 'lookup' ? `instance.getFieldObjectByID('project','TITLE')` : 'project_TITLE';
        f.fn.scripts.push(
          script(
            'row-aware-delete-summary',
            'BD',
            'AS()',
            `
          var row=${row}, label=${label}, ref=${reference};
          if(!row || !label || !ref) throw Error('deleted row binding unavailable');
          var seq=row.getValue();
          if(label.getValue()!=='detail staged '+seq || label.getOldValue()!=='before '+seq ||
              label.getWarning()!=='detail BD' || ref.getValue()!=='before' ||
              ref.getOldValue()!=='before' || ref.getWarning()!=='reference BD' ||
              Review_PROJECT_TITLE.getOldValue()!=='before')
            throw Error('header BD lost retained row/reference state');
          label.setValue('summary staged '+seq);
          label.setWarning('summary BD'); label.setEditable(false);
          ref.setWarning('summary reference');
          Review_PROJECT_TITLE.setValue('summary header '+seq);
          if(seq===1) ${errorTarget === 'header' ? 'Review_PROJECT_TITLE' : 'label'}.setError('cannot remove first row');`,
          ),
          script(
            'ad-presence',
            'BU',
            'AS()',
            `Review_PROJECT_TITLE.setWarning(instance.getVariant('adRan')?'AD ran':'AD absent');`,
          ),
        );
        const entry = mode === 'child' ? f.parent() : f.fn;
        f.apply();
        const before = f.raw();
        let state = mode === 'legacy' ? undefined : await f.start(entry.id);
        const request = input(
          state ? dialog(state).snapshot : f.store.applicationAggregate(f.id, f.fn.id, f.key),
        );
        request.rows[0]!.operation = 'delete';
        for (const action of ['check', 'save'] as const) {
          if (state) {
            state = await f.reply(state, request, action);
            expect(dialog(state).message).toContain('cannot remove first row');
          } else
            expect(() =>
              action === 'check'
                ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
                : f.store.writeApplicationAggregate(f.id, f.fn.id, request),
            ).toThrow('cannot remove first row');
          const offer = state
            ? dialog(f.store.executionState(f.id, state.id, 'owner')).snapshot
            : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
          expect(offer.header.values['Review_PROJECT.TITLE']).toBe('summary header 1');
          expect(offer.header.fieldStates!['Review_PROJECT.TITLE']?.warning).toBe('AD absent');
          expect(offer.rows[0]!.values['Review_TASK.LABEL']).toBe('summary staged 1');
          expect(offer.rows[0]!.fieldStates!['Review_TASK.LABEL']).toMatchObject({
            warning: 'detail BD summary BD',
            editable: false,
            invalid: errorTarget === 'detail',
          });
          expect(offer.rows[0]!.fieldStates!['project.TITLE']?.warning).toBe(
            'reference BD summary reference',
          );
          expect(
            errorTarget === 'header'
              ? offer.header.fieldStates!['Review_PROJECT.TITLE']?.invalid
              : offer.rows[0]!.fieldStates!['Review_TASK.LABEL']?.invalid,
          ).toBe(true);
          expect(f.raw()).toEqual(before);
        }
        // Undo the rejected removal, then remove the other row in the same retained frame.
        request.rows[0]!.operation = 'update';
        request.rows[1]!.operation = 'delete';
        if (state) {
          state = await f.reply(state, request, 'check');
          expect(dialog(state).message).toContain('まだ保存していません');
        } else
          expect(
            f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true),
          ).toEqual({ checked: true });
        expect(f.raw()).toEqual(before);
        if (state) {
          const saved = await f.reply(state, request);
          expect(saved.status, saved.error).toBe('completed');
          expect(saved.result?.[mode === 'child' ? 'CHILD_CODE' : 'RETURN_CODE']).toBe('20');
        } else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
        const saved = f.raw();
        expect(saved.header[0]!.TITLE).toBe('summary header 2');
        expect(saved.rows).toHaveLength(1);
        expect(saved.rows[0]).toMatchObject({ SEQ: 1, LABEL: 'summary staged 1' });
        expect(saved.notes).toHaveLength(1);
        expect(saved.notes[0]!.TEXT).toBe('summary staged 2');
        expect(saved.audit.length).toBeGreaterThan(before.audit.length);
        expect(saved.versions).not.toEqual(before.versions);
      });
    }
  }
}

test('RV-07: common child with an explicit missing full key returns normal 01 and caller continues without effects', async () => {
  const f = fixture();
  f.fn.scripts.push(
    script(
      'missing-key-effect',
      'BR',
      '',
      `
    var op=instance.createTableOperator('Insert','Review_NOTE');
    op.addValue('DAY','2026-10-11'); op.addValue('REF','A'); op.addValue('TEXT','uncommitted key lookup'); op.execute();`,
    ),
  );
  const entry = f.parent({ TENANT: '2026', CODE: 'missing' });
  f.apply();
  const before = f.raw();
  const state = await f.start(entry.id);
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ CHILD_CODE: '01', CONTINUED: true });
  expect(f.raw()).toEqual(before);
});

test('RV-07: key-input misses and blanks retry; a later valid key opens the editor in the same child invocation', async () => {
  const f = fixture();
  const entry = f.parent({});
  f.apply();
  const before = f.raw();
  let state = await f.start(entry.id, {});
  for (const code of ['', 'missing']) {
    expect(state.pending!.dialog.kind).toBe('input');
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: { TENANT: '2026', CODE: code } },
      'owner',
    );
    expect(state.status).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('input');
    expect(state.pending!.dialog.message).toContain(code ? '見つかりません' : 'キーを入力');
    expect(f.raw()).toEqual(before);
  }
  state = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, values: f.key },
    'owner',
  );
  expect(dialog(state).snapshot.header.values['Review_PROJECT.TITLE']).toBe('before');
  const cancelled = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(cancelled.result).toMatchObject({ CHILD_CODE: '21', CONTINUED: true });
  expect(f.raw()).toEqual(before);
});

test('RV-07: cancel after a key-input miss returns normal 01 and continues the common caller', async () => {
  const f = fixture();
  const entry = f.parent({});
  f.apply();
  const before = f.raw();
  let state = await f.start(entry.id, {});
  state = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, values: { TENANT: '2026', CODE: 'missing' } },
    'owner',
  );
  expect(state.pending!.dialog.kind).toBe('input');
  const cancelled = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(cancelled.status).toBe('completed');
  expect(cancelled.result).toMatchObject({ CHILD_CODE: '01', CONTINUED: true });
  expect(f.raw()).toEqual(before);
});

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  test(`RV-01 ${mode}: staged new-row values and one-time AS calculations survive CHECK and save without replaying stale BC scope`, async () => {
    const f = fixture();
    f.fn.details[0]!.scripts.push(
      script(
        'new-row-calc',
        'BC',
        'AS()',
        `
      if(!instance.getVariant('newCalculated')) {
        Review_TASK_LABEL.setValue('computed new row'); instance.setVariant('newCalculated',1);
      }
      Review_TASK_LABEL.setEnabled(false);
      Review_TASK_LABEL.setWarning('new:'+instance.getVariant('newCalculated'));`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const before = f.raw();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const snapshot = state
      ? dialog(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    const rowId = randomUUID();
    if (state)
      state = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateRow',
          row: { rowId, version: 1, values: { SEQ: '3' } },
          values: {},
        },
        'owner',
      );
    else
      f.store.previewAggregateRow(f.id, f.fn.id, {
        key: f.key,
        revision: snapshot.revision,
        rowId,
        version: 1,
        values: { SEQ: '3' },
      });
    request.rows.push({
      operation: 'create',
      rowId,
      values: { SEQ: '3', LABEL: 'new input', COST: '1.25' },
    });
    if (state) state = await f.reply(state, request, 'check');
    else f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
    const preview = state
      ? dialog(state).previews[rowId]!
      : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true).previews![rowId]!;
    expect(preview.values['Review_TASK.SEQ']).toBe('3');
    expect(preview.values['Review_TASK.LABEL']).toBe('computed new row');
    expect(preview.fieldStates!['Review_TASK.LABEL']).toMatchObject({
      enabled: false,
      warning: 'new:1',
    });
    expect(f.raw()).toEqual(before);
    if (state) {
      expect(dialog(state).input!.rows.at(-1)!.values.LABEL).toBe('computed new row');
      state = f.store.executionState(f.id, state.id, 'owner');
      expect((await f.reply(state, request)).status).toBe('completed');
    } else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().rows[2]!.LABEL).toBe('computed new row');
    expect(String(f.raw().rows[2]!.SEQ)).toBe('3');
  });
}

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  test(`RV-01 ${mode}: a current offer identifies an intentional editable revert, while old offer echoes retain calculations`, async () => {
    const f = fixture();
    f.fn.scripts.push(
      script(
        'editable-header',
        'BU',
        'AS()',
        `
      if(Review_PROJECT_TITLE.value==='typed header' && !instance.getVariant('editableHeader')) {
        Review_PROJECT_TITLE.setValue('calculated header'); instance.setVariant('editableHeader',1);
      }
      Review_PROJECT_TITLE.setWarning('header:'+instance.getVariant('editableHeader'));`,
      ),
    );
    f.fn.details[0]!.scripts.push(
      script(
        'editable-row',
        'BU',
        'AS()',
        `
      if(Review_TASK_SEQ.value===1 && Review_TASK_LABEL.value==='typed row' && !instance.getVariant('editableRow')) {
        Review_TASK_LABEL.setValue('calculated row'); instance.setVariant('editableRow',1);
      }
      Review_TASK_LABEL.setWarning('row:'+instance.getVariant('editableRow'));`,
      ),
    );
    const entry = mode === 'child' ? f.parent() : f.fn;
    f.apply();
    const before = f.raw();
    let state = mode === 'legacy' ? undefined : await f.start(entry.id);
    const original = state
      ? dialog(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = { ...input(original), offerRevision: original.offerRevision };
    request.header.TITLE = 'typed header';
    request.rows[0]!.values.LABEL = 'typed row';
    if (state) state = await f.reply(state, request, 'check');
    else f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
    // A replay of the old offer's unchanged input is not an explicit edit of the new calculation.
    if (state) state = await f.reply(state, request, 'check');
    else f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
    const current = state
      ? dialog(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
    expect(current.header.values['Review_PROJECT.TITLE']).toBe('calculated header');
    expect(current.rows[0]!.values['Review_TASK.LABEL']).toBe('calculated row');
    expect(current.offerRevision).not.toBe(original.offerRevision);
    expect(f.raw()).toEqual(before);
    // Deliberately change editable calculated fields back to the previously accepted input.
    request.offerRevision = current.offerRevision;
    if (state) expect((await f.reply(state, request)).status).toBe('completed');
    else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    expect(f.raw().header[0]!.TITLE).toBe('typed header');
    expect(f.raw().rows[0]!.LABEL).toBe('typed row');
  });
}

for (const mode of ['legacy', 'ordinary', 'child'] as const) {
  for (const target of ['header', 'row'] as const) {
    test(`RV-01 ${mode}: invalid one-time ${target} calculation cannot become fake success on CHECK/save retry`, async () => {
      const f = fixture();
      const binding = target === 'header' ? 'Review_PROJECT_TITLE' : 'Review_TASK_LABEL';
      (target === 'header' ? f.fn.scripts : f.fn.details[0]!.scripts).push(
        script(
          'invalid-calc',
          'BU',
          'AS()',
          `
        if(${binding}.value==='accepted input' && !instance.getVariant('invalidCalculated')) {
          ${binding}.setValue(''); instance.setVariant('invalidCalculated',1);
        }
        if(instance.getVariant('invalidCalculated')) {
          ${binding}.setEnabled(false); ${binding}.setWarning('once:'+instance.getVariant('invalidCalculated'));
        }`,
        ),
      );
      (target === 'header' ? f.fn.scripts : f.fn.details[0]!.scripts).push(
        script(
          'assert-invalid-pair',
          'BU',
          'AR()',
          `
        if(instance.getVariant('invalidCalculated') && ${target === 'row' ? 'Review_TASK_SEQ.value===1 && ' : ''}${binding}.value!=='')
          throw Error('lost calculation while retaining variant');`,
        ),
      );
      const entry = mode === 'child' ? f.parent() : f.fn;
      f.apply();
      const before = f.raw();
      let state = mode === 'legacy' ? undefined : await f.start(entry.id);
      const original = state
        ? dialog(state).snapshot
        : f.store.applicationAggregate(f.id, f.fn.id, f.key);
      const request = input(original);
      if (target === 'header') request.header.TITLE = 'accepted input';
      else request.rows[0]!.values.LABEL = 'accepted input';
      for (const action of ['check', 'check', 'save'] as const) {
        if (state) {
          state = await f.reply(state, request, action);
          expect(dialog(state).message).toContain('入力');
        } else
          expect(() =>
            action === 'check'
              ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
              : f.store.writeApplicationAggregate(f.id, f.fn.id, request),
          ).toThrow('入力');
        const offer = state
          ? dialog(state).snapshot
          : f.store.applicationAggregate(f.id, f.fn.id, f.key, undefined, true);
        const record = target === 'header' ? offer.header : offer.rows[0]!;
        const source = target === 'header' ? 'Review_PROJECT.TITLE' : 'Review_TASK.LABEL';
        expect(record.values[source]).toBe('');
        expect(record.fieldStates![source]).toMatchObject({
          invalid: true,
          enabled: false,
        });
        expect(f.raw()).toEqual(before);
      }
    });
  }
}
