import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AggregateDialog, BatchDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import {
  inputDialogCallerFixture,
  type InputCaller,
  type InputMutation,
} from '../../../tests/fixtures/input-dialog-callers';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { expectOnlyBatchDetailUpdate } from '../../../tests/fixtures/batch-update-metadata';

async function harness(
  kind: InputCaller,
  prefix: string,
  commonChild = false,
  mutation: InputMutation = 'insert',
) {
  const f = inputDialogCallerFixture(kind, prefix, commonChild, mutation);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-input-callers-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  if (mutation !== 'insert') {
    const seeded = await store.startExecution(
      id,
      f.effectsSeed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(seeded.status, seeded.error).toBe('completed');
  }
  if (kind === 'XF110') {
    const seeded = await store.startExecution(
      id,
      f.batch.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(seeded.status, seeded.error).toBe('completed');
  }
  if (kind === 'XF310') {
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
    });
  }
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      f.startId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ...f.parameters, ...parameters },
      },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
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
  const restore = (s: ExecutionState) => {
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    return s;
  };
  const accepted = async (s: ExecutionState, input: Partial<ExecutionReply> = {}) => {
    restore(s);
    const next = await reply(s, input);
    expect(await reply(s, input)).toEqual(next);
    expect(() => reply(s, { ...input, values: { unknown: 'changed replay' } })).toThrow('異なる');
    return restore(next);
  };
  const enter = async (s: ExecutionState, key = '1') => {
    if (kind !== 'XF110') return s;
    s = await reply(s, {
      action: 'batchQuery',
      query: { offset: 0, direction: 'asc', search: '' },
    });
    const d = s.pending!.dialog as BatchDialog;
    const row = d.page!.records.find((row) => row.key.ID === key)!;
    return reply(s, {
      action: 'batchButton',
      source: d.buttons.find((b) => b.action === 'NEXT')!.id,
      selections: [{ key: row.key, revision: row.revision }],
    });
  };
  const write = (s: ExecutionState, check: boolean) => {
    if (kind === 'XF110') {
      const d = s.pending!.dialog as BatchDialog;
      return reply(s, {
        action: check ? 'batchCheck' : 'batchButton',
        ...(check ? {} : { source: d.buttons.find((b) => b.action === 'UPDATE')!.id }),
        edits: d.rows.map((row) => ({
          key: row.key,
          revision: row.revision,
          values: { [f.batch.table.id + '.COUNT']: '12' },
        })),
      });
    }
    const snap = (s.pending!.dialog as AggregateDialog).snapshot;
    return reply(s, {
      action: check ? 'check' : 'save',
      aggregate: {
        definitionRevision: 1,
        key: snap.header.key,
        revision: snap.revision,
        header: { TITLE: 'after' },
        rows: [
          {
            operation: 'update',
            key: snap.rows[0]!.key,
            revision: snap.rows[0]!.revision,
            values: { LABEL: 'after' },
          },
        ],
      },
    });
  };
  return { ...f, store, id, start, reply, snapshot, restore, accepted, enter, write };
}

type Harness = Awaited<ReturnType<typeof harness>>;
async function inputs(
  h: Harness,
  state: ExecutionState,
  before: ReturnType<Harness['snapshot']>,
  options: { stop?: 'Before' | 'After'; cancel?: boolean; promptFailures?: boolean } = {},
) {
  let s = state;
  let count = 0;
  while (s.pending?.dialog.kind === 'input') {
    const phase = s.pending.dialog.title.startsWith('Before') ? 'Before' : 'After';
    expect(s.pending.dialog.title).toBe(phase + ' mutation input');
    expect(h.snapshot()).toEqual(before);
    const original = s;
    for (const input of [
      { values: { '1': '1.234' } },
      { values: { '2': '2023-02-29' } },
      { values: { '6': 'forged' }, cancel: true },
      { values: { unknown: 'forged' } },
      { action: 'inputPrompt' as const, source: '6' },
      { stepId: randomUUID() },
    ]) {
      expect(() => h.reply(s, input)).toThrow();
      h.restore(original);
    }
    expect(() =>
      h.store.replyExecution(
        h.id,
        s.id,
        { stepId: s.pending!.stepId, cancel: false, values: {} },
        'intruder',
      ),
    ).toThrow();
    if (options.promptFailures) {
      for (const outcome of ['cancel', 'exception']) {
        s = await h.accepted(s, {
          action: 'inputPrompt',
          source: '0',
          values: { '0': 'parent draft' },
        });
        expect(s.pending?.dialog.title, s.error).toBe('Atomic prompt');
        expect(h.snapshot()).toEqual(before);
        s = await h.accepted(
          s,
          outcome === 'cancel' ? { cancel: true } : { values: { '0': 'explode' } },
        );
        expect(s.pending?.dialog.title, s.error).toBe(phase + ' mutation input');
        expect(s.pending!.dialog.fields[0]!.value).toBe('parent draft');
        if (outcome === 'exception') expect(s.pending!.dialog.message).toContain('prompt exploded');
        expect(h.snapshot()).toEqual(before);
      }
    }
    s = await h.accepted(s, { action: 'inputPrompt', source: '0', values: { '0': 'sent draft' } });
    expect(s.pending?.dialog.title, s.error).toBe('Atomic prompt');
    expect(s.pending!.dialog.fields[0]!.value).toBe('sent draft');
    expect(h.snapshot()).toEqual(before);
    s = await h.accepted(s, {
      action: 'inputPrompt',
      source: '0',
      values: { '0': 'nested draft' },
    });
    expect(s.pending?.dialog.title, s.error).toBe('Nested retained input');
    expect(s.pending!.dialog.fields[0]!.value).toBe('nested draft');
    expect(h.snapshot()).toEqual(before);
    s = await h.accepted(s, { cancel: true });
    expect(s.pending?.dialog.title, s.error).toBe('Atomic prompt');
    expect(s.pending!.dialog.fields[0]!.value).toBe('nested draft');
    s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
    s = await h.accepted(s, { values: { '0': 'chosen' } });
    expect(s.pending?.dialog.title, s.error).toBe('Atomic prompt');
    expect(s.pending!.dialog.fields[0]!.value).toBe('chosen');
    s = await h.accepted(s);
    expect(s.pending?.dialog.title, s.error).toBe(phase + ' mutation input');
    expect(s.pending!.dialog.fields.map((f) => f.value)).toEqual([
      'chosen',
      '0.00',
      '2024-02-29',
      false,
      '',
      false,
      'trusted',
    ]);
    expect(h.snapshot()).toEqual(before);
    s = await h.accepted(s, {
      cancel: options.stop === phase && options.cancel,
      values: { '0': options.stop === phase ? 'reject' : 'chosen', '1': '2.25' },
    });
    count++;
  }
  return { state: s, count };
}

for (const mutation of ['insert', 'update', 'delete'] as const)
  for (const mode of ['preview', 'save', 'rollback', 'uncommitted'] as const)
    test(`atomic Evaluator ${mutation} InputDialog before/after mutation, typed nested prompts, restore/replay and ${mode}`, async () => {
      const h = await harness('XF000', 'AtomicInput_' + mutation + '_' + mode, false, mutation);
      const before = h.snapshot();
      const result = await inputs(h, await h.start({ MODE: mode }), before, {
        promptFailures: true,
      });
      expect(result.count).toBe(mode === 'preview' ? 1 : 2);
      expect(result.state.status, result.state.error).toBe('completed');
      // Native XF000 publishes the valid Map; host cleanup discards unresolved SQL.
      expect(result.state.result?.COUNT).toBe(mode === 'preview' ? 0 : 1);
      expect(result.state.commits).toBe(mode === 'save' ? 1 : 0);
      if (mode === 'save') {
        const after = h.snapshot();
        expect(after.tables.at(-1)).toEqual(
          mutation === 'delete'
            ? []
            : [expect.objectContaining({ ID: 1, VALUE: '2.25', TEXT: 'chosen' })],
        );
        expect(after.history.length - before.history.length).toBe(1);
        expect(after.versions).toHaveLength(1);
        expect(after.session.InputWaitPhase).toBe('After');
      } else
        expect(h.snapshot()).toEqual({
          ...before,
          session: { ...before.session, InputWaitPhase: mode === 'preview' ? 'Before' : 'After' },
        });
    });

for (const kind of ['XF110', 'XF310'] as const)
  for (const child of [false, true])
    test(`${kind} ${child ? 'child' : 'ordinary'} CHECK/save retains InputDialog VM/control, atomic prompts and caller bindings`, async () => {
      const h = await harness(kind, 'Available_' + kind + '_' + child, child);
      const before = h.snapshot();
      let s = await h.enter(await h.start());
      let result = await inputs(h, await h.write(s, true), before, { promptFailures: true });
      expect(result.count).toBe(2);
      s = result.state;
      expect(s.pending?.dialog.kind, s.error).toBe(kind === 'XF110' ? 'batch' : 'aggregate');
      const checked = h.snapshot();
      expect(checked).toEqual({
        ...before,
        session: kind === 'XF110' ? { ...before.session, InputWaitPhase: 'After' } : before.session,
      });
      result = await inputs(h, await h.write(s, false), checked);
      expect(result.count).toBe(2);
      expect(result.state.status, result.state.error).toBe('completed');
      expect(result.state.commits).toBeGreaterThanOrEqual(1);
      if (child) expect(result.state.result?.OWNER).toBe('retained');
      const after = h.snapshot();
      expect(after.tables.at(-1)).toMatchObject([{ ID: 1, VALUE: '2.25', TEXT: 'chosen' }]);
      expect(after.session.InputWaitPhase).toBe('After');
      expect(after.history.length).toBeGreaterThan(before.history.length);
      expect(after.versions.length).toBeGreaterThan(before.versions.length);
      if (kind === 'XF110') expect(after.tables[0]!.find((r) => r.ID === 1)?.COUNT).toBe(12);
      else {
        expect(after.tables[0]![0]!.TITLE).toBe('after');
        expect(after.tables[1]![0]!.LABEL).toBe('after');
      }
    });

for (const kind of ['XF000', 'XF110', 'XF310'] as const)
  for (const cancel of [false, true])
    test(`${kind} after-mutation InputDialog ${cancel ? 'cancel' : 'exception'} rolls back effects/history/revisions and can retry`, async () => {
      const h = await harness(kind, 'Late_' + kind + '_' + cancel);
      const before = h.snapshot();
      let s = await h.enter(await h.start({ MODE: 'save' }));
      if (kind !== 'XF000') s = await h.write(s, false);
      let result = await inputs(h, s, before, { stop: 'After', cancel });
      const failed = result.state;
      if (kind === 'XF110') {
        expect(result.count).toBe(2);
        expect(failed.status, failed.error).toBe('completed');
        expect(failed.commits).toBe(1);
        expect(failed.pending).toBeUndefined();
        expect(failed.errorDiagnostics).toEqual([
          `TableEvaluator AC: ${cancel ? 'Input declined' : 'late input failure'}`,
        ]);
        expect(failed.result).toEqual({
          MODE: 'save',
          COUNT: 1,
          Before: {
            code: 'chosen',
            amount: 2.25,
            date: '2024-02-29',
            choice: false,
            empty: '',
            flag: false,
          },
          RETURN_CODE: '20',
          RETURN_MESSAGE: '1件の対象を更新しました。',
        });
        const after = h.snapshot();
        expectOnlyBatchDetailUpdate(before, after, h.caller, 1, 'row1');
        expect(after.session).toEqual({ ...before.session, InputWaitPhase: 'After' });
        // ID 1 is already saved. A fresh NEXT/UPDATE for ID 2 must still be writable.
        s = await h.enter(await h.start({ MODE: 'save' }), '2');
        result = await inputs(h, await h.write(s, false), after);
        expect(result.state.status, result.state.error).toBe('completed');
        expect(result.state.commits).toBe(1);
        expect(result.state.result).toMatchObject({ RETURN_CODE: '20', COUNT: 1 });
        const retried = h.snapshot();
        expect(retried.tables[0]).toEqual(
          after.tables[0]!.map((row) =>
            row.ID === 2 ? { ...row, COUNT: 12, UPDCOUNTER: 1 } : row,
          ),
        );
        expect(retried.tables.at(-1)).toEqual([
          { ID: 1, VALUE: '2.25', TEXT: 'chosen', UPDCOUNTER: 0 },
        ]);
        expect(retried.history.slice(0, after.history.length)).toEqual(after.history);
        expect(retried.history.slice(after.history.length).map((row) => row.operation)).toEqual([
          'operator-insert',
          'update',
        ]);
        expect(
          retried.versions
            .filter((row) => row.table_id === h.effects.id)
            .map((row) => row.record_key),
        ).toEqual(['["1"]']);
        return;
      }
      const diagnosis = cancel ? 'Input declined' : 'late input failure';
      if (kind === 'XF310') {
        expect(failed, JSON.stringify(failed)).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '20' },
        });
        expect(failed.aggregateSaved).toBeUndefined();
        expect(failed.pending).toBeUndefined();
        expect(failed.logs.join('\n')).toContain(diagnosis);
      } else if (kind === 'XF000') {
        expect(failed).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '99' },
        });
        expect(failed.logs.join('\n')).toContain(diagnosis);
      } else
        expect(failed.error ?? failed.pending?.dialog.message ?? failed.logs.join('\n')).toContain(
          diagnosis,
        );
      const rejected = h.snapshot();
      expect(rejected).toEqual({
        ...before,
        session: { ...before.session, InputWaitPhase: 'After' },
      });
      s = await h.enter(await h.start({ MODE: 'save' }));
      result = await inputs(h, kind !== 'XF000' ? await h.write(s, false) : s, rejected);
      expect(result.state.status, result.state.error).toBe('completed');
      expect(h.snapshot().tables.at(-1)).toHaveLength(1);
    });

for (const kind of ['XF000', 'XF110', 'XF310'] as const)
  test(`${kind} cancelling a suspended nested prompt unwinds the atomic owner without exposing pending mutation`, async () => {
    const h = await harness(kind, 'Aborted_' + kind, kind !== 'XF000');
    const before = h.snapshot();
    let s = await h.enter(await h.start({ MODE: 'save' }));
    if (kind !== 'XF000') s = await h.write(s, false);
    expect(s.pending?.dialog.title, s.error).toBe('Before mutation input');
    s = await h.accepted(s);
    expect(s.pending?.dialog.title, s.error).toBe('After mutation input');
    s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
    expect(s.pending?.dialog.title, s.error).toBe('Atomic prompt');
    expect(h.snapshot()).toEqual(before);
    const cancelled = await h.store.cancelExecution(h.id, s.id, 'owner');
    expect(cancelled.status).toBe('cancelled');
    expect(h.snapshot()).toEqual({
      ...before,
      session: { ...before.session, InputWaitPhase: 'After' },
    });
  });
