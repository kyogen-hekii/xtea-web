import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  inputDialogReportFixture,
  inputReportPhases,
} from '../../../tests/fixtures/input-dialog-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function harness(alternate = false, preview = false, invalidPhase = false) {
  const f = inputDialogReportFixture(alternate, preview);
  if (invalidPhase) f.table.scripts[0]!.event = 'AR';
  if (invalidPhase) f.table.scripts[0]!.phase = 'AS()';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's23-report-')));
  const id = store.create({ name: 'Report input' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'Report input record', LOOKUP: 'P' },
  });
  store.writeApplicationRecord(id, f.partyEdit, 'create', {
    definitionRevision: 1,
    values: { CODE: 'P', LABEL: 'Reference party' },
  });
  const start = (direct = false) =>
    store.startExecution(
      id,
      direct ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
  const reply = (s: ExecutionState, patch: Partial<ExecutionReply> = {}, owner = 'owner') =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, values: {}, cancel: false, ...patch },
      owner,
    );
  const accepted = async (s: ExecutionState, patch: Partial<ExecutionReply> = {}) => {
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    const next = await reply(s, patch);
    expect(await reply(s, patch)).toEqual(next);
    expect(() => reply(s, { ...patch, values: { unknown: 'changed replay' } })).toThrow('異なる');
    expect(store.executionState(id, next.id, 'owner')).toEqual(next);
    return next;
  };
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
        session: store.activeApplication(id, 'owner').session.attributes,
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, start, reply, accepted, snapshot };
}
type Harness = ReturnType<typeof harness>;
// Definition-backed memory effects; SQL/history/version snapshots remain exact.
function reportMemory(
  index: number,
  { complete = false, preview = false, tail = false, prompt = false } = {},
) {
  const memory: Record<string, string> = preview ? {} : { ReportInput1: 'parent' };
  for (let i = 0; i <= index; i++) {
    memory['ReportInput' + (10 + i)] = inputReportPhases[i]!;
    if (i < index || complete) memory['ReportInput' + (20 + i)] = 'after ' + inputReportPhases[i];
  }
  if (tail) memory.ReportInput2 = 'tail';
  if (prompt) memory.ReportInput100 = 'prompt';
  return memory;
}
function wait(s: ExecutionState, index: number) {
  expect(s.status, JSON.stringify(s)).toBe('waiting');
  expect(s.pending!.dialog).toMatchObject({
    kind: 'input',
    title: 'Report ' + inputReportPhases[index] + ' input',
    width: 700,
    messageHeight: 75,
  });
  expect(s.outputs).toBeUndefined();
}
async function prompt(h: Harness, s: ExecutionState, code = 'draft') {
  s = await h.accepted(s, {
    action: 'inputPrompt',
    source: '0',
    values: { '0': code, '1': '2.25' },
  });
  expect(s.pending!.dialog.title, s.error).toBe('Report input prompt');
  return s;
}
async function exchange(h: Harness, s: ExecutionState) {
  s = await prompt(h, s);
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[0]!.value).toBe('draft');
  s = await prompt(h, s);
  s = await h.accepted(s, { action: 'inputPrompt', source: '0', values: { '0': 'nested draft' } });
  expect(s.pending!.dialog.title).toBe('Report nested input');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[0]!.value).toBe('nested draft');
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  s = await h.accepted(s, { values: { '0': 'chosen' } });
  s = await h.accepted(s);
  expect(s.pending!.dialog.fields.map((f) => f.value)).toEqual([
    'chosen',
    '0.00',
    '2024-02-29',
    { tag: 'original' },
    false,
    '',
    'returned',
    'fixed',
  ]);
  return s;
}
for (const alternate of [false, true])
  for (const direct of [false, true])
    test(`XF290 InputDialog ${alternate ? 'imported date compound' : 'Web single'} ${direct ? 'direct' : 'child'}: all real phases, typed nested exchange, restore/replay, forgery and report-close checkpoint`, async () => {
      const h = harness(alternate);
      const before = h.snapshot();
      let s = await h.start(direct);
      for (let i = 0; i < inputReportPhases.length; i++) {
        wait(s, i);
        expect(h.snapshot()).toEqual(before);
        for (const bad of [
          { values: { '1': '1.234' } },
          { values: { '2': '2023-02-29' } },
          { values: { '6': 'forged' }, cancel: true },
          { values: { '7': 'forged' } },
          { values: { '3': false }, inputItems: { '3': 0 } },
          { values: { unknown: 'forged' } },
          { action: 'inputPrompt' as const, source: '6' },
          { stepId: randomUUID() },
        ]) {
          expect(() => h.reply(s, bad)).toThrow();
          expect(h.store.executionState(h.id, s.id, 'owner')).toEqual(s);
        }
        expect(() => h.reply(s, {}, 'intruder')).toThrow();
        s = await exchange(h, s);
        expect(h.snapshot()).toEqual(before);
        s = await h.accepted(s, { values: { '1': '2.25' } });
      }
      const checkpoint = h.snapshot();
      expect(checkpoint.tables[2]).toHaveLength(direct ? 10 : 11);
      expect(checkpoint.history.length - before.history.length).toBe(direct ? 10 : 11);
      expect(checkpoint.versions.length - before.versions.length).toBe(direct ? 10 : 11);
      expect(checkpoint.tables.slice(0, 2)).toEqual(before.tables.slice(0, 2));
      expect(s.commits).toBe(1);
      if (!direct) {
        expect(s.pending!.dialog.title).toBe('Caller after input report');
        expect(checkpoint.session.ReportInput2).toBeUndefined();
        expect(() => h.store.executionOutput(h.id, s.id, 'forged.pdf', 'owner')).toThrow();
        s = await h.accepted(s);
        expect(s.result).toMatchObject({ OWNER: 'retained', CHILD_CODE: '00' });
        expect(h.snapshot().history.length).toBe(checkpoint.history.length + 1);
        expect(s.commits).toBe(2);
      }
      expect(s.status, s.error).toBe('completed');
      for (let i = 0; i < 5; i++)
        expect(s.result!['INPUT' + i]).toMatchObject({
          code: 'chosen',
          amount: 2.25,
          date: '2024-02-29',
          flag: false,
          empty: '',
          locked: 'returned',
        });
      expect(s.outputs).toHaveLength(1);
      const pdf = h.store.executionOutput(h.id, s.id, s.outputs![0]!.id, 'owner');
      expect((await inspectPdf(pdf.bytes)).text).toContain('Report input record / Reference party');
    });

for (const alternate of [false, true])
  test(`XF290 InputDialog atomic Evaluator CHECK (${alternate}): typed nested waits retain VM and publish no report/effects/Session`, async () => {
    const h = harness(alternate, true);
    const before = h.snapshot();
    let s = await h.start();
    for (let i = 0; i < 5; i++) {
      wait(s, i);
      s = await exchange(h, s);
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s);
    }
    expect(s.status, s.error).toBe('completed');
    expect(s.commits).toBe(1); // Empty caller checkpoint after the shared preview rolled back.
    expect(s.outputs ?? []).toEqual([]);
    expect(h.snapshot()).toEqual({
      ...before,
      session: reportMemory(4, { complete: true, preview: true }),
    });
  });

for (let index = 0; index < inputReportPhases.length; index++) {
  for (const failure of ['decline', 'exception', 'abort'] as const)
    test(`XF290 ${inputReportPhases[index]} input ${failure}: SQL/audit/versions/Session/output rollback, then clean retry`, async () => {
      const h = harness(true);
      const before = h.snapshot();
      let s = await h.start();
      for (let i = 0; i < index; i++) s = await h.accepted(s);
      wait(s, index);
      if (failure === 'abort') {
        s = await prompt(h, s);
        s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
        expect(s.pending!.dialog.title).toBe('Report nested input');
        const prior = s;
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
        expect(() => h.reply(prior)).toThrow();
      } else {
        s = await h.accepted(
          s,
          failure === 'decline' ? { cancel: true } : { values: { '0': 'reject' } },
        );
        expect(s.pending?.dialog.title, s.error).toBe('Caller after input report');
        expect(s.logs.join('\n')).toContain(
          failure === 'decline' ? 'Report input declined' : 'Report input rejected',
        );
        expect(h.snapshot()).toEqual(before); // Retained caller wait is not yet published.
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
      }
      expect(h.snapshot()).toEqual({
        ...before,
        session: reportMemory(index, { tail: failure !== 'abort' }),
      });
      expect(s.outputs ?? []).toEqual([]);
      let retry = await h.start();
      for (let i = 0; i < 5; i++) retry = await h.accepted(retry);
      retry = await h.accepted(retry);
      expect(retry.status, retry.error).toBe('completed');
      expect(retry.outputs).toHaveLength(1);
    });
  for (const operation of ['commit', 'rollback', 'normal99', 'explode'] as const)
    test(`XF290 ${inputReportPhases[index]} InputDialog prompt ${operation}: shared checkpoint and retained parent on later abort`, async () => {
      const h = harness();
      const before = h.snapshot();
      let s = await h.start();
      for (let i = 0; i < index; i++) s = await h.accepted(s);
      s = await prompt(h, s, operation);
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s);
      wait(s, index);
      expect(s.pending!.dialog.fields[0]!.value).toBe(operation);
      // XF000.java:349–357,579–627: returned99 suppresses GET; logs retain diagnosis.
      if (operation === 'explode')
        expect(s.logs.join(' ')).toContain('report input prompt exploded');
      else expect(s.pending!.dialog.message).not.toContain('候補の呼出を終了');
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[2]).toHaveLength(3 + 2 * index);
        expect(checkpoint.history.length - before.history.length).toBe(3 + 2 * index);
        expect(checkpoint.versions.length - before.versions.length).toBe(3 + 2 * index);
        expect(checkpoint.session.ReportInput100).toBe('prompt');
      } else expect(checkpoint).toEqual(before);
      s = await h.store.cancelExecution(h.id, s.id, 'owner');
      expect(s.status).toBe('cancelled');
      expect(h.snapshot()).toEqual({
        ...checkpoint,
        session: reportMemory(index, { prompt: true }),
      });
      expect(s.outputs ?? []).toEqual([]);
    });
}

for (const index of [0, 4])
  for (const operation of ['commit', 'rollback', 'normal99'] as const)
    test(`XF290 preview ${inputReportPhases[index]} InputDialog ${operation}: enclosing atomic owner prevents checkpoint escape and keeps the report usable`, async () => {
      const h = harness(false, true);
      const before = h.snapshot();
      let s = await h.start();
      for (let i = 0; i < index; i++) s = await h.accepted(s);
      s = await prompt(h, s, operation);
      s = await h.accepted(s);
      wait(s, index);
      expect(s.pending!.dialog.fields[0]!.value).toBe(operation);
      expect(s.pending!.dialog.message).toContain(
        operation === 'normal99'
          ? 'Report ' + inputReportPhases[index] + ' wait'
          : 'TableEvaluatorの更新ルール内では取引の確定・取消はできません',
      );
      expect(s.commits).toBe(0);
      expect(h.snapshot()).toEqual(before);
      for (let i = index; i < 5; i++) s = await h.accepted(s);
      expect(s.status, s.error).toBe('completed');
      expect(s.commits).toBe(1);
      expect(s.outputs ?? []).toEqual([]);
      expect(h.snapshot()).toEqual({
        ...before,
        session: reportMemory(4, { complete: true, preview: true, prompt: true }),
      });
    });

test('XF290 does not invent an AS() event for InputDialog: source-inapplicable phase is explicit, no pending effects escape', async () => {
  const h = harness(false, false, true);
  const before = h.snapshot();
  const s = await h.start();
  expect(s.status).toBe('failed');
  expect(s.error).toContain('AS()');
  expect(h.snapshot()).toEqual({ ...before, session: reportMemory(-1) });
  expect(s.outputs ?? []).toEqual([]);
});
