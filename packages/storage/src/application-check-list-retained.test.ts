import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, BatchDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import { retainedCheckListFixture } from '../../../tests/fixtures/check-list-retained';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { expectOnlyBatchDetailUpdate } from '../../../tests/fixtures/batch-update-metadata';

async function harness(
  type: 'XF110' | 'XF310',
  child: boolean,
  parameters = {},
  atomic?: 'checkOnly' | 'rollback' | 'commit',
  refusal?: 'caught' | 'escaping',
  acThrow?: string,
) {
  const prefix = `Checks_${type}_${child ? 'Child' : 'Ordinary'}`;
  const f = retainedCheckListFixture(type, prefix);
  if (refusal) {
    const invalid = "session.getInputDialog().addField('x','ALPHA').setSize(-1);";
    const call =
      refusal === 'caught'
        ? `try { ${invalid} } catch (error) { throw Error('replacement'); }`
        : invalid;
    f.effects.scripts[1]!.text = `if (${f.effects.id}_ID.value===1) {${call}}`;
  }
  if (acThrow) {
    f.effects.scripts[1]!.text = `if (${f.effects.id}_ID.value===1) {${acThrow}}`;
    // The shared fixture now has a duplicate-key branch for a real CHECK
    // followed by SAVE. Capture the actual insert result before either branch.
    const bu = f.owner.scripts[0]!;
    const insert = 'var inserted=ev.insert();';
    expect(bu.text).toContain(insert);
    bu.text = bu.text.replace(
      insert,
      insert + "instance.returnMap.put('EVALUATOR_COUNT',inserted);",
    );
  }
  if (atomic)
    f.root.scripts[0]!.text = `
    var ev=instance.createTableEvaluator('${f.effects.id}');
    ev.setValueOf('${f.effects.id}_ID',1);ev.setValueOf('${f.effects.id}_VALUE',7);
    var count=ev.insert(${atomic === 'checkOnly'});instance.returnMap.put('COUNT',count);
    ${atomic === 'checkOnly' ? '' : `instance.${atomic}();`}
  `;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-retained-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (fn: string, parms = parameters) =>
    store.startExecution(
      id,
      fn,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: parms,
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
  if (type === 'XF110') await start(f.batch.seed.id, {});
  else {
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
    });
  }
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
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
  const batch = (s: ExecutionState) => {
    expect(s.pending?.dialog.kind, s.error).toBe('batch');
    return s.pending!.dialog as BatchDialog;
  };
  const aggregate = (s: ExecutionState) => {
    expect(s.pending?.dialog.kind, s.error).toBe('aggregate');
    return s.pending!.dialog as AggregateDialog;
  };
  let state = await start(child ? f.root.id : f.owner.id, {
    ...parameters,
    ...(type === 'XF310' ? { TENANT: '2026', CODE: 'A' } : {}),
  });
  if (type === 'XF110' && !atomic) {
    state = await reply(state, {
      action: 'batchQuery',
      query: { offset: 0, direction: 'asc', search: '' },
    });
    state = await reply(state, {
      action: 'batchButton',
      source: batch(state).buttons.find((b) => b.action === 'NEXT')!.id,
      selections: batch(state)
        .page!.records.filter((r) => String(r.key.ID) === '2')
        .map(({ key, revision }) => ({ key, revision })),
    });
  }
  const input = (s: ExecutionState, check: boolean): Partial<ExecutionReply> => {
    if (type === 'XF110')
      return {
        action: check ? 'batchCheck' : 'batchButton',
        ...(!check ? { source: batch(s).buttons.find((b) => b.action === 'UPDATE')!.id } : {}),
        edits: batch(s).rows.map((row) => ({
          key: row.key,
          revision: row.revision,
          values: { [f.batch.table.id + '.COUNT']: '12', [f.batch.table.id + '.NOTE']: 'draft' },
        })),
      };
    const snap = aggregate(s).snapshot;
    return {
      action: check ? 'check' : 'save',
      aggregate: {
        key: snap.header.key,
        revision: snap.revision,
        definitionRevision: 1,
        offerRevision: snap.offerRevision,
        header: { TITLE: 'after' },
        rows: snap.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { LABEL: 'draft' },
        })),
      },
    };
  };
  const drain = async (s: ExecutionState, before: ReturnType<typeof snapshot>) => {
    const titles: string[] = [];
    while (s.pending?.dialog.kind === 'checklist') {
      const dialog = s.pending.dialog;
      titles.push(dialog.title);
      expect(titles.length).toBeLessThanOrEqual(6);
      expect(dialog.rows).toEqual([
        { key: 'A', label: 'Alpha', selected: false },
        { key: 'B', label: 'Beta', selected: true },
      ]);
      expect(snapshot()).toEqual(before);
      expect(store.executionState(id, s.id, 'owner')).toEqual(s);
      expect(() => reply(s, { checked: ['forged'] })).toThrow('チェック');
      const previous = s;
      s = await reply(previous, { checked: ['B', 'A'] });
      expect(await reply(previous, { checked: ['B', 'A'] })).toEqual(s);
      expect(() => reply(previous, { checked: ['B'] })).toThrow('異なる');
    }
    return { state: s, titles };
  };
  return { ...f, store, id, state, reply, snapshot, input, drain, batchDialog: batch, aggregate };
}
const beforeTitles = [
  'Before owner mutation',
  'Before evaluator mutation',
  'Nested evaluator choices',
  'After evaluator mutation',
];

for (const type of ['XF110', 'XF310'] as const)
  for (const child of [false, true]) {
    test(`${type} ${child ? 'common child' : 'ordinary'} checklist CHECK/save shares atomic waits, restores drafts and never replays mutations`, async () => {
      const h = await harness(type, child);
      const before = h.snapshot();
      const checked = await h.drain(await h.reply(h.state, h.input(h.state, true)), before);
      expect(checked.titles).toEqual(beforeTitles);
      if (type === 'XF110') {
        expect(h.batchDialog(checked.state).rows).toHaveLength(1);
        expect(h.batchDialog(checked.state).rows[0]!.key.ID).toBe('2');
        expect(h.batchDialog(checked.state).rows[0]!.values[h.batch.table.id + '.NOTE']).toBe(
          'draft',
        );
      } else expect(h.aggregate(checked.state).input?.header.TITLE).toBe('after');
      expect(h.snapshot()).toEqual(before);
      expect(h.store.executionState(h.id, checked.state.id, 'owner')).toEqual(checked.state);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect).toBe(
        type === 'XF110' ? 'pending' : undefined,
      );
      const saving = await h.reply(checked.state, h.input(checked.state, false));
      const done = await h.drain(saving, before);
      expect(done.titles).toEqual([
        ...beforeTitles,
        ...(type === 'XF310' ? ['After detail mutation'] : []),
        'After owner mutation',
      ]);
      expect(done.state.status, done.state.error).toBe('completed');
      expect(done.state.result).toMatchObject({ RETURN_CODE: '20', CHECK_KEYS: 'A;B' });
      const after = h.snapshot();
      expect(after.tables.at(-1)).toMatchObject([
        { ID: 1, VALUE: 7 },
        { ID: 2, VALUE: 42 },
      ]);
      const writes = type === 'XF110' ? 3 : 4;
      expect(after.history.length - before.history.length).toBe(writes);
      expect(after.versions.length - before.versions.length).toBe(2);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect).toBe(
        'pending',
      );
      // Replay the initiating save as well as all intermediate answers: no extra writes/history.
      // The replay cache returns that reply's original next step, not the latest state.
      expect(await h.reply(checked.state, h.input(checked.state, false))).toEqual(saving);
      expect(h.snapshot()).toEqual(after);
    });

    for (const mode of ['decline', 'stop', 'exception'] as const)
      test(`${type} ${child ? 'common child' : 'ordinary'} checklist ${mode} after nested/owner mutations rolls back rows, revisions, audit and session`, async () => {
        const h = await harness(type, child, { FAIL: mode === 'exception' });
        const before = h.snapshot();
        let s = await h.reply(h.state, h.input(h.state, false));
        for (const title of beforeTitles.slice(0, 3)) {
          expect(s.pending?.dialog.title, s.error).toBe(title);
          expect(h.snapshot()).toEqual(before);
          s = await h.reply(s, { checked: ['A', 'B'] });
        }
        expect(s.pending?.dialog.title, s.error).toBe('After evaluator mutation');
        expect(h.snapshot()).toEqual(before);
        const diagnostic = () => s.error ?? s.pending?.dialog.message ?? s.logs.join('\n');
        if (mode === 'stop') {
          s = await h.store.cancelExecution(h.id, s.id, 'owner');
          expect(s.status).toBe('cancelled');
        } else if (mode === 'decline') {
          s = await h.reply(s, { cancel: true, checked: [] });
          if (type === 'XF110') {
            expect(s.pending?.dialog.title).toBe('After owner mutation');
            expect(s.errorDiagnostics).toEqual(['TableEvaluator AC: checklist declined']);
            expect(s.commits).toBe(0);
            expect(h.snapshot()).toEqual(before);
            const wait = s;
            const answer = { checked: ['A', 'B'] };
            s = await h.reply(wait, answer);
            expect(await h.reply(wait, answer)).toEqual(s);
            expect(s.status, s.error).toBe('completed');
            expect(s.commits).toBe(child ? 2 : 1);
            expect(s.result).toEqual({
              FAIL: false,
              CHECK_KEYS: '',
              RETURN_CODE: '20',
              RETURN_MESSAGE: child ? 'retained checklist complete' : '1件の対象を更新しました。',
            });
            expectOnlyBatchDetailUpdate(before, h.snapshot(), h.owner, 2, 'draft');
            expect(
              h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect,
            ).toBe('pending');
            return;
          }
          if (type === 'XF310') {
            expect(s.pending?.dialog.title).toBe('After detail mutation');
            expect(h.snapshot()).toEqual(before);
            s = await h.reply(s, { checked: ['A', 'B'] });
            expect(s.pending?.dialog.title).toBe('After owner mutation');
            expect(h.snapshot()).toEqual(before);
            s = await h.reply(s, { checked: ['A', 'B'] });
          } else expect(diagnostic()).toContain('checklist declined');
        } else {
          s = await h.reply(s, { checked: ['A', 'B'] });
          if (type === 'XF310') {
            expect(s.pending?.dialog.title, s.error).toBe('After detail mutation');
            expect(h.snapshot()).toEqual(before);
            s = await h.reply(s, { checked: ['A', 'B'] });
          }
          expect(s.pending?.dialog.title, s.error).toBe('After owner mutation');
          expect(h.snapshot()).toEqual(before);
          s = await h.reply(s, { checked: ['A', 'B'] });
          if (type === 'XF110') {
            expect(s.status, s.error).toBe('completed');
            expect(s.commits).toBe(0);
            expect(s.result).toEqual({
              FAIL: true,
              CHECK_KEYS: 'A;B',
              RETURN_CODE: '99',
              ...(child ? { RETURN_MESSAGE: 'retained checklist complete' } : {}),
            });
            expect(s.errorDiagnostics).toEqual([
              'ルールの実行を取り消しました: after-owner [AU/]: late checklist failure',
            ]);
            expect(h.snapshot()).toEqual(before);
            expect(
              h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect,
            ).toBe('pending');
            return;
          }
        }
        expect(h.snapshot()).toEqual(before);
        expect(h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect).toBe(
          'pending',
        );
        if (type === 'XF110' && child && mode !== 'stop')
          expect(s).toMatchObject({
            status: 'completed',
            commits: 0,
            result: { RETURN_CODE: '99', RETURN_MESSAGE: 'retained checklist complete' },
          });
        if (type === 'XF310' && mode !== 'stop') {
          // BU/AR decline continues the UPDATE tail and stamps 20; AU throws out of it.
          expect(s).toMatchObject({
            status: 'completed',
            commits: child && mode === 'decline' ? 1 : 0,
            result: { RETURN_CODE: mode === 'decline' ? '20' : '99' },
          });
          expect(s.pending).toBeUndefined();
          expect(s.aggregateSaved).toBeUndefined();
          expect(s.logs.join('\n')).toContain(
            mode === 'decline' ? 'checklist declined' : 'late checklist failure',
          );
        }
      });
  }

test.each([
  ['throw new Error()', 'スクリプト例外'],
  ['throw 1', 'スクリプト例外'],
  ['throw null', 'スクリプト例外'],
  ["throw new Error('ordinary fault')", 'ordinary fault'],
  [
    "throw new Proxy({}, {getPrototypeOf(){throw Error('unexpected trap')},getOwnPropertyDescriptor(){throw Error('unexpected trap')}})",
    'スクリプト例外',
  ],
])(
  'XF110 Evaluator AC returns its saved count and resumes BU after %s',
  async (source, diagnostic) => {
    const h = await harness('XF110', true, {}, undefined, undefined, source);
    const before = h.snapshot();
    const done = await h.drain(await h.reply(h.state, h.input(h.state, false)), before);
    expect(done.titles).toEqual([...beforeTitles.slice(0, 3), 'After owner mutation']);
    expect(done.state.status, done.state.error).toBe('completed');
    expect(done.state.commits).toBe(2);
    expect(done.state.errorDiagnostics).toEqual(['TableEvaluator AC: ' + diagnostic]);
    expect(done.state.result).toEqual({
      EVALUATOR_COUNT: 1,
      CHECK_KEYS: 'A;B',
      RETURN_CODE: '20',
      RETURN_MESSAGE: 'retained checklist complete',
    });
    expectOnlyBatchDetailUpdate(before, h.snapshot(), h.owner, 2, 'draft');
  },
);

for (const refusal of ['caught', 'escaping'] as const)
  test(`XF110 Evaluator AC ${refusal} adapter refusal cannot return an insert count or continue`, async () => {
    const h = await harness('XF110', true, {}, undefined, refusal);
    const before = h.snapshot();
    let s = await h.reply(h.state, h.input(h.state, false));
    for (const title of beforeTitles.slice(0, 3)) {
      expect(s.pending?.dialog.title, s.error).toBe(title);
      expect(h.snapshot()).toEqual(before);
      s = await h.reply(s, { checked: ['A', 'B'] });
    }
    expect(s.status).toBe('failed');
    expect(s.error).toContain('入力項目の桁数は0〜10000で指定してください。');
    expect(s.result).toBeUndefined();
    expect(s.pending).toBeUndefined();
    expect(s.commits).toBe(0);
    expect(h.snapshot()).toEqual(before);
  });

test.each([
  [
    "try {session.setAttribute('x'.repeat(201),'v');} catch(error) {throw null;}",
    'セッション属性の件数・長さ',
  ],
  ['while (true) {}', 'ルールの実行時間が上限を超えました。'],
])('XF110 Evaluator AC never resumes BU after terminal fault: %s', async (source, diagnostic) => {
  const h = await harness('XF110', true, {}, undefined, undefined, source);
  const before = h.snapshot();
  const done = await h.drain(await h.reply(h.state, h.input(h.state, false)), before);
  expect(done.titles).toEqual(beforeTitles.slice(0, 3));
  expect(done.state.status).toBe('failed');
  expect(done.state.error).toContain(diagnostic);
  expect(done.state.result).toBeUndefined();
  expect(done.state.commits).toBe(0);
  expect(h.snapshot()).toEqual(before);
});

for (const atomic of ['checkOnly', 'rollback', 'commit'] as const)
  test(`XF000 checklist atomic Evaluator ${atomic} retains the shared savepoint through child waits`, async () => {
    const h = await harness('XF310', true, {}, atomic);
    const before = h.snapshot();
    const done = await h.drain(h.state, before);
    expect(done.titles).toEqual(
      atomic === 'checkOnly' ? beforeTitles.slice(1, 3) : beforeTitles.slice(1),
    );
    expect(done.state.status, done.state.error).toBe('completed');
    expect(done.state.result?.COUNT).toBe(atomic === 'checkOnly' ? 0 : 1);
    expect(done.state.commits).toBe(atomic === 'commit' ? 1 : 0);
    if (atomic === 'commit') {
      expect(h.snapshot().tables.at(-1)).toHaveLength(2);
      expect(h.snapshot().history.length - before.history.length).toBe(2);
      expect(h.snapshot().versions.length - before.versions.length).toBe(2);
    } else {
      expect(h.snapshot()).toEqual(before);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.CheckListEffect).toBe(
        'pending',
      );
    }
  });
