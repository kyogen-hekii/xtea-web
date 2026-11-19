import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, AggregateWrite, ExecutionReply, ExecutionState } from '@xtea/model';
import {
  deleteCheckListFixture,
  deleteCheckListTitles,
} from '../../../tests/fixtures/check-list-delete';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

async function harness(schedule = false, child = false, parameters = {}) {
  const f = deleteCheckListFixture(schedule);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's24-delete-')));
  const id = store.create({ name: f.document.id }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const key of [f.key, f.otherKey]) {
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'original' },
    });
    for (const text of ['one', 'two'])
      store.writeApplicationRecord(id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(key), TEXT: text },
      });
  }
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>, owner = 'owner') =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, values: {}, cancel: false, ...input },
      owner,
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, f.document.id, table.id)) +
                ' ORDER BY rowid',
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
  const state = await store.startExecution(
    id,
    child ? f.root.id : f.aggregate.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { ...f.key, ...parameters } },
    'owner',
  );
  const aggregate = (s: ExecutionState) => {
    expect(s.pending?.dialog.kind, s.error).toBe('aggregate');
    return s.pending!.dialog as AggregateDialog;
  };
  const request = (s: ExecutionState): AggregateWrite => {
    const snap = aggregate(s).snapshot;
    return {
      key: snap.header.key,
      revision: snap.revision,
      definitionRevision: 1,
      offerRevision: snap.offerRevision,
      header: {},
      rows: snap.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: { TEXT: row.values[f.line.id + '.TEXT'] ?? null },
      })),
    };
  };
  const answer = async (s: ExecutionState, title: string) => {
    expect(s.pending?.dialog.kind, s.error).toBe('checklist');
    expect(s.pending!.dialog.title).toBe(title);
    if (s.pending!.dialog.kind === 'checklist')
      expect(s.pending!.dialog.rows).toEqual([
        { key: 'A', label: 'Alpha', selected: false },
        { key: 'B', label: 'Beta', selected: true },
      ]);
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    expect(() => reply(s, { checked: ['forged'] })).toThrow('チェック');
    expect(() => reply(s, { checked: ['A', 'B'] }, 'intruder')).toThrow();
    const next = await reply(s, { checked: ['B', 'A'] });
    expect(await reply(s, { checked: ['B', 'A'] })).toEqual(next);
    expect(() => reply(s, { checked: ['B'] })).toThrow('異なる');
    return next;
  };
  const begin = async (s = state) => {
    const deleting = await reply(s, { action: 'delete', aggregate: request(s) });
    expect(deleting.pending?.dialog.title, deleting.error).toBe('見出し削除の確認');
    return reply(deleting, { choice: 0 });
  };
  return { ...f, store, id, state, reply, snapshot, aggregate, request, answer, begin };
}

for (const schedule of [false, true])
  for (const child of [false, true]) {
    test(`XF310 DELETE checklist ${schedule ? 'date' : 'compound'} ${child ? 'common' : 'ordinary'} CHECK, confirmation cancel, BD/AD restore/replay and native commit`, async () => {
      const h = await harness(schedule, child);
      const before = h.snapshot();
      let s = await h.reply(h.state, { action: 'check', aggregate: h.request(h.state) });
      for (const title of deleteCheckListTitles.slice(0, 2)) {
        expect(h.snapshot()).toEqual(before);
        s = await h.answer(s, title);
      }
      expect(h.aggregate(s).input?.rows.map((row) => row.operation)).toEqual(['delete', 'delete']);
      expect(h.snapshot()).toEqual(before);
      const confirmation = await h.reply(s, { action: 'delete', aggregate: h.request(s) });
      s = await h.reply(confirmation, { choice: 1 });
      expect(h.snapshot()).toEqual(before);
      expect(h.aggregate(s).message).toContain('取り消し');
      const start = s;
      const first = await h.begin(start);
      s = first;
      // CHECK already admitted both removals. Native queued rows proceed to AD,
      // not a second BD/checklist; cancelling header confirmation keeps the queue.
      for (const title of deleteCheckListTitles.slice(2)) {
        expect(h.snapshot()).toEqual(before);
        s = await h.answer(s, title);
      }
      expect(s.status, s.error).toBe('completed');
      expect(s.result).toMatchObject({
        RETURN_CODE: '30',
        CHECK_KEYS: 'A;B',
        TRACE:
          [
            ...deleteCheckListTitles.slice(0, 2),
            ...deleteCheckListTitles.slice(2).filter((title) => title !== 'Delete child'),
          ].join('|') + '|',
      });
      const after = h.snapshot();
      expect(after.tables[0]).toHaveLength(1);
      expect(after.tables[1]).toHaveLength(2);
      expect(after.tables[2]).toMatchObject([{ ID: 1, VALUE: 'pending' }]);
      expect(after.history.length - before.history.length).toBe(4);
      expect(after.versions.length - before.versions.length).toBe(1); // New effect; deleted keys retain tombstone tokens.
      expect(
        after.versions.filter((row) => !before.versions.some((prior) => prior.token === row.token)),
      ).toHaveLength(4);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.DeleteCheckEffect).toBe(
        'pending',
      );
      expect(await h.reply(start, { action: 'delete', aggregate: h.request(start) })).toMatchObject(
        { pending: { dialog: { title: '見出し削除の確認' } } },
      );
      expect(h.snapshot()).toEqual(after);
    });
  }

for (const mode of ['decline', 'stop', 'exception'] as const)
  for (const title of deleteCheckListTitles)
    test(`XF310 DELETE checklist ${mode} at ${title} rolls back the shared uncommitted attempt`, async () => {
      const h = await harness(false, true, { FAIL_AT: mode === 'exception' ? title : '' });
      const before = h.snapshot();
      let s = await h.begin();
      for (const prior of deleteCheckListTitles.slice(0, deleteCheckListTitles.indexOf(title))) {
        expect(h.snapshot()).toEqual(before);
        s = await h.answer(s, prior);
      }
      expect(s.pending?.dialog.title, s.error).toBe(title);
      expect(h.snapshot()).toEqual(before);
      if (mode === 'stop') {
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
      } else {
        s =
          mode === 'decline'
            ? await h.reply(s, { cancel: true, checked: [] })
            : await h.answer(s, title);
        if (title === 'Delete child') {
          // XF000 returns 99 after shared rollback. The Web reference guard
          // then sees the restored detail rows, rather than a rule exception.
          expect(h.aggregate(s).message).toContain('明細から参照されているため削除できません。');
          expect(s.logs.join('\n')).toContain(
            mode === 'decline' ? 'delete child declined' : 'delete checklist exception',
          );
          expect(h.aggregate(s).input?.rows.map((row) => row.operation)).toEqual([
            'delete',
            'delete',
          ]);
          expect(h.snapshot()).toEqual(before);
          await h.reply(s, { cancel: true });
        } else {
          expect(s.status, s.error).toBe('completed');
          expect(s.result).toMatchObject({
            RETURN_CODE: '99',
            RETURN_MESSAGE: 'delete checklist complete',
          });
          expect(s.pending).toBeUndefined();
          expect(s.commits).toBe(0);
          expect(s.logs.join('\n')).toContain(
            mode === 'decline' ? 'delete checklist declined' : 'delete checklist exception',
          );
        }
      }
      expect(h.snapshot()).toEqual(before);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.DeleteCheckEffect).toBe(
        title.startsWith('Detail') ? undefined : 'pending',
      );
    });

for (const boundary of ['commit', 'rollback'] as const)
  test(`XF310 DELETE checklist child wait preserves explicit shared ${boundary} before a later failure`, async () => {
    const h = await harness(true, true, { BOUNDARY: boundary, FAIL_AT: 'Header AD' });
    const before = h.snapshot();
    let s = await h.begin();
    for (const title of deleteCheckListTitles.slice(0, 6)) {
      expect(h.snapshot()).toEqual(before);
      s = await h.answer(s, title);
    }
    if (boundary === 'rollback') {
      expect(s.status, s.error).toBe('completed');
      expect(s.result?.RETURN_CODE).toBe('99');
      expect(s.pending).toBeUndefined();
      expect(s.commits).toBe(0);
      expect(s.logs.join('\n')).toContain('delete boundary rollback');
      expect(h.snapshot()).toEqual(before);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.DeleteCheckEffect).toBe(
        'pending',
      );
    } else {
      expect(s.pending?.dialog.title, s.error).toBe('Header AD');
      const checkpoint = h.snapshot();
      expect(checkpoint.tables[0]).toEqual(before.tables[0]);
      expect(checkpoint.tables[1]).toHaveLength(2);
      expect(checkpoint.tables[2]).toMatchObject([{ ID: 1, VALUE: 'pending' }]);
      expect(checkpoint.history.length - before.history.length).toBe(3);
      expect(checkpoint.versions.length - before.versions.length).toBe(1);
      expect(
        checkpoint.versions.filter(
          (row) => !before.versions.some((prior) => prior.token === row.token),
        ),
      ).toHaveLength(3);
      s = await h.answer(s, 'Header AD');
      expect(s.status, s.error).toBe('completed');
      expect(s.result?.RETURN_CODE).toBe('99');
      expect(s.pending).toBeUndefined();
      expect(s.commits).toBe(1);
      expect(s.logs.join('\n')).toContain('delete checklist exception');
      expect(h.snapshot()).toEqual(checkpoint);
      expect(h.store.activeApplication(h.id, 'owner').session.attributes.DeleteCheckEffect).toBe(
        'pending',
      );
    }
  });
