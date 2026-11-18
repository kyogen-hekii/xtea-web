import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  ExecutionState,
  ExecutionReply,
  AggregateWrite,
  HeaderDialog,
  AggregateDialog,
} from '@xtea/model';
import reference from '../../../docs/inventory/driver-header-owner-events-1118-reference.json';
import {
  ownerEventsModel,
  type HeaderOwnerCase,
  type MixedOwnerCase,
} from '../../../tests/fixtures/o09-header-owner-events';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
const roles = { lookup: 'RE_LOOK', header: 'RE_HEAD', rows: 'RE_ROWS', notes: 'RE_NOTES' };
function setup(imported: boolean, item: HeaderOwnerCase | MixedOwnerCase) {
  const model = ownerEventsModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-owner-events-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Original owner events' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    for (const [role, table] of Object.entries(roles))
      for (const row of item.before[role as keyof typeof item.before]) {
        const fields = Object.keys(row);
        db.prepare(
          `INSERT INTO ${q(physicalTable(db, model.document.id, table))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
        ).run(...Object.values(row));
      }
  } finally {
    db.close();
  }
  // Seed the actual physical CHAR bytes. Trimming before a direct SQLite INSERT is not equivalent setup.
  const snapshot = () => {
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      return Object.fromEntries(
        Object.entries(roles).map(([role, table]) => {
          const schema = model.document.tables.find((t) => t.id === table)!,
            fields = schema.fields.filter((f) => !f.virtual).map((f) => f.id);
          return [
            role,
            db
              .prepare(
                `SELECT ${fields.map(q).join(',')} FROM ${q(physicalTable(db, model.document.id, table))} ORDER BY ${schema.keys[0]!.fields.map(q).join(',')}`,
              )
              .all(),
          ];
        }),
      );
    } finally {
      db.close();
    }
  };
  let state: ExecutionState;
  return {
    ...model,
    store,
    id,
    path,
    snapshot,
    start: async () =>
      (state = await store.startExecution(
        id,
        model.functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'head' } },
        'owner',
      )),
    reply: async (input: Partial<ExecutionReply>) =>
      (state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      )),
    close: async () => {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    },
  };
}
function header(state: ExecutionState) {
  expect(state.status, JSON.stringify(state)).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('header');
  return state.pending!.dialog as HeaderDialog;
}
function aggregate(state: ExecutionState) {
  expect(state.status, JSON.stringify(state)).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function primaryValues(values: Record<string, unknown>, table: string) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith(table + '.')));
}
function headerState(d: HeaderDialog) {
  if (!d.page) throw Error('Original detail-page counterpart missing');
  const index = d.tabs.findIndex((t) => t.id === d.tab),
    table = index === 0 ? 'RE_ROWS' : 'RE_NOTES';
  return {
    fields: primaryValues(d.header.values, 'RE_HEAD'),
    enabled: d.tabs.map((t) => t.enabled),
    active: index,
    rows: d.page.records.map((r) => ({ key: r.key, values: primaryValues(r.values, table) })),
  };
}
type OriginalHeaderStage = {
  fields: { source: string; value: string }[];
  tabs: {
    enabled: boolean;
    rows: { key: Record<string, string>; values: Record<string, string> }[];
  }[];
  active: number;
};
function originalHeaderState(n: OriginalHeaderStage, index = n.active) {
  const table = index === 0 ? 'RE_ROWS' : 'RE_NOTES';
  return {
    fields: Object.fromEntries(
      n.fields.filter((f) => f.source.startsWith('RE_HEAD.')).map((f) => [f.source, f.value]),
    ),
    enabled: n.tabs.map((t) => t.enabled),
    active: index,
    rows: n.tabs[index]!.rows.map((r) => ({ key: r.key, values: primaryValues(r.values, table) })),
  };
}
function withoutStack(items: typeof reference.binary.mixedOwnerEvents) {
  return items.map((item) => ({
    ...item,
    initial: { ...item.initial, scriptedChoice: { ...item.initial.scriptedChoice, stack: null } },
    removed: { ...item.removed, scriptedChoice: { ...item.removed.scriptedChoice, stack: null } },
    after: { ...item.after, scriptedChoice: { ...item.after.scriptedChoice, stack: null } },
  }));
}
test('W02 original XF300/XF310 full business bodies and ordered logs qualify without upgrading historical spies', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const) {
    for (const item of reference[side].headerOwnerEvents) {
      expect(item.sameHeaderField).toBe(true);
      expect(item.initial.trace).toBe(item.initial.returnMap.TRACE);
      expect(item.retained.trace).toBe(item.lazy.trace);
      expect(item.after.returnMap.RETURN_CODE).toBe('20');
      expect(item.after.fields.find((f) => f.source === 'RE_HEAD.LABEL')!.value).toBe('after');
      expect(item.after.trace).not.toContain('held');
      expect(item.revisit.trace).toBe(item.after.trace);
    }
    for (const prefix of ['both-tabs-reentry', 'disable-after-reentry']) {
      const forms = reference[side].headerOwnerEvents.filter((item) =>
        item.case.startsWith(prefix),
      );
      expect(forms).toHaveLength(3);
      for (const form of forms) {
        expect(form.after).toEqual(forms[0]!.after);
        expect(form.revisit).toEqual(forms[0]!.revisit);
        expect(form.durable).toEqual(forms[0]!.durable);
      }
    }
    for (const item of reference[side].mixedOwnerEvents) {
      expect(item.sameHeaderField).toBe(true);
      expect(item.initial.trace).toContain('H/BU/BR()');
      expect(item.initial.trace).toContain('D/AR/AR(DR)');
      expect(item.removed.scriptedChoice.stack).toContain('XF310.removeRow');
      expect(item.after.returnMap.RETURN_CODE).toBe(item.case === 'mixed-save' ? '20' : '30');
      expect(item.after.trace).toContain('D/AD');
      if (item.case === 'mixed-save') expect(item.after.trace).toContain('D/AU|D/AC|H/AU|');
      else expect(item.after.scriptedChoice.stack).toContain('XF310.checkErrorsToDelete');
    }
  }
  expect(reference.binary.headerOwnerEvents).toEqual(reference.pinned.headerOwnerEvents);
  expect(withoutStack(reference.binary.mixedOwnerEvents)).toEqual(
    withoutStack(reference.pinned.mixedOwnerEvents),
  ); // D16 error/presentation stack positions, not event or data normalization.
});
async function observeHeader(imported: boolean, item: HeaderOwnerCase) {
  const f = setup(imported, item);
  try {
    expect(f.snapshot()).toEqual(item.before);
    const initial = await f.start();
    const stages = {
      initial: headerState(header(initial)),
      lazy: headerState(header(initial)),
      retained: headerState(header(initial)),
      after: headerState(header(initial)),
      revisit: headerState(header(initial)),
    };
    let state = await f.reply({
      action: 'headerTab',
      source: f.document.functions[0]!.details[1]!.id,
    });
    stages.lazy = headerState(header(state));
    state = await f.reply({ action: 'headerTab', source: f.document.functions[0]!.details[0]!.id });
    stages.retained = headerState(header(state));
    for (const key of ['initial', 'lazy', 'retained'] as const)
      expect(stages[key], key).toEqual(originalHeaderState(item[key]));
    expect(f.snapshot()).toEqual(item.before);
    state = await f.reply({ action: 'headerButton', source: '0' });
    stages.after = headerState(header(state));
    const afterDialog = header(state);
    if (afterDialog.tabs[1]!.enabled) {
      state = await f.reply({ action: 'headerTab', source: afterDialog.tabs[1]!.id });
      state = await f.reply({ action: 'headerTab', source: header(state).tabs[0]!.id });
    }
    stages.revisit = headerState(header(state));
    const durable = f.snapshot();
    state = await f.reply({ cancel: true });
    expect(state.status, state.error).toBe('completed');
    if (item.case.endsWith('explicit-padded-keys')) {
      expect(durable).toEqual(item.durable);
      expect(stages.after).toEqual(originalHeaderState(item.after));
      expect(stages.revisit).toEqual(originalHeaderState(item.revisit));
      expect(state.result?.TRACE).toBe(item.revisit.trace);
    } else if (item.case.endsWith('explicit-columns')) {
      // Body/commit runs; compare the admitted INSERT and unrelated table separately from CHAR predicates.
      expect(durable.lookup).toEqual(item.before.lookup);
      expect(durable.rows!.filter((r) => String(r.SEQ).trim() === '2')).toEqual(
        item.durable.rows.filter((r) => r.SEQ.trim() === '2'),
      );
      expect(typeof state.result?.TRACE).toBe('string');
    } else {
      // Independent atomicity/visible-error controls; NOT a claim of native child/reentry equality.
      expect(durable).toEqual(item.before);
      expect(afterDialog.message).not.toBe('');
      expect(typeof state.result?.TRACE).toBe('string');
    }
    return { stages, durable, trace: state.result?.TRACE };
  } finally {
    await f.close();
  }
}
function draft(d: AggregateDialog): AggregateWrite {
  return {
    definitionRevision: 1,
    key: d.snapshot.header.key,
    revision: d.snapshot.revision,
    header: {},
    rows: d.snapshot.rows.map((r) => ({
      operation: 'update',
      key: r.key,
      revision: r.revision,
      values: {},
    })),
  };
}
async function observeMixed(imported: boolean, item: MixedOwnerCase) {
  const f = setup(imported, item);
  try {
    expect(f.snapshot()).toEqual(item.before);
    let state = await f.start();
    const initial = structuredClone(aggregate(state)),
      request = draft(initial);
    expect(initial.snapshot.header.values['RE_HEAD.TRACE']).toBe(item.initial.trace);
    request.rows[0]!.operation = 'delete';
    state = await f.reply({ action: 'check', aggregate: request });
    const removedTrace = aggregate(state).snapshot.header.values['RE_HEAD.TRACE'];
    expect(f.snapshot()).toEqual(item.before);
    request.revision = aggregate(state).snapshot.revision;
    if (item.case === 'delete-owner') {
      request.rows[1]!.operation = 'delete';
      state = await f.reply({ action: 'check', aggregate: request });
      aggregate(state);
      state = await f.reply({ action: 'delete', aggregate: request });
      expect(state.pending!.dialog.kind).toBe('option');
      state = await f.reply({ choice: 0 });
    } else {
      request.header = { LABEL: 'edited-header' };
      request.rows[1]!.values = { LABEL: 'edited' };
      const rowId = randomUUID(),
        values = { SEQ: '3', LOOK_ID: 'known', LABEL: 'new' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await f.reply({
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values, header: request.header },
      });
      aggregate(state);
      state = await f.reply({ action: 'save', aggregate: request });
    }
    expect(state.status, state.error).toBe('completed');
    expect(f.snapshot()).toEqual(item.durable);
    expect(state.result?.RETURN_CODE).toBe(item.after.returnMap.RETURN_CODE);
    expect(typeof removedTrace).toBe('string');
    expect(typeof state.result?.TRACE).toBe('string');
    return { removed: removedTrace, after: state.result?.TRACE };
  } finally {
    await f.close();
  }
}
const headerObservations = new Map<string, ReturnType<typeof observeHeader>>(),
  mixedObservations = new Map<string, ReturnType<typeof observeMixed>>();
function observedHeader(imported: boolean, item: HeaderOwnerCase) {
  const key = imported + item.case;
  if (!headerObservations.has(key)) headerObservations.set(key, observeHeader(imported, item));
  return headerObservations.get(key)!;
}
function observedMixed(imported: boolean, item: MixedOwnerCase) {
  const key = imported + item.case;
  if (!mixedObservations.has(key)) mixedObservations.set(key, observeMixed(imported, item));
  return mixedObservations.get(key)!;
}
for (const item of reference.binary.headerOwnerEvents) {
  test.each([false, true])(
    `W02 genuine XF300 reentry controls ${item.case} imported=%s`,
    async (imported) => {
      await observedHeader(imported, item);
    },
  );
  if (item.case.endsWith('implicit-columns'))
    test.fails.each([false, true])(
      `O09-1113B-34 native implicit INSERT child commits and reenters ${item.case} imported=%s`,
      async (imported) => {
        const result = await observedHeader(imported, item);
        expect({
          after: result.stages.after,
          durable: result.durable,
          trace: result.trace,
        }).toEqual({
          after: originalHeaderState(item.after),
          durable: item.durable,
          trace: item.revisit.trace,
        });
      },
    );
}
for (const item of reference.binary.headerOwnerEvents.filter((item) =>
  item.case.endsWith('explicit-columns'),
)) {
  test.fails.each([false, true])(
    `O09-1113B-36 native CHAR predicates affect padded rows ${item.case} imported=%s`,
    async (imported) => {
      const result = await observedHeader(imported, item);
      expect({ after: result.stages.after, durable: result.durable, trace: result.trace }).toEqual({
        after: originalHeaderState(item.after),
        durable: item.durable,
        trace: item.revisit.trace,
      });
    },
  );
}
for (const item of reference.binary.mixedOwnerEvents) {
  test.each([false, true])(
    `W02 genuine XF310 owner data and entry events ${item.case} imported=%s`,
    async (imported) => {
      await observedMixed(imported, item);
    },
  );
  test.fails.each([false, true])(
    `O09-1113B-35 native row removal and queued BD event order ${item.case} imported=%s`,
    async (imported) => {
      expect(await observedMixed(imported, item)).toEqual({
        removed: item.removed.trace,
        after: item.after.trace,
      });
    },
  );
}
