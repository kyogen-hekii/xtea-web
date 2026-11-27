import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionState, ScriptParameters } from '@xtea/model';
import {
  o09TimerOutcome,
  nativeTimerData,
  type TimerOutcome,
} from '../../../tests/fixtures/o09-timer-outcomes';
import reference from '../../../docs/inventory/driver-timer-outcomes-1113b-reference.json';
import { readO09CapturedInput } from '../../../tests/fixtures/o09-captured-input';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { workspaceTimerFixture } from '../../../tests/fixtures/workspace-timer';
import { physicalTable, quoteIdentifier as q } from './application-store';
import type { BorrowedXf000Outcome } from './application-execution';
import { bindTransactionGuard } from './sqlite';
import { isTerminalHostError } from './errors';
import { StatementDiagnosticStore } from './application-statement-diagnostics';
import {
  bindOperatorStatementTurn,
  privateOperatorStatementPolicy,
} from './application-table-operator';
import {
  borrowedAuditDelta,
  borrowedAuditEntry,
  borrowedIds,
  borrowedRead,
  borrowedVersionTokens,
  borrowedXf000Fixture,
  borrowedXf000Routes,
  deleteBorrowed,
  insertBorrowed,
  updateBorrowed,
} from '../../../tests/fixtures/owner-close-xf000';

for (const imported of [false, true]) {
  test.each([
    'commit',
    'rewind',
    'independent',
    'hidden commit',
    'conflict cancel',
    'conflict shutdown',
    'reapply',
    'revoked',
  ] as const)('W3 real Session, imported=' + imported + ', %s after disposal', async (ending) => {
    const root = mkdtempSync(join(tmpdir(), 'w3-timer-'));
    let now = Date.parse('2028-07-15T12:00:10Z');
    const authKey = 'a'.repeat(64);
    const client = ending === 'revoked' ? `xtea-auth:${authKey}:${randomUUID()}` : 'timer-tab';
    let revoked = false;
    let age: ReturnType<typeof vi.spyOn> | undefined;
    const store = new ProjectStore(root, undefined, {}, () => now);
    const f = workspaceTimerFixture(imported);
    const project = store.create({ name: 'W3' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    for (const id of ['1', '2'])
      store.writeApplicationRecord(project, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { ID: id, COUNT: id, NOTE: 'seed ' + id },
      });
    store.endApplicationSession(project);
    store.enableSessionWorkspaceRoots();
    if (ending === 'revoked')
      store.registerAuthenticatedIdentity((key) =>
        key === authKey
          ? {
              role: 'runtime',
              project,
              user: { ID: 'alice' },
              menuGrant: revoked ? 'OTHER' : 'MAIN',
            }
          : undefined,
      );
    const observer = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
    const table = q(physicalTable(observer, f.document.id, f.table.id));
    const snapshot = () => ({
      rows: observer.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all(),
      audit: observer
        .prepare(
          'SELECT function_id, operation, before_json, after_json FROM xtea_app_history ORDER BY rowid',
        )
        .all(),
      tokens: observer
        .prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key')
        .all(),
    });
    const start = (functionId: string, parameters: ScriptParameters = {}, requester = client) =>
      store.startExecution(
        project,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters },
        requester,
      );
    const reply = (state: ExecutionState, choice: number, values: ScriptParameters = {}) =>
      store.replyExecution(
        project,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, choice, values },
        client,
      );
    try {
      const seed = snapshot();
      const offer = await start(f.root.id, {
        TIMER_MODE:
          ending === 'independent'
            ? 'independent'
            : ending.includes('conflict') || ending === 'hidden commit'
              ? 'commit'
              : '',
      });
      expect(offer.pending?.dialog.kind, offer.error).toBe('timerConsole');
      const armed = await reply(offer, 0, {
        repeat: true,
        runNow: false,
        runOnOffDays: true,
        ...(ending === 'hidden commit' ? { time: 'REPEAT(00:00,23:59,1800)' } : {}),
      });
      const first = armed.console!.schedule!;
      now = first.target! + 1;
      const modal = await reply(armed, 2, {
        generation: first.generation,
        target: first.target!,
      });
      expect(modal, modal.error).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { CHILD: '99', MODAL: 'B' },
      });
      const session = modal.result!.SESSION;
      expect(snapshot()).toEqual(seed);
      const next = await start(f.probe.id, { MODE: 'next' });
      expect(next.result).toMatchObject({ NOTE: 'B', SESSION: session, SIGNAL: 'seed 1' });
      expect(snapshot()).toEqual(seed);
      const registration = store.sessionWorkspaces.lookup(String(session))!;
      const state = () => store.executionState(project, modal.id, client);
      const attributes = () => store.activeApplication(project, client).session.attributes;
      if (ending === 'reapply' || ending === 'revoked') {
        const borrow = vi.spyOn(registration.port, 'borrow');
        const live = store['executions'].get(modal.id)!.execution;
        if (ending === 'reapply') store.applyApplication(project, 1, f.document.id);
        else revoked = true;
        const baseline = snapshot();
        now += 180_000;
        await expect
          .poll(() => live.state.error, { timeout: 4000 })
          .toMatch(ending === 'reapply' ? /実行定義/ : /認証セッション/);
        expect(borrow).not.toHaveBeenCalled();
        expect(snapshot()).toEqual(baseline);
        revoked = false;
        expect((await start(f.probe.id)).result?.TICKS).toBeNull();
        return;
      }
      if (ending === 'hidden commit') {
        // Expire the ten-minute replay clock before the next 30-minute firing.
        const wall = Date.now.bind(Date);
        age = vi.spyOn(Date, 'now').mockImplementation(() => wall() + 660_000);
        expect(state().commits).toBe(0);
        await expect(
          Promise.resolve().then(() =>
            reply(armed, 2, { generation: first.generation, target: first.target! }),
          ),
        ).rejects.toThrow();
        now += 1_800_000;
        // The receipt is published before the suspended guest resumes. Wait
        // for its post-commit acknowledgement, not just the durable count.
        await expect
          .poll(() => ({ commits: state().commits, attributes: attributes() }), { timeout: 5000 })
          .toMatchObject({ commits: 1, attributes: { HIDDEN: 'B', RECEIPT: 'yes', TICKS: '2' } });
        expect(snapshot().rows[0]).toMatchObject({ NOTE: 'Repeat' });
        const committed = snapshot();
        await store.cancelExecution(project, modal.id, client);
        now += 1_800_000;
        await new Promise((resolve) => setTimeout(resolve, 1100));
        expect(attributes().TICKS).toBe('2');
        expect(snapshot()).toEqual(committed);
        return;
      }
      if (ending === 'independent') {
        now += 180_000;
        await expect.poll(() => attributes().INDEPENDENT, { timeout: 5000 }).toBe('seed 1');
        expect((await start(f.probe.id)).result).toMatchObject({ NOTE: 'B', HIDDEN: 'B' });
        const peer = snapshot();
        expect(peer.rows).toEqual([
          { ID: 1, NOTE: 'seed 1' },
          { ID: 2, NOTE: 'Independent' },
        ]);
        expect(peer.audit.slice(seed.audit.length)).toMatchObject([
          { operation: 'operator-update' },
        ]);
        expect(peer.tokens[0]).toEqual(seed.tokens[0]);
        expect(peer.tokens[1]).not.toEqual(seed.tokens[1]);
        expect(state().commits).toBe(0);
        await store.cancelExecution(project, modal.id, client);
        expect((await start(f.probe.id)).result?.NOTE).toBe('B');
        return;
      }
      if (ending.startsWith('conflict')) {
        expect((await start(f.probe.id, { MODE: 'conflict' }, 'peer-tab')).commits).toBe(1);
        const peer = snapshot();
        now += 180_000;
        await expect.poll(() => state().checkpointConflict, { timeout: 5000 }).toBeDefined();
        expect(state().commits).toBe(0);
        expect(snapshot()).toEqual(peer);
        const returned = vi.spyOn(registration.port, 'returnBorrow');
        if (ending === 'conflict shutdown') {
          await store.closeExecutions();
          expect(returned.mock.results.some(({ value }) => value?.kind === 'returned')).toBe(true);
        } else {
          const cancelled = await store.cancelExecution(project, modal.id, client);
          expect(cancelled).toMatchObject({ status: 'completed', commits: 0 });
          expect(cancelled.checkpointConflict).toBeUndefined();
          expect(returned.mock.results.some(({ value }) => value?.kind === 'returned')).toBe(true);
          expect((await start(f.probe.id)).result?.NOTE).toBe('Repeat');
        }
        expect(snapshot()).toEqual(peer);
        return;
      }
      if (ending === 'rewind') {
        const peer = await start(f.probe.id, { MODE: 'peer' }, 'other-tab');
        expect(peer).toMatchObject({ commits: 1, result: { NOTE: 'seed 1' } });
        expect(peer.result!.SESSION).not.toBe(session);
        expect(snapshot().rows).toEqual([
          { ID: 1, NOTE: 'seed 1' },
          { ID: 2, NOTE: 'Peer' },
        ]);
      }
      // Busy root owns the Session at the deadline; no background use-right is available.
      const held = await start(f.edit.id, { ID: '1' });
      expect(held.status, held.error).toBe('waiting');
      now += 180_000;
      const before = snapshot();
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(snapshot()).toEqual(before);
      expect(store.executionState(project, modal.id, 'timer-tab').commits).toBe(0);
      await store.cancelExecution(project, held.id, 'timer-tab');
      await expect
        .poll(
          () => ({
            ...store.activeApplication(project, 'timer-tab').session.attributes,
            error: store.executionState(project, modal.id, 'timer-tab').error,
          }),
          { timeout: 5000 },
        )
        .toMatchObject({
          error: undefined,
          TICKS: '2',
          HIDDEN: 'B',
          SEEN_ROOT: 'root',
          TIMER_SESSION: session,
        });
      expect((await start(f.probe.id)).result).toMatchObject({
        NOTE: 'Repeat',
        SESSION: session,
      });
      expect(snapshot()).toEqual(before);
      expect(store.executionState(project, modal.id, 'timer-tab')).toMatchObject({
        commits: 0,
        result: modal.result,
      });
      await store.cancelExecution(project, modal.id, 'timer-tab');
      now += 180_000;
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect((await start(f.probe.id)).result).toMatchObject({ NOTE: 'Repeat', TICKS: '2' });
      expect(snapshot()).toEqual(before);
      expect(await start(f.probe.id, { MODE: ending })).toMatchObject({
        commits: ending === 'commit' ? 1 : 0,
      });
      const after = snapshot();
      if (ending === 'rewind') expect(after).toEqual(before);
      else {
        expect(after.rows).toEqual([
          { ID: 1, NOTE: 'Repeat' },
          { ID: 2, NOTE: 'seed 2' },
        ]);
        const edits = after.audit.slice(seed.audit.length);
        expect(edits.map(({ operation, function_id }) => [operation, function_id])).toEqual([
          ['operator-update', f.child.id],
          ['operator-update', f.child.id],
        ]);
        const effects = edits.map(({ before_json, after_json }) =>
          [before_json, after_json].map((text) => JSON.parse(String(text)).rows[0].NOTE),
        );
        // Changeset application orders audit INSERTs by key, not by local rowid.
        expect(effects.sort()).toEqual([
          ['B', 'Repeat'],
          ['seed 1', 'B'],
        ]);
        expect(after.tokens[0]!.token).not.toBe(seed.tokens[0]!.token);
        expect(after.tokens[1]).toEqual(seed.tokens[1]);
      }
    } finally {
      age?.mockRestore();
      observer.close();
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('W19 original timer bodies qualify with explicit due transport and no invented native replay token', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const input = JSON.parse(
    readO09CapturedInput(reference, 'tests/fixtures/o09-timer-input.json'),
  ) as { cases: { id: string; script: string; option: string }[] };
  for (const side of ['binary', 'pinned'] as const) {
    for (const [i, item] of reference[side].timerOutcomes.entries()) {
      expect(item.script).toBe(input.cases[i]!.script);
      expect(item.option).toBe(input.cases[i]!.option);
      expect(item.observations.offered!.visible).toBe(true);
      expect(item.observations.afterExit!.visible).toBe(false);
      expect(item.scope).toContain('NOT real clock/due-token/GUI equivalence');
      if (item.option.includes(':')) {
        expect(item.observations.nativeComputedDeadline).toBeGreaterThan(0);
        expect(item.ticks).toHaveLength(item.requestedTicks);
        expect(item.order.filter((s) => s.startsWith('enter:'))).toHaveLength(item.requestedTicks);
        expect(
          item.order
            .filter((s) => s.startsWith('enter:'))
            .every((s) => s.endsWith('O09-owned-due')),
        ).toBe(true);
      }
      if (item.case.includes('cancel')) {
        expect(item.ticks[0]!.state.errorMessage).toBe('bad');
        expect(item.ticks[0]!.state.after).toBe(1);
        expect(item.ticks[0]!.rearmRequested).toBe(true);
        expect(item.notifications).toBe(1);
        expect(item.notificationStacks[0]).toContain('XF000.cancelWithMessage');
      }
      if (item.case === 'later-failure') {
        expect(item.ticks.map((t) => t.rearmRequested)).toEqual([true, false]);
        expect(item.exceptionTrace).toContain('TimerTaskScript.run');
        expect(item.returnMap.RETURN_CODE).toBe('99');
      } else if (item.case === 'console-exit') expect(item.returnMap.RETURN_CODE).toBe('01');
      else if (item.case === 'now') expect(item.returnMap.RAN).toBe('yes');
      if (item.observations.afterStop && item.option.includes(':')) {
        expect(item.observations.afterStop.startEnabled).toBe(true);
        expect(item.observations.afterStop.stopEnabled).toBe(false);
      }
    }
  }
  const stable = (side: typeof reference.binary) =>
    side.timerOutcomes.map((c) => ({
      id: c.case,
      script: c.script,
      data: c.durable,
      map: c.returnMap,
      ticks: c.ticks.map((t) => ({
        inside: t.inside,
        rearm: t.rearmRequested,
        after: t.state.after,
        code: t.state.returnMap.RETURN_CODE,
      })),
      stop: c.observations.afterStop && [
        c.observations.afterStop.startEnabled,
        c.observations.afterStop.stopEnabled,
      ],
    }));
  expect(stable(reference.binary)).toEqual(stable(reference.pinned));
});
async function observe(imported: boolean, item: TimerOutcome) {
  let now = Date.parse('2028-01-15T12:00:10Z');
  const store = new ProjectStore(
      mkdtempSync(join(tmpdir(), 'o09-timer-')),
      undefined,
      {},
      () => now,
    ),
    id = store.create({ name: 'Captured timer counterpart' }).id,
    f = o09TimerOutcome(imported, item);
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const reply = (s: ExecutionState, choice: number, values: ScriptParameters = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  try {
    let state = await store.startExecution(
      id,
      f.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.console!.lines.join('\n')).toContain(item.message);
    const ticks: ExecutionState[] = [];
    if (item.requestedTicks) {
      state = await reply(
        state,
        0,
        item.option === 'NOW'
          ? {}
          : {
              time: item.option,
              repeat: true,
              runNow: false,
              runOnOffDays: true,
            },
      );
      if (item.option !== 'NOW')
        for (let i = 0; i < item.requestedTicks; i++) {
          const schedule = state.console!.schedule!;
          now = schedule.target!;
          state = await reply(state, 2, {
            generation: schedule.generation,
            target: schedule.target,
          });
          now++;
          ticks.push(state);
          if (state.status === 'failed') break;
        }
    }
    const beforeStop = state;
    if (state.status === 'waiting') {
      if (state.console!.schedule?.armed)
        state = await store.stopTimer(id, state.id, state.console!.schedule.generation, 'owner');
      expect(state.console!.schedule?.armed ?? false).toBe(false);
      state = await reply(state, 1);
    }
    const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
    const data: Record<string, unknown> = {};
    try {
      for (const [key, name] of [
        ['rows', 'TIMER_ROWS'],
        ['nativeRows', 'IMPORT_ROWS'],
        ['webRows', 'WEB_NOTES'],
      ] as const) {
        const table = f.document.tables.find((t) => t.id === name)!;
        const fields = table.fields.map((field) => field.id);
        data[key] = db
          .prepare(
            `SELECT ${fields.map(q).join(',')} FROM ${q(physicalTable(db, f.document.id, name))} ORDER BY ${q(fields[0]!)}`,
          )
          .all();
      }
    } finally {
      db.close();
    }
    if (item.case === 'first-cancel') {
      // The Java Map.put shadow in the native observer did not actually call
      // commit. Web ScriptMap shadowing does. Keep this mismatch separate from
      // real explicit-commit semantics and cancellation/rearm.
      expect(data).toEqual({ ...nativeTimerData(item), rows: item.ticks[0]!.inside.rows });
    } else expect(data).toEqual(nativeTimerData(item));
    return { state, beforeStop, ticks, data };
  } finally {
    await store.closeExecutions();
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: TimerOutcome) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.timerOutcomes) {
  test.each([false, true])(
    `W19 exact captured timer ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      if (item.case.includes('cancel')) {
        expect(result.beforeStop.status).toBe('waiting');
        expect(result.beforeStop.console!.lines.join('\n')).toContain('bad');
        expect(result.state.status, result.state.error).toBe('completed');
        expect(result.state.result).toEqual(item.returnMap);
        expect(result.state.logs.join('\n')).toContain(item.ticks[0]!.state.errorMessage);
        expect(result.state.commits).toBe(item.case === 'first-cancel' ? 1 : 0);
        expect(result.beforeStop.console!.schedule!.armed).toBe(item.ticks[0]!.rearmRequested);
      } else if (item.case === 'later-failure') {
        expect(result.ticks).toHaveLength(item.ticks.length);
        expect(result.state.status).toBe('failed');
        expect(result.state.error).toContain('later tick exception');
        expect(result.state.commits).toBe(1);
        expect(result.ticks.map((t) => t.console!.schedule!.armed)).toEqual(
          item.ticks.map((t) => t.rearmRequested),
        );
      } else {
        expect(result.state.status, result.state.error).toBe('completed');
        expect(result.state.result).toMatchObject(item.returnMap);
        if (item.case === 'serial-due') {
          expect(result.ticks).toHaveLength(2);
          expect(result.state.result!.N).toBe(2);
        }
        if (item.case === 'native-import' || item.case === 'authored') {
          expect(result.beforeStop.console!.lines.join('\n')).toContain(
            item.case === 'native-import' ? 'native fired' : 'web fired',
          );
          expect(result.ticks[0]!.console!.schedule!.armed).toBe(item.ticks[0]!.rearmRequested);
        }
      }
    },
  );
  if (item.case === 'first-cancel')
    test.fails.each([false, true])(
      `FIX-1118a native Map.put observer does not invoke a commit ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.data).toEqual(nativeTimerData(item));
      },
    );
  if (item.case.includes('cancel'))
    test.each([false, true])(
      `O09-1113B-32 timer cancellation continuation and rearm ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.beforeStop.console!.schedule!.armed).toBe(item.ticks[0]!.rearmRequested);
      },
    );
}

// 9c's native-lifetime oracle uses real SQL on the same borrowed Session;
// the W19 tests above still go through today's public end/dirty policy.
type BorrowedFixture = ReturnType<typeof borrowedXf000Fixture>;
type Image = ReturnType<BorrowedFixture['pending']>;
const timerOption = 'LIST(12:00,12:02,12:04)';
const scheduleStart = { kind: 'start', runOnOffDays: true } as const;
const exit = { kind: 'exit' } as const;
const windowClose = { kind: 'window' } as const;
const stop = { kind: 'stop' } as const;
const clock = () => {
  let now = Date.parse('2028-01-15T11:59:10Z');
  return {
    now: () => now,
    timeZone: 'UTC',
    advance: (value: number) => {
      now = value;
    },
  };
};
function consoleOffer(outcome: BorrowedXf000Outcome) {
  expect(outcome, outcome.kind === 'failed' ? outcome.error.message : '').toMatchObject({
    kind: 'console',
  });
  if (outcome.kind !== 'console') throw Error('Expected a borrowed console');
  return outcome.console;
}
function due(offer: ReturnType<typeof consoleOffer>) {
  expect(offer.schedule).toMatchObject({ armed: true, target: expect.any(Number) });
  return {
    kind: 'due',
    generation: offer.schedule!.generation,
    target: offer.schedule!.target!,
  } as const;
}
function edits(before: Image, after: Image, image: string, owner = borrowedIds.root) {
  expect(after.rows).toEqual([{ ID: 1, NOTE: image }]);
  expect(after.audit.slice(0, before.audit.length)).toEqual(before.audit);
  expect(borrowedAuditDelta(before, after)).toEqual([
    borrowedAuditEntry('update', 1, before.rows[0]!.NOTE, image, owner),
    borrowedAuditEntry('delete', 2, 'seed 2', null, owner),
  ]);
  const previous = borrowedVersionTokens(before),
    actual = borrowedVersionTokens(after);
  expect(actual).toEqual({ '["1"]': expect.any(String), '["2"]': expect.any(String) });
  expect(actual['["1"]']).not.toBe(previous['["1"]']);
  expect(actual['["2"]']).not.toBe(previous['["2"]']); // Includes the tombstone.
}
function prefix(
  f: BorrowedFixture,
  owner = borrowedIds.root,
  image = f.images.find(({ kind }) => kind === 'commit')!.durable,
) {
  expect(image.rows).toEqual([{ ID: 1, NOTE: 'P' }, f.seed.rows[1]]);
  expect(image.audit.slice(0, f.seed.audit.length)).toEqual(f.seed.audit);
  expect(borrowedAuditDelta(f.seed, image)).toEqual([
    borrowedAuditEntry('update', 1, 'seed 1', 'P', owner),
  ]);
  const seed = borrowedVersionTokens(f.seed),
    actual = borrowedVersionTokens(image);
  expect(actual).toEqual({ ...seed, '["1"]': expect.any(String) });
  expect(actual['["1"]']).not.toBe(seed['["1"]']);
  return image;
}
function settlements(f: BorrowedFixture) {
  return f.workspace.calls.filter((call) =>
    ['commit', 'rebase', 'rewind', 'discard'].includes(call),
  );
}

for (const route of borrowedXf000Routes) {
  test.each(['NOW', timerOption])(
    `9c ${route}: Run Now (%s) holds changes and live 99 until real close`,
    async (option) => {
      const script = `
      ${updateBorrowed(1, 'P')} instance.commit();
      ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
      instance.returnMap.put('RETURN_CODE','99');
      instance.returnMap.put('RETURN_MESSAGE','once');
      session.setAttribute('RUN',note(1)+':'+note(2));
      ${borrowedRead}
    `;
      const setup = () =>
        borrowedXf000Fixture(route, script, '', '', 'XF000', {
          root: option,
          clock: clock(),
        });
      const f = setup();
      try {
        const run = f.run(),
          initial = await run.start(),
          opening = consoleOffer(initial);
        expect(opening).toMatchObject({ visible: true, executed: false, canStart: true });
        expect(f.pending()).toEqual(f.seed);
        const input = { ...scheduleStart, runNow: true, repeat: true };
        const tick = await run.replyConsole(opening, input),
          done = consoleOffer(tick);
        expect(done).toMatchObject({ visible: true, executed: true, canStart: false });
        expect(done.schedule?.armed ?? false).toBe(false);
        expect(done.lines).toContain('once');
        expect(f.session.attributes.RUN).toBe('A:missing');
        const committed = prefix(f),
          pending = f.pending();
        edits(committed, pending, 'A');
        expect(f.committed()).toEqual(committed);
        expect(settlements(f)).toEqual(['commit', 'rebase']);
        expect(() => run.replyConsole(done, input)).toThrow('cannot start');
        expect(await run.start()).toBe(initial);
        expect(await run.replyConsole(opening, input)).toBe(tick);
        expect(() => run.replyConsole(opening, exit)).toThrow('Reused');
        expect(f.pending()).toEqual(pending);
        const returned = await run.replyConsole(done, windowClose);
        expect(returned).toMatchObject({
          kind: 'returned',
          result: { returnMap: { RETURN_CODE: '99' } },
        });
        if (returned.kind === 'returned')
          expect(returned.result.returnMap).not.toHaveProperty('RETURN_MESSAGE');
        expect(run.consoleOffers()).toEqual([]);
        expect(await run.replyConsole(done, windowClose)).toBe(returned);
        expect(f.pending()).toEqual(committed);
        expect(f.committed()).toEqual(committed);
        expect(settlements(f)).toEqual(['commit', 'rebase', 'rewind']);
        expect(returned.receipts).toEqual(f.workspace.receipts);
      } finally {
        await f.close();
      }

      // Same script/data, separate fresh store on the public path. Retire
      // only the unused test port; ProjectStore owns the actual legacy run.
      const legacy = setup();
      try {
        expect(legacy.tx.forceDiscard('recovery')).toMatchObject({ kind: 'discarded' });
        const initial = await legacy.store.startExecution(
          legacy.id,
          borrowedIds.root,
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          },
          'owner',
        );
        expect(initial.status).toBe('waiting');
        const publicTick = await legacy.store.replyExecution(
          legacy.id,
          initial.id,
          {
            stepId: initial.pending!.stepId,
            cancel: false,
            choice: 0,
            values:
              option === 'NOW'
                ? {}
                : { time: option, runNow: true, repeat: false, runOnOffDays: true },
          },
          'owner',
        );
        const p = prefix(legacy, borrowedIds.root, legacy.committed());
        if (option === 'NOW') {
          expect(publicTick).toMatchObject({
            status: 'waiting',
            commits: 1,
            console: { executed: true },
          });
          const closed = await legacy.store.replyExecution(
            legacy.id,
            initial.id,
            {
              stepId: publicTick.pending!.stepId,
              cancel: false,
              choice: 1,
              values: {},
            },
            'owner',
          );
          expect(closed).toMatchObject({
            status: 'completed',
            result: { RETURN_CODE: '99' },
            commits: 1,
          });
        } else {
          expect(publicTick).toMatchObject({
            status: 'failed',
            error: expect.stringContaining('未確定'),
            commits: 1,
          });
        }
        expect(legacy.committed()).toEqual(p);
      } finally {
        await legacy.close();
      }
    },
  );

  test.each(['repeat', 'close'] as const)(
    `9c ${route}: factory closes child, but %s is a distinct turn after modal handoff`,
    async (finish) => {
      const time = clock();
      const f = borrowedXf000Fixture(
        route,
        `
      if(instance.parmMap.get('PROBE')) {
        instance.returnMap.put('READ',note(1)+':'+note(2));
      } else {
        ${updateBorrowed(1, 'P')} instance.commit();
        const returned=session.executeFunction('${borrowedIds.child}',instance.parmMap);
        instance.returnMap.put('CHILD',returned.get('RETURN_CODE')+':'+returned.get('TAIL'));
        instance.returnMap.put('READ',note(1)+':'+note(2));
      }
      ${borrowedRead}
    `,
        `
      const count=(instance.getVariant('n')||0)+1, map=instance.returnMap;
      const lexical=count; var held, priorTick;
      instance.setVariant('n',count);
      if(count===1) {
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        session.setAttribute('BEFORE',note(1)+':'+note(2));
        if(instance.createTableOperator('Select','MISSING')!==null) throw Error('factory did not return null');
        session.setAttribute('AT_SIGNAL',note(1)+':'+note(2)+':'+map.get('RETURN_CODE'));
        ${updateBorrowed(1, 'B')} ${deleteBorrowed(2)}
        held=map; priorTick='retained';
        instance.parmMap.put('ARG','same'); map.put('TAIL','continued');
        Object.defineProperty(globalThis,'instance',{
          value:null, writable:true, configurable:false, enumerable:true,
        });
        const liveSession=session;
        Object.defineProperty(globalThis,'session',{
          configurable:true, enumerable:true,
          get(){throw Error('guest binding getter');},
          set(){liveSession.setAttribute('HOOK','called'); throw Error('guest binding setter');},
        });
      } else {
        const d=Object.getOwnPropertyDescriptor(globalThis,'instance');
        if(d.value!==instance || !d.writable || d.configurable || !d.enumerable)
          throw Error('legal timer binding attributes changed');
        session.setAttribute('AT_NEXT',note(1)+':'+note(2)+':'+map.get('RETURN_CODE'));
        if(lexical!==2 || priorTick!=='retained' || held!==map || instance.parmMap.get('ARG')!=='same')
          throw Error('timer VM or native binding not retained');
        instance.commit();
        session.setAttribute('AFTER_COMMIT','once');
        ${insertBorrowed(3, 'C')}
      }
      ${borrowedRead}
    `,
        '',
        'XF000',
        { child: timerOption, clock: time },
      );
      let permitTimer = true;
      const run = f.run((phase) => {
        if (phase === 'timer' && !permitTimer) throw Error('timer unauthorized');
      });
      try {
        const offered = consoleOffer(await run.start());
        expect(offered.functionId).toBe(borrowedIds.child);
        const armed = consoleOffer(await run.replyConsole(offered, scheduleStart));
        const first = due(armed);
        expect(() => run.replyConsole(armed, first)).toThrow('early or stale');
        time.advance(first.target + 1); // The shared scheduler rolls exact equality to tomorrow.
        const returned = await run.replyConsole(armed, first);
        expect(returned).toMatchObject({
          kind: 'returned',
          result: { returnMap: { RETURN_CODE: '00', CHILD: '99:continued', READ: 'B:missing' } },
          diagnostics: [expect.stringContaining('MISSING')],
        });
        expect(f.session.attributes).toEqual({ BEFORE: 'A:missing', AT_SIGNAL: 'P:seed 2:99' });
        expect(await run.replyConsole(armed, first)).toBe(returned);
        const [hidden] = run.consoleOffers();
        expect(hidden).toMatchObject({ id: armed.id, visible: false, canStart: false });
        const second = due(hidden!);
        expect(second.target).toBe(Date.parse('2028-01-15T12:02:00Z'));
        const p = prefix(f),
          b = f.pending();
        const rewind = f.images.find(({ kind }) => kind === 'rewind')!;
        edits(p, rewind.before, 'A', borrowedIds.child);
        expect(rewind.after).toEqual(p);
        edits(p, b, 'B', borrowedIds.child);
        expect(f.committed()).toEqual(p);
        expect(settlements(f)).toEqual(['commit', 'rebase', 'rewind']);
        expect(returned.receipts[0]).toBe(f.workspace.receipts[0]);
        const probe = await f.run(undefined, borrowedIds.root, { PROBE: true }).start();
        expect(probe).toMatchObject({
          kind: 'returned',
          result: { returnMap: { READ: 'B:missing' } },
        });
        expect(f.pending()).toEqual(b);

        if (finish === 'close') {
          const closed = await run.replyConsole(hidden!, windowClose);
          expect(closed).toMatchObject({ kind: 'timer-finished', consoleId: hidden!.id });
          expect(await run.replyConsole(hidden!, windowClose)).toBe(closed);
          expect(f.session.attributes).not.toHaveProperty('AT_NEXT');
          expect(f.pending()).toEqual(p);
          expect(f.committed()).toEqual(p);
          expect(settlements(f)).toEqual(['commit', 'rebase', 'rewind', 'rewind']);
        } else {
          time.advance(second.target + 1);
          permitTimer = false;
          expect(() => run.replyConsole(hidden!, second)).toThrow('timer unauthorized');
          permitTimer = true;
          const otherTurn = f.tx.borrow('busy-test-turn');
          if (otherTurn.kind !== 'owned') throw Error('Expected available Session turn');
          expect(() => run.replyConsole(hidden!, second)).toThrow('busy');
          expect(f.tx.retire(otherTurn.owner)).toMatchObject({ kind: 'returned' });
          expect(f.pending()).toEqual(b);
          expect(f.committed()).toEqual(p);
          expect(f.session.attributes).not.toHaveProperty('AT_NEXT');
          f.workspace.conflicts.remaining = 1;
          const conflict = await run.replyConsole(hidden!, second);
          if (conflict.kind !== 'merge-conflict')
            throw Error('Expected the original timer checkpoint to park');
          expect(await run.replyConsole(hidden!, second)).toBe(conflict);
          expect(run.consoleOffers()).toEqual([]);
          expect(f.session.attributes.AT_NEXT).toBe('B:missing:99');
          expect(f.session.attributes).not.toHaveProperty('AFTER_COMMIT');
          expect(f.pending()).toEqual(b);
          expect(f.committed()).toEqual(p);
          const again = await run.retryCheckpoint('repeat-b', conflict.conflict);
          const rearmed = consoleOffer(again);
          expect(rearmed.visible).toBe(false);
          expect(due(rearmed).target).toBe(Date.parse('2028-01-15T12:04:00Z'));
          expect(await run.retryCheckpoint('repeat-b', conflict.conflict)).toBe(again);
          expect(f.session.attributes.AFTER_COMMIT).toBe('once');
          expect(f.session.attributes).not.toHaveProperty('HOOK');
          expect(again.receipts[1]).toBe(f.workspace.receipts[1]);
          expect(again.receipts[1]).toMatchObject({ auditRows: 2, reason: 'explicit' });
          expect(f.committed()).toEqual(b);
          const c = f.pending();
          expect(c.rows).toEqual([...b.rows, { ID: 3, NOTE: 'C' }]);
          expect(c.audit.slice(0, b.audit.length)).toEqual(b.audit);
          expect(borrowedAuditDelta(b, c)).toEqual([
            borrowedAuditEntry('insert', 3, null, 'C', borrowedIds.child),
          ]);
          expect(borrowedVersionTokens(c)).toEqual({
            ...borrowedVersionTokens(b),
            '["3"]': expect.any(String),
          });
          expect(await run.replyConsole(rearmed, windowClose)).toMatchObject({
            kind: 'timer-finished',
          });
          expect(settlements(f)).toEqual([
            'commit',
            'rebase',
            'rewind',
            'commit',
            'commit',
            'rebase',
            'rewind',
          ]);
          expect(f.pending()).toEqual(b);
          expect(f.committed()).toEqual(b);
        }
        expect(() => run.replyConsole({ ...hidden! }, second)).toThrow('Stale');
        expect(run.consoleOffers()).toEqual([]);
      } finally {
        await f.close();
      }
    },
  );

  test(`9c r1 ${route}: first delivery and replay check the request owner and the result's contributors`, async () => {
    const f = borrowedXf000Fixture(
      route,
      `
      const child=session.executeFunction('${borrowedIds.child}',null);
      instance.returnMap.put('PARENT_SECRET','parent');
      instance.returnMap.put('CHILD_SECRET',child.get('SECRET'));
    `,
      `
      instance.setProcessLog('child log');
      instance.returnMap.put('SECRET','child');
      ${updateBorrowed(1, 'P')} instance.commit();
    `,
      '',
      'XF000',
      { child: 'NOW', clock: clock() },
    );
    const revoked = new Set<string>();
    const denial = (id: string) => 'read revoked: ' + id;
    const run = f.run((phase, id) => {
      if (phase === 'replay' && revoked.has(id)) throw Error(denial(id));
    });
    try {
      const first = run.start();
      const joined = run.start();
      revoked.add(borrowedIds.child); // After request admission, before the child offer is delivered.
      await Promise.all([
        expect(first).rejects.toThrow(denial(borrowedIds.child)),
        expect(joined).rejects.toThrow(denial(borrowedIds.child)),
      ]);
      await expect(run.start()).rejects.toThrow(denial(borrowedIds.child));
      expect(() => run.consoleOffers()).toThrow(denial(borrowedIds.child));
      expect(f.workspace.turns).toEqual(['borrow', 'borrow', 'wait']);
      expect(f.pending()).toEqual(f.seed);
      revoked.clear();
      const initial = await run.start();
      const childOffer = consoleOffer(initial);
      expect(childOffer.functionId).toBe(borrowedIds.child);
      expect(await run.start()).toBe(initial);
      const tick = await run.replyConsole(childOffer, { kind: 'start' });
      const closing = consoleOffer(tick);
      const operation = run.replyConsole(closing, exit);
      revoked.add(borrowedIds.root); // Child Exit actually resolves to the parent's Map.
      await expect(operation).rejects.toThrow(denial(borrowedIds.root));
      await expect(run.replyConsole(closing, exit)).rejects.toThrow(denial(borrowedIds.root));
      await expect(run.replyConsole(childOffer, { kind: 'start' })).rejects.toThrow(
        denial(borrowedIds.root),
      );
      revoked.clear();
      const done = await run.replyConsole(closing, exit);
      expect(done).toMatchObject({
        kind: 'returned',
        result: {
          returnMap: {
            PARENT_SECRET: 'parent',
            CHILD_SECRET: 'child',
            RETURN_CODE: '00',
          },
        },
        logs: ['child log'],
      });
      expect(done.receipts).toEqual(f.workspace.receipts);
      expect(done.receipts).toHaveLength(1);
      const committed = prefix(f, borrowedIds.child);
      expect(f.pending()).toEqual(committed);
      const turns = [...f.workspace.turns];
      revoked.add(borrowedIds.child);
      expect(() => run.replyConsole(closing, exit)).toThrow(denial(borrowedIds.child));
      revoked.clear();
      expect(await run.replyConsole(closing, exit)).toBe(done);
      expect(await run.replyConsole(childOffer, { kind: 'start' })).toBe(tick);
      expect(f.workspace.turns).toEqual(turns);
      expect(f.committed()).toEqual(committed);
    } finally {
      await f.close();
    }
  });

  test(`9c r1 ${route}: hidden Repeat borrows the idle parent's turn and uses 1c before explicit commit`, async () => {
    const time = clock();
    const f = borrowedXf000Fixture(
      route,
      `
      const n=Number(instance.getVariant('n'))+1;
      instance.setVariant('n',n);
      session.setAttribute('PARENT_TICKS',String(n));
      if(n===1) {
        ${updateBorrowed(1, 'P')} instance.commit();
        const child=session.executeFunction('${borrowedIds.child}',null);
        instance.returnMap.put('CHILD',child.get('RETURN_CODE'));
      }
      session.setAttribute('PARENT_READ',note(1)+':'+note(2));
      instance.returnMap.put('PARENT_TICKS',n);
      ${borrowedRead}
    `,
      `
      const n=Number(instance.getVariant('n'))+1;
      instance.setVariant('n',n);
      if(n===1) {
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        if(instance.createTableOperator('Select','MISSING')!==null) throw Error('expected factory null');
        session.setAttribute('AT_SIGNAL',note(1)+':'+note(2));
        ${updateBorrowed(1, 'B')} ${deleteBorrowed(2)}
      } else {
        session.setAttribute('CHILD_READ',note(1)+':'+note(2));
        const dup=instance.createTableOperator('Insert','${borrowedIds.table}');
        dup.setValueOf('ID',1); dup.setValueOf('COUNT',1); dup.setValueOf('NOTE','wrong');
        const count=dup.execute();
        session.setAttribute('REJECTED_COUNT',String(count));
        if(count!==-1) throw Error('wrong statement policy');
        instance.commit();
        session.setAttribute('AFTER_COMMIT',String(n));
      }
      ${borrowedRead}
    `,
      '',
      'XF000',
      { root: 'LIST(12:00,12:06)', child: 'LIST(12:01,12:02,12:04)', clock: time },
    );
    const sidecar = new StatementDiagnosticStore(
      String(f.db.prepare('PRAGMA database_list').get()!.file) + '.9c',
    );
    const record = sidecar.createRecord();
    const effects: string[] = [];
    const unbind = bindOperatorStatementTurn(f.db, {
      policy: privateOperatorStatementPolicy(f.db),
      record,
      onEffect: ({ operation, count }) => effects.push(operation + ':' + count),
    });
    try {
      const run = f.run();
      const offer = consoleOffer(await run.start());
      const armed = consoleOffer(await run.replyConsole(offer, scheduleStart));
      const parentDue = due(armed);
      time.advance(parentDue.target + 1);
      const child = consoleOffer(await run.replyConsole(armed, parentDue));
      const childArmed = consoleOffer(await run.replyConsole(child, scheduleStart));
      const childDue = due(childArmed);
      time.advance(childDue.target + 1);
      const parent = consoleOffer(await run.replyConsole(childArmed, childDue));
      expect(parent).toMatchObject({
        id: offer.id,
        visible: true,
        executed: true,
        schedule: { armed: true },
      });
      const [hidden] = run.consoleOffers().filter(({ visible }) => !visible);
      expect(hidden!.id).toBe(child.id);
      expect(f.workspace.borrowers()).toEqual({ active: [], parked: [parent.id] });
      const p = prefix(f),
        b = f.pending();
      const rewind = f.images.find(({ kind }) => kind === 'rewind')!;
      edits(p, rewind.before, 'A', borrowedIds.child);
      expect(rewind.after).toEqual(p);
      edits(p, b, 'B', borrowedIds.child);
      expect(f.committed()).toEqual(p);
      expect(f.session.attributes).toEqual({
        PARENT_TICKS: '1',
        AT_SIGNAL: 'P:seed 2',
        PARENT_READ: 'B:missing',
      });
      const nextChildDue = due(hidden!);
      expect(nextChildDue.target).toBeLessThan(due(parent).target);
      time.advance(nextChildDue.target + 1);
      f.workspace.conflicts.remaining = 1;
      const firing = run.replyConsole(hidden!, nextChildDue);
      expect(f.workspace.borrowers()).toEqual({ active: [parent.id, child.id], parked: [] });
      expect(() => run.replyConsole(parent, stop)).toThrow('busy');
      const conflict = await firing;
      if (conflict.kind !== 'merge-conflict') throw Error('Expected the hidden checkpoint to park');
      expect(f.workspace.borrowers()).toEqual({ active: [], parked: [parent.id, child.id] });
      expect(() => run.replyConsole(parent, stop)).toThrow('busy');
      expect(f.session.attributes).toMatchObject({
        CHILD_READ: 'B:missing',
        REJECTED_COUNT: '-1',
        PARENT_TICKS: '1',
      });
      expect(f.session.attributes).not.toHaveProperty('AFTER_COMMIT');
      expect(f.pending()).toEqual(b);
      expect(f.committed()).toEqual(p);
      expect(await run.replyConsole(hidden!, nextChildDue)).toBe(conflict);
      const checkpoint = await run.retryCheckpoint('hidden child', conflict.conflict);
      const rearmed = consoleOffer(checkpoint);
      expect(rearmed).toMatchObject({ id: hidden!.id, visible: false });
      expect(run.consoleOffers().find(({ visible }) => visible)).toBe(parent);
      expect(f.workspace.borrowers()).toEqual({ active: [], parked: [parent.id] });
      expect(f.session.attributes).toMatchObject({ PARENT_TICKS: '1', AFTER_COMMIT: '2' });
      expect(f.committed()).toEqual(b);
      expect(f.pending()).toEqual(b);
      expect(checkpoint.receipts[1]).toBe(f.workspace.receipts[1]);
      expect(checkpoint.receipts[1]).toMatchObject({
        ownerId: hidden!.id,
        auditRows: 2,
        reason: 'explicit',
      });
      expect(await run.retryCheckpoint('hidden child', conflict.conflict)).toBe(checkpoint);
      const entries = sidecar.read(record.id);
      expect(entries).toEqual([
        {
          id: expect.any(String),
          attempt: expect.any(Number),
          reason: 'primary-key',
          position: expect.any(Number),
          source: 'generated-sql',
        },
      ]);
      expect(checkpoint.logs).toEqual([expect.stringContaining(entries[0]!.id)]);
      expect(effects).toEqual(['update:1', 'update:1', 'delete:1', 'update:1', 'delete:1']);
      // Stopping the hidden task must not close, run or replace the parent's wait.
      expect(await run.replyConsole(rearmed, stop)).toMatchObject({ kind: 'timer-finished' });
      const nextParentDue = due(parent);
      time.advance(nextParentDue.target + 1);
      const parentAgain = consoleOffer(await run.replyConsole(parent, nextParentDue));
      expect(f.session.attributes).toMatchObject({ PARENT_TICKS: '2', PARENT_READ: 'B:missing' });
      expect(await run.replyConsole(parentAgain, windowClose)).toMatchObject({
        kind: 'returned',
        result: { returnMap: { CHILD: '99', PARENT_TICKS: 2, RETURN_CODE: '00' } },
      });
      expect(run.consoleOffers()).toEqual([]);
      expect(f.workspace.borrowers()).toEqual({ active: [], parked: [] });
      expect(f.pending()).toEqual(b);
      expect(f.committed()).toEqual(b);
      expect(settlements(f)).toEqual(['commit', 'rebase', 'rewind', 'commit', 'commit', 'rebase']);
      expect(sidecar.read(record.id)).toEqual(entries);
    } finally {
      unbind();
      sidecar.close();
      await f.close();
    }
  });

  test.each(['connection fault', 'rebase fault', 'statement policy drift'] as const)(
    `9c r1 ${route}: %s on a reborrowed hidden tick resolves once and releases the whole turn`,
    async (mode) => {
      const time = clock();
      const failure = Error('injected ' + mode);
      const f = borrowedXf000Fixture(
        route,
        `
      ${updateBorrowed(1, 'P')} instance.commit();
      session.executeFunction('${borrowedIds.child}',null);
      session.setAttribute('PARENT_AFTER','once');
    `,
        `
      const n=Number(instance.getVariant('n'))+1;
      instance.setVariant('n',n);
      if(n===1) {
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        if(instance.createTableOperator('Select','MISSING')!==null) throw Error('expected factory null');
        session.setAttribute('AT_SIGNAL',note(1)+':'+note(2));
        ${updateBorrowed(1, 'B')} ${deleteBorrowed(2)}
      } else {
        session.setAttribute('AT_NEXT',String(n)+':'+note(1)+':'+note(2));
        instance.commit();
        session.setAttribute('AFTER_COMMIT','should not run');
      }
      ${borrowedRead}
    `,
        '',
        'XF000',
        { root: 'NOW', child: timerOption, clock: time },
      );
      let unbind: (() => void) | undefined;
      try {
        const run = f.run();
        const root = consoleOffer(await run.start());
        const child = consoleOffer(await run.replyConsole(root, { kind: 'start' }));
        const armed = consoleOffer(await run.replyConsole(child, scheduleStart));
        const first = due(armed);
        time.advance(first.target + 1);
        const parent = consoleOffer(await run.replyConsole(armed, first));
        const [hidden] = run.consoleOffers().filter(({ visible }) => !visible);
        const p = prefix(f),
          b = f.pending();
        const rewind = f.images.find(({ kind }) => kind === 'rewind')!;
        edits(p, rewind.before, 'A', borrowedIds.child);
        expect(rewind.after).toEqual(p);
        edits(p, b, 'B', borrowedIds.child);
        expect(f.committed()).toEqual(p);
        expect(f.workspace.borrowers()).toEqual({ active: [], parked: [parent.id] });
        if (mode === 'connection fault') {
          bindTransactionGuard(f.db, () => {
            // Refuse only after the reborrowed script has read B through the real lane.
            if (f.session.attributes.AT_NEXT) throw failure;
          });
        } else if (mode === 'rebase fault') f.workspace.failNextRebase(failure);
        else {
          unbind = bindOperatorStatementTurn(f.db, {
            policy: privateOperatorStatementPolicy(f.db),
            record: {
              nextAttempt: () => {
                throw Error('policy drift reached SQL');
              },
              append: () => {
                throw Error('policy drift wrote a diagnostic');
              },
            },
          });
        }
        const tick = due(hidden!);
        time.advance(tick.target + 1);
        const resultPromise = run.replyConsole(hidden!, tick);
        expect(f.workspace.borrowers()).toEqual({ active: [parent.id, child.id], parked: [] });
        const failed = await resultPromise;
        expect(failed).toMatchObject({
          kind: 'failed',
          diagnostics: [expect.stringContaining('MISSING')],
        });
        if (failed.kind !== 'failed') throw Error('Expected a terminal turn, not a native Map99');
        const drift = mode === 'statement policy drift';
        if (drift) expect(failed.error.message).toContain('changed XF000 statement policy');
        else expect(failed.error).toBe(failure);
        expect(isTerminalHostError(failed.error)).toBe(true);
        expect(f.session.attributes).toEqual({
          AT_SIGNAL: 'P:seed 2',
          PARENT_AFTER: 'once',
          ...(!drift && { AT_NEXT: '2:B:missing' }),
        });
        expect(run.consoleOffers()).toEqual([]);
        expect(f.workspace.borrowers()).toEqual({ active: [], parked: [] });
        const rebase = mode === 'rebase fault';
        expect(settlements(f)).toEqual([
          'commit',
          'rebase',
          'rewind',
          ...(rebase ? ['commit', 'rebase'] : []),
          'discard',
        ]);
        expect(failed.receipts).toHaveLength(rebase ? 2 : 1);
        expect(failed.receipts[0]).toBe(f.workspace.receipts[0]);
        if (rebase) {
          expect(failed.receipts[1]).toBe(f.workspace.receipts[1]);
          expect(failed.receipts[1]).toMatchObject({
            ownerId: hidden!.id,
            auditRows: 2,
            reason: 'explicit',
          });
          expect(f.images.filter(({ kind }) => kind === 'commit').at(-1)?.durable).toEqual(b);
        }
        const durable = rebase ? b : p;
        expect(f.pending()).toEqual(durable);
        expect(f.committed()).toEqual(durable);
        const calls = [...f.workspace.calls];
        time.advance(tick.target + 180_000);
        expect(await run.replyConsole(hidden!, tick)).toBe(failed);
        expect(() => run.replyConsole(hidden!, stop)).toThrow('Reused');
        expect(() => run.replyConsole(parent, exit)).toThrow('Stale');
        expect(f.workspace.calls).toEqual(calls);
        bindTransactionGuard(f.db);
        const next = f.tx.borrow('independent verification of clean use-right');
        if (next.kind !== 'owned')
          throw Error('Fault leaked a borrow or left the coordinator fenced');
        expect(f.tx.retire(next.owner)).toMatchObject({ kind: 'returned' });
        expect(f.pending()).toEqual(durable);
        expect(f.committed()).toEqual(durable);
      } finally {
        unbind?.();
        bindTransactionGuard(f.db);
        await f.close();
      }
    },
  );

  test.each([
    [
      'locked data',
      "Object.defineProperty(globalThis,'instance',{value:null,writable:false,configurable:false});",
    ],
    [
      'locked accessor',
      "Object.defineProperty(globalThis,'instance',{configurable:false,set(){session.setAttribute('HOOK','called');}});",
    ],
    ['nonextensible global', 'Object.preventExtensions(globalThis);'],
  ])(
    `9c r1 ${route}: %s is a terminal D16 refusal before guest tick, and stays editable`,
    async (_label, binding) => {
      const time = clock();
      const script = `
      const n=Number(instance.getVariant('n'))+1;
      instance.setVariant('n',n);
      session.setAttribute('COUNT',String(n));
      if(n===1) {
        ${updateBorrowed(1, 'P')} instance.commit();
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        ${binding}
      } else { instance.commit(); }
    `;
      const f = borrowedXf000Fixture(route, script, '', '', 'XF000', {
        root: timerOption,
        clock: time,
      });
      try {
        const run = f.run();
        const offer = consoleOffer(await run.start());
        const armed = consoleOffer(await run.replyConsole(offer, scheduleStart));
        const first = due(armed);
        time.advance(first.target + 1);
        const next = consoleOffer(await run.replyConsole(armed, first));
        const p = prefix(f);
        edits(p, f.pending(), 'A');
        expect(f.committed()).toEqual(p);
        const input = due(next);
        time.advance(input.target + 1);
        const outcome = await run.replyConsole(next, input);
        expect(outcome).toMatchObject({
          kind: 'failed',
          error: { message: expect.stringContaining('D16(a)') },
          diagnostics: [],
        });
        if (outcome.kind === 'failed') expect(isTerminalHostError(outcome.error)).toBe(true);
        expect(f.session.attributes).toEqual({ COUNT: '1' });
        expect(run.consoleOffers()).toEqual([]);
        expect(f.workspace.borrowers()).toEqual({ active: [], parked: [] });
        expect(f.pending()).toEqual(p);
        expect(f.committed()).toEqual(p);
        expect(settlements(f)).toEqual(['commit', 'rebase', 'discard']);
        expect(outcome.receipts).toEqual(f.workspace.receipts);
        expect(await run.replyConsole(next, input)).toBe(outcome);
        const draft = f.store.application(f.id);
        const authored = draft.definition.documents[0]!.functions.find(
          ({ id }) => id === borrowedIds.root,
        )!.scripts[0]!;
        expect(authored.text).toContain(binding);
        authored.text += '\n// This runtime refusal does not block saving an edit.';
        const saved = f.store.saveApplication(f.id, draft.revision, draft.definition);
        expect(saved.revision).toBe(draft.revision + 1);
      } finally {
        await f.close();
      }
    },
  );

  test(`9c ${route}: Stop and one-shot keep a visible modal; cancel rearms, but task catch closes`, async () => {
    const time = clock();
    const f = borrowedXf000Fixture(
      route,
      `
      ${updateBorrowed(1, 'P')} instance.commit();
      const child=session.executeFunction('${borrowedIds.child}',null);
      instance.returnMap.put('CHILD',child.get('RETURN_CODE'));
      session.setAttribute('PARENT',note(1)+':'+note(2));
      ${borrowedRead}
    `,
      `
      const n=(instance.getVariant('n')||0)+1;
      instance.setVariant('n',n);
      session.setAttribute('TICK',String(n));
      if(n===1) { ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)} }
      if(n===3) { ${insertBorrowed(3, 'C')} throw Error('later task exception'); }
      instance.cancelWithMessage('continue and rearm');
    `,
      '',
      'XF000',
      { child: timerOption, clock: time },
    );
    try {
      const run = f.run();
      let offer = consoleOffer(await run.start());
      const p = prefix(f);
      offer = consoleOffer(await run.replyConsole(offer, { ...scheduleStart, repeat: false }));
      let tick = due(offer);
      time.advance(tick.target);
      offer = consoleOffer(await run.replyConsole(offer, tick));
      expect(offer).toMatchObject({ visible: true, canStart: true, schedule: { armed: false } });
      const a = f.pending();
      edits(p, a, 'A', borrowedIds.child);
      expect(f.session.attributes).toEqual({ TICK: '1' });
      const armed = consoleOffer(await run.replyConsole(offer, { ...scheduleStart, repeat: true }));
      const stopped = await run.replyConsole(armed, stop);
      expect(await run.replyConsole(armed, stop)).toBe(stopped);
      offer = consoleOffer(stopped);
      expect(offer).toMatchObject({ visible: true, canStart: true, schedule: { armed: false } });
      expect(f.pending()).toEqual(a);
      expect(f.committed()).toEqual(p);
      expect(settlements(f)).toEqual(['commit', 'rebase']);
      expect(f.session.attributes).toEqual({ TICK: '1' });
      expect(() => run.replyConsole(armed, due(armed))).toThrow('Reused');
      offer = consoleOffer(await run.replyConsole(offer, scheduleStart));
      expect(() => run.replyConsole(offer, due(armed))).toThrow('early or stale');
      tick = due(offer);
      time.advance(tick.target);
      offer = consoleOffer(await run.replyConsole(offer, tick));
      expect(offer.lines.at(-2)).toContain('continue and rearm');
      expect(f.pending()).toEqual(a);
      tick = due(offer);
      time.advance(tick.target);
      const result = await run.replyConsole(offer, tick);
      expect(result).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: '00', CHILD: '99' } },
        diagnostics: [expect.stringContaining('later task exception')],
      });
      expect(run.consoleOffers()).toEqual([]);
      expect(await run.replyConsole(offer, tick)).toBe(result);
      expect(f.session.attributes).toEqual({ TICK: '3', PARENT: 'P:seed 2' });
      expect(settlements(f)).toEqual(['commit', 'rebase', 'rewind', 'rewind']);
      const rewinds = f.images.filter(({ kind }) => kind === 'rewind');
      expect(rewinds[0]!.before.rows).toEqual([...a.rows, { ID: 3, NOTE: 'C' }]);
      expect(borrowedAuditDelta(a, rewinds[0]!.before)).toEqual([
        borrowedAuditEntry('insert', 3, null, 'C', borrowedIds.child),
      ]);
      expect(borrowedVersionTokens(rewinds[0]!.before)).toEqual({
        ...borrowedVersionTokens(a),
        '["3"]': expect.any(String),
      });
      expect(rewinds.map(({ after }) => after)).toEqual([p, p]);
      expect(f.pending()).toEqual(p);
      expect(f.committed()).toEqual(p);
      expect(result.receipts).toEqual(f.workspace.receipts);
    } finally {
      await f.close();
    }
  });

  test.each([
    { target: 'MENU', prior: false },
    { target: 'MENU', prior: true },
    { target: 'OTHER', prior: false },
    { target: borrowedIds.root, prior: false },
  ])(
    `9c ${route}: route $target using the old latch (prior=$prior) before latching child99`,
    async ({ prior, target }) => {
      const time = clock();
      const f = borrowedXf000Fixture(
        route,
        `
      ${updateBorrowed(1, 'P')} instance.commit();
      ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
      ${prior ? "instance.cancelWithMessage('prior');" : ''}
      const old=instance.returnMap;
      instance.callFunction('${borrowedIds.child}');
      session.setAttribute('ROUTE',note(1)+':'+note(2)+':'+instance.returnMap.get('RETURN_CODE'));
      ${insertBorrowed(3, 'B')}
      instance.returnMap.put('ADOPTED',instance.returnMap!==old);
      instance.returnMap.put('RETURN_CODE','00');
      ${borrowedRead}
    `,
        `instance.returnMap.put('RETURN_CODE','99'); instance.returnMap.put('RETURN_TO',${JSON.stringify(target)});`,
        '',
        'XF110',
        { root: timerOption, clock: time },
      );
      try {
        const run = f.run();
        const offered = consoleOffer(await run.start());
        const armed = consoleOffer(
          await run.replyConsole(offered, { ...scheduleStart, repeat: false }),
        );
        const tick = due(armed);
        time.advance(tick.target);
        const outcome = await run.replyConsole(armed, tick);
        const p = prefix(f),
          self = target === borrowedIds.root;
        expect(f.session.attributes.ROUTE).toBe(prior ? 'P:seed 2:99' : 'A:missing:99');
        const child = f.images.find(({ kind }) => kind === 'returnBorrow')!;
        edits(p, child.before, 'A');
        expect(child.durable).toEqual(p);
        const b = f.pending(),
          base = prior ? p : child.before;
        expect(b.rows).toEqual([...base.rows, { ID: 3, NOTE: 'B' }]);
        expect(b.audit.slice(0, base.audit.length)).toEqual(base.audit);
        expect(borrowedAuditDelta(base, b)).toEqual([borrowedAuditEntry('insert', 3, null, 'B')]);
        expect(borrowedVersionTokens(b)).toEqual({
          ...borrowedVersionTokens(base),
          '["3"]': expect.any(String),
        });
        expect(f.committed()).toEqual(p);
        expect(settlements(f)).toEqual(['commit', 'rebase', ...(prior ? ['rewind'] : [])]);
        const returned = self ? await run.replyConsole(consoleOffer(outcome), exit) : outcome;
        if (returned.kind !== 'returned') throw Error('Expected the modal return');
        expect(returned.result.returnMap).toEqual({
          ADOPTED: true,
          RETURN_CODE: self ? '99' : '00',
          ...(self ? {} : { RETURN_TO: target }),
        });
        expect(f.pending()).toEqual(self ? p : b); // Handoff is not a second close.
        expect(f.committed()).toEqual(p);
        expect(settlements(f)).toEqual(['commit', 'rebase', ...(prior || self ? ['rewind'] : [])]);
        expect(returned.receipts).toEqual(f.workspace.receipts);
      } finally {
        await f.close();
      }
    },
  );
}
