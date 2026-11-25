import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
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
import { physicalTable, quoteIdentifier as q } from './application-store';
import type { BorrowedXf000Outcome } from './application-execution';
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
        Object.defineProperty(globalThis,'instance',{configurable:true,get(){throw Error('guest binding getter');}});
      } else {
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
