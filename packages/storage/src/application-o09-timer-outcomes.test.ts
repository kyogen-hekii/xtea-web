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
