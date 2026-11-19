import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, AggregateWrite, ExecutionReply, ExecutionState } from '@xtea/model';
import {
  aggregateCallLifetimeFixture,
  type AggregateCallPhase,
  type AggregateChildEnding,
} from '../../../tests/fixtures/aggregate-call-lifetime';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const phases: AggregateCallPhase[] = [
  'number-BC',
  'detail-BD',
  'detail-AD',
  'header-BD',
  'header-AD',
];
function setup(
  phase: AggregateCallPhase,
  ending: AggregateChildEnding,
  parentEnding: 'cancel' | 'success' | 'error' = 'cancel',
  schedule = false,
  configure?: (f: ReturnType<typeof aggregateCallLifetimeFixture>) => void,
) {
  const f = aggregateCallLifetimeFixture(phase, ending, parentEnding, schedule);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r29-delete-call-')));
  const id = store.create({ name: f.document.id }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    'HeaderEdit',
    'create',
    { definitionRevision: 1, values: { ...f.key, TITLE: 'original' } },
    'owner',
  );
  store.writeApplicationRecord(
    id,
    'LineEdit',
    'create',
    { definitionRevision: 1, values: { ...f.rowLinks(f.key), TEXT: 'original line' } },
    'owner',
  );
  const start = (nested = false) =>
    store.startExecution(
      id,
      nested ? f.root.id : f.aggregate.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: [f.header, f.line, f.log].map((table) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id)) + ' ORDER BY 1',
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
  const act = async (state: ExecutionState) => {
    expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
    const dialog = state.pending!.dialog as AggregateDialog;
    const input: AggregateWrite = {
      definitionRevision: dialog.snapshot.definitionRevision,
      key: f.key,
      revision: dialog.snapshot.revision,
      offerRevision: dialog.snapshot.offerRevision,
      header: { TITLE: 'accepted draft' },
      rows: dialog.snapshot.rows.map((row) => ({
        operation: phase === 'number-BC' ? 'update' : 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
    if (phase === 'number-BC') {
      input.rows.push({ operation: 'create', rowId: 'new', values: { TEXT: 'numbered draft' } });
      return reply(state, {
        action: 'aggregateRow',
        aggregate: input,
        row: { rowId: 'new', version: 1, values: { TEXT: 'numbered draft' }, header: input.header },
      });
    }
    state = await reply(state, { action: 'delete', aggregate: input });
    expect(state.pending?.dialog.title).toBe('見出し削除の確認');
    return reply(state, { choice: 0 });
  };
  return { f, store, id, start, reply, raw, act };
}

type Snapshot = ReturnType<ReturnType<typeof setup>['raw']>;
function assertDeleteCompletion(
  f: ReturnType<typeof setup>['f'],
  checkpoint: Snapshot,
  after: Snapshot,
  deletes: {
    header: boolean;
    detail: boolean;
    detailBeforeTail?: boolean;
    headerBeforeTail?: boolean;
  },
) {
  expect(after.tables[0]).toEqual(deletes.header ? [] : checkpoint.tables[0]);
  expect(after.tables[1]).toEqual(deletes.detail ? [] : checkpoint.tables[1]);
  expect(after.tables[2]).toEqual([
    ...checkpoint.tables[2]!,
    { ID: 'parent-tail', TEXT: 'parent-tail', UPDCOUNTER: 0 },
  ]);
  const audit = after.history.slice(checkpoint.history.length);
  expect(after.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
  expect(audit.map((row) => row.operation)).toEqual([
    ...(deletes.detailBeforeTail ? ['delete'] : []),
    ...(deletes.headerBeforeTail ? ['delete'] : []),
    'operator-insert',
    ...(deletes.detail && !deletes.detailBeforeTail ? ['delete'] : []),
    ...(deletes.header && !deletes.headerBeforeTail ? ['delete'] : []),
  ]);
  const removed = [
    ...(deletes.detail ? [f.line.id] : []),
    ...(deletes.header ? [f.header.id] : []),
  ];
  const deletionAudit = audit.filter((row) => row.operation === 'delete');
  for (const [index, table] of removed.entries()) {
    const version = checkpoint.versions.find((row) => row.table_id === table)!;
    const deletion = deletionAudit[index]!;
    expect(Object.values(JSON.parse(String(deletion.before_json)).key)).toEqual(
      JSON.parse(String(version.record_key)),
    );
    expect(deletion.after_json).toBeNull();
  }
  expect(
    JSON.parse(String(audit.find((row) => row.operation === 'operator-insert')!.after_json)),
  ).toMatchObject({
    table: f.log.id,
    rows: [{ ID: 'parent-tail', TEXT: 'parent-tail' }],
  });
  expect(after.versions).toHaveLength(checkpoint.versions.length + 1);
  expect(
    after.versions.filter(
      (row) => !removed.includes(String(row.table_id)) && row.record_key !== '["parent-tail"]',
    ),
  ).toEqual(checkpoint.versions.filter((row) => !removed.includes(String(row.table_id))));
  expect(
    after.versions
      .filter((row) => removed.includes(String(row.table_id)))
      .map((row) => [row.table_id, row.record_key]),
  ).toEqual(
    checkpoint.versions
      .filter((row) => removed.includes(String(row.table_id)))
      .map((row) => [row.table_id, row.record_key]),
  );
  for (const row of after.versions.filter((row) => removed.includes(String(row.table_id))))
    expect(row.token).not.toBe(
      checkpoint.versions.find(
        (prior) => prior.table_id === row.table_id && prior.record_key === row.record_key,
      )?.token,
    );
  expect(after.versions.at(-1)).toMatchObject({
    table_id: f.log.id,
    record_key: '["parent-tail"]',
  });
}

for (const phase of phases)
  for (const ending of ['save', 'cancel', '99', 'error', 'committed-error', 'rollback'] as const)
    test(`R22 ${phase}/${ending}: retained fields/oldValue/VM, recovery, replay and parent cancellation preserve only shared checkpoints`, async () => {
      const { f, store, id, start, reply, raw, act } = setup(phase, ending);
      const before = raw();
      let state = await act(await start());
      expect(state.pending?.dialog.title, state.error).toBe('owner ' + phase);
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      expect(() => store.executionState(id, state.id, 'foreign')).toThrow('見つかりません');
      const ownerAnswer = { stepId: state.pending!.stepId, cancel: false, values: {} };
      expect(() => store.replyExecution(id, state.id, ownerAnswer, 'foreign')).toThrow(
        '見つかりません',
      );
      expect(() =>
        store.replyExecution(id, state.id, { ...ownerAnswer, stepId: randomUUID() }, 'owner'),
      ).toThrow('終了');
      state = await store.replyExecution(id, state.id, ownerAnswer, 'owner');
      expect(state.pending?.dialog.kind, state.error).toBe(
        ['save', 'cancel'].includes(ending) ? 'record' : 'input',
      );
      expect(await store.replyExecution(id, state.id, ownerAnswer, 'owner')).toEqual(state);
      expect(() =>
        store.replyExecution(
          id,
          state.id,
          { ...ownerAnswer, values: { forged: 'stale' } },
          'owner',
        ),
      ).toThrow('異なる');
      state = await reply(
        state,
        ending === 'save'
          ? {
              action: 'save',
              values: { [f.log.id + '.ID']: 'durable', [f.log.id + '.TEXT']: 'saved child' },
            }
          : ending === 'cancel'
            ? { cancel: true }
            : {},
      );
      expect(state.pending?.dialog.title, state.error).toBe('parent after child');
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      const checkpoint = raw();
      const committed = phase !== 'number-BC' && ['save', 'committed-error'].includes(ending);
      expect(state.commits).toBe(committed ? 1 : 0);
      if (!committed) expect(checkpoint).toEqual(before);
      else {
        expect(checkpoint.tables[2]).toMatchObject([
          { ID: ending === 'save' ? 'durable' : 'child-before' },
        ]);
        expect(checkpoint.tables[0]).toHaveLength(phase === 'header-AD' ? 0 : 1);
        expect(checkpoint.tables[1]).toHaveLength(
          ['detail-AD', 'header-BD', 'header-AD'].includes(phase) ? 0 : 1,
        );
      }
      const answer = { stepId: state.pending!.stepId, cancel: false, values: {} };
      const completed = await store.replyExecution(id, state.id, answer, 'owner');
      // XF310:1069–1092,1919–1935: a cancel request does not veto a successful
      // confirmed DELETE. The deleted flag controls 30, not whether an earlier
      // child rollback already restored the records. r29's queued detail BD is
      // the Web removal adapter (O09 finding 35), not native DELETE dispatch.
      const deleted =
        phase === 'detail-BD' ||
        phase === 'header-AD' ||
        (phase !== 'number-BC' && ['save', 'cancel', 'committed-error'].includes(ending));
      const failed =
        phase === 'number-BC' &&
        (ending.includes('error') || ['save', 'rollback'].includes(ending));
      expect(completed.status, completed.error).toBe(failed ? 'failed' : 'completed');
      expect(completed.pending).toBeUndefined();
      if (ending.includes('error') && phase !== 'number-BC')
        expect(completed.logs.join('\n')).toContain('child lifetime failure');
      if (!failed)
        expect(completed.result).toMatchObject({
          RETURN_CODE: deleted ? '30' : '21',
          TURNS: 1,
          NUMBER: phase === 'number-BC' ? '2' : '1',
        });
      else {
        expect(completed.error).toContain('失敗');
        expect(completed.logs.join('\n')).toContain(
          phase === 'number-BC' && ['save', 'committed-error', 'rollback'].includes(ending)
            ? '入力確認中'
            : 'child lifetime failure',
        );
      }
      expect(completed.logs).toContain(
        'retained ' + phase + ' / 1 / ' + (phase === 'number-BC' ? '2' : '1'),
      );
      expect(completed.logs).toContain('lifetime parent cancelled');
      expect(await store.replyExecution(id, state.id, answer, 'owner')).toEqual(completed);
      if (deleted) {
        expect(completed.commits).toBe((committed ? 1 : 0) + 1);
        assertDeleteCompletion(f, checkpoint, raw(), {
          header: phase !== 'header-AD' || ending === 'cancel',
          detail: phase === 'detail-BD' || (!committed && ending === 'cancel'),
          detailBeforeTail: phase !== 'detail-BD' && ending === 'cancel',
          headerBeforeTail: phase === 'header-AD' && ending === 'cancel',
        });
      } else expect(raw()).toEqual(checkpoint);
      expect(store.activeApplication(id, 'owner').session.attributes.LifetimeTail).toBe('pending');
    });

for (const nested of [false, true])
  for (const phase of phases)
    test(`R22 ${phase}: ${nested ? 'common child' : 'ordinary'} successful continuation retains the same owner`, async () => {
      const { f, start, reply, raw, act } = setup(
        phase,
        phase === 'number-BC' ? 'cancel' : 'save',
        'success',
        nested,
      );
      const before = raw();
      let state = await act(await start(nested));
      state = await reply(state, {});
      state = await reply(
        state,
        phase === 'number-BC'
          ? { cancel: true }
          : { action: 'save', values: { [f.log.id + '.ID']: 'durable' } },
      );
      const checkpoint = raw();
      if (phase === 'number-BC') expect(checkpoint).toEqual(before);
      const waiting = state;
      state = await reply(state, {});
      if (phase === 'number-BC') {
        expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
        const dialog = state.pending!.dialog as AggregateDialog;
        expect(dialog.previews.new!.values[f.line.id + '.' + f.number]).toBe('2');
        expect(dialog.input!.header.TITLE).toBe('accepted draft');
        expect(raw()).toEqual(before);
        // SAVE legitimately performs BC validation again; recovery of this action does not.
        const closed = await reply(state, { cancel: true });
        expect(closed.status, closed.error).toBe('completed');
        expect(closed.result).toMatchObject({
          RETURN_CODE: '11',
          TURNS: 1,
          NUMBER: '2',
          ...(nested ? { ROOT_RESUMED: 'once' } : {}),
        });
        expect(raw()).toEqual(before);
      } else {
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          RETURN_CODE: '30',
          TURNS: 1,
          ...(nested ? { ROOT_RESUMED: 'once' } : {}),
        });
        expect(raw().tables[0]).toEqual([]);
        expect(raw().tables[1]).toEqual([]);
        expect(raw().tables[2]).toHaveLength(2);
      }
      // An identical final reply never replays AD/BC or duplicates audited effects.
      if (phase !== 'number-BC') expect(await reply(waiting, {})).toEqual(state);
    });

for (const nested of [false, true])
  for (const ending of ['99', 'rollback'] as const)
    for (const childCommit of [false, true])
      test(`RV-05: header AD child ${ending} then parent continuation preserves 99, shared rollback and explicit DELETE commit (nested=${nested}, earlier child commit=${childCommit})`, async () => {
        const { f, store, id, start, reply, raw, act } = setup(
          'header-AD',
          ending,
          'success',
          nested,
          (f) => {
            if (childCommit)
              f.controller.scripts[0]!.text =
                `
            var durable=instance.createTableEvaluator('${f.log.id}');
            durable.setValueOf('${f.log.id}_ID','durable'); durable.insert(false);
            session.setAttribute('DurableLifetime','kept'); instance.commit();
          ` + f.controller.scripts[0]!.text;
            f.root.scripts[0]!.text += "session.setAttribute('RootTail','discard');";
          },
        );
        const before = raw();
        let state = await act(await start(nested));
        expect(state.pending?.dialog.title, state.error).toBe('owner header-AD');
        state = await reply(state, {});
        expect(state.pending?.dialog.title, state.error).toBe('子の終了前');
        state = await reply(state, {});
        expect(state.pending?.dialog.title, state.error).toBe('parent after child');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        const checkpoint = raw();
        if (childCommit) {
          // The child explicitly committed the parent's preceding DELETE as well.
          expect(checkpoint.tables[0]).toEqual([]);
          expect(checkpoint.tables[1]).toEqual([]);
          expect(checkpoint.tables[2]).toMatchObject([{ ID: 'durable' }]);
          expect(checkpoint.history).toHaveLength(before.history.length + 3);
        } else expect(checkpoint).toEqual(before);
        const answer = { stepId: state.pending!.stepId, cancel: false, values: {} };
        const completed = await store.replyExecution(id, state.id, answer, 'owner');
        expect(completed.status, completed.error).toBe('completed');
        expect(completed.pending).toBeUndefined();
        expect(completed.result).toMatchObject({
          RETURN_CODE: '99',
          TURNS: 1,
          NUMBER: '1',
          ...(nested ? { ROOT_RESUMED: 'once' } : {}),
        });
        // XF310:1934 explicitly commits the AD continuation before close; final99
        // is not a successful deletion code and must not be normalized to30.
        expect(completed.commits).toBe(childCommit ? 2 : 1);
        expect(completed.logs).toContain('retained header-AD / 1 / 1');
        expect(await store.replyExecution(id, state.id, answer, 'owner')).toEqual(completed);
        const after = raw();
        expect(after.tables[0]).toEqual(checkpoint.tables[0]);
        expect(after.tables[1]).toEqual(checkpoint.tables[1]);
        expect(after.tables[2]).toMatchObject(
          childCommit ? [{ ID: 'durable' }, { ID: 'parent-tail' }] : [{ ID: 'parent-tail' }],
        );
        expect(after.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
        expect(after.history).toHaveLength(checkpoint.history.length + 1);
        expect(after.history.at(-1)).toMatchObject({
          function_id: f.aggregate.id,
          operation: 'operator-insert',
        });
        expect(JSON.parse(String(after.history.at(-1)!.after_json))).toMatchObject({
          table: f.log.id,
          rows: [{ ID: 'parent-tail' }],
        });
        expect(after.versions.slice(0, checkpoint.versions.length)).toEqual(checkpoint.versions);
        expect(after.versions).toHaveLength(checkpoint.versions.length + 1);
        const attributes = store.activeApplication(id, 'owner').session.attributes;
        expect(attributes.LifetimeTail).toBe('pending');
        expect(attributes.DurableLifetime).toBe(childCommit ? 'kept' : undefined);
        expect(attributes.RootTail).toBe(nested ? 'discard' : undefined);
      });

for (const phase of ['number-BC', 'header-BD', 'header-AD'] as const)
  for (const target of ['MENU', 'ancestor'] as const)
    for (const parentEnding of ['cancel', 'success'] as const)
      test(`R22 ${phase}: retained ancestor handles ${target} after ${parentEnding}, not before the suspended rule returns`, async () => {
        const { f, store, id, reply, raw, act } = setup(
          phase,
          phase === 'number-BC' ? 'cancel' : 'save',
          parentEnding,
        );
        // Script CALL adopts the child's map; it does not run button returnTo.
        // XF000 consumes its own ancestor target only when the XF310 call returns.
        const destination = target === 'MENU' ? 'MENU' : f.root.id;
        f.child.scripts.push({
          id: 'route',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `instance.returnMap.put('RETURN_TO','${destination}');`,
        });
        store.saveApplication(id, 1, f.definition);
        store.applyApplication(id, 2, f.document.id);
        // start's definition revision is bound to the seed definition; use the current revision.
        let state = await store.startExecution(
          id,
          f.root.id,
          { requestId: randomUUID(), definitionRevision: 2, parameters: f.key },
          'owner',
        );
        state = await act(state);
        state = await reply(state, {});
        state = await reply(
          state,
          phase === 'number-BC'
            ? { cancel: true }
            : { action: 'save', values: { [f.log.id + '.ID']: 'durable' } },
        );
        expect(state.pending?.dialog.title, state.error).toBe('parent after child');
        const checkpoint = raw();
        state = await reply(state, {});
        if (phase === 'number-BC' && parentEnding === 'success')
          state = await reply(state, { cancel: true });
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          ROOT_RESUMED: 'once',
          TURNS: 1,
          RETURN_CODE: phase === 'number-BC' ? (parentEnding === 'cancel' ? '21' : '11') : '30',
        });
        expect(state.result?.RETURN_TO).toBe(target === 'MENU' ? 'MENU' : undefined);
        if (phase === 'number-BC') expect(raw()).toEqual(checkpoint);
        else {
          expect(state.commits).toBe(2);
          assertDeleteCompletion(f, checkpoint, raw(), {
            header: phase === 'header-BD',
            detail: false,
          });
        }
      });

for (const phase of phases)
  for (const stop of ['child', 'parent'] as const)
    test(`R22 ${phase}: global stop during ${stop} wait retires frames and preserves only child checkpoints`, async () => {
      const { f, store, id, start, reply, raw, act } = setup(phase, 'save');
      const before = raw();
      let state = await act(await start(true));
      state = await reply(state, {});
      if (stop === 'parent') {
        state = await reply(
          state,
          phase === 'number-BC'
            ? { cancel: true }
            : { action: 'save', values: { [f.log.id + '.ID']: 'durable' } },
        );
        expect(state.pending?.dialog.title, state.error).toBe('parent after child');
      }
      const checkpoint = raw();
      const commits = stop === 'parent' && phase !== 'number-BC' ? 1 : 0;
      if (!commits) expect(checkpoint).toEqual(before);
      const completed = await store.cancelExecution(id, state.id, 'owner');
      expect(completed.status).toBe('cancelled');
      expect(completed.pending).toBeUndefined();
      expect(completed.commits).toBe(commits);
      expect(raw()).toEqual(checkpoint);
      expect(await store.cancelExecution(id, state.id, 'owner')).toEqual(completed);
    });

for (const phase of phases)
  test(`R22 ${phase}: late parent script error closes with 99 and retains the child checkpoint without replay`, async () => {
    const { f, start, reply, raw, act } = setup(
      phase,
      phase === 'number-BC' ? 'cancel' : 'save',
      'error',
    );
    let state = await act(await start());
    state = await reply(state, {});
    state = await reply(
      state,
      phase === 'number-BC'
        ? { cancel: true }
        : { action: 'save', values: { [f.log.id + '.ID']: 'durable' } },
    );
    const checkpoint = raw();
    const waiting = state;
    expect(waiting.pending?.dialog.title).toBe('parent after child');
    const completed = await reply(waiting, {});
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.pending).toBeUndefined();
    expect(completed.result).toMatchObject({
      RETURN_CODE: '99',
      TURNS: 1,
      NUMBER: phase === 'number-BC' ? '2' : '1',
    });
    expect(completed.logs.join('\n')).toContain('parent lifetime failure');
    expect(completed.logs.filter((line) => line.startsWith('retained '))).toEqual([
      'retained ' + phase + ' / 1 / ' + (phase === 'number-BC' ? '2' : '1'),
    ]);
    expect(completed.commits).toBe(phase === 'number-BC' ? 0 : 1);
    expect(raw()).toEqual(checkpoint);
    expect(await reply(waiting, {})).toEqual(completed);
    expect(raw()).toEqual(checkpoint);
  });
