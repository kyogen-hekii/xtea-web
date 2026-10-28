import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

type RuntimeInternals = {
  replies: Map<string, unknown>;
  operations: number;
  outputs: Map<string, { id: string; name: string; mime: 'application/pdf'; bytes: Uint8Array }>;
};
function internals(store: ProjectStore, executionId: string) {
  return (
    store as unknown as { executions: Map<string, { execution: RuntimeInternals }> }
  ).executions.get(executionId)!.execution;
}
function harness(
  store: ProjectStore,
  id: string,
  functionId: string,
  setNow: (time: number) => void,
) {
  const start = () =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const reply = (state: ExecutionState, choice: number, values: ExecutionReply['values'] = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  const arm = (state: ExecutionState) =>
    reply(state, 0, {
      time: 'REPEAT(00:00,23:59,60)',
      repeat: true,
      runNow: false,
      runOnOffDays: true,
    });
  const tickInput = (state: ExecutionState) => ({
    stepId: state.pending!.stepId,
    cancel: false,
    choice: 2,
    values: {
      generation: state.console!.schedule!.generation,
      target: state.console!.schedule!.target,
    },
  });
  const tick = async (state: ExecutionState) => {
    const input = tickInput(state);
    setNow(input.values.target!);
    const response = store.replyExecution(id, state.id, input, 'owner');
    setNow(input.values.target! + 1);
    return response;
  };
  const stop = (state: ExecutionState) =>
    store.stopTimer(id, state.id, state.console!.schedule!.generation, 'owner');
  return { store, id, start, reply, arm, tick, tickInput, stop, setNow };
}
function timer(script: string, change?: (model: ReturnType<typeof executionFixture>) => void) {
  let now = Date.parse('2028-01-15T12:00:10Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'r02-retention-')),
    undefined,
    {},
    () => now,
  );
  const id = store.create({ name: 'Timer retention' }).id;
  const model = executionFixture('Retention');
  model.root.attributes.TimerOption = 'REPEAT(00:00,23:59,60)';
  model.root.scripts[0]!.text = script.replaceAll('$TABLE', model.table.id);
  change?.(model);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  return {
    ...harness(store, id, model.root.id, (value) => {
      now = value;
    }),
    model,
  };
}
function reportTimer() {
  let now = Date.parse('2028-01-15T12:00:10Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'r02-output-cap-')),
    undefined,
    {},
    () => now,
  );
  const id = store.create({ name: 'Timer report output' }).id;
  const model = reportFixture('TimerReport');
  model.root.attributes.TimerOption = 'REPEAT(00:00,23:59,60)';
  model.root.scripts[0]!.text = `instance.parmMap.put('KEY','one');instance.callFunction('${model.report.id}');`;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.edit.id, 'create', {
    definitionRevision: 1,
    values: { KEY: 'one', TITLE: 'timer report' },
  });
  return harness(store, id, model.root.id, (value) => {
    now = value;
  });
}

test('R02 C4.11/C3.12: 1,000 completed ticks keep only the latest reply and bound both logs with exact omission markers', async () => {
  const f = timer(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    instance.setStatusMessage('visible '+n);instance.setProcessLog('audit '+n);instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  let state = await f.arm(first);
  let firstInput!: ReturnType<typeof f.tickInput>;
  for (let index = 0; index < 1000; index++) {
    const input = f.tickInput(state);
    if (index === 0) firstInput = input;
    state = await f.tick(state);
    expect(state.status, state.error).toBe('waiting');
    expect(internals(f.store, state.id).replies.size).toBeLessThanOrEqual(1);
    expect(state.console!.lines.length).toBeLessThanOrEqual(200);
    expect(state.logs.length).toBeLessThanOrEqual(200);
    if (index === 0)
      expect(await f.store.replyExecution(f.id, state.id, input, 'owner')).toEqual(state);
    if (index === 1)
      expect(() => f.store.replyExecution(f.id, state.id, firstInput, 'owner')).toThrow('終了');
  }
  expect(state.console!.omitted).toBeGreaterThan(0);
  expect(state.console!.lines.join('\n')).toContain('visible 1000');
  expect(state.logs[0]).toBe('801 lines omitted');
  expect(state.console!.processOmitted).toBe(801);
  expect(state.logs.at(-1)).toBe('audit 1000');
  const stopped = await f.stop(state);
  const done = await f.reply(stopped, 1);
  expect(done.result?.N).toBe(1000);
  expect(done.logs).toHaveLength(200);
  expect(done.logs[0]).toBe(`${stopped.console!.omitted + 801 + 200} lines omitted`);
}, 120000);

test('R02 C4.11: repeated idle Start and Stop acknowledgements do not accumulate', async () => {
  const f = timer('');
  const first = await f.start();
  let idle = first;
  for (let index = 0; index < 500; index++) {
    const armed = await f.arm(idle);
    expect(internals(f.store, first.id).replies.size).toBe(1);
    idle = await f.stop(armed);
    expect(internals(f.store, first.id).replies.size).toBe(1);
  }
  expect(idle.console!.omitted).toBeGreaterThan(0);
  expect((await f.reply(idle, 1)).status).toBe('completed');
}, 60000);

test('R02 C3.4/C3.12: non-console child messages use the same bounded process log', async () => {
  const f = timer(
    `
    for(var i=0;i<205;i++){instance.callFunction('Retention_Child');instance.returnMap.remove('RETURN_MESSAGE');}
    instance.setProcessLog('x'.repeat(20000));
  `,
    (model) => {
      model.child.scripts[0]!.text =
        "instance.returnMap.put('RETURN_MESSAGE','child process record');";
    },
  );
  const first = await f.start();
  const after = await f.tick(await f.arm(first));
  expect(after.status, after.error).toBe('waiting');
  expect(after.logs).toHaveLength(200);
  expect(after.logs[0]).toBe('7 lines omitted');
  expect(after.logs.at(-1)).toContain('3616 characters omitted');
  expect(after.console!.processOmitted).toBe(7);
  expect(after.console!.lines.join('\n')).not.toContain('child process record');
  const done = await f.reply(await f.stop(after), 1);
  expect(done.logs.join('\n')).toContain('child process record');
  expect(done.logs[0]).toMatch(/^\d+ lines omitted$/);
}, 60000);

test('R02 C3.12: long multiline initial, status and process messages count every omitted line', async () => {
  const f = timer(
    `instance.setStatusMessage('v\\n'.repeat(10000)+'end');instance.setProcessLog('p\\n'.repeat(10000)+'end');`,
    (model) => {
      model.root.attributes.TimerMessage = 'm\n'.repeat(10000);
    },
  );
  const first = await f.start();
  expect(first.console!.lines).toHaveLength(200);
  expect(first.console!.omitted).toBe(9801);
  expect(first.console!.lines.at(-1)).toContain('characters omitted');
  const after = await f.tick(await f.arm(first));
  expect(after.status, after.error).toBe('waiting');
  expect(after.console!.omitted).toBe(19806);
  expect(after.console!.lines.join('\n')).toContain('characters omitted');
  expect(after.console!.processOmitted).toBe(9802);
  expect(after.logs[0]).toBe('9802 lines omitted');
  expect(after.logs.at(-1)).toContain('characters omitted');
  const stopped = await f.stop(after);
  const done = await f.reply(stopped, 1);
  expect(done.logs[0]).toBe('29809 lines omitted');
});

test('R02 C3.12: a terminal failure after Exit records console and process output only once', async () => {
  const f = timer(
    "instance.setStatusMessage('unique status');instance.setProcessLog('unique audit');",
  );
  const first = await f.start();
  const after = await f.tick(await f.arm(first));
  const stopped = await f.stop(after);
  // Force the existing final guard to fail after the console Exit has been accepted.
  internals(f.store, first.id).operations = 10000;
  const failed = await f.reply(stopped, 1);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('API呼出回数');
  expect(failed.logs.join('\n').match(/unique status/g)).toHaveLength(1);
  expect(failed.logs.join('\n').match(/unique audit/g)).toHaveLength(1);
  expect(failed.logs.join('\n').match(/API呼出回数/g)).toHaveLength(1);
});

test('R02 C4.8/C4.11: reload in a suspended tick keeps the same step and in-flight duplicate replies never replay the commit', async () => {
  const f = timer(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();instance.commit();
    var d=session.getOptionDialog();d.addOption('Continue');d.request('Reload tick');
    var e=session.getOptionDialog();e.addOption('Finish');e.request('Second step');instance.returnMap.put('N',n);
  `);
  const first = await f.start();
  const armed = await f.arm(first);
  const input = f.tickInput(armed);
  f.setNow(input.values.target!);
  const accepted = f.store.replyExecution(f.id, first.id, input, 'owner');
  expect(f.store.replyExecution(f.id, first.id, input, 'owner')).toBe(accepted);
  f.setNow(input.values.target! + 1);
  const waiting = await accepted;
  expect(waiting.pending?.dialog.title).toBe('Reload tick');
  const reload = f.store.activeApplication(f.id, 'owner').execution!;
  expect(reload.id).toBe(first.id);
  expect(reload.pending?.stepId).toBe(waiting.pending?.stepId);
  expect(await f.store.awaitExecutionState(f.id, first.id, 'owner')).toEqual(reload);
  expect(await f.store.replyExecution(f.id, first.id, input, 'owner')).toEqual(waiting);
  expect(internals(f.store, first.id).replies.size).toBe(1);
  const child = { stepId: reload.pending!.stepId, cancel: false, choice: 0, values: {} };
  const resumed = f.store.replyExecution(f.id, first.id, child, 'owner');
  expect(f.store.replyExecution(f.id, first.id, child, 'owner')).toBe(resumed);
  expect(() => f.store.replyExecution(f.id, first.id, { ...child, choice: 1 }, 'owner')).toThrow(
    '異なる',
  );
  const second = await resumed;
  expect(second.pending?.dialog.title).toBe('Second step');
  expect(internals(f.store, first.id).replies.size).toBe(2);
  expect(await f.store.replyExecution(f.id, first.id, input, 'owner')).toEqual(waiting);
  expect(await f.store.replyExecution(f.id, first.id, child, 'owner')).toEqual(second);
  const secondReload = f.store.activeApplication(f.id, 'owner').execution!;
  expect(secondReload.pending?.stepId).toBe(second.pending?.stepId);
  const finish = { stepId: second.pending!.stepId, cancel: false, choice: 0, values: {} };
  const finalReply = f.store.replyExecution(f.id, first.id, finish, 'owner');
  expect(f.store.replyExecution(f.id, first.id, finish, 'owner')).toBe(finalReply);
  const idle = await finalReply;
  expect(await f.store.replyExecution(f.id, first.id, finish, 'owner')).toEqual(idle);
  expect(internals(f.store, first.id).replies.size).toBe(1);
  expect(() => f.store.replyExecution(f.id, first.id, input, 'owner')).toThrow('終了');
  expect(() => f.store.replyExecution(f.id, first.id, child, 'owner')).toThrow('終了');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare(
          'SELECT ID FROM ' +
            quoteIdentifier(physicalTable(db, f.model.document.id, f.model.table.id)),
        )
        .all(),
    ).toEqual([{ ID: 1 }]);
  } finally {
    db.close();
  }
  const stopped = await f.stop(idle);
  expect((await f.reply(stopped, 1)).result?.N).toBe(1);
});

test('R02 C4.4/C5.7: timer report outputs remain downloadable at close and stop visibly at the 20-artifact cap', async () => {
  const f = reportTimer();
  const first = await f.start();
  let state = await f.arm(first);
  for (let index = 0; index < 20; index++) {
    state = await f.tick(state);
    expect(state.status, state.error).toBe('waiting');
    expect(internals(f.store, state.id).outputs.size).toBe(index + 1);
  }
  const failed = await f.tick(state);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('20件/32MB');
  expect(failed.console!.lines.join('\n')).toContain('20件/32MB');
  expect(failed.logs.join('\n')).toContain('20件/32MB');
  expect(internals(f.store, state.id).outputs.size).toBe(0);
  const g = reportTimer();
  const start = await g.start();
  const one = await g.tick(await g.arm(start));
  const two = await g.tick(one);
  const done = await g.reply(await g.stop(two), 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.outputs).toHaveLength(2);
  const output = done.outputs![0]!;
  expect(g.store.executionOutput(g.id, done.id, output.id, 'owner').bytes).toEqual(
    g.store.executionOutput(g.id, done.id, output.id, 'owner').bytes,
  );
}, 60000);

test('R02 C4.4/C5.7: report byte limit is enforced even below the output-count limit', async () => {
  const f = reportTimer();
  const first = await f.start();
  const armed = await f.arm(first);
  internals(f.store, first.id).outputs.set('seed', {
    id: 'seed',
    name: 'seed.pdf',
    mime: 'application/pdf',
    bytes: new Uint8Array(32 * 1024 * 1024),
  });
  const failed = await f.tick(armed);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('20件/32MB');
  expect(failed.console!.lines.join('\n')).toContain('20件/32MB');
  expect(internals(f.store, first.id).outputs.size).toBe(0);
});
