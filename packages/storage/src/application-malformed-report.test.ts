import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  malformedReportFixture,
  type MalformedReportCaller,
} from '../../../tests/fixtures/malformed-report';
import type { TransactionReportKind } from '../../../tests/fixtures/report-transactions';

function setup(kind: TransactionReportKind, caller: MalformedReportCaller) {
  const f = malformedReportFixture(kind, caller);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-malformed-report-')));
  const id = store.create({ name: 'Malformed report' }).id;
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
  const attributes = () => store.activeApplication(id, 'owner').session.attributes;
  const start = () =>
    store.startExecution(
      id,
      caller === 'direct' ? f.report.id : f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.parameters },
      'owner',
    );
  const input = (state: ExecutionState, patch: Partial<ExecutionReply> = {}): ExecutionReply => ({
    stepId: state.pending!.stepId,
    values: {},
    cancel: false,
    ...(state.pending!.dialog.kind === 'checklist' ? { checked: ['A'] } : { choice: 0 }),
    ...patch,
  });
  const reply = async (state: ExecutionState, patch: Partial<ExecutionReply> = {}) => {
    const sent = input(state, patch);
    const next = await store.replyExecution(id, state.id, sent, 'owner');
    expect(await store.replyExecution(id, state.id, sent, 'owner')).toEqual(next);
    expect(store.executionState(id, state.id, 'owner')).toEqual(next);
    return next;
  };
  return { ...f, store, id, raw, attributes, start, reply };
}

// XF390:147–153,188–201,493–507; XF290:123–161,315–329;
// XF000:471–497 and XFInputDialogField:442–460: caught setup errors return99.
for (const kind of ['XF390-modern', 'XF390-legacy'] as const)
  for (const caller of [
    'direct',
    'common',
    'record',
    'input',
    'checklist',
    'option',
    'preloaded',
  ] as const)
    test(`malformed ${kind}/${caller}: native99 remains recoverable with a visible definition diagnostic and exact checkpoints`, async () => {
      const f = setup(kind, caller);
      const before = f.raw();
      const notes = f.document.tables.findIndex((t) => t.id === f.lookup.id);
      if (caller === 'preloaded')
        expect(f.store.activeApplication(f.id, 'owner').preload.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              functionId: f.report.id,
              status: 'failed',
              message: expect.stringContaining(f.diagnostic),
            }),
          ]),
        );
      let state = await f.start();
      if (caller === 'direct') {
        expect(state.status).toBe('failed'); // Native99 with direct-root error presentation.
        expect(state.error).toContain(f.diagnostic);
        expect(state.result?.RETURN_CODE).toBe('99');
        expect(state.result).not.toHaveProperty('RETURN_MESSAGE');
        expect(state.commits).toBe(0);
        expect(f.raw()).toEqual(before);
        expect(f.attributes()).toEqual({});
      } else {
        if (caller === 'input') {
          expect(state.pending?.dialog.title, state.error).toBe('Malformed report input');
          expect(state.pending?.dialog.message).toBe('Caller message');
          const kept = f.raw();
          state = await f.reply(state, {
            action: 'inputPrompt',
            source: '0',
            values: { '0': 'accepted draft' },
            choice: undefined,
          });
          expect(state.pending?.dialog.kind, state.error).toBe('input');
          expect(state.pending!.dialog.fields[0]!.value).toBe('accepted draft'); // No GET for99.
          expect(state.pending!.dialog.message).toContain('Caller message');
          expect(state.pending!.dialog.message).toContain(f.diagnostic);
          expect(f.raw()).toEqual(kept);
          expect(f.attributes()).toEqual({ keep: 'kept' });
          state = await f.reply(state, { values: { '0': 'accepted draft' }, choice: undefined });
          expect(state.pending?.dialog.title, state.error).toBe('Clean followup');
          expect(state.pending?.dialog.message).toBe('Clean followup');
          state = await f.reply(state, { choice: undefined });
        } else {
          expect(state.pending?.dialog.message, state.error).toContain(f.diagnostic);
          expect(state.pending?.dialog.message.split(f.diagnostic)).toHaveLength(2);
          if (caller === 'record') {
            expect(state.pending?.dialog.kind).toBe('record');
            expect(state.commits).toBe(1);
            expect(f.attributes()).toEqual({ keep: 'kept' });
            state = await f.reply(state, { cancel: true });
            expect(state.pending?.dialog.title, state.error).toBe('After malformed report');
            expect(state.pending?.dialog.message).not.toContain(f.diagnostic);
          }
          expect(state.pending?.dialog.kind).toBe(caller === 'checklist' ? 'checklist' : 'option');
          expect(state.commits).toBe(2);
          expect(f.attributes()).toEqual({ keep: 'kept', before: 'discard', after: 'kept' });
          state = await f.reply(state);
          expect(state.pending?.dialog.title, state.error).toBe('Clean followup');
          expect(state.pending?.dialog.message).not.toContain(f.diagnostic);
          state = await f.reply(state);
        }
        expect(state.status, state.error).toBe('completed');
        expect(state.error).toBeUndefined();
        expect(state.result?.RETURN_CODE).toBe(caller === 'input' ? '00' : '99');
        expect(state.result).not.toHaveProperty('RETURN_MESSAGE');
        if (caller === 'input') expect(state.result?.ACCEPTED).toBe('accepted draft');
        else expect(state.result?.CHILD_CODE).toBe('99');
        expect(state.commits).toBe(2);
        const after = f.raw();
        expect(after.tables[notes]).toEqual([
          { CODE: 'AFTER', LABEL: 'AFTER', UPDCOUNTER: 0 },
          { CODE: 'KEEP', LABEL: 'KEEP', UPDCOUNTER: 0 },
          ...before.tables[notes]!,
        ]);
        expect(after.tables.filter((_, index) => index !== notes)).toEqual(
          before.tables.filter((_, index) => index !== notes),
        );
        expect(after.history.slice(0, before.history.length)).toEqual(before.history);
        expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
        expect(after.history.length).toBe(before.history.length + 2);
        expect(after.versions.length).toBe(before.versions.length + 2);
        expect(f.attributes()).toEqual({ keep: 'kept', before: 'discard', after: 'kept' });
      }
      expect(state.logs.join('\n')).toContain(f.diagnostic);
      expect(state.logs.join('\n')).not.toContain('invalid definition ran report rules');
      expect(state.outputs ?? []).toEqual([]);
      // Refused definitions remain editable; diagnostics never rewrite their metadata.
      const saved = f.store
        .application(f.id)
        .definition!.documents[0]!.functions.find((fn) => fn.id === f.report.id)!;
      expect(saved.details).toEqual([]);
    });

for (const defect of ['keys', 'font'] as const)
  test(`malformed XF290/${defect}: publication refuses visibly before any direct/common/dialog invocation, keeping the draft editable`, () => {
    const f = malformedReportFixture('XF290', 'common');
    if (defect === 'font') {
      f.report.attributes.KeyFields = 'TENANT;KEY';
      f.report.phrases![0]!.attributes.FontSize = 'broken';
    }
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-malformed290-')));
    const id = store.create({ name: 'Refused report draft' }).id;
    store.saveApplication(id, 0, f.definition);
    const before = store.application(id);
    expect(before.activeRevision).toBeNull();
    expect(() => store.applyApplication(id, 1, f.document.id)).toThrow(
      defect === 'keys' ? 'PDFの処理キー' : 'FontSize',
    );
    expect(store.application(id)).toEqual(before);
    const saved = store
      .application(id)
      .definition.documents[0]!.functions.find((fn) => fn.id === f.report.id)!;
    if (defect === 'keys') expect(saved.attributes.KeyFields).toBe('MISSING');
    else expect(saved.phrases![0]!.attributes.FontSize).toBe('broken');
  });
