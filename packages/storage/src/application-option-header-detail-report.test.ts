import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  optionHeaderReportFixture,
  optionHeaderReportStages,
  optionHeaderReportTitles,
  optionHeaderReportWidths,
  optionHeaderReportCounts,
  type OptionHeaderReportMode,
} from '../../../tests/fixtures/option-header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

async function setup(alternate: boolean, mode: OptionHeaderReportMode = 'ordinary') {
  const f = optionHeaderReportFixture(alternate, mode);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-header-report-')));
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
  return { ...f, store, id, start, reply, raw, attributes };
}
function callerCommit(
  f: Awaited<ReturnType<typeof setup>>,
  before: ReturnType<Awaited<ReturnType<typeof setup>>['raw']>,
) {
  const after = f.raw(),
    effects = before.tables.length - 1;
  expect(after.tables.map((rows, index) => (index === effects ? rows.slice(0, -1) : rows))).toEqual(
    before.tables,
  );
  expect(after.tables[effects]!.at(-1)).toMatchObject({ CODE: 'CALLER_AFTER' });
  expect(String(after.tables[effects]!.at(-1)!.UPDCOUNTER)).toBe('0');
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
const prefixCodes = [
  'PARENT',
  'H_BEFORE',
  'H_AFTER',
  'H_CHILD',
  'H_TAIL',
  'L_BEFORE',
  'L_AFTER',
  'L_CHILD',
];

for (const alternate of [false, true])
  for (const direct of [false, true])
    for (const mode of (direct
      ? ['ordinary', 'rollback']
      : ['ordinary', 'rollback', 'check']) as OptionHeaderReportMode[])
      test(`XF390 options ${alternate ? 'imported compound' : 'Web single'} ${direct ? 'direct' : 'child'} ${mode}: full API in header/detail, independent blocks, repeated cancel, widths, restore and replay`, async () => {
        const f = await setup(alternate, mode);
        const baseline = f.raw();
        let s = await f.start(direct);
        for (let i = 0; i < optionHeaderReportStages.length; i++) {
          expect(option(s)).toMatchObject({
            title: optionHeaderReportTitles[i],
            width: optionHeaderReportWidths[i],
          });
          expect(option(s).options).toHaveLength(optionHeaderReportCounts[i]!);
          expect(option(s).options.slice(0, 2)).toEqual(['Same', 'Same']);
          expect(f.raw()).toEqual(baseline);
          expect(f.attributes().optionH).toBeUndefined();
          expect(s.outputs ?? []).toEqual([]);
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
          const answer = optionHeaderReportStages[i]!.endsWith(':second')
            ? { cancel: true }
            : { choice: optionHeaderReportStages[i]!.endsWith(':third') ? 2 : 1 };
          s = await f.reply(prior, answer);
          expect(await f.reply(prior, answer)).toEqual(s);
          expect(() => f.reply(prior, { choice: 0 })).toThrow('異なる内容');
        }
        if (mode === 'check') {
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({ CHECK: 0 });
          expect(s.commits).toBe(1);
          expect(s.outputs ?? []).toEqual([]);
          expect(f.raw()).toEqual(baseline);
          for (const key of [
            'optionParent',
            'optionH',
            'optionHChild',
            'optionHTail',
            'optionL',
            'optionLChild',
            'optionLTail',
          ])
            expect(f.attributes()[key]).toBe(key === 'optionParent' ? undefined : 'pending');
          return;
        }
        const checkpoint = f.raw();
        const codes =
          mode === 'rollback'
            ? ['L_TAIL', 'N_BEFORE']
            : [...(direct ? prefixCodes.slice(1) : prefixCodes), 'L_TAIL', 'N_BEFORE'];
        expect(checkpoint.tables.at(-1)!.map((r) => r.CODE)).toEqual(codes);
        expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
        expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
        expect(s.commits).toBe(1);
        expect(f.attributes().optionH).toBe('pending');
        expect(f.attributes().optionLTail).toBe('pending');
        if (!direct) {
          expect(option(s).title).toBe('Caller after header report');
          expect(f.attributes().optionCallerAfter).toBeUndefined();
          const prior = s;
          s = await f.reply(prior, { choice: 0 });
          expect(await f.reply(prior, { choice: 0 })).toEqual(s);
          expect(s.commits).toBe(2);
          expect(f.raw().history.length - checkpoint.history.length).toBe(1);
          expect(f.raw().versions.length - checkpoint.versions.length).toBe(1);
          expect(f.raw().tables.at(-1)).toHaveLength(codes.length + 1);
        }
        expect(s.status, s.error).toBe('completed');
        expect(s.result).toMatchObject({
          H_FIRST: 1,
          H_SECOND: -1,
          H_NESTED: 1,
          H_THIRD: 2,
          H_COUNT: 4,
          L_FIRST: 1,
          L_SECOND: -1,
          L_NESTED: 1,
          L_THIRD: 2,
          L_COUNT: 4,
          N_FRESH: 1,
        });
        expect(s.outputs).toHaveLength(1);
        const pdf = await inspectPdf(
          f.store.executionOutput(f.id, s.id, s.outputs![0]!.id, 'owner').bytes,
        );
        for (const text of ['Uncommitted record', 'Item 1', 'Selected note'])
          expect(pdf.text).toContain(text);
      });

for (const alternate of [false, true])
  for (const outcome of ['decline', 'failure', 'cancel'] as const)
    for (const stop of optionHeaderReportStages)
      test(`XF390 options ${alternate ? 'compound' : 'single'} ${outcome} at ${stop}: shared rollback without mutation replay or partial output`, async () => {
        const f = await setup(alternate);
        const baseline = f.raw();
        let s = await f.start(false, outcome, stop);
        for (const stage of optionHeaderReportStages) {
          option(s);
          expect(f.raw()).toEqual(baseline);
          expect(s.outputs ?? []).toEqual([]);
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
            expect(s.pending?.dialog.title, s.error).toBe('Caller after header report');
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
        for (const key of [
          'optionParent',
          'optionH',
          'optionHChild',
          'optionHTail',
          'optionL',
          'optionLChild',
          'optionLTail',
        ])
          expect(f.attributes()[key]).toBe(
            optionHeaderReportStages.indexOf(stop) >=
              ((
                {
                  optionParent: 0,
                  optionH: 0,
                  optionHChild: 2,
                  optionHTail: 3,
                  optionL: 4,
                  optionLChild: 6,
                  optionLTail: 7,
                } as Record<string, number>
              )[key] ?? Infinity)
              ? 'pending'
              : undefined,
          );
      });

for (const alternate of [false, true])
  for (const outcome of ['cancel', 'failure'] as const)
    test(`XF390 options ${alternate ? 'compound' : 'single'} explicit shared commit then ${outcome}: only suffix rolls back`, async () => {
      const f = await setup(alternate, 'checkpoint');
      const baseline = f.raw();
      let s = await f.start(false, outcome, 'L:third');
      for (const stage of optionHeaderReportStages) {
        option(s);
        if (stage === 'L:third') break;
        expect(f.raw()).toEqual(baseline);
        const prior = s;
        s = await f.reply(prior, { choice: 1 });
        expect(await f.reply(prior, { choice: 1 })).toEqual(s);
      }
      expect(option(s).title).toBe('Line after child');
      const checkpoint = f.raw();
      expect(checkpoint.tables.at(-1)!.map((r) => r.CODE)).toEqual(prefixCodes);
      expect(checkpoint.history.length - baseline.history.length).toBe(prefixCodes.length);
      expect(checkpoint.versions.length - baseline.versions.length).toBe(prefixCodes.length);
      expect(s.commits).toBe(1);
      expect(f.attributes()).toMatchObject({
        optionParent: 'pending',
        optionH: 'pending',
        optionHChild: 'pending',
        optionHTail: 'pending',
        optionL: 'pending',
        optionLChild: 'pending',
      });
      expect(f.attributes().optionLTail).toBeUndefined();
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      const prior = s;
      s =
        outcome === 'cancel'
          ? await f.store.cancelExecution(f.id, s.id, 'owner')
          : await f.reply(s, { choice: 1 });
      if (outcome === 'cancel') expect(s.status).toBe('cancelled');
      else {
        expect(await f.reply(prior, { choice: 1 })).toEqual(s);
        expect(s.pending?.dialog.title, s.error).toBe('Caller after header report');
        expect(f.raw()).toEqual(checkpoint);
        s = await f.reply(s, { choice: 0 });
        expect(s.status, s.error).toBe('completed');
        expect(s.result!.RETURN_CODE).toBe('99');
      }
      if (outcome === 'cancel') expect(f.raw()).toEqual(checkpoint);
      else callerCommit(f, checkpoint);
      expect(s.commits).toBe(outcome === 'cancel' ? 1 : 2);
      expect(f.attributes().optionLTail).toBe('pending');
      expect(s.outputs ?? []).toEqual([]);
    });
