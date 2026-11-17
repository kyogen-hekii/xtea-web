import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import { ProjectStore } from './index';
import type { ScriptExecution } from './application-execution';
import type { RuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';

const authKey = 'b'.repeat(64);
const owner = `xtea-auth:${authKey}:tab`;
function fixture(nested = false, guestCatches = false) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-i05-review-'));
  const store = new ProjectStore(root);
  const f = concurrencyRecoveryFixture('LostTransaction');
  const finish = guestCatches
    ? `try { instance.commit(); } catch(error) {
      try { var escaped=instance.createTableOperator('Insert','${f.log.id}');escaped.addValue('ID','escaped');escaped.execute(); } catch(ignored) {}
      try { session.setAttribute('escaped','discard');instance.commit(); } catch(ignored) {}
    }`
    : 'instance.commit();';
  f.controller.scripts[0]!.text = `
    var op=instance.createTableOperator('Insert','${f.log.id}');
    op.addValue('ID','durable');op.execute();session.setAttribute('checkpoint','kept');instance.commit();
    ${
      nested
        ? `instance.parmMap.put('ID','parent');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`
        : `
    op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','pending');op.execute();
    session.setAttribute('pending','discard');var d=session.getOptionDialog();d.addOption('Continue');d.request('Waiting');${finish}`
    }
  `;
  if (nested) {
    f.form.buttons = [
      { caption: 'Save', action: 'EDIT', number: '2', position: 0 },
      {
        caption: 'Child',
        action: `CALL(${f.child.id},INSTANCE_MODE:EDIT)`,
        number: '4',
        position: 1,
      },
    ];
    f.form.scripts = [
      f.script(
        'AR',
        'AR()',
        `
      var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','parent-pending');op.execute();
      session.setAttribute('parent','discard');
    `,
      ),
    ];
    f.child.scripts = [f.script('AC', '', "session.setAttribute('child','discard');")];
  }
  const id = store.create({ name: 'Reviewed connection failure' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  if (nested) {
    store.writeApplicationRecord(
      id,
      f.form.id,
      'create',
      {
        definitionRevision: 1,
        values: { ID: 'parent', LABEL: 'original' },
      },
      owner,
    );
    store.writeApplicationRecord(
      id,
      f.child.id,
      'create',
      {
        definitionRevision: 1,
        values: { ID: 'parent', TEXT: 'original child' },
      },
      'seed',
    );
  }
  const start = () =>
    store.startExecution(
      id,
      f.controller.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      owner,
    );
  const entries = Reflect.get(store, 'executions') as Map<string, { execution: ScriptExecution }>;
  const run = (state: ExecutionState) => entries.get(state.id)!.execution;
  const db = (state: ExecutionState) => Reflect.get(run(state), 'db') as DatabaseSync;
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        values: {},
        cancel: false,
        ...input,
      },
      owner,
    );
  const observe = () => {
    const reader = new DatabaseSync(join(root, id, 'data.sqlite3'), { readOnly: true, timeout: 0 });
    try {
      return {
        rows: f.document.tables.map((table) =>
          reader
            .prepare(
              'SELECT * FROM ' +
                quoteIdentifier(physicalTable(reader, f.document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        audit: reader.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: reader.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      reader.close();
    }
  };
  const session = () =>
    structuredClone(
      (Reflect.get(store, 'sessions') as Map<string, RuntimeSession>).get(owner + ':' + id),
    );
  const close = async () => {
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  };
  return { root, store, f, id, start, entries, run, db, reply, observe, session, close };
}

for (const next of ['re-save', 'cancel'] as const)
  test(`RV-I05-1102A-02: child implicit rollback retires the parent before ${next}`, async () => {
    const h = fixture(true);
    try {
      const parent = await h.start();
      expect(parent.pending?.dialog.kind, parent.error).toBe('record');
      const baseline = h.observe();
      const checkpoint = h.session();
      expect(checkpoint?.attributes).toEqual({ checkpoint: 'kept' });
      if (parent.pending?.dialog.kind !== 'record') throw Error('record expected');
      const call = parent.pending.dialog.buttons.find((button) => button.action === 'call')!;
      expect(call?.enabled).toBe(true);
      const child = await h.reply(parent, {
        action: 'recordButton',
        source: call.id,
        values: { [h.f.table.id + '.LABEL']: 'draft' },
      });
      expect(child.pending?.dialog.kind, child.error).toBe('record');
      expect(child.pending?.dialog.message).toBe('');
      expect(child.pending?.dialog).toMatchObject({ functionId: h.f.child.id, mode: 'EDIT' });
      const db = h.db(child);
      const exec = db.exec.bind(db);
      let injected = false;
      const fault = vi.spyOn(db, 'exec').mockImplementation((sql) => {
        if (sql === 'COMMIT' && !injected) {
          injected = true;
          exec('ROLLBACK');
          throw Error('child COMMIT SQLITE_IOERR');
        }
        return exec(sql);
      });
      const afterChild = await h
        .reply(child, {
          action: 'save',
          values: {
            [h.f.log.id + '.TEXT']: 'must not persist',
          },
        })
        .finally(() => fault.mockRestore());
      expect(injected).toBe(true);
      if (next === 're-save') {
        if (afterChild.status === 'waiting') {
          // Reproduce the reviewed bug: the next outermost SAVEPOINT RELEASE
          // commits while the lost parent boundary then reports failure.
          await h.reply(afterChild, {
            action: 'save',
            values: { [h.f.table.id + '.LABEL']: 'must not persist' },
          });
        } else {
          expect(() =>
            h.reply(parent, {
              stepId: randomUUID(),
              action: 'save',
              values: { [h.f.table.id + '.LABEL']: 'must not persist' },
            }),
          ).toThrow('終了');
        }
      } else {
        const cancelled = await h.store.cancelExecution(h.id, parent.id, owner);
        expect(cancelled.status).toBe('failed');
      }
      expect(h.observe()).toEqual(baseline);
      expect(h.session()).toEqual({
        ...checkpoint,
        attributes: { ...checkpoint?.attributes, parent: 'discard' },
      });
      expect(afterChild.status, afterChild.error).toBe('failed');
      expect(afterChild.error).toContain('SQLITE_IOERR');
      expect(afterChild.commits).toBe(1);
      expect(db.isOpen).toBe(false);
    } finally {
      await h.close();
    }
  });

test('RV-I05-1102A-02: guest-caught lost COMMIT cannot escape into operator autocommit', async () => {
  const h = fixture(false, true);
  try {
    const state = await h.start();
    const baseline = h.observe();
    const checkpoint = h.session();
    const db = h.db(state);
    const exec = db.exec.bind(db);
    let injected = false;
    const fault = vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT' && !injected) {
        injected = true;
        exec('ROLLBACK');
        throw Error('guest COMMIT SQLITE_IOERR');
      }
      return exec(sql);
    });
    const result = await h.reply(state, { choice: 0 }).finally(() => fault.mockRestore());
    expect(result.status, result.error).toBe('failed');
    expect(result.error).toContain('SQLITE_IOERR');
    expect(db.isOpen).toBe(false);
    expect(h.observe()).toEqual(baseline);
    expect(h.session()).toEqual({
      ...checkpoint,
      attributes: { ...checkpoint?.attributes, pending: 'discard' },
    });
  } finally {
    await h.close();
  }
});

for (const end of ['revoke', 'normal-end'] as const)
  for (const expire of [false, true])
    test(`RV-I05-1102A-03: ${end} keeps failed disposal proof after owner removal (expiry=${expire})`, async () => {
      vi.useFakeTimers();
      const h = fixture();
      try {
        const state = await h.start();
        const run = h.run(state);
        Reflect.set(run, 'selectionRules', {
          close: () => {
            throw Error('unresolved execution disposal');
          },
        });
        if (end === 'revoke') {
          await expect(h.store.revokeAuthenticatedSession(authKey)).rejects.toThrow(
            'disposal failed',
          );
          expect(h.entries.has(state.id)).toBe(false);
        } else {
          const failed = await h.reply(state, { choice: 0 });
          expect(failed.status, failed.error).toBe('failed');
          expect(failed.error).toContain('unresolved execution disposal');
        }
        if (expire) {
          await vi.advanceTimersByTimeAsync(600002);
          expect(h.entries.has(state.id)).toBe(false);
        }
        await expect(h.store.closeExecutions()).rejects.toThrow('disposal failed');
      } finally {
        vi.useRealTimers();
        await h.close();
      }
    });
