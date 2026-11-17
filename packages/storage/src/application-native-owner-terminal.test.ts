import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  nativeOwnerTerminalFixture,
  type NativeOwnerReportEnding,
} from '../../../tests/fixtures/native-owner-terminal';
import {
  transactionReportKinds,
  type TransactionReportKind,
} from '../../../tests/fixtures/report-transactions';

function setup(
  kind: TransactionReportKind,
  api: 'instance' | 'session',
  ending: NativeOwnerReportEnding,
) {
  const f = nativeOwnerTerminalFixture(kind, api, ending);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-native-owner-terminal-')));
  const id = store.create({ name: 'Native owner terminal' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const seed of f.seeds)
    store.writeApplicationRecord(id, seed.functionId, 'create', {
      definitionRevision: 1,
      values: seed.values,
    });
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1',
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
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  let execution!: ScriptExecution,
    published: unknown,
    laterCommitChecks = 0;
  execution = new ScriptExecution(
    db,
    f.document,
    newRuntimeSession(db, f.document, 1),
    f.root.id,
    f.parameters,
    (session) => {
      published = structuredClone(session.attributes);
    },
    () => {},
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (phase) => {
      if (
        phase === 'commit' &&
        execution.state.commits >= 1 &&
        execution.authorizationFrames().at(-1)?.functionId === f.root.id
      )
        laterCommitChecks++;
    },
  );
  const replyInput = (
    state: ExecutionState,
    partial: Partial<ExecutionReply> = {},
  ): ExecutionReply => ({ stepId: state.pending!.stepId, values: {}, cancel: false, ...partial });
  return {
    ...f,
    execution,
    raw,
    replyInput,
    published: () => published,
    laterCommits: () => laterCommitChecks,
  };
}

for (const kind of transactionReportKinds)
  for (const api of ['instance', 'session'] as const)
    for (const ending of ['missingCode', 'invalidMap', 'vm', 'ordinary'] as const)
      test(`RV08 ${kind}/${api}/${ending}: XF200 CALL cannot wash a terminal report refusal into outer continuation`, async () => {
        const f = setup(kind, api, ending);
        try {
          const before = f.raw();
          const owner = await f.execution.start();
          expect(owner.pending?.dialog.kind, owner.error).toBe('record');
          if (owner.pending?.dialog.kind !== 'record')
            throw Error(owner.error ?? 'Missing owner record');
          expect(owner.pending.dialog.title).toBe(f.owner.name);
          expect(owner.commits).toBe(1);
          const kept = f.raw();
          const notesIndex = f.document.tables.findIndex((t) => t.id === f.lookup.id);
          expect(kept.tables[notesIndex]).toEqual([
            { CODE: 'KEEP', LABEL: 'KEEP', UPDCOUNTER: 0 },
            ...before.tables[notesIndex]!,
          ]);
          expect(kept.tables.filter((_, index) => index !== notesIndex)).toEqual(
            before.tables.filter((_, index) => index !== notesIndex),
          );
          expect(kept.history.slice(0, before.history.length)).toEqual(before.history);
          expect(kept.versions.slice(0, before.versions.length)).toEqual(before.versions);
          expect(kept.history.length).toBe(before.history.length + 1);
          expect(kept.versions.length).toBe(before.versions.length + 1);
          expect(f.published()).toEqual({ keep: 'kept' });
          const button = owner.pending!.dialog.buttons.find(
            (button) => button.caption === 'Run nested report',
          )!;
          expect(button.action).toBe('call');
          const input = f.replyInput(owner, { action: 'call', source: button.id });
          let state = await f.execution.reply(input);
          expect(await f.execution.reply(input)).toEqual(state);
          if (ending === 'ordinary') {
            // Native valid99 is not an escaping terminal failure. The record stays
            // usable, then its99 can return to XF000 without blocking explicit commit.
            expect(state.pending?.dialog.kind, state.error).toBe('record');
            expect(f.raw()).toEqual(kept);
            expect(f.published()).toEqual({ keep: 'kept' });
            const close = f.replyInput(state, { cancel: true });
            state = await f.execution.reply(close);
            expect(await f.execution.reply(close)).toEqual(state);
            expect(state.status, state.error).toBe('completed');
            expect(state.result).toMatchObject({
              RETURN_CODE: api === 'instance' ? '99' : '00',
              AFTER_RAN: true,
            });
            expect(state.commits).toBe(2);
            expect(f.laterCommits()).toBeGreaterThan(0);
            expect(f.published()).toEqual({
              keep: 'kept',
              rootPending: 'discard',
              reportPending: 'discard',
              after: 'kept',
            });
            const after = f.raw();
            expect(after.tables[notesIndex]).toEqual([
              { CODE: 'AFTER', LABEL: 'AFTER', UPDCOUNTER: 0 },
              ...kept.tables[notesIndex]!,
            ]);
            expect(after.tables.filter((_, index) => index !== notesIndex)).toEqual(
              kept.tables.filter((_, index) => index !== notesIndex),
            );
            expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
            expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
            expect(after.history.length).toBe(kept.history.length + 1);
            expect(after.versions.length).toBe(kept.versions.length + 1);
            expect(state.logs.join('\n')).toContain('RETURN_CODE must be a non-null scalar');
          } else {
            // On e29b9aff CALL reopened XF200. Close that stale screen as well to
            // expose the unsafe outer SQL/commit rather than testing only the label.
            if (state.pending?.dialog.kind === 'record')
              state = await f.execution.reply(f.replyInput(state, { cancel: true }));
            expect(state.status, state.error).toBe('failed');
            expect(state.error).toMatch(
              ending === 'vm'
                ? /stack overflow/
                : ending === 'invalidMap'
                  ? /returnMap must be a Map/
                  : /RETURN_CODE must be a non-null scalar/,
            );
            expect(state.pending).toBeUndefined();
            expect(state.result).toBeUndefined();
            expect(state.commits).toBe(1);
            expect(f.laterCommits()).toBe(0);
            expect(f.raw()).toEqual(kept);
            expect(f.published()).toEqual({
              keep: 'kept',
              rootPending: 'discard',
              reportPending: 'discard',
            });
          }
          expect(state.outputs ?? []).toEqual([]);
          expect(f.execution.authorizationFrames()).toEqual([]);
          expect(await f.execution.nextState()).toEqual(state);
        } finally {
          await f.execution.cancel();
        }
      });
