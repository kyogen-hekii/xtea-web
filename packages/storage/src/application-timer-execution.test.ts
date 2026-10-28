import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  newTable,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';

function setup(
  script: string,
  option = 'REPEAT(00:00,23:59,60)',
  change?: (model: ReturnType<typeof executionFixture>) => void,
) {
  let now = Date.parse('2028-01-15T12:00:10.000Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'xtea-timer-')),
    undefined,
    {},
    () => now,
  );
  const id = store.create({ name: 'Scheduled owner' }).id;
  const model = executionFixture('Scheduled');
  model.root.attributes.TimerOption = option;
  model.root.attributes.TimerMessage = 'Scheduled work';
  model.root.scripts[0]!.text = script.replaceAll('$TABLE', model.table.id);
  change?.(model);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const start = (requestId = randomUUID(), parameters: ScriptParameters = { ARG: 'original' }) =>
    store.startExecution(
      id,
      model.root.id,
      { requestId, definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, choice: number, values: ScriptParameters = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  const arm = (
    state: ExecutionState,
    overrides: Partial<{
      time: string;
      repeat: boolean;
      runNow: boolean;
      runOnOffDays: boolean;
    }> = {},
  ) =>
    reply(state, 0, {
      time: option,
      repeat: true,
      runNow: false,
      runOnOffDays: true,
      ...overrides,
    });
  const tick = async (state: ExecutionState) => {
    const schedule = state.console!.schedule!;
    now = schedule.target!;
    const result = reply(state, 2, { generation: schedule.generation, target: schedule.target });
    now += 1;
    return result;
  };
  const rows = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT ID FROM ' +
            quoteIdentifier(physicalTable(db, model.document.id, model.table.id)) +
            ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  return {
    store,
    id,
    model,
    start,
    reply,
    arm,
    tick,
    rows,
    setNow: (value: number) => {
      now = value;
    },
  };
}

test('R02 C2.18/C2.19/C2.22: serial ticks retain the guest instance, globals and Map aliases while lexical declarations are fresh', async () => {
  const f = setup(`
    var count=Number(instance.getVariant('count')||0)+1;instance.setVariant('count',count);
    var observed=typeof marker==='undefined'?'missing':marker;
    let fresh=3;const factor=2;
    if(count===1){ if(observed!=='missing') throw Error('initial marker'); var marker='previous';instance.parmMap.put('HELD',instance.returnMap);instance.parmMap.put('P','changed');instance.parmMap.put('RETURN_MESSAGE','argument survives');instance.returnMap.put('RETURN_MESSAGE','once'); }
    else { if(observed!=='previous'||marker!=='previous'||fresh*factor!==6||instance.parmMap.get('P')!=='changed'||instance.parmMap.get('RETURN_MESSAGE')!=='argument survives'||instance.parmMap.get('HELD')!==instance.returnMap||instance.returnMap.containsKey('RETURN_MESSAGE')) throw Error('lost retained state'); instance.returnMap.put('RESULT',count); }
  `);
  const first = await f.start();
  expect(first.status, first.error).toBe('waiting');
  const armed = await f.arm(first);
  expect(armed.console?.schedule?.armed).toBe(true);
  const one = await f.tick(armed);
  expect(one.status, one.error).toBe('waiting');
  expect(one.console?.schedule?.armed).toBe(true);
  expect(one.console!.lines.join('\n').match(/once/g)).toHaveLength(1);
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  expect(two.console!.lines.join('\n').match(/once/g)).toHaveLength(1);
  const stopped = await f.store.stopTimer(f.id, two.id, two.console!.schedule!.generation, 'owner');
  expect(stopped.console!.schedule!.armed).toBe(false);
  const text = stopped.console!.lines.join('\n');
  expect(text.indexOf('次回の実行予定')).toBeLessThan(text.indexOf('処理を開始'));
  expect(text.indexOf('処理を開始')).toBeLessThan(text.indexOf('once'));
  expect(text.lastIndexOf('処理は正常に完了')).toBeLessThan(text.lastIndexOf('タイマーを停止'));
  const done = await f.reply(stopped, 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RESULT).toBe(2);
});

test('R02 C2.22: repeated evaluation retains strict-mode directives after declaration hoisting', async () => {
  const f = setup(`
    'use strict'; function strictProbe(){return this===undefined;}
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    let local=n;if(!strictProbe()||local!==n) throw Error('strict mode lost');instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  const stopped = await f.store.stopTimer(
    f.id,
    first.id,
    two.console!.schedule!.generation,
    'owner',
  );
  expect((await f.reply(stopped, 1)).result?.N).toBe(2);
});

test('R02 C2.19: retained declarations coexist with global intrinsics and rebound host APIs', async () => {
  const f = setup(`
    var Date;var eval;var instance;var session;
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(typeof Date!=='function'||typeof session.getToday!=='function')throw Error('missing global');
    if(n===1){if(typeof eval!=='function')throw Error('missing eval');eval=function(){return 'retained';};}
    else if(eval()!=='retained')throw Error('lost eval');
    instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  const stopped = await f.store.stopTimer(
    f.id,
    first.id,
    two.console!.schedule!.generation,
    'owner',
  );
  expect((await f.reply(stopped, 1)).result?.N).toBe(2);
});

test('R02 C2.18: an adopted child Map and held old/live aliases survive the next tick', async () => {
  const f = setup(
    `
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){instance.parmMap.put('OLD',instance.returnMap);instance.callFunction('Scheduled_Child');instance.parmMap.put('ADOPTED',instance.returnMap);}
    else {var p=instance.parmMap,r=instance.returnMap;if(p.get('ADOPTED')!==r||p.get('OLD')===r||r.get('CHILD')!=='child'||p.get('MUTATED')!=='yes') throw Error('lost adopted identity');r.put('DONE',true);}
  `,
    undefined,
    (model) => {
      model.child.scripts[0]!.text =
        "instance.parmMap.put('MUTATED','yes');instance.returnMap.put('CHILD','child');";
    },
  );
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  const stopped = await f.store.stopTimer(f.id, two.id, two.console!.schedule!.generation, 'owner');
  expect((await f.reply(stopped, 1)).result?.DONE).toBe(true);
});

test('R02 C1.9/C2.4/C2.13: validate before arming, reject early or stale ticks, Stop and restart edited settings', async () => {
  const f = setup("instance.returnMap.put('RAN','yes');");
  const first = await f.start();
  expect(() => f.arm(first, { time: 'LIST(12:00,09:00)' })).toThrow('TimerOption');
  expect(f.store.executionState(f.id, first.id, 'owner').pending?.stepId).toBe(
    first.pending?.stepId,
  );
  expect(() => f.arm(first, { runOnOffDays: false })).toThrow('CalendarTable');
  const armed = await f.arm(first);
  const schedule = armed.console!.schedule!;
  expect(schedule.armed).toBe(true);
  expect(schedule.target!).toBeGreaterThan(schedule.serverNow);
  expect(() =>
    f.reply(armed, 2, { generation: schedule.generation, target: schedule.target }),
  ).toThrow('予定時刻前');
  expect(() => f.store.endApplicationSession(f.id, 'owner')).toThrow('実行中');
  expect(() => f.store.executionState(f.id, first.id, 'other')).toThrow('見つかりません');
  expect(() =>
    f.store.replyExecution(
      f.id,
      first.id,
      { stepId: armed.pending!.stepId, cancel: false, choice: 1, values: {} },
      'other',
    ),
  ).toThrow('見つかりません');
  expect(() => f.store.stopTimer(f.id, first.id, schedule.generation, 'other')).toThrow(
    '見つかりません',
  );
  expect(() => f.store.renewTimer(f.id, first.id, schedule.generation, 'other')).toThrow(
    '見つかりません',
  );
  expect(() => f.store.renewTimer(f.id, first.id, schedule.generation + 1, 'owner')).toThrow(
    '世代',
  );
  const stopped = await f.store.stopTimer(f.id, first.id, schedule.generation, 'owner');
  expect(stopped.console!.schedule!.armed).toBe(false);
  expect(stopped.console!.schedule!.generation).toBeGreaterThan(schedule.generation);
  expect(() =>
    f.reply(armed, 2, { generation: schedule.generation, target: schedule.target }),
  ).toThrow();
  const restarted = await f.arm(stopped, { time: 'REPEAT(00:00,23:59,120)' });
  expect(restarted.console!.schedule!.time).toBe('REPEAT(00:00,23:59,120)');
  expect(restarted.console!.schedule!.target).not.toBe(schedule.target);
  expect(restarted.console!.schedule!.generation).toBeGreaterThan(
    stopped.console!.schedule!.generation,
  );
  const ran = await f.tick(restarted);
  expect(ran.status, ran.error).toBe('waiting');
  const stoppedAgain = await f.store.stopTimer(
    f.id,
    ran.id,
    ran.console!.schedule!.generation,
    'owner',
  );
  expect(() => f.store.endApplicationSession(f.id, 'owner')).toThrow('実行中');
  expect((await f.reply(stoppedAgain, 1)).result?.RAN).toBe('yes');
  f.store.endApplicationSession(f.id, 'owner');
  expect(f.store.activeApplication(f.id, 'owner').execution).toBeUndefined();
  expect(
    f.store.application(f.id).definition.documents[0]!.functions[0]!.attributes.TimerOption,
  ).toBe('REPEAT(00:00,23:59,60)');
});

test('R02 C2.5–C2.9: actual arming and serial rearm follow single, LIST, REPEAT and combined targets', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    for (const [option, now, expected] of [
      ['12:00', '2028-01-15T11:00:00Z', '2028-01-15T12:00:00Z'],
      ['12:00', '2028-01-15T13:00:00Z', '2028-01-16T12:00:00Z'],
      ['12:00', '2028-01-15T12:00:00Z', '2028-01-16T12:00:00Z'],
      ['LIST(08:00,12:00,18:00)', '2028-01-15T11:00:00Z', '2028-01-15T12:00:00Z'],
      ['LIST(08:00,12:00,18:00)', '2028-01-15T19:00:00Z', '2028-01-16T08:00:00Z'],
      ['REPEAT(09:00,09:10,300)', '2028-01-15T08:59:00Z', '2028-01-15T09:00:00Z'],
      ['REPEAT(09:00,09:10,0.125)', '2028-01-15T09:00:00.001Z', '2028-01-15T09:00:00.125Z'],
    ]) {
      const f = setup("instance.returnMap.put('RAN',true);", option);
      f.setNow(Date.parse(now!));
      const first = await f.start();
      const armed = await f.arm(first);
      expect(new Date(armed.console!.schedule!.target!).toISOString()).toBe(
        new Date(expected!).toISOString(),
      );
      expect(armed.console!.executed).toBe(false);
      const one = await f.tick(armed);
      expect(one.console!.executed).toBe(true);
      const stopped = await f.store.stopTimer(
        f.id,
        first.id,
        one.console!.schedule!.generation,
        'owner',
      );
      expect((await f.reply(stopped, 1)).result?.RAN).toBe(true);
    }
    const f = setup(
      "var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);instance.returnMap.put('N',n);",
      'LIST(09:05,09:07) REPEAT(09:00,09:10,300)',
    );
    f.setNow(Date.parse('2028-01-15T09:04:00Z'));
    const first = await f.start();
    const armed = await f.arm(first);
    expect(new Date(armed.console!.schedule!.target!).toISOString()).toBe(
      '2028-01-15T09:05:00.000Z',
    );
    const one = await f.tick(armed);
    expect(new Date(one.console!.schedule!.target!).toISOString()).toBe('2028-01-15T09:07:00.000Z');
    const two = await f.tick(one);
    expect(new Date(two.console!.schedule!.target!).toISOString()).toBe('2028-01-15T09:10:00.000Z');
    const three = await f.tick(two);
    expect(new Date(three.console!.schedule!.target!).toISOString()).toBe(
      '2028-01-16T09:00:00.000Z',
    );
    const four = await f.tick(three);
    expect(new Date(four.console!.schedule!.target!).toISOString()).toBe(
      '2028-01-16T09:05:00.000Z',
    );
    const stopped = await f.store.stopTimer(
      f.id,
      first.id,
      four.console!.schedule!.generation,
      'owner',
    );
    expect((await f.reply(stopped, 1)).result?.N).toBe(4);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('R02 C2.15–C2.17: server-zone scheduling uses the standard calendar date snapshot for the session', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const f = setup("instance.returnMap.put('RAN',true);", '09:00', (model) => {
      const calendar = newTable('Calendar', 'Calendar');
      calendar.fields = [
        { ...newField('KBCALENDAR', 'Calendar'), type: 'CHAR', size: 2, nullable: false },
        { ...newField('DTOFF', 'Date'), type: 'DATE', size: 10, nullable: false },
      ];
      calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
      model.document.tables.push(calendar);
      model.document.functions.push(newFunction('CalendarEdit', calendar, 'XF200'));
      model.document.attributes.CalendarTable = calendar.id;
    });
    const holiday = (date: string) => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        db.prepare(
          'INSERT INTO ' +
            quoteIdentifier(physicalTable(db, f.model.document.id, 'Calendar')) +
            ' (KBCALENDAR,DTOFF) VALUES (?,?)',
        ).run('00', date);
      } finally {
        db.close();
      }
    };
    f.setNow(Date.parse('2028-02-28T10:00:00Z'));
    const empty = await f.start();
    expect(() => f.arm(empty, { time: 'LIST(12:00,09:00)', runOnOffDays: false })).toThrow(
      'TimerOption',
    );
    expect(f.store.executionState(f.id, empty.id, 'owner').pending?.stepId).toBe(
      empty.pending?.stepId,
    );
    const corrected = await f.arm(empty, { time: 'LIST(09:00,12:00)', runOnOffDays: false });
    expect(new Date(corrected.console!.schedule!.target!).toISOString()).toBe(
      '2028-02-28T12:00:00.000Z',
    );
    const correctedStop = await f.store.stopTimer(
      f.id,
      empty.id,
      corrected.console!.schedule!.generation,
      'owner',
    );
    await f.reply(correctedStop, 1);
    f.store.endApplicationSession(f.id, 'owner');
    holiday('2028-02-29');
    const first = await f.start();
    expect(first.console!.timeZone).toBe('UTC');
    const armed = await f.arm(first, { runOnOffDays: false });
    expect(new Date(armed.console!.schedule!.target!).toISOString()).toBe(
      '2028-03-01T09:00:00.000Z',
    );
    holiday('2028-03-01');
    const stopped = await f.store.stopTimer(
      f.id,
      first.id,
      armed.console!.schedule!.generation,
      'owner',
    );
    const sameSession = await f.arm(stopped, { runOnOffDays: false });
    expect(new Date(sameSession.console!.schedule!.target!).toISOString()).toBe(
      '2028-03-01T09:00:00.000Z',
    );
    const stoppedAgain = await f.store.stopTimer(
      f.id,
      first.id,
      sameSession.console!.schedule!.generation,
      'owner',
    );
    await f.reply(stoppedAgain, 1);
    f.store.endApplicationSession(f.id, 'owner');
    const fresh = await f.start();
    const next = await f.arm(fresh, { runOnOffDays: false });
    expect(new Date(next.console!.schedule!.target!).toISOString()).toBe(
      '2028-03-02T09:00:00.000Z',
    );
    const bypass = await f.store.stopTimer(
      f.id,
      fresh.id,
      next.console!.schedule!.generation,
      'owner',
    );
    const offDays = await f.arm(bypass, { runOnOffDays: true });
    expect(new Date(offDays.console!.schedule!.target!).toISOString()).toBe(
      '2028-02-29T09:00:00.000Z',
    );
    const end = await f.store.stopTimer(
      f.id,
      fresh.id,
      offDays.console!.schedule!.generation,
      'owner',
    );
    await f.reply(end, 1);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('R02 C2.17: armed targets use the server zone through a DST gap and overlap', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    for (const [option, now, expected] of [
      ['02:30', '2028-03-12T06:00:00Z', '2028-03-12T07:30:00.000Z'],
      ['01:30', '2028-11-05T04:00:00Z', '2028-11-05T05:30:00.000Z'],
    ]) {
      const f = setup('', option);
      f.setNow(Date.parse(now!));
      const first = await f.start();
      expect(first.console!.timeZone).toBe('America/New_York');
      const armed = await f.arm(first);
      expect(new Date(armed.console!.schedule!.target!).toISOString()).toBe(expected);
      const stopped = await f.store.stopTimer(
        f.id,
        first.id,
        armed.console!.schedule!.generation,
        'owner',
      );
      await f.reply(stopped, 1);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('R02 C2.11: an unchecked Repeat performs one tick and returns to an editable idle console', async () => {
  const f = setup("instance.returnMap.put('COUNT',1);");
  const first = await f.start();
  const armed = await f.arm(first, { repeat: false });
  const after = await f.tick(armed);
  expect(after.console!.schedule).toMatchObject({ armed: false, repeat: false, target: undefined });
  expect(after.console!.executed).toBe(true);
  expect((await f.reply(after, 1)).result?.COUNT).toBe(1);
});

test('R02 C2.14/C2.21: Stop while a tick waits in a dialog preserves that tick but fences rearm and restart retains the instance', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){ var d=session.getOptionDialog();d.addOption('Continue');d.request('Held tick'); }
    instance.returnMap.put('COUNT',n);
  `);
  const first = await f.start();
  const armed = await f.arm(first);
  const waiting = await f.tick(armed);
  expect(waiting.pending?.dialog.kind).toBe('option');
  expect(() =>
    f.store.renewTimer(f.id, waiting.id, waiting.console!.schedule!.generation, 'owner'),
  ).toThrow('待機状態');
  const stopped = await f.store.stopTimer(
    f.id,
    waiting.id,
    waiting.console!.schedule!.generation,
    'owner',
  );
  expect(stopped.pending?.stepId).toBe(waiting.pending?.stepId);
  expect(stopped.console!.schedule!.armed).toBe(false);
  const idle = await f.reply(stopped, 0);
  expect(idle.pending?.dialog.kind).toBe('timerConsole');
  expect(idle.console!.schedule!.armed).toBe(false);
  const restarted = await f.arm(idle);
  const second = await f.tick(restarted);
  const doneStop = await f.store.stopTimer(
    f.id,
    second.id,
    second.console!.schedule!.generation,
    'owner',
  );
  expect((await f.reply(doneStop, 1)).result?.COUNT).toBe(2);
});

test('R02 C2.10: an elapsed interval during a held tick does not overlap or replay missed targets', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){var d=session.getOptionDialog();d.addOption('Continue');d.request('Long tick');}
    instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  const armed = await f.arm(first);
  const waiting = await f.tick(armed);
  const late = armed.console!.schedule!.target! + 15 * 60000 + 1;
  f.setNow(late);
  const duplicate = await f.reply(armed, 2, {
    generation: armed.console!.schedule!.generation,
    target: armed.console!.schedule!.target,
  });
  expect(duplicate.pending?.stepId).toBe(waiting.pending?.stepId);
  const reply = f.reply(waiting, 0);
  expect(f.reply(waiting, 0)).toBe(reply);
  const done = await reply;
  expect(await f.reply(waiting, 0)).toEqual(done);
  expect(done.console!.schedule!.target!).toBeGreaterThan(late);
  expect(done.console!.schedule!.target!).toBeLessThanOrEqual(late + 60000);
  const next = await f.tick(done);
  const stopped = await f.store.stopTimer(
    f.id,
    first.id,
    next.console!.schedule!.generation,
    'owner',
  );
  expect((await f.reply(stopped, 1)).result?.N).toBe(2);
});

test('R02 C2.14: aborting the owner fences an already offered wake', async () => {
  const f = setup("instance.returnMap.put('RAN',true);");
  const first = await f.start();
  const armed = await f.arm(first);
  const schedule = armed.console!.schedule!;
  const cancelled = await f.store.cancelExecution(f.id, first.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.console!.schedule!.armed).toBe(false);
  f.setNow(schedule.target! + 1);
  expect(() =>
    f.reply(armed, 2, { generation: schedule.generation, target: schedule.target }),
  ).toThrow();
});

test('R02 C4.11: concurrent and replayed due replies execute one serial tick', async () => {
  const f = setup(
    "var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);instance.returnMap.put('N',n);",
  );
  const requestId = randomUUID();
  const first = await f.start(requestId);
  expect((await f.start(requestId)).pending?.stepId).toBe(first.pending?.stepId);
  expect(() => f.start(requestId, { ARG: 'changed' })).toThrow('異なる処理');
  const armed = await f.arm(first);
  const schedule = armed.console!.schedule!;
  f.setNow(schedule.target!);
  const a = f.reply(armed, 2, { generation: schedule.generation, target: schedule.target });
  const b = f.reply(armed, 2, { generation: schedule.generation, target: schedule.target });
  expect(a).toBe(b);
  f.setNow(schedule.target! + 1);
  const one = await a;
  expect(await b).toEqual(one);
  const stopped = await f.store.stopTimer(
    f.id,
    first.id,
    one.console!.schedule!.generation,
    'owner',
  );
  // Stop accepted a newer idle step; a retired completed tick cannot replay.
  expect(() =>
    f.reply(armed, 2, {
      generation: schedule.generation,
      target: schedule.target,
    }),
  ).toThrow('終了');
  expect((await f.reply(stopped, 1)).result?.N).toBe(1);
});

test('R02 C4.9/C4.13: a live heartbeat permits a long target to run; no heartbeat later expires it', async () => {
  const f = setup(
    "instance.setStatusMessage('lease fired');instance.returnMap.put('N',1);",
    'REPEAT(00:00,23:59,3600)',
  );
  vi.useFakeTimers();
  try {
    const first = await f.start();
    const armed = await f.arm(first);
    const generation = armed.console!.schedule!.generation;
    expect(armed.console!.schedule!.target! - armed.console!.schedule!.serverNow).toBeGreaterThan(
      300000,
    );
    f.setNow(armed.console!.schedule!.serverNow + 60000);
    expect(f.store.activeApplication(f.id, 'owner').execution!.console!.schedule!.serverNow).toBe(
      armed.console!.schedule!.serverNow + 60000,
    );
    await vi.advanceTimersByTimeAsync(240000);
    expect(f.store.renewTimer(f.id, first.id, generation, 'owner').console!.schedule!.armed).toBe(
      true,
    );
    await vi.advanceTimersByTimeAsync(240000);
    expect(f.store.executionState(f.id, first.id, 'owner').status).toBe('waiting');
    const one = await f.tick(armed);
    expect(one.console!.lines.join('\n')).toContain('lease fired');
    expect(one.console!.schedule!.armed).toBe(true);
    await vi.advanceTimersByTimeAsync(300001);
    const expired = f.store.executionState(f.id, first.id, 'owner');
    expect(expired.status).toBe('cancelled');
    expect(expired.console!.schedule!.armed).toBe(false);
    expect(expired.error).toContain('有効時間');
  } finally {
    vi.useRealTimers();
  }
});

test('R02 C4.5: time armed before a tick is not deducted from the child-input deadline', async () => {
  const f = setup(
    "var d=session.getOptionDialog();d.addOption('Continue');d.request('Timed child');",
  );
  vi.useFakeTimers();
  try {
    const first = await f.start();
    const armed = await f.arm(first);
    await vi.advanceTimersByTimeAsync(240000);
    const child = await f.tick(armed);
    expect(child.pending?.dialog.kind).toBe('option');
    await vi.advanceTimersByTimeAsync(299999);
    expect(f.store.executionState(f.id, first.id, 'owner').pending?.stepId).toBe(
      child.pending?.stepId,
    );
    await vi.advanceTimersByTimeAsync(2);
    expect(f.store.executionState(f.id, first.id, 'owner').status).toBe('cancelled');
  } finally {
    vi.useRealTimers();
  }
});

test('R02 C4.1/C3.5: normal 99 remains sticky across ticks and the prior message is consumed only once', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE','first error');}
    else {if(instance.returnMap.get('RETURN_CODE')!=='99'||instance.returnMap.containsKey('RETURN_MESSAGE')) throw Error('message or code reset');instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('LATER',n);}
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  expect(one.console!.lines.join('\n').match(/first error/g)).toHaveLength(1);
  const two = await f.tick(one);
  expect(two.console!.lines.join('\n').match(/first error/g)).toHaveLength(1);
  expect(two.console!.schedule!.armed).toBe(true);
  const stopped = await f.store.stopTimer(f.id, two.id, two.console!.schedule!.generation, 'owner');
  expect((await f.reply(stopped, 1)).result).toMatchObject({ RETURN_CODE: '99', LATER: 2 });
});

for (const code of ['00', '99'])
  test(`R02 C5.3 ${code}: an uncommitted first tick rolls back and cannot rearm`, async () => {
    const f = setup(
      `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.returnMap.put('RETURN_CODE','${code}');`,
    );
    const first = await f.start();
    const failed = await f.tick(await f.arm(first));
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('未確定');
    expect(failed.console!.schedule!.armed).toBe(false);
    expect(failed.console!.schedule!.target).toBeUndefined();
    expect(f.rows()).toEqual([]);
    expect(failed.pending).toBeUndefined();
  });

test('R02 C4.14: each tick gets its own API budget and an over-budget third tick stops', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    for(var i=0;i<(n===3?11000:6000);i++) session.getToday();
    instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  expect(one.status, one.error).toBe('waiting');
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  const failed = await f.tick(two);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('上限');
  expect(failed.console!.schedule!.armed).toBe(false);
}, 20000);

test('R02 C5.3: an uncommitted session-attribute tail is rejected while the previous explicit checkpoint remains', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    session.setAttribute('Count',String(n));if(n===1) instance.commit();
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.Count).toBe('1');
  const failed = await f.tick(one);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定');
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.Count).toBe('1');
});

for (const invalid of [
  "instance.returnMap.remove('RETURN_CODE')",
  "instance.returnMap.put('RETURN_CODE',null)",
  "instance.returnMap.put('RETURN_CODE',{})",
])
  test(
    'R02 C5.8: invalid return code stops a repeat after preserving an earlier checkpoint: ' +
      invalid,
    async () => {
      const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();
    if(n===1) instance.commit(); else { ${invalid}; }
  `);
      const first = await f.start();
      const one = await f.tick(await f.arm(first));
      const failed = await f.tick(one);
      expect(failed.status).toBe('failed');
      expect(failed.error).toContain('RETURN_CODE');
      expect(failed.console!.schedule!.armed).toBe(false);
      expect(f.rows()).toEqual([{ ID: 1 }]);
    },
  );

test('R02 C5.2: parent and child writes share a tick transaction and roll back together', async () => {
  const f = setup(
    `
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n===1?1:3);op.setValueOf('COUNT',1);op.execute();
    if(n===1) instance.commit(); else {instance.callFunction('Scheduled_Child');instance.rollback();}
  `,
    undefined,
    (model) => {
      model.child.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${model.table.id}');op.setValueOf('ID',2);op.setValueOf('COUNT',1);op.execute();`;
    },
  );
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  const two = await f.tick(one);
  expect(two.status, two.error).toBe('waiting');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const stopped = await f.store.stopTimer(f.id, two.id, two.console!.schedule!.generation, 'owner');
  expect((await f.reply(stopped, 1)).status).toBe('completed');
});

for (const code of [0, 99])
  test(`R02 C5.9/C5.10: numeric code ${code}, empty message and live alias remain across ticks`, async () => {
    const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){instance.returnMap.put('RETURN_CODE',${code});instance.returnMap.put('RETURN_MESSAGE','');instance.parmMap.put('ALIAS',instance.returnMap);}
    else {instance.returnMap.put('CHANGED','yes');if(instance.parmMap.get('ALIAS').get('CHANGED')!=='yes')throw Error('alias stale');}
  `);
    const first = await f.start();
    const one = await f.tick(await f.arm(first));
    expect(one.console!.lines.join('\n')).toContain('処理は正常に完了しました');
    const two = await f.tick(one);
    expect(two.console!.schedule!.armed).toBe(true);
    const stopped = await f.store.stopTimer(
      f.id,
      two.id,
      two.console!.schedule!.generation,
      'owner',
    );
    expect((await f.reply(stopped, 1)).result).toMatchObject({
      RETURN_CODE: code,
      RETURN_MESSAGE: '',
      CHANGED: 'yes',
    });
  });

test.each(['empty', 'absent'] as const)(
  'RV-R02-C-02: %s scheduled Script retains an argument RETURN_MESSAGE across ticks',
  async (script) => {
    const f = setup('', undefined, (model) => {
      if (script === 'absent') model.root.scripts = [];
    });
    const first = await f.start(randomUUID(), { RETURN_MESSAGE: 'keep' });
    const one = await f.tick(await f.arm(first));
    const two = await f.tick(one);
    expect(two.status, two.error).toBe('waiting');
    expect(two.console!.lines.join('\n')).not.toContain('keep');
    const stopped = await f.store.stopTimer(
      f.id,
      two.id,
      two.console!.schedule!.generation,
      'owner',
    );
    const done = await f.reply(stopped, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '00', RETURN_MESSAGE: 'keep' });
    expect(done.logs.join('\n')).not.toContain('keep');
  },
);

test('RV-R02-C-03: sticky 99 and a large return Map close after idle with a fresh guest budget', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1){for(var i=0;i<4000;i++)instance.returnMap.put('K'+i,'x'.repeat(64));instance.returnMap.put('RETURN_CODE','99');}
    else instance.returnMap.put('RETURN_CODE','00');
  `);
  vi.useFakeTimers();
  try {
    const first = await f.start();
    const one = await f.tick(await f.arm(first));
    expect(one.status, one.error).toBe('waiting');
    const two = await f.tick(one);
    expect(two.status, two.error).toBe('waiting');
    const stopped = await f.store.stopTimer(
      f.id,
      two.id,
      two.console!.schedule!.generation,
      'owner',
    );
    await vi.advanceTimersByTimeAsync(SCRIPT_STEP_BUDGET_MS + 1000);
    const done = await f.reply(stopped, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('99');
    expect(done.result?.K3999).toBe('x'.repeat(64));
    expect(Object.keys(done.result!)).toHaveLength(4002);
  } finally {
    vi.useRealTimers();
  }
}, 30000);

test('R02 C3.1/C6.4: an empty scheduled script is a no-op with the scheduled default message', async () => {
  const f = setup('', undefined, (model) => {
    delete model.root.attributes.TimerMessage;
  });
  const first = await f.start();
  expect(first.console!.title).toBe(f.model.root.name);
  expect(first.console!.lines.join('\n')).toContain('指定時刻に実行');
  const one = await f.tick(await f.arm(first));
  expect(one.status, one.error).toBe('waiting');
  expect(one.console!.lines.join('\n')).not.toContain('処理は正常に完了しました');
  expect(one.console!.lines.join('\n')).not.toContain('処理は異常終了しました');
  const stopped = await f.store.stopTimer(
    f.id,
    first.id,
    one.console!.schedule!.generation,
    'owner',
  );
  expect((await f.reply(stopped, 1)).result).toMatchObject({ RETURN_CODE: '00' });
});

test('R02 C4.2/C5.1: a committed first tick survives cancellation and a second pending tail', async () => {
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();
    session.setAttribute('CommittedTick',String(n));
    if(n===1) instance.commit(); else {instance.cancelWithMessage('abort tick');instance.parmMap.put('AFTER',1);instance.commit();}
  `);
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const failed = await f.tick(one);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('abort tick');
  expect(failed.console!.schedule!.armed).toBe(false);
  expect(failed.commits).toBe(1);
  expect(f.rows()).toEqual([{ ID: 1 }]);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.CommittedTick).toBe('1');
  expect(failed.logs.join('\n')).toContain('abort tick');
  expect(failed.pending).toBeUndefined();
});
