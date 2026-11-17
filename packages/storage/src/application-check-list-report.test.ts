import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  checkListReportFixture,
  checkListReportStages,
  checkListReportTitle,
  type CheckListReportMode,
} from '../../../tests/fixtures/check-list-report';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(alternate = false, mode: CheckListReportMode = 'ordinary', as = false) {
  const f = checkListReportFixture(alternate, mode);
  if (as)
    f.table.scripts = [
      reportRule('absent-AS', 'AR', 'AS()', "session.getCheckListDialog().request('Invented AS');"),
    ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-report-')));
  const id = store.create({ name: f.prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.prefix + '_PartyEdit', 'create', {
    definitionRevision: 1,
    values: { CODE: 'P', LABEL: 'Reference party' },
  });
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'Checklist report record', LOOKUP: 'P' },
  });
  const start = (direct = false, outcome = 'finish', stop = '') =>
    store.startExecution(
      id,
      direct ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ...f.key, OUTCOME: outcome, STOP: stop },
      },
      'owner',
    );
  const reply = (s: ExecutionState, patch: Partial<ExecutionReply> = {}, owner = 'owner') =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, checked: ['B', 'A'], ...patch },
      owner,
    );
  const raw = () => {
    const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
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
  const attributes = () => store.activeApplication(id, 'owner').session.attributes;
  const probe = () =>
    store.startExecution(
      id,
      f.probe.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  return { ...f, store, id, start, reply, raw, attributes, probe };
}
function checklist(s: ExecutionState, stage: string) {
  expect(s.status, JSON.stringify(s)).toBe('waiting');
  expect(s.pending?.dialog).toMatchObject({
    kind: 'checklist',
    title: checkListReportTitle(stage),
    width: 620,
    rows: [
      { key: 'A', label: 'Alpha', selected: false },
      { key: 'B', label: 'Beta', selected: true },
    ],
  });
}

for (const alternate of [false, true])
  for (const direct of [false, true])
    for (const mode of (direct
      ? ['ordinary', 'rollback']
      : ['ordinary', 'rollback', 'check']) as CheckListReportMode[])
      test(`XF290 checklist ${alternate ? 'imported compound' : 'Web single'} ${direct ? 'direct' : 'common'} ${mode}: BR/reference/AR, shared child, cancel, restore/replay and one checkpoint`, async () => {
        const f = setup(alternate, mode);
        const baseline = f.raw();
        let s = await f.start(direct);
        for (const stage of checkListReportStages) {
          checklist(s, stage);
          expect(f.raw()).toEqual(baseline);
          expect(f.attributes().check0).toBeUndefined();
          expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
          expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(s);
          for (const patch of [
            { checked: ['forged'] },
            { checked: ['A', 'A'] },
            { action: 'save' as const },
            { values: { invented: 'x' } },
            { stepId: randomUUID() },
          ]) {
            expect(() => f.reply(s, patch)).toThrow();
            expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
            expect(f.raw()).toEqual(baseline);
          }
          expect(() => f.reply(s, {}, 'intruder')).toThrow();
          const prior = s;
          // Cancel is a result (-1), not necessarily a business rollback or run stop.
          const answer = stage === 'BR()' ? { cancel: true, checked: [] } : {};
          s = await f.reply(prior, answer);
          expect(await f.reply(prior, answer)).toEqual(s);
          expect(() => f.reply(prior, { checked: ['B'] })).toThrow('異なる');
        }
        if (mode === 'check') {
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({ CHECK: 0 });
          expect(s.commits).toBe(1); // Empty caller commit; preview owns the report close.
          expect(s.outputs ?? []).toEqual([]);
          expect(f.raw()).toEqual(baseline);
          expect(f.attributes().checkChild).toBe('pending');
        } else {
          const checkpoint = f.raw();
          const codes =
            mode === 'rollback'
              ? ['P', 'EVENT_4']
              : [
                  'P',
                  ...(direct ? [] : ['PARENT']),
                  'EVENT_0',
                  'EVENT_1',
                  'EVENT_2',
                  'EVENT_3',
                  'CHILD',
                  'EVENT_4',
                ];
          expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(codes);
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length - 1);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length - 1);
          expect(s.commits).toBe(1);
          expect(f.attributes().check4).toBe('pending');
          expect(f.attributes().check0).toBe('pending');
          if (!direct) {
            checklist(s, 'caller');
            expect(f.attributes().checkCallerAfter).toBeUndefined();
            const prior = s;
            s = await f.reply(prior);
            expect(await f.reply(prior)).toEqual(s);
            expect(f.raw()).toEqual(checkpoint); // Parent rollback cannot undo native report close.
          }
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({
            child: 'A;B',
            'AR()': 'A;B',
            TRACE: 'BR|BR()|BR(party)|AR(party)|AR()|',
          });
          expect(s.outputs).toHaveLength(1);
          expect(
            (
              await inspectPdf(
                f.store.executionOutput(f.id, s.id, s.outputs![0]!.id, 'owner').bytes,
              )
            ).text,
          ).toContain('Checklist report record / Reference party');
        }
        // Session UI is not transactional, including CHECK and explicit rollback.
        expect((await f.probe()).result).toMatchObject({ SELECTED: 'A;B', COUNT: 2 });
      });

for (const alternate of [false, true])
  for (const outcome of ['decline', 'failure', 'cancel'] as const)
    for (const stop of checkListReportStages)
      test(`XF290 checklist ${alternate ? 'compound' : 'single'} ${outcome} at ${stop}: rollback rows/history/tokens/attributes, not UI, no replayed writes`, async () => {
        const f = setup(alternate);
        const baseline = f.raw();
        let s = await f.start(false, outcome, stop);
        for (const stage of checkListReportStages) {
          checklist(s, stage);
          expect(f.raw()).toEqual(baseline);
          expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
          const prior = s;
          if (stage === stop && outcome === 'cancel') {
            s = await f.store.cancelExecution(f.id, s.id, 'owner');
            expect(s.status).toBe('cancelled');
            expect(() => f.reply(prior)).toThrow();
          } else {
            const answer =
              stage === stop && outcome === 'decline' ? { cancel: true, checked: [] } : {};
            s = await f.reply(prior, answer);
            expect(await f.reply(prior, answer)).toEqual(s);
            if (stage === stop) {
              if (stop === 'child' && outcome === 'failure') {
                // XF000:349–357,579–627 returns99; XF290:359–369 adopts it.
                // The shared selection is still A;B, so the report/caller continue.
                expect(s.logs.join('\n')).toContain('checklist failure: child');
                checklist(s, 'AR()');
                expect(f.raw()).toEqual(baseline);
                s = await f.reply(s);
                checklist(s, 'caller');
                expect(f.raw()).toEqual(baseline);
                s = await f.reply(s);
                expect(s.status, s.error).toBe('completed');
                expect(s.result!.RETURN_CODE).toBe('99');
              } else {
                // XF290:145–161,315–369 returns the caught report's current99;
                // XF000:471–497 adopts it and still runs the caller's checklist.
                checklist(s, 'caller');
                expect(s.logs.join('\n')).toContain(
                  stop === 'child'
                    ? 'parent did not share child result'
                    : `checklist ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
                );
                if (stop === 'child')
                  expect(s.logs.join('\n')).toContain('checklist declined: child');
                expect(f.raw()).toEqual(baseline);
                const caller = s;
                s = await f.reply(caller);
                expect(await f.reply(caller)).toEqual(s);
                expect(s.status, s.error).toBe('completed');
                expect(s.result!.RETURN_CODE).toBe('99');
              }
            }
          }
          if (stage === stop) break;
        }
        expect(s.commits).toBe(0);
        expect(s.outputs ?? []).toEqual([]);
        expect(f.raw()).toEqual(baseline);
        for (const key of [
          'checkParent',
          'check0',
          'check1',
          'check2',
          'check3',
          'check4',
          'checkChild',
        ])
          expect(f.attributes()[key]).toBe(
            key === 'checkParent' ||
              (key === 'checkChild'
                ? checkListReportStages.indexOf(stop) >= 4
                : key === 'check4'
                  ? stop === 'AR()' || (stop === 'child' && outcome === 'failure')
                  : Number(key.slice(5)) <= Math.min(checkListReportStages.indexOf(stop), 3))
              ? 'pending'
              : undefined,
          );
        expect((await f.probe()).result).toMatchObject({
          SELECTED: outcome === 'cancel' ? '' : 'A;B',
          COUNT: 2,
        });
      });

for (const alternate of [false, true])
  for (const outcome of ['failure', 'cancel'] as const)
    test(`XF290 checklist ${alternate ? 'compound' : 'single'} explicit commit then ${outcome}: only pending suffix rolls back`, async () => {
      const f = setup(alternate, 'checkpoint');
      const baseline = f.raw();
      let s = await f.start(false, outcome, 'AR()');
      for (const stage of checkListReportStages.slice(0, -1)) {
        checklist(s, stage);
        expect(f.raw()).toEqual(baseline);
        const prior = s;
        s = await f.reply(prior);
        expect(await f.reply(prior)).toEqual(s);
      }
      checklist(s, 'AR()');
      expect(s.commits).toBe(1);
      const checkpoint = f.raw();
      expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual([
        'P',
        'PARENT',
        'EVENT_0',
        'EVENT_1',
        'EVENT_2',
        'EVENT_3',
        'CHILD',
      ]);
      expect(checkpoint.history.length - baseline.history.length).toBe(6);
      expect(checkpoint.versions.length - baseline.versions.length).toBe(6);
      expect(f.attributes()).toMatchObject({
        checkParent: 'pending',
        checkChild: 'pending',
        check0: 'pending',
      });
      expect(f.attributes().check4).toBeUndefined();
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      const prior = s;
      s =
        outcome === 'cancel'
          ? await f.store.cancelExecution(f.id, s.id, 'owner')
          : await f.reply(s);
      if (outcome === 'cancel') expect(s.status).toBe('cancelled');
      else {
        expect(await f.reply(prior)).toEqual(s);
        checklist(s, 'caller');
        expect(f.raw()).toEqual(checkpoint);
        const caller = s;
        s = await f.reply(caller);
        expect(await f.reply(caller)).toEqual(s);
        expect(s.status, s.error).toBe('completed');
        expect(s.result!.RETURN_CODE).toBe('99');
      }
      expect(f.raw()).toEqual(checkpoint);
      expect(f.attributes().check4).toBe('pending');
      expect(s.outputs ?? []).toEqual([]);
    });

test('XF290 has no native AS phase: unsupported AR/AS() remains visible, never silently dispatched as checklist coverage', async () => {
  const f = setup(false, 'ordinary', true);
  const baseline = f.raw();
  const s = await f.start();
  expect(s.status).toBe('failed');
  expect(s.error).toContain('PDF読取ルールの実行段階は未対応です: AS()');
  expect(f.raw()).toEqual(baseline);
  expect(s.outputs ?? []).toEqual([]);
});
