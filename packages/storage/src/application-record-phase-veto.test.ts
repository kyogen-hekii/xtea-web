import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState, RecordDialog } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  recordPhaseVetoFixture,
  recordVetoPhases,
  type RecordVetoOperation,
} from '../../../tests/fixtures/record-phase-veto';

function setup(
  operation: RecordVetoOperation,
  phase: string,
  samePhase = false,
  waits = false,
  change?: (f: ReturnType<typeof recordPhaseVetoFixture>) => void,
) {
  const f = recordPhaseVetoFixture(operation, phase, samePhase, waits);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xf200-phase-veto-')));
  const id = store.create({ name: 'XF200 phase counts' }).id;
  const seed = structuredClone(f.definition);
  for (const table of seed.documents[0]!.tables) table.scripts = [];
  for (const fn of seed.documents[0]!.functions) fn.scripts = [];
  store.saveApplication(id, 0, seed);
  store.applyApplication(id, 1, f.document.id);
  for (const code of ['P', 'Q'])
    store.writeApplicationRecord(id, f.lookupEdit.id, 'create', {
      definitionRevision: 1,
      values: { CODE: code, LABEL: code },
    });
  store.writeApplicationRecord(id, f.form.id, 'create', {
    definitionRevision: 1,
    values: {
      ID: 'A',
      TITLE: operation === 'delete' ? 'reject' : 'before',
      LOOKUP: 'P',
      NEXT: 'Q',
    },
  });
  store.saveApplication(id, 1, f.definition);
  store.applyApplication(id, 2, f.document.id);
  const raw = () => {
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
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = () =>
    store.startExecution(
      id,
      f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters:
          operation === 'create'
            ? { LOOKUP: 'P', NEXT: 'Q' }
            : { ID: 'A', ...(operation === 'update' ? { INSTANCE_MODE: 'EDIT' } : {}) },
      },
      'owner',
    );
  const reply = (state: ExecutionState, action?: 'save' | 'check' | 'delete', title?: string) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: title
          ? {
              [f.table.id + '.TITLE']: title,
              ...(operation === 'create' ? { [f.table.id + '.ID']: 'B' } : {}),
            }
          : {},
        ...(action ? { action } : { choice: 0 }),
      },
      'owner',
    );
  const advance = async (state: ExecutionState) => {
    if (state.pending?.dialog.title === 'Veto continuation') {
      const pending = state;
      expect(raw()).toEqual(baseline);
      state = await reply(pending);
      expect(await reply(pending)).toEqual(state);
    }
    return state;
  };
  const baseline = raw();
  return { ...f, store, id, raw, baseline, start, reply, advance };
}
function record(state: ExecutionState): RecordDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

for (const operation of ['create', 'update', 'delete'] as const)
  for (const phase of recordVetoPhases)
    for (const retained of [false, true])
      test(`RV01 XF200 ${retained ? 'retained' : 'sync'} ${operation}/${phase}: earlier veto survives terminal clear, retry and CHECK`, async () => {
        const f = setup(operation, phase);
        if (!retained) {
          const before = f.store.applicationRecord(f.id, f.form.id, { ID: 'A' });
          const input = {
            definitionRevision: 2,
            values: f.values,
            ...(operation === 'create' ? {} : { key: before.key, revision: before.revision }),
          };
          expect(() => f.store.writeApplicationRecord(f.id, f.form.id, operation, input)).toThrow(
            'phase veto',
          );
          expect(f.raw()).toEqual(f.baseline);
          if (operation === 'delete') {
            // The synchronous API has no retained parameter map: correct the stored
            // business condition in a separate ordinary update, then retry BD.
            const corrected = f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
              ...input,
              values: { TITLE: 'corrected' },
            })!;
            input.revision = corrected.revision;
          } else input.values.TITLE = 'corrected';
          f.store.writeApplicationRecord(f.id, f.form.id, operation, input);
        } else {
          let state = await f.start();
          const actions =
            operation === 'delete' ? (['delete'] as const) : (['check', 'save'] as const);
          for (const action of actions) {
            state = await f.reply(state, action, operation === 'delete' ? undefined : 'reject');
            expect(record(state).message).toContain('phase veto');
            expect(record(state).values[f.table.id + '.TRACE']).toBe(f.expectedTrace());
            expect(record(state).values[f.table.id + '.TRACE']).not.toContain('AFTER|');
            expect(f.raw()).toEqual(f.baseline);
            expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          }
          if (operation !== 'delete') {
            state = await f.reply(state, 'check', 'corrected');
            expect(record(state).message).toContain('まだ保存していません');
            expect(f.raw()).toEqual(f.baseline);
          }
          state = await f.reply(
            state,
            operation === 'delete' ? 'delete' : 'save',
            operation === 'delete' ? undefined : 'corrected',
          );
          while (state.pending?.dialog.kind === 'option') state = await f.reply(state);
          expect(state.status, state.error).toBe('completed');
          expect(state.result?.AFTER_COUNT).toBe(1);
          expect(state.result?.TRACE).toBe(f.expectedTrace(false, true));
        }
        expect(
          f
            .raw()
            .tables[1]!.map((row) => row.ID)
            .sort(),
        ).toEqual(['AFTER', 'BEFORE']);
        expect(f.raw().tables[0]!.length).toBe(
          operation === 'create' ? 2 : operation === 'delete' ? 0 : 1,
        );
        if (operation !== 'delete') expect(f.raw().tables[0]!.at(-1)!.TITLE).toBe('corrected');
      });

for (const operation of ['create', 'update', 'delete'] as const)
  for (const phase of ['BR()', 'BR(zed)', 'AR(zed)'])
    test(`RV01 XF200 ${operation}/${phase}: same-phase table veto/function clear permits validation and one after-event`, async () => {
      const f = setup(operation, phase, true, true);
      let state = await f.start();
      if (operation !== 'delete') {
        state = await f.advance(await f.reply(state, 'check', 'reject'));
        expect(record(state).message).toContain('まだ保存していません');
        expect(f.raw()).toEqual(f.baseline);
      }
      state = await f.advance(
        await f.reply(
          state,
          operation === 'delete' ? 'delete' : 'save',
          operation === 'delete' ? undefined : 'reject',
        ),
      );
      while (state.pending?.dialog.kind === 'option') state = await f.reply(state);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.AFTER_COUNT).toBe(1);
      expect(state.result?.TRACE).toBe(f.expectedTrace(true, true));
      expect(
        f
          .raw()
          .tables[1]!.map((row) => row.ID)
          .sort(),
      ).toEqual(['AFTER', 'BEFORE']);
    });

for (const operation of ['create', 'update', 'delete'] as const)
  for (const phase of ['BR()', 'BR(zed)', 'AR(zed)'])
    test(`RV01 XF200 ${operation}/${phase}: suspended earlier veto survives resume, replay and terminal clear; corrected retry resets count`, async () => {
      const f = setup(operation, phase, false, true);
      let state = await f.start();
      const actions = operation === 'delete' ? (['delete'] as const) : (['check', 'save'] as const);
      for (const action of actions) {
        const pending = await f.reply(state, action, operation === 'delete' ? undefined : 'reject');
        expect(pending.pending?.dialog.title).toBe('Veto continuation');
        expect(f.raw()).toEqual(f.baseline);
        state = await f.advance(pending);
        expect(record(state).message).toContain('phase veto');
        expect(record(state).values[f.table.id + '.TRACE']).not.toContain('AFTER|');
        expect(record(state).values[f.table.id + '.TRACE']).toBe(f.expectedTrace(true));
        expect(f.raw()).toEqual(f.baseline);
      }
      if (operation !== 'delete') {
        state = await f.reply(state, 'check', 'corrected');
        expect(record(state).message).toContain('まだ保存していません');
        expect(f.raw()).toEqual(f.baseline);
      }
      state = await f.reply(
        state,
        operation === 'delete' ? 'delete' : 'save',
        operation === 'delete' ? undefined : 'corrected',
      );
      while (state.pending?.dialog.kind === 'option') state = await f.reply(state);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.AFTER_COUNT).toBe(1);
      expect(state.result?.TRACE).toBe(f.expectedTrace(false, true));
    });

for (const operation of ['create', 'update', 'delete'] as const)
  for (const optional of [false, true])
    test(`RV01 XF200 ${operation}: ${optional ? 'optional' : 'required'} missing reference is counted before terminal key/error repair`, async () => {
      const f = setup(operation, 'BR()', false, false, (f) => {
        f.table.references[0]!.attributes.Optional = optional ? 'T' : 'F';
        f.table.scripts.find((s) => s.id === 'table-BR()')!.text = `${f.table.id}_TRACE.value='';`;
        f.table.scripts.find((s) => s.id === 'table-BR(zed)')!.text +=
          `if(${f.table.id}_TITLE.value==='reject' && instance.parmMap.get('ALLOW_DELETE')!=='yes')${f.table.id}_LOOKUP.value='missing';`;
        f.table.scripts.find((s) => s.id === 'table-AR()')!.text +=
          `${f.table.id}_LOOKUP.value='P';${f.table.id}_LOOKUP.setError(false);`;
      });
      let state = await f.start();
      state = await f.reply(
        state,
        operation === 'delete' ? 'delete' : 'check',
        operation === 'delete' ? undefined : 'reject',
      );
      if (!optional) {
        expect(record(state).message).toContain('参照先');
        expect(record(state).values[f.table.id + '.LOOKUP']).toBe('P');
        expect(record(state).controls[f.table.id + '.LOOKUP']!.invalid).toBe(true);
        expect(f.raw()).toEqual(f.baseline);
        expect(record(state).values[f.table.id + '.TRACE']).not.toContain('AFTER|');
        state = await f.reply(
          state,
          operation === 'delete' ? 'delete' : 'save',
          operation === 'delete' ? undefined : 'corrected',
        );
      } else if (operation !== 'delete') {
        expect(record(state).message).toContain('まだ保存していません');
        expect(f.raw()).toEqual(f.baseline);
        state = await f.reply(state, 'save', 'corrected');
      }
      while (state.pending?.dialog.kind === 'option') state = await f.reply(state);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.AFTER_COUNT).toBe(1);
    });
