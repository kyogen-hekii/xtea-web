import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  checkListHeaderReportFixture,
  checkListHeaderReportStages as stages,
  checkListHeaderReportTitle as title,
  checkListHeaderReportCode as code,
  checkListHeaderReportPrefix as prefixCodes,
  type CheckListHeaderReportMode,
} from '../../../tests/fixtures/check-list-header-detail-report';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

async function setup(
  alternate = false,
  mode: CheckListHeaderReportMode = 'ordinary',
  invalidPhase?: 'header' | 'line' | 'note',
) {
  const f = checkListHeaderReportFixture(alternate, mode);
  if (invalidPhase) {
    const owner =
      invalidPhase === 'header' ? f.report : invalidPhase === 'line' ? f.first : f.second;
    owner.scripts.push(
      reportRule('absent-AS', 'AR', 'AS()', "session.getCheckListDialog().request('Invented AS');"),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-output-')));
  const id = store.create({ name: f.prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const invoke = (fn: string, parameters = {}) =>
    store.startExecution(
      id,
      fn,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const seeded = await invoke(f.seed.id);
  expect(seeded.status, seeded.error).toBe('completed');
  const start = (direct = false, outcome = 'finish', stop = '') =>
    invoke(direct ? f.report.id : f.root.id, {
      ...f.key,
      OUTCOME: outcome,
      STOP: stop,
    });
  const reply = (s: ExecutionState, patch: Partial<ExecutionReply> = {}, owner = 'owner') =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        checked: ['B', 'A'],
        ...patch,
      },
      owner,
    );
  const raw = () => {
    const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
    try {
      return {
        tables: f.document.tables.map((t) => {
          const q = db.prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
          );
          q.setReadBigInts(true);
          return q.all();
        }),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const attributes = () => store.activeApplication(id, 'owner').session.attributes;
  const probe = () => invoke(f.probe.id);
  return { ...f, store, id, start, reply, raw, attributes, probe };
}
function checklist(s: ExecutionState, stage: string) {
  expect(s.status, JSON.stringify(s)).toBe('waiting');
  expect(s.pending?.dialog).toMatchObject({
    kind: 'checklist',
    title: title(stage),
    width: 620,
    rows: [
      { key: 'A', label: 'Alpha', selected: false },
      { key: 'B', label: 'Beta', selected: true },
    ],
  });
  expect(s.outputs ?? []).toEqual([]);
}

for (const alternate of [false, true])
  for (const direct of [false, true])
    for (const mode of (direct
      ? ['ordinary', 'rollback']
      : ['ordinary', 'rollback', 'check']) as CheckListHeaderReportMode[])
      test(`XF390 checklist ${alternate ? 'imported compound' : 'Web single'} ${direct ? 'direct' : 'common'} ${mode}: all header/detail/reference/child/output waits retain state, restore/replay and one report-close checkpoint`, async () => {
        const f = await setup(alternate, mode);
        const baseline = f.raw();
        let s = await f.start(direct);
        for (const stage of stages) {
          checklist(s, stage);
          expect(f.raw()).toEqual(baseline);
          expect(f.attributes().checkH_BR).toBeUndefined();
          expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
          expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(s);
          for (const patch of [
            { checked: ['forged'] },
            { checked: ['A', 'A'] },
            { action: 'save' as const },
            { values: { invented: 'x' } },
            { stepId: randomUUID() },
            { choice: 1 },
            { source: 'forged' },
            { query: { search: '', offset: 0, direction: 'asc' as const } },
            { selection: { key: {}, revision: 'x' } },
            { selections: [] },
          ]) {
            expect(() => f.reply(s, patch)).toThrow();
            expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
            expect(f.raw()).toEqual(baseline);
          }
          expect(() => f.reply(s, {}, 'intruder')).toThrow();
          const prior = s;
          // A checklist cancel is -1 and may be handled without aborting the report.
          const answer = stage.endsWith(':BR()') ? { cancel: true, checked: [] } : {};
          s = await f.reply(prior, answer);
          expect(await f.reply(prior, answer)).toEqual(s);
          expect(() => f.reply(prior, { checked: ['B'] })).toThrow('異なる');
        }
        if (mode === 'check') {
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({ CHECK: 0 });
          expect(s.commits).toBe(1); // Empty caller commit, not a preview-owned report close.
          expect(s.outputs ?? []).toEqual([]);
          expect(f.raw()).toEqual(baseline);
          expect(
            Object.keys(f.attributes())
              .filter((k) => k.startsWith('check'))
              .sort(),
          ).toEqual(stages.map((stage) => 'check' + code(stage)).sort());
        } else {
          const checkpoint = f.raw();
          const codes = (mode === 'rollback' ? stages.slice(12) : stages).map(code);
          if (!direct && mode !== 'rollback') codes.unshift('PARENT');
          expect(checkpoint.tables.at(-1)!.map((r) => r.CODE)).toEqual(codes);
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
          expect(s.commits).toBe(1);
          expect(f.attributes().checkH_BR).toBe('pending');
          expect(f.attributes().checkN_AR__).toBe('pending');
          if (!direct) {
            checklist(s, 'caller');
            expect(f.attributes().checkcaller).toBeUndefined();
            const prior = s;
            s = await f.reply(prior);
            expect(await f.reply(prior)).toEqual(s);
            expect(f.raw()).toEqual(checkpoint); // Parent rollback cannot undo report close.
          }
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({ TRACE: stages.join('|') });
          expect(s.outputs).toHaveLength(1);
          const bytes = f.store.executionOutput(f.id, s.id, s.outputs![0]!.id, 'owner').bytes;
          const pdf = await inspectPdf(bytes);
          for (const text of [
            'H selected A;B',
            'L selected A;B',
            'N selected A;B',
            'END OF REPORT',
          ])
            expect(pdf.text).toContain(text);
          expect(() =>
            f.store.executionOutput(f.id, s.id, s.outputs![0]!.id, 'intruder'),
          ).toThrow();
          // Rule values reach output snapshots, never mutate the original source records.
          expect(checkpoint.tables.slice(0, -1)).toEqual(baseline.tables.slice(0, -1));
        }
        expect((await f.probe()).result).toMatchObject({ SELECTED: 'A;B', COUNT: 2 });
      });

for (const alternate of [false, true])
  for (const outcome of ['decline', 'failure', 'cancel'] as const)
    for (const stop of stages)
      test(`XF390 checklist ${alternate ? 'compound' : 'single'} ${outcome} at ${stop}: rows/history/tokens/attributes roll back, no replay or partial output`, async () => {
        const f = await setup(alternate);
        const baseline = f.raw();
        let s = await f.start(false, outcome, stop);
        for (const stage of stages) {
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
              expect(s.logs.join('\n')).toContain(
                `checklist ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
              );
              if (outcome === 'decline') {
                // The native report99 reaches this fixture's own empty-selection guard.
                expect(s.status, s.error).toBe('completed');
                expect(s.logs.join('\n')).toContain('caller session result');
                expect(s.result).toEqual({
                  ...f.key,
                  OUTCOME: 'decline',
                  STOP: stop,
                  RETURN_CODE: '99',
                  ...(stop.startsWith('H:')
                    ? {}
                    : { FILE_NAME: expect.stringMatching(/^report-.+\.pdf$/) }),
                });
              } else {
                checklist(s, 'caller');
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
        expect(
          Object.keys(f.attributes())
            .filter((k) => k.startsWith('check'))
            .sort(),
        ).toEqual(
          [
            'checkPARENT',
            ...stages.slice(0, stages.indexOf(stop) + 1).map((stage) => 'check' + code(stage)),
            ...(outcome === 'failure' ? ['checkcaller'] : []),
          ].sort(),
        );
        expect((await f.probe()).result).toMatchObject({
          SELECTED: outcome === 'failure' ? 'A;B' : '',
          COUNT: 2,
        });
      });

for (const alternate of [false, true])
  for (const outcome of ['cancel', 'failure'] as const)
    test(`XF390 checklist ${alternate ? 'compound' : 'single'} explicit commit then ${outcome}: durable prefix only`, async () => {
      const f = await setup(alternate, 'checkpoint');
      const baseline = f.raw();
      let s = await f.start(false, outcome, 'L:AR()');
      for (const stage of stages.slice(0, 12)) {
        checklist(s, stage);
        expect(f.raw()).toEqual(baseline);
        const prior = s;
        s = await f.reply(prior);
        expect(await f.reply(prior)).toEqual(s);
      }
      checklist(s, 'L:AR()');
      const checkpoint = f.raw();
      expect(checkpoint.tables.at(-1)!.map((r) => r.CODE)).toEqual(prefixCodes);
      expect(checkpoint.history.length - baseline.history.length).toBe(prefixCodes.length);
      expect(checkpoint.versions.length - baseline.versions.length).toBe(prefixCodes.length);
      expect(s.commits).toBe(1);
      expect(f.attributes()).toMatchObject({
        checkPARENT: 'pending',
        checkH_child: 'pending',
        checkL_child: 'pending',
      });
      expect(f.attributes().checkL_AR__).toBeUndefined();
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
        s = await f.reply(s);
        expect(s.status, s.error).toBe('completed');
        expect(s.result!.RETURN_CODE).toBe('99');
      }
      expect(f.raw()).toEqual(checkpoint);
      expect(f.attributes().checkL_AR__).toBe('pending');
      expect(s.outputs ?? []).toEqual([]);
    });

for (const outcome of ['cancel', 'failure'] as const)
  test(`XF390 completed child output stays private then is discarded on parent ${outcome}, but report close survives`, async () => {
    const f = await setup();
    let s = await f.start(false, outcome, 'caller');
    for (const stage of stages) {
      checklist(s, stage);
      s = await f.reply(s);
    }
    checklist(s, 'caller');
    const checkpoint = f.raw();
    expect(checkpoint.tables.at(-1)).toHaveLength(stages.length + 1);
    expect(s.commits).toBe(1);
    s =
      outcome === 'cancel' ? await f.store.cancelExecution(f.id, s.id, 'owner') : await f.reply(s);
    expect(s.status, s.error).toBe(outcome === 'cancel' ? 'cancelled' : 'completed');
    if (outcome === 'failure') {
      expect(s.logs.join('\n')).toContain('checklist failure: caller');
      expect(s.result).toEqual({
        ...f.key,
        OUTCOME: 'failure',
        STOP: 'caller',
        RETURN_CODE: '99',
        OUTPUT_ID: expect.stringMatching(/^[\da-f-]{36}$/),
        FILE_NAME: `report-${s.result?.OUTPUT_ID}.pdf`,
        TRACE: stages.join('|'),
      });
    }
    expect(s.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(checkpoint);
    expect(f.attributes().checkcaller).toBe('pending');
  });

for (const stop of ['H:BR', 'L:BR'] as const)
  test(`XF390 native cancelWithMessage after checklist ${stop}: header suppresses output, detail continues complete output`, async () => {
    const f = await setup();
    let s = await f.start(true, 'native', stop);
    for (const stage of stages) {
      checklist(s, stage);
      s = await f.reply(s);
      if (s.status !== 'waiting') break;
    }
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toMatchObject({ RETURN_CODE: '01' });
    expect(s.commits).toBe(1);
    expect(s.outputs ?? []).toHaveLength(stop === 'H:BR' ? 0 : 1);
    expect(f.raw().tables.at(-1)).toHaveLength(stop === 'H:BR' ? 7 : stages.length);
    if (s.outputs?.length)
      expect(
        (await inspectPdf(f.store.executionOutput(f.id, s.id, s.outputs[0]!.id, 'owner').bytes))
          .text,
      ).toContain('END OF REPORT');
  });

for (const owner of ['header', 'line', 'note'] as const)
  test(`XF390 has no native AS output event: ${owner} AR/AS() is refused visibly, no invented checklist coverage`, async () => {
    const f = await setup(false, 'ordinary', owner);
    const baseline = f.raw();
    let s = await f.start();
    for (const stage of stages) {
      if (s.status !== 'waiting') break;
      checklist(s, stage);
      s = await f.reply(s);
    }
    expect(s.status, s.error).toBe('failed');
    expect(s.error).toContain('AS()');
    expect(f.raw()).toEqual(baseline);
    expect(s.outputs ?? []).toEqual([]);
  });
