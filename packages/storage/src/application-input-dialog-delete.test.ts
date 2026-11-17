import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, AggregateWrite, ExecutionReply, ExecutionState } from '@xtea/model';
import { inputDialogDeleteFixture } from '../../../tests/fixtures/input-dialog-delete';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function harness(alternate = false, child = false) {
  const f = inputDialogDeleteFixture(alternate, child);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's23-delete-')));
  const id = store.create({ name: 'DELETE input' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const key of [f.key, f.otherKey]) {
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'original' },
    });
    store.writeApplicationRecord(id, 'LineEdit', 'create', {
      definitionRevision: 1,
      values: { ...f.rowLinks(key), TEXT: 'original line' },
    });
  }
  const start = () =>
    store.startExecution(
      id,
      f.startId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, values: {}, cancel: false, ...input },
      'owner',
    );
  const restore = (s: ExecutionState) => expect(store.executionState(id, s.id, 'owner')).toEqual(s);
  const accepted = async (s: ExecutionState, input: Partial<ExecutionReply> = {}) => {
    restore(s);
    const next = await reply(s, input);
    expect(await reply(s, input)).toEqual(next);
    expect(() => reply(s, { ...input, values: { unknown: 'changed replay' } })).toThrow('異なる');
    restore(next);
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
  const input = (s: ExecutionState): AggregateWrite => {
    const snap = (s.pending!.dialog as AggregateDialog).snapshot;
    return {
      definitionRevision: 1,
      key: snap.header.key,
      revision: snap.revision,
      offerRevision: snap.offerRevision,
      header: {},
      rows: snap.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
  };
  const deleting = async (s: ExecutionState) => {
    s = await accepted(s, { action: 'delete', aggregate: input(s) });
    expect(s.pending!.dialog.title).toBe('見出し削除の確認');
    return accepted(s, { choice: 0 });
  };
  return { ...f, store, id, start, reply, accepted, snapshot, input, deleting, restore };
}
type Harness = ReturnType<typeof harness>;
function inputWait(s: ExecutionState, phase: 'BD' | 'AD') {
  expect(s.status, s.error).toBe('waiting');
  expect(s.pending?.dialog.kind, s.error).toBe('input');
  expect(s.pending?.dialog.title).toBe('Delete ' + phase + ' input');
}
async function prompt(h: Harness, s: ExecutionState, code = 'draft') {
  return h.accepted(s, { action: 'inputPrompt', source: '0', values: { '0': code, '1': '2.25' } });
}
async function nestedExchange(h: Harness, s: ExecutionState) {
  s = await prompt(h, s);
  expect(s.pending!.dialog.title).toBe('Delete input prompt');
  expect(s.pending!.dialog.fields[0]!.value).toBe('draft');
  s = await h.accepted(s, { action: 'inputPrompt', source: '0', values: { '0': 'nested draft' } });
  expect(s.pending!.dialog.title).toBe('Delete nested input');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[0]!.value).toBe('nested draft');
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  s = await h.accepted(s, { values: { '0': 'chosen' } });
  s = await h.accepted(s);
  expect(s.pending!.dialog.fields.map((f) => f.value)).toEqual([
    'chosen',
    '0.00',
    '2024-02-29',
    { phase: s.pending!.dialog.title.includes('BD') ? 'BD' : 'AD' },
    false,
    '',
    'trusted',
  ]);
  return s;
}

for (const alternate of [false, true])
  for (const child of [false, true])
    test(`XF310 DELETE InputDialog typed nested exchange, CHECK, confirmation cancel, restore/replay, identity and atomic persistence (${alternate}/${child})`, async () => {
      const h = harness(alternate, child);
      const before = h.snapshot();
      let s = await h.start();
      s = await h.accepted(s, { action: 'check', aggregate: h.input(s) });
      expect(s.pending!.dialog.kind).toBe('aggregate');
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s, { action: 'delete', aggregate: h.input(s) });
      s = await h.accepted(s, { choice: 1 });
      expect(h.snapshot()).toEqual(before);
      s = await h.deleting(s);
      for (const phase of ['BD', 'AD'] as const) {
        inputWait(s, phase);
        expect(h.snapshot()).toEqual(before);
        for (const bad of [
          { values: { '1': '1.234' } },
          { values: { '2': '2023-02-29' } },
          { values: { '6': 'forged' }, cancel: true },
          { values: { '3': false }, inputItems: { '3': 0 } },
          { values: { unknown: 'forged' } },
          { action: 'inputPrompt' as const, source: '6' },
          { stepId: randomUUID() },
        ]) {
          expect(() => h.reply(s, bad)).toThrow();
          h.restore(s);
        }
        expect(() =>
          h.store.replyExecution(
            h.id,
            s.id,
            { stepId: s.pending!.stepId, values: {}, cancel: false },
            'intruder',
          ),
        ).toThrow();
        s = await nestedExchange(h, s);
        expect(h.snapshot()).toEqual(before);
        s = await h.accepted(s, { values: { '1': '2.25' } });
      }
      expect(s.status, s.error).toBe('completed');
      expect(s.commits).toBe(1);
      expect(s.result).toMatchObject({
        [child ? 'CHILD_CODE' : 'RETURN_CODE']: '30',
        BD: { code: 'chosen', amount: 2.25, date: '2024-02-29', flag: false, empty: '' },
        AD: { code: 'chosen', amount: 2.25 },
      });
      if (child) expect(s.result!.OWNER).toBe('retained');
      const after = h.snapshot();
      expect(after.tables[0]).toEqual([before.tables[0]![1]]);
      expect(after.tables[1]).toEqual([before.tables[1]![1]]);
      expect(after.tables[2]).toMatchObject([
        { ID: 1, TEXT: 'BD' },
        { ID: 2, TEXT: 'AD' },
      ]);
      expect(after.history.length - before.history.length).toBe(4);
      expect(after.versions.length - before.versions.length).toBe(2);
      expect(after.session).toEqual({ DeleteInputPhase: 'AD' });
    });

for (const phase of ['BD', 'AD'] as const)
  for (const failure of ['cancel', 'exception', 'abort'] as const)
    test(`DELETE ${phase} input ${failure} discards uncommitted rows/history/revisions/Session and preserves correctable VM`, async () => {
      const h = harness(true, true);
      const before = h.snapshot();
      let s = await h.deleting(await h.start());
      if (phase === 'AD') s = await h.accepted(s);
      inputWait(s, phase);
      if (failure === 'abort') {
        s = await prompt(h, s);
        s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
        expect(s.pending!.dialog.title).toBe('Delete nested input');
        expect(h.snapshot()).toEqual(before);
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
        expect(h.snapshot()).toEqual({
          ...before,
          session: { ...before.session, DeleteInputPhase: phase },
        });
        return;
      }
      s = await h.accepted(
        s,
        failure === 'cancel'
          ? { cancel: true, values: { '0': 'accepted cancel draft' } }
          : { values: { '0': 'reject' } },
      );
      expect(s.pending!.dialog.kind, s.error).toBe('aggregate');
      expect(s.pending!.dialog.message).toContain(
        failure === 'cancel' ? 'Delete input declined' : 'Delete late failure',
      );
      expect(h.snapshot()).toEqual(before);
      s = await h.deleting(s);
      inputWait(s, 'BD');
      s = await h.accepted(s);
      inputWait(s, 'AD');
      s = await h.accepted(s);
      expect(s.status, s.error).toBe('completed');
      expect(s.result!.CHILD_CODE).toBe('30');
    });

for (const phase of ['BD', 'AD'] as const)
  test(`DELETE ${phase} prompt exception resumes accepted parent values without escaping transaction or poisoning retry`, async () => {
    const h = harness();
    const before = h.snapshot();
    let s = await h.deleting(await h.start());
    if (phase === 'AD') s = await h.accepted(s);
    s = await prompt(h, s, 'explode');
    s = await h.accepted(s);
    inputWait(s, phase);
    // XF000.java:349–357,579–627: returned99 retains input, diagnosis is a log.
    expect(s.logs.join(' ')).toContain('delete prompt exploded');
    expect(s.pending!.dialog.fields[0]!.value).toBe('explode');
    expect(h.snapshot()).toEqual(before);
    s = await nestedExchange(h, s);
    s = await h.accepted(s);
    if (phase === 'BD') {
      // Child99 rolled back shared pending work (XF000.java:579–627),
      // invalidating this staged DELETE's offer. Retry from its retained owner.
      expect(s.pending!.dialog.kind, s.error).toBe('aggregate');
      expect(h.snapshot()).toEqual(before);
      s = await h.deleting(s);
      s = await h.accepted(s);
      s = await h.accepted(s);
      expect(h.snapshot().tables[2]).toHaveLength(2);
    } else {
      // AD already deleted before the child's shared rollback. Native explicit
      // rollback removes both the DELETE and its pending BD/AD rule effects.
      expect(h.snapshot()).toEqual({
        ...before,
        session: { ...before.session, DeleteInputPhase: 'AD', DeletePromptEffect: 'explode' },
      });
    }
    expect(s.status, s.error).toBe('completed');
    expect(h.snapshot().session.DeletePromptEffect).toBe('explode');
  });

for (const phase of ['BD', 'AD'] as const)
  for (const operation of ['commit', 'rollback', 'normal99'] as const)
    test(`DELETE ${phase} InputDialog prompt ${operation} uses the shared checkpoint, not a dialog transaction`, async () => {
      const h = harness(false, true);
      const before = h.snapshot();
      let s = await h.deleting(await h.start());
      if (phase === 'AD') s = await h.accepted(s);
      s = await prompt(h, s, operation);
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s);
      inputWait(s, phase);
      expect(s.pending!.dialog.fields[0]!.value).toBe(operation);
      expect(s.pending!.dialog.message).not.toContain('候補の呼出を終了');
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[0]).toHaveLength(phase === 'BD' ? 2 : 1);
        expect(checkpoint.tables[1]).toHaveLength(1);
        expect(checkpoint.tables[2]).toHaveLength(phase === 'BD' ? 2 : 3);
        expect(checkpoint.history.length - before.history.length).toBe(phase === 'BD' ? 3 : 5);
        expect(checkpoint.session).toMatchObject({
          DeleteInputPhase: phase,
          DeletePromptEffect: operation,
        });
      } else expect(checkpoint).toEqual(before);
      // A later decline cannot undo a real checkpoint, and does not publish pending work.
      s = await h.accepted(s, { cancel: true });
      expect(s.pending!.dialog.kind).toBe('aggregate');
      expect(h.snapshot()).toEqual(checkpoint);
      await h.store.cancelExecution(h.id, s.id, 'owner');
      expect(h.snapshot()).toEqual({
        ...checkpoint,
        session: { ...checkpoint.session, DeleteInputPhase: phase, DeletePromptEffect: operation },
      });
    });
