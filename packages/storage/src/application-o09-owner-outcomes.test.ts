import { expect, test } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
function saveObservation(name: string, value: unknown) {
  mkdirSync('.scratch/o09-native/w03-web', { recursive: true });
  writeFileSync('.scratch/o09-native/w03-web/' + name + '.json', JSON.stringify(value, null, 2));
}
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { ExecutionState, ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-owner-outcomes-1113b-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
/** Only central-directory names are inspected here; original JVM already loaded these hash-pinned JAR bytes. */
function jarEntries(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw Error('Missing JAR directory');
  const count = bytes.readUInt16LE(end + 10),
    names: string[] = [];
  let cursor = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) throw Error('Invalid JAR directory');
    const length = bytes.readUInt16LE(cursor + 28),
      extra = bytes.readUInt16LE(cursor + 30),
      comment = bytes.readUInt16LE(cursor + 32);
    names.push(bytes.toString('utf8', cursor + 46, cursor + 46 + length));
    cursor += 46 + length + extra + comment;
  }
  return names;
}
import {
  o09FunctionOutcome,
  o09ScreenOutcome,
  logicalOutcome,
  type FunctionOutcome,
  type HandlerOutcome,
  type RecordOutcome,
} from '../../../tests/fixtures/o09-owner-outcomes';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

test('W03 original handlers and notification-only adapter are qualified without a GUI/whole-path claim', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const agent = reference.o09Provenance.researchNotificationAgent!,
    bytes = Buffer.from(agent.base64, 'base64');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(agent.sha256);
  expect(agent.driverClassesTransformed).toBe(false);
  const entries = jarEntries(bytes);
  expect(
    entries.every(
      (name) => name.startsWith('META-INF/') || /^O09MessageAgent(?:\$\d+)*\.class$/.test(name),
    ),
  ).toBe(true);
  expect(entries).toContain('O09MessageAgent.class');
  expect(entries.some((name) => name.startsWith('xeadDriver/'))).toBe(false);
  const projection = (side: typeof reference.binary) => ({
    functions: side.functionOutcomes.map(
      ({ case: id, returnMap, inside, durable, calls, notifications }) => ({
        id,
        returnMap,
        inside,
        durable,
        calls,
        notifications,
      }),
    ),
    handlers: side.screenHandlerOutcomes.map(
      ({ case: id, returnMap, inside, durable, handlerDeclaredBy, notifications }) => ({
        id,
        returnMap,
        inside,
        durable,
        handlerDeclaredBy,
        notifications,
      }),
    ),
    records: side.recordEntryOutcomes.map(
      ({ case: id, returnMap, inside, durable, notifications }) => ({
        id,
        returnMap,
        inside,
        durable,
        notifications,
      }),
    ),
  });
  expect(projection(reference.binary)).toEqual(projection(reference.pinned));
  for (const side of [reference.binary, reference.pinned]) {
    expect(side.notificationAdapter).toMatchObject({
      target: 'javax/swing/JOptionPane',
      sanityNotifications: 1,
    });
    for (const item of side.screenHandlerOutcomes) {
      expect(item.handlerDeclaredBy).toBe('xeadDriver.' + item.owner);
      expect(item.notifications).toBeGreaterThan(0);
      expect(item.notificationStacks.some((s) => s?.includes(item.owner + '.cancelWith'))).toBe(
        true,
      );
      expect(item.returnMap.RETURN_CODE).toBe('99');
      expect(item.callerReturnMap).toMatchObject({ RETURN_CODE: '99', CALLER_AFTER: 'yes' });
    }
    for (const item of side.functionOutcomes) {
      expect(item.handlerDeclaredBy).toBe('xeadDriver.XF000');
      if (item.nested) expect(item.calls).toHaveLength(1);
      if (item.action === 'script-error')
        expect(
          item.notificationStacks.some((s) => s?.includes('XF000.cancelWithScriptException')),
        ).toBe(true);
    }
    for (const item of side.recordEntryOutcomes) {
      expect(item.notifications).toBeGreaterThan(0);
      expect(
        item.notificationStacks.some((s) =>
          s?.includes(
            item.operation.startsWith('read')
              ? 'XF200.fetchTableRecord'
              : 'XF200.doButtonActionUpdate',
          ),
        ),
      ).toBe(true);
      expect(item.returnMap.RETURN_CODE).toBe('99');
      expect(item.callerReturnMap).toMatchObject({ RETURN_CODE: '99', CALLER_AFTER: 'yes' });
    }
  }
});
function setup(f: ReturnType<typeof o09FunctionOutcome>) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-owner-outcomes-'))),
    id = store.create({ name: 'Owner outcomes' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  let db = openDatabase(path);
  try {
    db.prepare(
      `INSERT INTO ${q(physicalTable(db, f.document.id, f.rows))} ("ID","LABEL","UPDCOUNTER") VALUES (1,'before',0)`,
    ).run();
  } finally {
    db.close();
  }
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return {
        rows: db
          .prepare(
            `SELECT "ID","LABEL","UPDCOUNTER" FROM ${q(physicalTable(db, f.document.id, f.rows))} ORDER BY "ID"`,
          )
          .all() as Record<string, unknown>[],
        pending: db
          .prepare(
            `SELECT "ID" FROM ${q(physicalTable(db, f.document.id, f.pending))} ORDER BY "ID"`,
          )
          .all() as Record<string, unknown>[],
      };
    } finally {
      db.close();
    }
  };
  const start = () =>
      store.startExecution(
        id,
        f.root,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      ),
    reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
  return { store, id, snapshot, start, reply };
}
function businessMap(value: Record<string, unknown> | undefined) {
  if (!value) return value;
  const { RETURN_MESSAGE: _message, ...rest } = value;
  return rest;
}
async function functionObservation(imported: boolean, item: FunctionOutcome) {
  const f = setup(o09FunctionOutcome(imported, item));
  try {
    let state = await f.start();
    let offered: Record<string, unknown> | null = null;
    if (state.status === 'waiting') {
      expect(state.pending!.dialog.kind).toBe('option');
      offered = JSON.parse(state.pending!.dialog.title);
      state = await f.reply(state, { choice: 0 });
    }
    const result = { state, offered, durable: f.snapshot() };
    saveObservation(item.case + '-' + imported, result);
    return result;
  } finally {
    await f.store.closeExecutions();
  }
}
const functions = new Map<string, ReturnType<typeof functionObservation>>();
function functionResult(imported: boolean, item: FunctionOutcome) {
  const key = imported + item.case;
  if (!functions.has(key)) functions.set(key, functionObservation(imported, item));
  return functions.get(key)!;
}
for (const item of reference.binary.functionOutcomes) {
  test.each([false, true])(
    `W03 XF000 setup/data control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await functionResult(imported, item);
      expect(['completed', 'failed']).toContain(observed.state.status);
      expect(logicalOutcome(observed.durable)).toEqual(logicalOutcome(item.durable));
      if (
        !item.nested &&
        !['script-error', 'sql-error', 'cancel', 'return99'].includes(item.action)
      )
        expect(observed.offered).not.toBeNull();
      if (item.action === 'script-error' && !item.nested)
        expect(observed.state.logs.join('\n')).toContain('native owner outcome');
      if (observed.offered) {
        expect(logicalOutcome(observed.offered.snapshot as typeof item.inside)).toEqual(
          logicalOutcome(item.inside),
        );
        expect(observed.offered.map).toEqual(item.returnMap);
      }
    },
  );
  if (item.action === 'sql-error')
    test.each([false, true])(
      `O09-1113B-26 original failed SQL write continues ${item.case} imported=%s`,
      async (imported) => {
        const observed = await functionResult(imported, item);
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(businessMap(observed.state.result)).toEqual(item.returnMap);
      },
    );
  else if (!item.nested && !['committed', 'return99'].includes(item.action))
    test.each([false, true])(
      `O09-1113B-25 original root publishes its result map ${item.case} imported=%s`,
      async (imported) => {
        const observed = await functionResult(imported, item);
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(businessMap(observed.state.result)).toEqual(item.returnMap);
      },
    );
  else
    test.each([false, true])(
      `W03 native XF000 result ${item.case} imported=%s`,
      async (imported) => {
        const observed = await functionResult(imported, item);
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(businessMap(observed.state.result)).toEqual(item.returnMap);
      },
    );
}
test.each([false, true])(
  'O09-1113B-25 normal root leaves its unresolved work pending until host cleanup imported=%s',
  async (imported) => {
    for (const checkpoint of [false, true]) {
      const item = reference.binary.functionOutcomes.find(
        (c) => !c.nested && c.action === 'unresolved' && c.checkpoint === checkpoint,
      )!;
      const model = o09FunctionOutcome(imported, item),
        f = setup(model);
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      let inside: unknown;
      const execution = new ScriptExecution(
        db,
        model.document,
        newRuntimeSession(db, model.document, 1),
        model.root,
        {},
        () => {},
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
        undefined,
        {
          enter() {},
          leave(frame) {
            if (frame.depth) return;
            const rows = (table: string) =>
              db
                .prepare(
                  `SELECT * FROM ${q(physicalTable(db, model.document.id, table))} ORDER BY ID`,
                )
                .all();
            expect(db.isTransaction).toBe(true);
            inside = logicalOutcome({ rows: rows(model.rows), pending: rows(model.pending) });
          },
        },
      );
      try {
        let state = await execution.start();
        state = await execution.reply({
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          choice: 0,
        });
        expect(state.status, state.error).toBe('completed');
        expect(businessMap(state.result)).toEqual(item.returnMap);
        expect(inside).toEqual(logicalOutcome(item.inside));
        // ProjectStore/ScriptExecution deliberately disposes the root transaction
        // after invocation, unlike the native research connection's later cleanup.
        expect(db.isOpen).toBe(false);
        expect(logicalOutcome(f.snapshot())).toEqual(logicalOutcome(item.durable));
      } finally {
        if (db.isOpen) db.close();
        await f.store.closeExecutions();
      }
    }
  },
);
async function screenObservation(imported: boolean, item: HandlerOutcome | RecordOutcome) {
  const model = o09ScreenOutcome(imported, item),
    f = setup(model);
  try {
    let state = await f.start();
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    const prepared = JSON.parse(state.pending!.dialog.title);
    const nativeStage = reference.binary.functionOutcomes.find(
      (c) => !c.nested && c.action === 'unresolved' && c.checkpoint === item.checkpoint,
    )!;
    expect(logicalOutcome(prepared)).toEqual(logicalOutcome(nativeStage.inside));
    state = await f.reply(state, { choice: 0 });
    if ('operation' in item && item.operation.startsWith('write')) {
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      state = await f.reply(state, { action: 'save', values: { 'OUTCOME_ROWS.LABEL': 'saved' } });
    } else if (state.status === 'waiting' && state.pending?.dialog.kind === 'selection') {
      try {
        f.store.queryExecution(f.id, state.id, state.pending.stepId, {}, 'owner');
      } catch {}
      state = await f.store.awaitExecutionState(f.id, state.id, 'owner');
    }
    const observed = { state: structuredClone(state), prepared, durable: f.snapshot() };
    saveObservation(item.case + '-' + imported, observed);
    if (state.status === 'waiting') await f.store.cancelExecution(f.id, state.id, 'owner');
    return { ...observed, afterCleanup: f.snapshot() };
  } finally {
    await f.store.closeExecutions();
  }
}
const screens = new Map<string, ReturnType<typeof screenObservation>>();
function screenResult(imported: boolean, item: HandlerOutcome | RecordOutcome) {
  const key = imported + item.case;
  if (!screens.has(key)) screens.set(key, screenObservation(imported, item));
  return screens.get(key)!;
}
for (const item of reference.binary.screenHandlerOutcomes) {
  test.each([false, true])(
    `W03 screen handler shared data control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await screenResult(imported, item);
      expect(['completed', 'waiting', 'failed']).toContain(observed.state.status);
      if (observed.state.status === 'failed')
        expect(observed.state.error).toMatch(
          item.kind === 'script' ? /native owner handler/ : /UNIQUE constraint/,
        );
      expect(logicalOutcome(observed.afterCleanup)).toEqual(logicalOutcome(item.durable));
    },
  );
  if (item.owner === 'XF100')
    test.each([false, true])(
      `W03 native screen handler result ${item.case} imported=%s`,
      async (imported) => {
        const observed = await screenResult(imported, item);
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(observed.state.result?.RETURN_CODE).toBe(item.returnMap.RETURN_CODE);
        expect(observed.state.result?.CALLER_AFTER).toBe(item.callerReturnMap.CALLER_AFTER);
        expect(logicalOutcome(observed.durable)).toEqual(logicalOutcome(item.inside));
      },
    );
  else
    test.each([false, true])(
      `O09-1113B-27 original handler returns99 and caller continues ${item.case} imported=%s`,
      async (imported) => {
        const observed = await screenResult(imported, item);
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(observed.state.result?.RETURN_CODE).toBe(item.returnMap.RETURN_CODE);
        expect(observed.state.result?.CALLER_AFTER).toBe(item.callerReturnMap.CALLER_AFTER);
        expect(logicalOutcome(observed.durable)).toEqual(logicalOutcome(item.inside));
      },
    );
}
for (const item of reference.binary.recordEntryOutcomes) {
  test.each([false, true])(
    `W03 actual record entry data control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await screenResult(imported, item);
      expect(['completed', 'waiting', 'failed']).toContain(observed.state.status);
      if (observed.state.status === 'failed')
        expect(observed.state.error).toMatch(
          item.operation === 'write-conflict' ? /レコードが変更/ : /actual record entry failure/,
        );
      expect(logicalOutcome(observed.afterCleanup)).toEqual(logicalOutcome(item.durable));
    },
  );
  test.each([false, true])(
    `O09-1113B-27 actual native record entry returns99 ${item.case} imported=%s`,
    async (imported) => {
      const observed = await screenResult(imported, item);
      expect(observed.state.status, observed.state.error).toBe('completed');
      expect(observed.state.result?.RETURN_CODE).toBe(item.returnMap.RETURN_CODE);
      expect(logicalOutcome(observed.durable)).toEqual(logicalOutcome(item.inside));
    },
  );
}
