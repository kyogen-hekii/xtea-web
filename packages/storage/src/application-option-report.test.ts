import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  optionReportFixture,
  optionReportStages,
  optionReportTitles,
  type OptionReportMode,
  type OptionReportStage,
} from '../../../tests/fixtures/option-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(alternate: boolean, mode: OptionReportMode = 'ordinary') {
  const f = optionReportFixture(alternate, mode);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-report-')));
  const id = store.create({ name: f.prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'Option report record' },
  });
  const start = (direct: boolean, outcome = 'finish', stop = '') =>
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
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        ...patch,
      },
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
  return { ...f, store, id, start, reply, raw, attributes };
}

function callerCommit(
  f: ReturnType<typeof setup>,
  before: ReturnType<ReturnType<typeof setup>['raw']>,
) {
  const after = f.raw();
  expect(after.tables.map((rows, index) => (index === 1 ? rows.slice(0, -1) : rows))).toEqual(
    before.tables,
  );
  expect(after.tables[1]!.at(-1)).toMatchObject({ CODE: 'CALLER_AFTER', LABEL: 'CALLER_AFTER' });
  expect(String(after.tables[1]!.at(-1)!.UPDCOUNTER)).toBe('0');
  expect(after.history.slice(0, before.history.length)).toEqual(before.history);
  expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
  expect(after.history.length).toBe(before.history.length + 1);
  expect(after.versions.length).toBe(before.versions.length + 1);
  expect(f.attributes().optionCallerAfter).toBe('pending');
}
function option(s: ExecutionState) {
  expect(s.status, JSON.stringify(s)).toBe('waiting');
  expect(s.pending!.dialog.kind).toBe('option');
  if (s.pending!.dialog.kind !== 'option') throw Error('not option');
  return s.pending!.dialog;
}

for (const alternate of [false, true])
  for (const direct of [false, true])
    for (const mode of (direct
      ? ['ordinary', 'rollback']
      : ['ordinary', 'rollback', 'check']) as OptionReportMode[])
      test(`XF290 OptionDialog ${alternate ? 'imported compound' : 'Web single'} ${direct ? 'direct' : 'common child'} ${mode}: complete API, repeat/cancel, nested dialog, widths, restore/replay and once-only close`, async () => {
        const f = setup(alternate, mode);
        const baseline = f.raw();
        let s = await f.start(direct);
        for (let i = 0; i < optionReportStages.length; i++) {
          expect(option(s)).toMatchObject({
            title: optionReportTitles[i],
            width: [62, 62, 360, 620][i],
          });
          expect(option(s).options.slice(0, 2)).toEqual(['Same', 'Same']);
          expect(option(s).options).toHaveLength([3, 4, 2, 4][i]!);
          expect(f.raw()).toEqual(baseline);
          expect(f.attributes().optionReport).toBeUndefined();
          expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
          expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(s);
          for (const patch of [
            { choice: undefined },
            { choice: -1 },
            { choice: 0.5 },
            { choice: 99 },
            { choice: 1, values: { invented: 'x' } },
            { choice: 1, action: 'save' as const },
            { choice: 1, checked: [] },
            { cancel: true, choice: 0 },
            { choice: 1, stepId: randomUUID() },
          ]) {
            expect(() => f.reply(s, patch)).toThrow();
            expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
            expect(f.raw()).toEqual(baseline);
          }
          expect(() => f.reply(s, { choice: 1 }, 'intruder')).toThrow();
          const prior = s;
          const answer = i === 1 ? { cancel: true } : { choice: i === 3 ? 2 : 1 };
          s = await f.reply(prior, answer);
          expect(await f.reply(prior, answer)).toEqual(s);
          expect(() => f.reply(prior, { choice: 0 })).toThrow('異なる内容');
        }
        if (mode === 'check') {
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({ CHECK: 0 });
          expect(s.commits).toBe(1); // Empty caller checkpoint, after preview rollback.
          expect(s.outputs ?? []).toEqual([]);
          expect(f.raw()).toEqual(baseline);
          for (const key of ['optionReport', 'optionChild', 'optionTail'])
            expect(f.attributes()[key]).toBe('pending');
          return;
        }
        // Native report close is the shared checkpoint, not dialog selection.
        const checkpoint = f.raw();
        const codes =
          mode === 'rollback'
            ? ['REPORT_TAIL']
            : [
                ...(direct ? [] : ['PARENT']),
                'REPORT_BEFORE',
                'REPORT_AFTER',
                'CHILD',
                'REPORT_TAIL',
              ];
        expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(codes);
        expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
        expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
        expect(f.attributes().optionTail).toBe('pending');
        expect(f.attributes().optionReport).toBe('pending');
        expect(s.commits).toBe(1);
        if (!direct) {
          expect(option(s).title).toBe('Caller after report');
          expect(f.attributes().optionCallerAfter).toBeUndefined();
          const prior = s;
          s = await f.reply(prior, { choice: 0 });
          expect(await f.reply(prior, { choice: 0 })).toEqual(s);
          expect(s.commits).toBe(2);
          const final = f.raw();
          expect(final.tables[1]).toHaveLength(codes.length + 1);
          expect(final.history.length).toBe(checkpoint.history.length + 1);
          expect(final.versions.length).toBe(checkpoint.versions.length + 1);
        }
        expect(s.status, s.error).toBe('completed');
        expect(s.result).toMatchObject({ FIRST: 1, SECOND: -1, NESTED: 1, THIRD: 2, COUNT: 4 });
        expect(s.outputs).toHaveLength(1);
        const pdf = f.store.executionOutput(f.id, s.id, s.outputs![0]!.id, 'owner');
        expect((await inspectPdf(pdf.bytes)).text).toContain('Option report record');
      });

for (const alternate of [false, true])
  for (const outcome of ['decline', 'failure', 'cancel'] as const)
    for (const stop of optionReportStages)
      test(`XF290 OptionDialog ${alternate ? 'imported compound' : 'Web single'} ${outcome} at ${stop}: no pending SQL/audit/revision/session survives and replay never repeats writes`, async () => {
        const f = setup(alternate);
        const baseline = f.raw();
        let s = await f.start(false, outcome, stop);
        for (const stage of optionReportStages) {
          option(s);
          expect(f.raw()).toEqual(baseline);
          expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
          const prior = s;
          if (stage === stop && outcome === 'cancel') {
            s = await f.store.cancelExecution(f.id, s.id, 'owner');
            expect(s.status).toBe('cancelled');
            expect(() => f.reply(prior, { choice: 1 })).toThrow();
            break;
          }
          const answer = stage === stop && outcome === 'decline' ? { cancel: true } : { choice: 1 };
          s = await f.reply(prior, answer);
          expect(await f.reply(prior, answer)).toEqual(s);
          if (stage === stop) {
            expect(s.pending?.dialog.title, s.error).toBe('Caller after report');
            expect(s.logs.join('\n')).toContain(
              `option ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
            );
            expect(f.raw()).toEqual(baseline);
            const caller = s;
            s = await f.reply(caller, { choice: 0 });
            expect(await f.reply(caller, { choice: 0 })).toEqual(s);
            expect(s.status, s.error).toBe('completed');
            expect(s.result!.RETURN_CODE).toBe('99');
            break;
          }
        }
        expect(s.commits).toBe(outcome === 'cancel' ? 0 : 1);
        expect(s.outputs ?? []).toEqual([]);
        if (outcome === 'cancel') expect(f.raw()).toEqual(baseline);
        else callerCommit(f, baseline);
        for (const key of ['optionParent', 'optionReport', 'optionChild', 'optionTail'])
          expect(f.attributes()[key]).toBe(
            key === 'optionChild'
              ? optionReportStages.indexOf(stop) >= 2
                ? 'pending'
                : undefined
              : key === 'optionTail'
                ? stop === 'third'
                  ? 'pending'
                  : undefined
                : 'pending',
          );
      });

for (const alternate of [false, true])
  for (const outcome of ['cancel', 'failure'] as const)
    test(`XF290 OptionDialog ${alternate ? 'imported compound' : 'Web single'} explicit commit then ${outcome}: committed prefix retained, pending suffix rolled back`, async () => {
      const f = setup(alternate, 'checkpoint');
      const baseline = f.raw();
      let s = await f.start(false, outcome, 'third');
      for (const stage of ['first', 'second', 'nested'] satisfies OptionReportStage[]) {
        expect(option(s).title).toBe(optionReportTitles[optionReportStages.indexOf(stage)]);
        expect(f.raw()).toEqual(baseline);
        const prior = s;
        s = await f.reply(prior, { choice: 1 });
        expect(await f.reply(prior, { choice: 1 })).toEqual(s);
      }
      expect(option(s).title).toBe('Report after child');
      expect(s.commits).toBe(1);
      const checkpoint = f.raw();
      expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual([
        'PARENT',
        'REPORT_BEFORE',
        'REPORT_AFTER',
        'CHILD',
      ]);
      expect(checkpoint.history.length - baseline.history.length).toBe(4);
      expect(checkpoint.versions.length - baseline.versions.length).toBe(4);
      expect(f.attributes()).toMatchObject({
        optionParent: 'pending',
        optionReport: 'pending',
        optionChild: 'pending',
      });
      expect(f.attributes().optionTail).toBeUndefined();
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      const prior = s;
      s =
        outcome === 'cancel'
          ? await f.store.cancelExecution(f.id, s.id, 'owner')
          : await f.reply(s, { choice: 1 });
      if (outcome === 'cancel') expect(s.status).toBe('cancelled');
      else {
        expect(await f.reply(prior, { choice: 1 })).toEqual(s);
        expect(s.pending?.dialog.title, s.error).toBe('Caller after report');
        expect(f.raw()).toEqual(checkpoint);
        s = await f.reply(s, { choice: 0 });
        expect(s.status, s.error).toBe('completed');
        expect(s.result!.RETURN_CODE).toBe('99');
      }
      if (outcome === 'cancel') expect(f.raw()).toEqual(checkpoint);
      else callerCommit(f, checkpoint);
      expect(s.commits).toBe(outcome === 'cancel' ? 1 : 2);
      expect(f.attributes().optionTail).toBe('pending');
      expect(s.outputs ?? []).toEqual([]);
    });
