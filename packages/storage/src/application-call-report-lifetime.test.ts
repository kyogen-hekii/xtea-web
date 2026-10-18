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
  reportCallLifetimeFixture,
  type ReportChildEnding,
  type ReportParentEnding,
} from '../../../tests/fixtures/report-call-lifetime';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

function setup(
  ending: ReportChildEnding = 'save',
  parentEnding: ReportParentEnding = 'success',
  imported = false,
  target = '',
  checklist = false,
) {
  const f = reportCallLifetimeFixture(
    imported ? 'ImportedLifetime' : 'WebLifetime',
    ending,
    parentEnding,
    imported,
    target,
    checklist,
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r29-report-lifetime-')));
  const id = store.create({ name: f.prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.record.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', KEY: 'one', TITLE: 'before' },
  });
  const start = (functionId = f.report.id) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: [f.table, f.lookup].map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1,2',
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
  const child = async (state: ExecutionState) => {
    if (ending === 'save' || ending === 'cancel') {
      expect(state.pending?.dialog.kind, JSON.stringify(state)).toBe('record');
      return reply(
        state,
        ending === 'save'
          ? {
              action: 'save',
              values: { [f.lookup.id + '.CODE']: 'SAVED', [f.lookup.id + '.LABEL']: 'durable' },
            }
          : { cancel: true },
      );
    }
    expect(state.pending?.dialog.title, state.error).toBe('Lifetime child wait');
    return reply(state);
  };
  const attributes = () => store.activeApplication(id, 'owner').session.attributes;
  return { f, store, id, start, reply, raw, child, attributes };
}

for (const imported of [false, true])
  for (const ending of ['save', 'cancel', '99', 'error', 'committed-error', 'rollback'] as const)
    test(`R29 XF290 ${imported ? 'native-imported/Web-edited' : 'Web'}/${ending}: input, nested child, recovery, replay and retained VM/field/oldValue/variant`, async () => {
      const t = setup(ending, 'success', imported);
      const before = t.raw();
      const input = await t.start();
      expect(input.pending?.dialog.title, input.error).toBe('Report lifetime input');
      expect(t.store.executionState(t.id, input.id, 'owner')).toEqual(input);
      expect(() => t.store.executionState(t.id, input.id, 'foreign')).toThrow();
      expect(() => t.store.cancelExecution(t.id, input.id, 'foreign')).toThrow();
      expect(() =>
        t.store.replyExecution(
          t.id,
          input.id,
          { stepId: input.pending!.stepId, cancel: false, values: {} },
          'foreign',
        ),
      ).toThrow();
      expect(t.raw()).toEqual(before);
      const child = await t.reply(input, { values: { '0': 'kept answer' } });
      expect(await t.reply(input, { values: { '0': 'kept answer' } })).toEqual(child);
      expect(() => t.reply(input, { values: { '0': 'altered' } })).toThrow('異なる');
      expect(() =>
        t.store.replyExecution(
          t.id,
          input.id,
          { stepId: randomUUID(), cancel: true, values: {} },
          'owner',
        ),
      ).toThrow();
      expect(t.store.executionState(t.id, child.id, 'owner')).toEqual(child);
      const resumed = await t.child(child);
      expect(resumed.pending?.dialog.title, resumed.error).toBe('Report lifetime continuation');
      const checkpoint = t.raw();
      const durable = ending === 'save' || ending === 'committed-error';
      expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(
        durable
          ? ending === 'save'
            ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'SAVED']
            : ['CHILD_BEFORE', 'REPORT_BEFORE']
          : [],
      );
      if (!durable) expect(checkpoint).toEqual(before);
      expect(resumed.commits).toBe(durable ? 1 : 0);
      expect(t.store.executionState(t.id, resumed.id, 'owner')).toEqual(resumed);
      const done = await t.reply(resumed);
      expect(await t.reply(resumed)).toEqual(done);
      if (ending === 'error' || ending === 'committed-error') {
        expect(done.status).toBe('failed');
        expect(t.raw()).toEqual(checkpoint);
        expect(done.outputs ?? []).toEqual([]);
        expect(t.attributes().reportTail).toBeUndefined();
      } else {
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({
          RETURN_CODE: '00',
          TURNS: 1,
          HELD: 'retained draft',
          ANSWER: 'kept answer',
          CHILD_CODE: ending === 'save' ? '10' : ending === 'cancel' ? '11' : '99',
        });
        expect(done.outputs).toHaveLength(1);
        const pdf = await inspectPdf(
          t.store.executionOutput(t.id, done.id, done.outputs![0]!.id, 'owner').bytes,
        );
        expect(pdf.text).toContain('retained draft');
        const after = t.raw();
        expect(after.tables[0]).toEqual(before.tables[0]); // In-memory fields never write the report row.
        expect(after.tables[1]!.map((r) => r.CODE)).toEqual(
          ending === 'save'
            ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'REPORT_TAIL', 'SAVED']
            : ending === 'cancel'
              ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'REPORT_TAIL']
              : ['REPORT_TAIL'],
        );
        expect(after.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
        expect(after.versions.slice(0, checkpoint.versions.length)).toEqual(checkpoint.versions);
        expect(t.attributes().reportTail).toBe('pending');
      }
    });

for (const cancel of [false, true])
  test(`R29 report CheckList suspension after saved child retains the same VM on reply/cancel=${cancel}`, async () => {
    const t = setup('save', 'success', false, '', true);
    let state = await t.start();
    state = await t.reply(state, { values: { '0': 'checklist answer' } });
    state = await t.child(state);
    expect(state.pending?.dialog.kind).toBe('checklist');
    const checkpoint = t.raw();
    expect(t.store.executionState(t.id, state.id, 'owner')).toEqual(state);
    expect(() => t.reply(state, { checked: ['forged'] })).toThrow();
    expect(t.raw()).toEqual(checkpoint);
    const done = await t.reply(state, { checked: ['two'], cancel });
    expect(await t.reply(state, { checked: ['two'], cancel })).toEqual(done);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      TURNS: 1,
      HELD: 'retained draft',
      ANSWER: 'checklist answer',
      CHECKS: cancel ? '' : 'two',
    });
    expect(done.commits).toBe(2);
    expect(t.raw().history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
  });

for (const stage of ['input', 'child', 'continuation'] as const)
  for (const ending of ['save', 'cancel'] as const)
    test(`R29 XF000 → XF290 → XF000 → XF200: global stop at ${stage}/${ending} rolls back only after the latest shared checkpoint`, async () => {
      const t = setup(ending);
      const before = t.raw();
      let state = await t.start(t.f.root.id);
      if (stage !== 'input') state = await t.reply(state, { values: { '0': 'answer' } });
      if (stage === 'continuation') state = await t.child(state);
      const checkpoint = t.raw();
      const durable = stage === 'continuation' && ending === 'save';
      if (!durable) expect(checkpoint).toEqual(before);
      else
        expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual([
          'CALLER_BEFORE',
          'CHILD_BEFORE',
          'REPORT_BEFORE',
          'SAVED',
        ]);
      expect(t.store.executionState(t.id, state.id, 'owner')).toEqual(state);
      const done = await t.store.cancelExecution(t.id, state.id, 'owner');
      expect(done.status).toBe('cancelled');
      expect(done.commits).toBe(durable ? 1 : 0);
      expect(done.outputs ?? []).toEqual([]);
      expect(t.raw()).toEqual(checkpoint);
      expect(t.attributes().callerTail).toBeUndefined();
      expect(t.attributes().reportTail).toBeUndefined();
      expect(t.attributes().callerBefore).toBe(durable ? 'pending' : undefined);
    });

for (const parentEnding of ['success', 'cancel', '99', 'error'] as const)
  test(`R29 retained report ${parentEnding} after saved child preserves its checkpoint and source-specific close`, async () => {
    const t = setup('save', parentEnding);
    let state = await t.start();
    state = await t.reply(state);
    state = await t.child(state);
    const checkpoint = t.raw();
    const done = await t.reply(state);
    expect(await t.reply(state)).toEqual(done);
    if (parentEnding === 'error') {
      expect(done.status).toBe('failed');
      expect(done.error).toContain('lifetime report failure');
    } else {
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({
        RETURN_CODE: parentEnding === 'cancel' ? '01' : parentEnding === '99' ? '99' : '00',
        TURNS: 1,
      });
    }
    expect(done.outputs ?? []).toHaveLength(
      parentEnding === 'cancel' || parentEnding === 'error' ? 0 : 1,
    );
    if (parentEnding === '99' || parentEnding === 'error') {
      expect(done.commits).toBe(1);
      expect(t.raw()).toEqual(checkpoint);
      expect(t.attributes().reportTail).toBeUndefined();
    } else {
      expect(done.commits).toBe(2); // Native ordinary close, including cancelWithMessage/01.
      expect(t.raw().tables[1]!.map((r) => r.CODE)).toEqual([
        'CHILD_BEFORE',
        'REPORT_BEFORE',
        'REPORT_TAIL',
        'SAVED',
      ]);
      expect(t.attributes().reportTail).toBe('pending');
    }
  });

for (const target of ['WebLifetime_Run', 'WebLifetime_PDF', 'MENU'])
  test(`R29 report child RETURN_TO ${target} continues the retained report before propagating to the common caller`, async () => {
    const t = setup('save', 'success', false, target);
    let state = await t.start(t.f.root.id);
    state = await t.reply(state, { values: { '0': 'routed answer' } });
    state = await t.child(state);
    expect(state.pending?.dialog.title).toBe('Report lifetime continuation');
    const parent = await t.reply(state);
    expect(parent.pending?.dialog.title, parent.error).toBe('Caller after report');
    const checkpoint = t.raw();
    expect(parent.commits).toBe(2);
    const done = await t.reply(parent);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '00', TURNS: 1, ANSWER: 'routed answer' });
    // XF290.callFunction adopts the child Map, but has no screen returnTo handler.
    // XF000 consumes only its own ancestor destination after the report finishes.
    expect(done.result!.RETURN_TO).toBe(target === t.f.root.id ? undefined : target);
    expect(done.outputs).toHaveLength(1);
    expect(t.raw()).toEqual(checkpoint);
    expect(t.attributes().callerTail).toBeUndefined();
  });

test('R29 numbered ordinary XF200 CALL to report retains accepted draft/mode/field and recovers after report child failure', async () => {
  for (const ending of ['cancel', 'committed-error'] as const) {
    const t = setup(ending);
    let state = await t.store.startExecution(
      t.id,
      t.f.record.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: '2026', KEY: 'one', INSTANCE_MODE: 'EDIT' },
      },
      'owner',
    );
    state = await t.reply(state, {
      action: 'recordButton',
      source: 'definition-1',
      values: { [t.f.table.id + '.TITLE']: 'accepted record draft' },
    });
    state = await t.reply(state);
    state = await t.child(state);
    const checkpoint = t.raw();
    state = await t.reply(state);
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    if (state.pending!.dialog.kind !== 'record') throw Error('missing parent');
    expect(state.pending!.dialog.mode).toBe('EDIT');
    expect(state.pending!.dialog.values[t.f.table.id + '.TITLE']).toBe('accepted record draft');
    if (ending === 'committed-error') expect(state.pending!.dialog.message).toContain('失敗');
    state = await t.reply(state, { action: 'check' });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    await t.reply(state, { cancel: true });
    expect(t.raw().tables[0]).toEqual(checkpoint.tables[0]);
    expect(t.attributes().reportTail).toBe(ending === 'cancel' ? 'pending' : undefined);
  }
});
