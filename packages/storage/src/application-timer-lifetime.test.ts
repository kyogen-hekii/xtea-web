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
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { executionFixture } from '../../../tests/fixtures/execution';
import { nativeTimerCase, nativeTimerData } from '../../../tests/fixtures/o09-timer-outcomes';
import timerReference from '../../../docs/inventory/driver-timer-outcomes-1113b-reference.json';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

const option = 'REPEAT(00:00,23:59,60)';
function setup(
  change: (model: ReturnType<typeof executionFixture>) => void,
  timerLeaseMs = 300000,
) {
  let now = Date.parse('2028-01-15T12:00:10Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'r02-lifetime-')),
    undefined,
    {},
    () => now,
    timerLeaseMs,
  );
  const id = store.create({ name: 'Nested timer lifetime' }).id;
  const model = executionFixture('Lifetime');
  model.root.scripts[0]!.text = '';
  model.child.attributes.TimerOption = option;
  model.child.attributes.TimerMessage = 'first child message';
  model.child.scripts[0]!.text = '';
  change(model);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const start = (requestId = randomUUID()) =>
    store.startExecution(
      id,
      model.root.id,
      {
        requestId,
        definitionRevision: 1,
        parameters: { INITIAL: 'parent' },
      },
      'owner',
    );
  const reply = (state: ExecutionState, choice: number, values: ScriptParameters = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  const arm = (state: ExecutionState) =>
    reply(state, 0, { time: option, repeat: true, runNow: false, runOnOffDays: true });
  const tickInput = (state: ExecutionState) => ({
    stepId: state.pending!.stepId,
    cancel: false,
    choice: 2,
    values: {
      generation: state.console!.schedule!.generation,
      target: state.console!.schedule!.target,
    },
  });
  const tick = (state: ExecutionState) => {
    const input = tickInput(state);
    now = input.values.target!;
    const result = store.replyExecution(id, state.id, input, 'owner');
    now++;
    return result;
  };
  const stop = (state: ExecutionState) =>
    store.stopTimer(id, state.id, state.console!.schedule!.generation, 'owner');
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
    tickInput,
    stop,
    rows,
    setNow: (value: number) => {
      now = value;
    },
  };
}

test('R02 C5.5: an ordinary parent survives a scheduled child, replay, reload and one committed tick', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `
      instance.setVariant('V','parent variant');instance.parmMap.put('DRAFT','parent draft');session.setAttribute('ParentDraft','session draft');
      var before=session.getOptionDialog();before.addOption('continue');before.request('Before child');
      instance.callFunction('${m.child.id}');
      if(instance.getVariant('V')!=='parent variant'||instance.parmMap.get('DRAFT')!=='child changed'||instance.returnMap.get('CHILD')!=='finished'||session.getAttribute('ParentDraft')!=='session draft')throw Error('lost parent or child graph');
      instance.returnMap.put('PARENT',instance.getVariant('V'));
      var after=session.getOptionDialog();after.addOption('finish');after.request('After child');
    `;
    m.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
      instance.parmMap.put('DRAFT','child changed');instance.returnMap.put('CHILD','finished');
      var d=session.getOptionDialog();d.addOption('continue');d.request('Inside scheduled child');
      instance.setStatusMessage('child status');
    `;
  });
  const before = await f.start();
  expect(before.pending?.dialog.title).toBe('Before child');
  const child = await f.reply(before, 0);
  expect(child.pending?.dialog.kind, child.error).toBe('timerConsole');
  expect(child.console?.title).toBe(f.model.child.name);
  const armed = await f.arm(child);
  const input = f.tickInput(armed);
  f.setNow(input.values.target!);
  const firing = f.store.replyExecution(f.id, armed.id, input, 'owner');
  expect(f.store.replyExecution(f.id, armed.id, input, 'owner')).toBe(firing);
  f.setNow(input.values.target! + 1);
  const waiting = await firing;
  expect(waiting.pending?.dialog.title).toBe('Inside scheduled child');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const recovered = f.store.activeApplication(f.id, 'owner').execution!;
  expect(recovered.pending?.stepId).toBe(waiting.pending?.stepId);
  expect(await f.store.replyExecution(f.id, armed.id, input, 'owner')).toEqual(waiting);
  const childInput = { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} };
  const resumed = f.store.replyExecution(f.id, armed.id, childInput, 'owner');
  expect(f.store.replyExecution(f.id, armed.id, childInput, 'owner')).toBe(resumed);
  const afterTick = await resumed;
  expect(afterTick.console?.lines.join('\n')).toContain('child status');
  const stopped = await f.stop(afterTick);
  const exit = { stepId: stopped.pending!.stepId, cancel: false, choice: 1, values: {} };
  const parentReply = f.store.replyExecution(f.id, stopped.id, exit, 'owner');
  expect(f.store.replyExecution(f.id, stopped.id, exit, 'owner')).toBe(parentReply);
  const parent = await parentReply;
  expect(parent.pending?.dialog.title, parent.error).toBe('After child');
  expect(parent.console).toBeUndefined();
  expect(parent.logs.join('\n')).toContain('child status');
  expect(f.store.activeApplication(f.id, 'owner').execution?.pending?.stepId).toBe(
    parent.pending?.stepId,
  );
  const done = await f.reply(parent, 0);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ CHILD: 'finished', PARENT: 'parent variant' });
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.ParentDraft).toBe(
    'session draft',
  );
  expect(f.rows()).toEqual([{ ID: 1 }]);
});

test.each(['CONSOLE', 'NOW', option] as const)(
  'R02 C5.5: nested %s Exit before Start preserves parent aliases and the mode-specific return code',
  async (mode) => {
    const f = setup((m) => {
      m.child.attributes.TimerOption = mode;
      m.child.scripts[0]!.text = "instance.parmMap.put('UNEXPECTED','ran');";
      m.root.scripts[0]!.text = `
        var p=instance.parmMap,o={name:'original'},before=instance.returnMap;p.put('OBJECT',o);
        instance.callFunction('${m.child.id}');
        if(p!==instance.parmMap||p.get('OBJECT')!==o||instance.returnMap===before||instance.returnMap.get('OBJECT')!==o||p.containsKey('UNEXPECTED'))throw Error('pre-start alias loss');
        instance.returnMap.put('PARENT_CONTINUED','yes');
      `;
    });
    const child = await f.start();
    expect(child.pending?.dialog.kind, child.error).toBe('timerConsole');
    const done = await f.reply(child, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe(mode === 'CONSOLE' ? '01' : '00');
    expect(done.result?.PARENT_CONTINUED).toBe('yes');
    expect(done.result?.UNEXPECTED).toBeUndefined();
  },
);

test('R02 C3.9/C4.11: sequential child consoles isolate their messages and stale stop generations', async () => {
  const f = setup((m) => {
    const sibling = {
      ...newFunction('SiblingTimer', m.table, 'XF000'),
      name: 'Sibling console',
      table: '',
      fields: [],
      columns: [],
      filters: [],
      attributes: { TimerOption: option, TimerMessage: 'sibling-only message' },
      scripts: [
        {
          ...m.child.scripts[0]!,
          id: 'SiblingScript',
          text: "instance.setStatusMessage('sibling-only status');",
        },
      ],
    };
    m.document.functions.push(sibling);
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.callFunction('${sibling.id}');`;
    m.child.scripts[0]!.text = "instance.setStatusMessage('first-only status');";
  });
  const first = await f.start();
  const firstArmed = await f.arm(first);
  const firstTick = await f.tick(firstArmed);
  const firstStop = await f.stop(firstTick);
  const sibling = await f.reply(firstStop, 1);
  expect(sibling.pending?.dialog.kind, sibling.error).toBe('timerConsole');
  expect(sibling.console?.title).toBe('Sibling console');
  expect(sibling.console!.lines.join('\n')).toContain('sibling-only message');
  expect(sibling.console!.lines.join('\n')).not.toContain('first-only');
  expect(sibling.console!.schedule!.generation).toBeGreaterThan(
    firstStop.console!.schedule!.generation,
  );
  const siblingArmed = await f.arm(sibling);
  expect(() =>
    f.store.stopTimer(f.id, sibling.id, firstArmed.console!.schedule!.generation, 'owner'),
  ).toThrow();
  expect(() =>
    f.store.renewTimer(f.id, sibling.id, firstArmed.console!.schedule!.generation, 'owner'),
  ).toThrow();
  expect(() =>
    f.store.replyExecution(f.id, sibling.id, f.tickInput(firstArmed), 'owner'),
  ).toThrow();
  const after = await f.tick(siblingArmed);
  expect(after.console!.lines.join('\n')).toContain('sibling-only status');
  expect(after.console!.lines.join('\n')).not.toContain('first-only');
  const done = await f.reply(await f.stop(after), 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.logs.join('\n')).toContain('first-only status');
  expect(done.logs.join('\n')).toContain('sibling-only status');
  const next = await f.start();
  expect(next.console!.lines.join('\n')).not.toContain('sibling-only');
  await f.store.cancelExecution(f.id, next.id, 'owner');
});

test.each(['unchanged', 'dirty', 'commit-then-dirty', 'rollback'] as const)(
  'R02 C5.5/Q4: nested timer handles a parent session draft and %s tick effects',
  async (mode) => {
    const f = setup((m) => {
      m.root.scripts[0]!.text = `session.setAttribute('ParentDraft','parent');instance.callFunction('${m.child.id}');instance.returnMap.put('PARENT_SESSION',session.getAttribute('ParentDraft'));`;
      m.child.scripts[0]!.text =
        mode === 'unchanged'
          ? "instance.setStatusMessage('clean');"
          : mode === 'rollback'
            ? 'instance.rollback();'
            : mode === 'dirty'
              ? "session.setAttribute('Tail','not committed');"
              : "session.setAttribute('ChildCommitted','yes');instance.commit();session.setAttribute('Tail','not committed');";
    });
    const first = await f.start();
    expect(first.pending?.dialog.kind, first.error).toBe('timerConsole');
    expect(f.store.activeApplication(f.id, 'owner').session.attributes.ParentDraft).toBeUndefined();
    const tick = await f.tick(await f.arm(first));
    if (mode === 'unchanged') {
      expect(tick.status, tick.error).toBe('waiting');
      const done = await f.reply(await f.stop(tick), 1);
      expect(done.result?.PARENT_SESSION).toBe('parent');
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ParentDraft).toBe(
        'parent',
      );
    } else {
      expect(tick.status).toBe('failed');
      expect(tick.error).toContain('未確定');
      const attributes = f.store.activeApplication(f.id, 'owner').session.attributes;
      expect(attributes.Tail).toBe(mode === 'rollback' ? undefined : 'not committed');
      expect(attributes.ParentDraft).toBe('parent');
      expect(attributes.ChildCommitted).toBe(mode === 'commit-then-dirty' ? 'yes' : undefined);
    }
  },
);

test('R02 C5.5 safety: a timer child refuses a pending parent write instead of silently rolling it back', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${m.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${m.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      instance.callFunction('${m.child.id}');
    `;
  });
  const failed = await f.start();
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定');
  expect(failed.console).toBeUndefined();
  expect(f.rows()).toEqual([{ ID: 1 }]);
});

test('R02 C5.5/Q4: a dirty scheduled child propagates to its NOW parent before marker cleanup', async () => {
  let commitFunctionId = '';
  const f = setup((m) => {
    m.root.attributes.TimerOption = 'NOW';
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent resumed');`;
    m.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',2);op.setValueOf('COUNT',2);op.execute();
    `;
    const commit = {
      ...newFunction('CommitPending', m.table, 'XF000'),
      name: 'Commit pending child write',
      table: '',
      fields: [],
      columns: [],
      filters: [],
      attributes: { TimerOption: '' },
      scripts: [{ ...m.child.scripts[0]!, id: 'CommitPendingScript', text: 'instance.commit();' }],
    };
    commitFunctionId = commit.id;
    m.document.functions.push(commit);
  });
  f.store.enableSessionWorkspaceRoots();

  const parent = await f.start();
  expect(parent.pending?.dialog.kind, parent.error).toBe('timerConsole');
  const child = await f.reply(parent, 0);
  expect(child.pending?.dialog.kind, child.error).toBe('timerConsole');
  expect(child.console?.title).toBe(f.model.child.name);
  expect(child.console).toMatchObject({ mode: 'schedule', executed: false });
  const childTick = await f.tick(await f.arm(child));
  expect(childTick.status, childTick.error).toBe('waiting');
  expect(childTick.console?.title).toBe(f.model.child.name);
  expect(childTick.console).toMatchObject({ mode: 'schedule', executed: true });
  expect(childTick.commits).toBe(0);
  expect(f.rows()).toEqual([]);

  const stopped = await f.stop(childTick);
  const returned = await f.reply(stopped, 1);
  let parentEnd = returned;
  if (returned.status === 'waiting') {
    expect(returned.console?.title).toBe(f.model.root.name);
    parentEnd = await f.reply(returned, 1);
  }
  const commit = await f.store.startExecution(
    f.id,
    commitFunctionId,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );

  expect({
    status: parentEnd.status,
    error: parentEnd.error,
    commitStatus: commit.status,
    rows: f.rows(),
  }).toEqual({
    status: 'completed',
    error: expect.stringContaining('未確定'),
    commitStatus: 'completed',
    rows: [],
  });
});

test('R02 C5.5: a hidden repeating child clears its marker after a committed tick', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');`;
    const closer = newFunction('CloseTimer', m.table, 'XF000');
    closer.table = '';
    closer.scripts = [
      {
        ...m.child.scripts[0]!,
        id: 'CloseTimerScript',
        text: `instance.returnMap.put('RETURN_TO','${m.root.id}');`,
      },
    ];
    m.document.functions.push(closer);
    m.child.scripts[0]!.text = `
      var count=Number(session.getAttribute('timerCount')||0)+1;
      session.setAttribute('timerCount',String(count));
      session.startProgress('Tick', 3); session.incrementProgress();
      instance.setProcessLog('tick-index-' + count);
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',count);op.setValueOf('COUNT',count);op.execute();instance.commit();
      session.endProgress();
      if(count===1)instance.callFunction('${closer.id}');
    `;
  });
  f.store.enableSessionWorkspaceRoots();
  vi.useFakeTimers();
  try {
    const first = await f.start();
    expect(first.pending?.dialog.kind, first.error).toBe('timerConsole');
    const armed = await f.arm(first);
    const firstTarget = armed.console!.schedule!.target!;
    const firstTick = await f.tick(armed);
    expect(firstTick.status, firstTick.error).toBe('completed');
    expect(f.rows()).toEqual([{ ID: 1 }]);

    f.setNow(firstTarget + 60000);
    await vi.advanceTimersByTimeAsync(5000);

    // Advancing the schedule starts the hidden tick, but its progress calls
    // yield to real host I/O. Wait for the completed tick, not just its wake.
    await vi.waitFor(() => {
      expect(
        f.store
          .operationalHistory(f.id)
          .entries.map(({ record }) => record)
          .filter((record) => record.timerTick),
      ).toEqual([
        expect.objectContaining({
          executionId: first.id,
          parentFrameId: expect.any(String),
          outcome: 'completed',
          lines: expect.arrayContaining([{ kind: 'process', text: 'tick-index-2' }]),
        }),
      ]);
    });
    const hiddenTick = f.store.executionState(f.id, first.id, 'owner');
    expect(f.rows()).toEqual([{ ID: 1 }, { ID: 2 }]);
    expect(hiddenTick.error).toBeUndefined();
    expect(hiddenTick.errorDiagnostics).toEqual([]);
  } finally {
    await f.store.closeExecutions();
    vi.useRealTimers();
  }
});

test('R02 C5.5/C3.12 partial: a failed nested tick retains its child error record and committed prefix', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');`;
    m.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
      throw Error('nested tick failed');
    `;
  });
  const child = await f.start();
  const failed = await f.tick(await f.arm(child));
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('nested tick failed');
  expect(failed.console).toBeUndefined();
  expect(failed.logs.join('\n')).toContain('nested tick failed');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const next = await f.start();
  expect(next.console!.lines.join('\n')).not.toContain('nested tick failed');
  await f.store.cancelExecution(f.id, next.id, 'owner');
});

test('R02 C5.5 safety: an atomic Evaluator cannot park a nested timer boundary', async () => {
  const atomic = setup((m) => {
    m.table.scripts = [
      {
        id: 'atomic',
        name: 'atomic',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `instance.callFunction('${m.child.id}');`,
      },
    ];
    m.root.scripts[0]!.text = `var e=instance.createTableEvaluator('${m.table.id}');e.setValueOf('${m.table.id}_ID',1);e.setValueOf('${m.table.id}_COUNT',1);e.insert();instance.commit();`;
  });
  const rejected = await atomic.start();
  expect(rejected.status).toBe('failed');
  expect(rejected.error).toContain('未確定');
  expect(rejected.console).toBeUndefined();
  expect(atomic.rows()).toEqual([]);
});

test('R02 C3.9: a scheduled child console preserves parent tick replay, generation fencing and isolated output', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.attributes.TimerMessage = 'parent-only message';
    m.root.scripts[0]!.text = `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      if(n===1){instance.setStatusMessage('parent before');instance.callFunction('${m.child.id}');instance.setStatusMessage('parent after');instance.returnMap.put('PARENT','done');}
      else {if(instance.returnMap.get('CHILD')!=='done')throw Error('lost child Map');instance.setStatusMessage('parent second tick');}
    `;
    m.child.scripts[0]!.text =
      "instance.setStatusMessage('child-only output');instance.returnMap.put('CHILD','done');";
  });
  const parent = await f.start();
  const armed = await f.arm(parent);
  const parentWake = f.tickInput(armed);
  f.setNow(parentWake.values.target!);
  const firing = f.store.replyExecution(f.id, parent.id, parentWake, 'owner');
  f.setNow(parentWake.values.target! + 1);
  const child = await firing;
  expect(child.pending?.dialog.kind, child.error).toBe('timerConsole');
  expect(child.console!.title).toBe(f.model.child.name);
  expect(child.console!.lines.join('\n')).toContain('first child message');
  expect(child.console!.lines.join('\n')).not.toContain('parent before');
  const childArmed = await f.arm(child);
  expect(f.store.replyExecution(f.id, parent.id, parentWake, 'owner')).toBe(firing);
  expect(childArmed.sequence!).toBeGreaterThan(child.sequence!);
  const childTick = await f.tick(childArmed);
  expect(childTick.console!.lines.join('\n')).toContain('child-only output');
  expect(f.store.replyExecution(f.id, parent.id, parentWake, 'owner')).toBe(firing);
  const childStop = await f.stop(childTick);
  const resumed = await f.reply(childStop, 1);
  expect(resumed.status, resumed.error).toBe('waiting');
  expect(resumed.console!.title).toBe(f.model.root.name);
  expect(resumed.console!.lines.join('\n')).toContain('parent before');
  expect(resumed.console!.lines.join('\n')).toContain('parent after');
  expect(resumed.console!.lines.join('\n')).not.toContain('child-only output');
  expect(resumed.console!.schedule!.generation).toBe(armed.console!.schedule!.generation);
  expect(resumed.sequence!).toBeGreaterThan(childStop.sequence!);
  expect(resumed.console!.schedule!.armed).toBe(true);
  expect(() =>
    f.store.stopTimer(f.id, parent.id, childArmed.console!.schedule!.generation, 'owner'),
  ).toThrow();
  expect(() => f.store.replyExecution(f.id, parent.id, parentWake, 'owner')).toThrow();
  const nextTick = await f.tick(resumed);
  expect(nextTick.console!.title).toBe(f.model.root.name);
  expect(nextTick.console!.lines.join('\n')).toContain('parent second tick');
  const done = await f.reply(await f.stop(nextTick), 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ CHILD: 'done', PARENT: 'done' });
  expect(done.logs.join('\n')).toContain('child-only output');
});

for (const parentMode of ['NOW', 'CONSOLE', option] as const)
  for (const childMode of ['NOW', option] as const)
    test(`R02 C3.9: ${parentMode} parent resumes after ${childMode} child without sharing output`, async () => {
      const f = setup((m) => {
        m.root.attributes.TimerOption = parentMode;
        m.root.attributes.TimerMessage = 'parent visible';
        m.child.attributes.TimerOption = childMode;
        m.root.scripts[0]!.text = `instance.setStatusMessage('parent-before');instance.callFunction('${m.child.id}');instance.setStatusMessage('parent-after');`;
        m.child.scripts[0]!.text =
          "instance.setStatusMessage('child-secret');instance.returnMap.put('CHILD','yes');";
      });
      const parent = await f.start();
      const child =
        parentMode === option ? await f.tick(await f.arm(parent)) : await f.reply(parent, 0);
      expect(child.console!.title, child.error).toBe(f.model.child.name);
      expect(child.console!.lines.join('\n')).not.toContain('parent-before');
      const childTick =
        childMode === option ? await f.tick(await f.arm(child)) : await f.reply(child, 0);
      expect(childTick.console!.lines.join('\n')).toContain('child-secret');
      const childIdle = childMode === option ? await f.stop(childTick) : childTick;
      const resumed = await f.reply(childIdle, 1);
      expect(resumed.status, resumed.error).toBe('waiting');
      expect(resumed.console!.title).toBe(f.model.root.name);
      expect(resumed.console!.lines.join('\n')).toContain('parent-before');
      expect(resumed.console!.lines.join('\n')).toContain('parent-after');
      expect(resumed.console!.lines.join('\n')).not.toContain('child-secret');
      expect(resumed.sequence!).toBeGreaterThan(childIdle.sequence!);
      const done = await f.reply(parentMode === option ? await f.stop(resumed) : resumed, 1);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.CHILD).toBe('yes');
      expect(done.logs.join('\n')).toContain('child-secret');
    });

test('R02 C3.9: sibling consoles within one parent tick and a later owner never share visible messages', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts[0]!.text = "instance.setStatusMessage('first sibling secret');";
    const sibling = {
      ...newFunction('SecondConsole', m.table, 'XF000'),
      name: 'Second console',
      table: '',
      fields: [],
      columns: [],
      filters: [],
      attributes: { TimerOption: 'NOW', TimerMessage: 'second initial' },
      scripts: [
        {
          ...m.child.scripts[0]!,
          id: 'SecondScript',
          text: "instance.setStatusMessage('second sibling secret');",
        },
      ],
    };
    m.document.functions.push(sibling);
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.callFunction('${sibling.id}');instance.setStatusMessage('parent siblings done');`;
  });
  const root = await f.arm(await f.start());
  const input = f.tickInput(root);
  f.setNow(input.values.target!);
  const firing = f.store.replyExecution(f.id, root.id, input, 'owner');
  f.setNow(input.values.target! + 1);
  const first = await firing;
  const firstRan = await f.reply(first, 0);
  expect(firstRan.console!.lines.join('\n')).toContain('first sibling secret');
  const second = await f.reply(firstRan, 1);
  expect(second.console!.title).toBe('Second console');
  expect(second.console!.lines.join('\n')).toContain('second initial');
  expect(second.console!.lines.join('\n')).not.toContain('first sibling secret');
  expect(f.store.replyExecution(f.id, root.id, input, 'owner')).toBe(firing);
  const secondRan = await f.reply(second, 0);
  expect(secondRan.console!.lines.join('\n')).toContain('second sibling secret');
  expect(secondRan.console!.lines.join('\n')).not.toContain('first sibling secret');
  const parent = await f.reply(secondRan, 1);
  expect(parent.console!.lines.join('\n')).toContain('parent siblings done');
  expect(parent.console!.lines.join('\n')).not.toContain('sibling secret');
  const done = await f.reply(await f.stop(parent), 1);
  expect(done.status, done.error).toBe('completed');
  const next = await f.start();
  expect(next.console!.lines.join('\n')).not.toContain('sibling secret');
  await f.store.cancelExecution(f.id, next.id, 'owner');
});

test('R02 C3.9: three nested scheduled frames preserve pinned parent replies and bounded child cycles', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    const grandchild = {
      ...newFunction('GrandTimer', m.table, 'XF000'),
      name: 'Grand console',
      table: '',
      fields: [],
      columns: [],
      filters: [],
      attributes: { TimerOption: option, TimerMessage: 'grand message' },
      scripts: [
        {
          ...m.child.scripts[0]!,
          id: 'GrandTimerScript',
          text: "instance.setStatusMessage('grand output');",
        },
      ],
    };
    m.document.functions.push(grandchild);
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('root done');`;
    m.child.scripts[0]!.text = `instance.callFunction('${grandchild.id}');instance.setStatusMessage('middle done');`;
  });
  const root = await f.arm(await f.start());
  const rootInput = f.tickInput(root);
  f.setNow(rootInput.values.target!);
  const rootWake = f.store.replyExecution(f.id, root.id, rootInput, 'owner');
  f.setNow(rootInput.values.target! + 1);
  const middle = await rootWake;
  const middleArmed = await f.arm(middle);
  const middleInput = f.tickInput(middleArmed);
  f.setNow(middleInput.values.target!);
  const middleWake = f.store.replyExecution(f.id, root.id, middleInput, 'owner');
  f.setNow(middleInput.values.target! + 1);
  const grand = await middleWake;
  expect(grand.console!.title).toBe('Grand console');
  let state = await f.arm(grand);
  const internals = (
    f.store as unknown as {
      executions: Map<string, { execution: { replies: Map<string, unknown> } }>;
    }
  ).executions.get(root.id)!.execution;
  for (let i = 0; i < 200; i++) {
    state = await f.tick(state);
    expect(state.status, state.error).toBe('waiting');
    expect(internals.replies.size).toBeLessThanOrEqual(3);
    expect(f.store.replyExecution(f.id, root.id, rootInput, 'owner')).toBe(rootWake);
    expect(f.store.replyExecution(f.id, root.id, middleInput, 'owner')).toBe(middleWake);
  }
  const child = await f.reply(await f.stop(state), 1);
  expect(child.console!.title).toBe(f.model.child.name);
  expect(child.console!.lines.join('\n')).toContain('middle done');
  expect(child.console!.lines.join('\n')).not.toContain('grand output');
  expect(child.console!.schedule!.target!).toBeGreaterThan(child.console!.schedule!.serverNow);
  const resumed = await f.reply(await f.stop(child), 1);
  expect(resumed.console!.title).toBe(f.model.root.name);
  expect(resumed.console!.lines.join('\n')).toContain('root done');
  expect(resumed.console!.lines.join('\n')).not.toContain('middle done');
  expect(resumed.console!.schedule!.target!).toBeGreaterThan(resumed.console!.schedule!.serverNow);
  expect(internals.replies.size).toBeLessThanOrEqual(1);
  const done = await f.reply(await f.stop(resumed), 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.logs.join('\n')).toContain('grand output');
});

test('R02 C3.9/C4.6: escaping a child console propagates MENU after the parent script continues', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.returnMap.put('AFTER_CHILD','yes');`;
    m.child.attributes.TimerOption = 'NOW';
  });
  const parent = await f.start();
  const child = await f.tick(await f.arm(parent));
  const done = await f.reply(child, 4);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_TO: 'MENU', AFTER_CHILD: 'yes' });
  expect(done.console!.title).toBe(f.model.root.name);
  expect(done.console!.schedule!.armed).toBe(false);
});

test('R02 C3.9/Q4: a dirty parent tick cannot park a child console or lose a checkpoint', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${m.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${m.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      instance.callFunction('${m.child.id}');
    `;
  });
  const failed = await f.tick(await f.arm(await f.start()));
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定');
  expect(failed.console!.title).toBe(f.model.root.name);
  expect(failed.console!.schedule!.armed).toBe(false);
  expect(failed.commits).toBe(1);
  expect(f.rows()).toEqual([{ ID: 1 }]);
});

test('R02 C3.9/C2.14: a delayed Stop retains parent generation after child Exit but cannot stop a restart', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');`;
    m.child.attributes.TimerOption = 'NOW';
  });
  const parent = await f.start();
  const armed = await f.arm(parent);
  const child = await f.tick(armed);
  const resumed = await f.reply(child, 1);
  expect(resumed.console!.schedule!.generation).toBe(armed.console!.schedule!.generation);
  const stopped = await f.store.stopTimer(
    f.id,
    parent.id,
    armed.console!.schedule!.generation,
    'owner',
  );
  expect(stopped.console!.schedule!.armed).toBe(false);
  const restarted = await f.arm(stopped);
  expect(() =>
    f.store.stopTimer(f.id, parent.id, armed.console!.schedule!.generation, 'owner'),
  ).toThrow();
  expect((await f.reply(await f.stop(restarted), 1)).status).toBe('completed');
});

test('R02 C3.9/C2.14: an in-flight parent Stop still fences the parent after its child console opens', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent finished');`;
    m.child.scripts[0]!.text = "instance.setStatusMessage('child finished');";
  });
  const parent = await f.start();
  const armed = await f.arm(parent);
  const child = await f.tick(armed);
  expect(child.console!.title).toBe(f.model.child.name);
  expect(child.suspendedTimers).toEqual([
    { title: f.model.root.name, generation: armed.console!.schedule!.generation },
  ]);
  const stoppedParent = await f.store.stopTimer(
    f.id,
    parent.id,
    armed.console!.schedule!.generation,
    'owner',
  );
  expect(stoppedParent.console!.title).toBe(f.model.child.name);
  expect(stoppedParent.suspendedTimers ?? []).toEqual([]);
  expect(stoppedParent.sequence!).toBeGreaterThan(child.sequence!);
  const childTick = await f.tick(await f.arm(stoppedParent));
  const resumed = await f.reply(await f.stop(childTick), 1);
  expect(resumed.console!.title).toBe(f.model.root.name);
  expect(resumed.console!.schedule!.armed).toBe(false);
  expect(resumed.console!.lines.join('\n')).toContain('タイマーを停止');
  expect(resumed.console!.lines.join('\n')).toContain('parent finished');
  expect((await f.reply(resumed, 1)).status).toBe('completed');
});

test('R02 C3.9/C2.14: stopping the parent before a nested console opens fences its rearm', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
      var d=session.getOptionDialog();d.addOption('Open child');d.request('Before nested console');
      instance.callFunction('${m.child.id}');instance.setStatusMessage('parent resumed');
    `;
  });
  const parent = await f.start();
  const waiting = await f.tick(await f.arm(parent));
  expect(waiting.pending?.dialog.title).toBe('Before nested console');
  const stopped = await f.stop(waiting);
  expect(stopped.console!.schedule!.armed).toBe(false);
  const input = { stepId: stopped.pending!.stepId, cancel: false, choice: 0, values: {} };
  const parentReply = f.store.replyExecution(f.id, parent.id, input, 'owner');
  const child = await parentReply;
  expect(child.console!.title).toBe(f.model.child.name);
  const childArmed = await f.arm(child);
  expect(f.store.replyExecution(f.id, parent.id, input, 'owner')).toBe(parentReply);
  const resumed = await f.reply(await f.stop(childArmed), 1);
  expect(resumed.status, resumed.error).toBe('waiting');
  expect(resumed.console!.title).toBe(f.model.root.name);
  expect(resumed.console!.schedule!.armed).toBe(false);
  expect(resumed.console!.lines.join('\n')).toContain('parent resumed');
  expect(resumed.commits).toBe(1);
  expect(f.rows()).toEqual([{ ID: 1 }]);
  expect((await f.reply(resumed, 1)).status).toBe('completed');
});

test('R02 C3.9: cancelling a suspended nested tick rolls back only the tail and disposes both consoles', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();instance.callFunction('${m.child.id}');`;
    m.child.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',2);op.setValueOf('COUNT',2);op.execute();var d=session.getOptionDialog();d.addOption('continue');d.request('Nested tick wait');`;
  });
  const parent = await f.start();
  const child = await f.tick(await f.arm(parent));
  const waiting = await f.tick(await f.arm(child));
  expect(waiting.pending?.dialog.title).toBe('Nested tick wait');
  const cancelled = await f.store.cancelExecution(f.id, parent.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.console!.title).toBe(f.model.root.name);
  expect(cancelled.console!.schedule!.armed).toBe(false);
  expect(f.rows()).toEqual([{ ID: 1 }]);
  expect(cancelled.commits).toBe(1);
});

test('R02 C4.9: an injected 60-second armed lease renews, then expiry cancels and releases project ownership', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = "instance.setStatusMessage('should not fire');";
  }, 60000);
  vi.useFakeTimers();
  try {
    const first = await f.start();
    const armed = await f.arm(first);
    await vi.advanceTimersByTimeAsync(59000);
    f.setNow(armed.console!.schedule!.serverNow + 59000);
    const renewed = f.store.renewTimer(
      f.id,
      first.id,
      armed.console!.schedule!.generation,
      'owner',
    );
    expect(renewed.console!.schedule!.serverNow).toBe(armed.console!.schedule!.serverNow + 59000);
    await vi.advanceTimersByTimeAsync(59000);
    expect(f.store.executionState(f.id, first.id, 'owner').status).toBe('waiting');
    await vi.advanceTimersByTimeAsync(2000);
    const expired = f.store.executionState(f.id, first.id, 'owner');
    expect(expired.status).toBe('cancelled');
    expect(expired.console!.schedule!.armed).toBe(false);
    expect(expired.error).toContain('有効時間');
    expect(f.rows()).toEqual([]);
    const writer = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      writer.exec('BEGIN IMMEDIATE; ROLLBACK');
    } finally {
      writer.close();
    }
    const replacement = await f.start();
    expect(replacement.status).toBe('waiting');
    await f.store.cancelExecution(f.id, replacement.id, 'owner');
  } finally {
    vi.useRealTimers();
  }
});

test('R02 C4.10: shutdown fences admission and awaits a suspended timer rollback; restart has no old owner', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${m.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${m.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      var d=session.getOptionDialog();d.addOption('Continue');d.request('shutdown tick');
    `;
  });
  const requestId = randomUUID();
  const first = await f.start(requestId);
  const armed = await f.arm(first);
  const waiting = await f.tick(armed);
  expect(waiting.pending?.dialog.title).toBe('shutdown tick');
  const shuttingDown = f.store.closeExecutions();
  expect(() => f.start()).toThrow('終了');
  await shuttingDown;
  const cancelled = f.store.executionState(f.id, first.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.console!.schedule!.armed).toBe(false);
  expect(() =>
    f.store.stopTimer(f.id, first.id, armed.console!.schedule!.generation, 'owner'),
  ).toThrow();
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const reopened = new ProjectStore(f.store.root);
  expect(reopened.activeApplication(f.id, 'owner').execution).toBeUndefined();
  expect(() => reopened.executionState(f.id, first.id, 'owner')).toThrow();
  expect(() =>
    reopened.startExecution(
      f.id,
      f.model.root.id,
      { requestId, definitionRevision: 1, parameters: { INITIAL: 'parent' } },
      'owner',
    ),
  ).toThrow('保存済みデータ');
  const fresh = await reopened.startExecution(
    f.id,
    f.model.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(fresh.pending?.dialog.kind).toBe('timerConsole');
  await reopened.cancelExecution(f.id, fresh.id, 'owner');
});

test('R02 C3.9: nested console overflow remains explicitly bounded after parent logging and a later child', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `
      instance.callFunction('${m.child.id}');
      for(var i=0;i<205;i++)instance.setProcessLog('parent '+i);
      instance.callFunction('${m.child.id}');
    `;
    m.child.scripts[0]!.text = "for(var i=0;i<205;i++)instance.setStatusMessage('child '+i);";
  });
  const first = await f.start();
  const one = await f.tick(await f.arm(first));
  const second = await f.reply(await f.stop(one), 1);
  expect(second.logs.length).toBeLessThanOrEqual(200);
  expect(second.logs[0]).toMatch(/^\d+ lines omitted$/);
  expect(second.console!.processOmitted).toBe(Number(second.logs[0]!.split(' ')[0]));
  expect(second.console!.lines.join('\n')).not.toContain('child 204');
  const two = await f.tick(await f.arm(second));
  const done = await f.reply(await f.stop(two), 1);
  expect(done.status, done.error).toBe('completed');
  expect(done.logs.length).toBeLessThanOrEqual(200);
  expect(done.logs[0]).toMatch(/^\d+ lines omitted$/);
  expect(done.logs.join('\n')).toContain('child 204');
});

test('R02 C3.9/C5.4: a tick routes child call/status to the console and distinguishes instance adoption from Session return', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.child.attributes.TimerOption = '';
    m.root.scripts[0]!.text = `
      var p=instance.parmMap, old=instance.returnMap;p.put('MODE','instance');old.put('ONLY_OLD','discard');
      instance.callFunction('${m.child.id}');
      if(p.get('CHANGED')!=='instance'||instance.returnMap===old||instance.returnMap.containsKey('ONLY_OLD')||instance.returnMap.get('CHILD')!=='instance') throw Error('instance call contract');
      var adopted=instance.returnMap;p.put('MODE','session');
      var separate=session.executeFunction('${m.child.id}',p);
      if(instance.returnMap!==adopted||p.get('CHANGED')!=='session'||separate.get('CHILD')!=='session') throw Error('Session call contract');
      instance.returnMap.put('DONE','both');
    `;
    m.child.scripts[0]!.text = `
      var mode=instance.parmMap.get('MODE');instance.parmMap.put('CHANGED',mode);instance.returnMap.put('CHILD',mode);
      instance.setStatusMessage('child status '+mode);
      if(mode==='instance'){
        var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
        var d=session.getOptionDialog();d.addOption('continue');d.request('call waits');
      }
    `;
  });
  const first = await f.start();
  const armed = await f.arm(first);
  const input = f.tickInput(armed);
  f.setNow(input.values.target!);
  const firing = f.store.replyExecution(f.id, armed.id, input, 'owner');
  expect(f.store.replyExecution(f.id, armed.id, input, 'owner')).toBe(firing);
  f.setNow(input.values.target! + 1);
  const child = await firing;
  expect(child.pending?.dialog.title).toBe('call waits');
  expect(child.console!.lines.join('\n')).toContain(
    f.model.child.name + '(' + f.model.child.id + ')',
  );
  expect(child.console!.lines.join('\n')).toContain('child status instance');
  const reply = { stepId: child.pending!.stepId, cancel: false, choice: 0, values: {} };
  const result = f.store.replyExecution(f.id, child.id, reply, 'owner');
  expect(f.store.replyExecution(f.id, child.id, reply, 'owner')).toBe(result);
  const after = await result;
  expect(after.status, after.error).toBe('waiting');
  expect(after.console!.lines.join('\n')).toContain('child status session');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const done = await f.reply(await f.stop(after), 1);
  expect(done.result).toMatchObject({ CHILD: 'instance', DONE: 'both' });
});

for (const route of ['self', 'MENU', 'ancestor'] as const) {
  test(`R02 C5.6: ${route} routing closes the right timer frame after script continuation`, async () => {
    const f = setup((m) => {
      if (route === 'ancestor') {
        m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.returnMap.put('PARENT_CONTINUED','yes');`;
        const grandchild = {
          ...newFunction('RouteGrandchild', m.table, 'XF000'),
          name: 'Route grandchild',
          table: '',
          fields: [],
          columns: [],
          filters: [],
          scripts: [
            {
              ...m.child.scripts[0]!,
              id: 'RouteScript',
              text: `instance.returnMap.put('RETURN_TO','${m.root.id}');`,
            },
          ],
        };
        m.document.functions.push(grandchild);
        m.child.scripts[0]!.text = `
          var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
          instance.callFunction('${grandchild.id}');instance.returnMap.put('TICK_CONTINUED','yes');
        `;
      } else {
        m.root.attributes.TimerOption = option;
        m.child.attributes.TimerOption = '';
        m.root.scripts[0]!.text = `
          var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
          instance.callFunction('${m.child.id}');instance.returnMap.put('TICK_CONTINUED','yes');
        `;
        m.child.scripts[0]!.text = `instance.returnMap.put('RETURN_TO','${route === 'self' ? m.root.id : 'MENU'}');`;
      }
    });
    const first = await f.start();
    const after = await f.tick(await f.arm(first));
    if (route === 'self') {
      expect(after.status, after.error).toBe('waiting');
      expect(after.console!.schedule!.armed).toBe(true);
      const done = await f.reply(await f.stop(after), 1);
      expect(done.result).toMatchObject({ TICK_CONTINUED: 'yes' });
      expect(done.result?.RETURN_TO).toBeUndefined();
    } else {
      expect(after.status, after.error).toBe('completed');
      expect(after.result).toMatchObject({ TICK_CONTINUED: 'yes' });
      if (route === 'MENU') expect(after.result?.RETURN_TO).toBe('MENU');
      else {
        expect(after.result?.PARENT_CONTINUED).toBe('yes');
        expect(after.result?.RETURN_TO).toBeUndefined();
        expect(after.console).toBeUndefined();
      }
    }
    expect(after.commits).toBe(1);
    expect(f.rows()).toEqual([{ ID: 1 }]);
  });
}

test('R02 C6.2: the same function ID in two projects keeps independent parameters, targets, messages, ownership and writes', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.attributes.TimerMessage = 'project one';
    m.root.scripts[0]!.text = `
      var n=instance.parmMap.get('INITIAL')==='parent'?1:2;
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();instance.commit();
      instance.setStatusMessage('own '+n);instance.returnMap.put('RAN',n);
    `;
  });
  const secondId = f.store.create({ name: 'Independent second project' }).id;
  const secondModel = structuredClone(f.model.definition);
  const secondRoot = secondModel.documents[0]!.functions.find((fn) => fn.id === f.model.root.id)!;
  secondRoot.attributes.TimerOption = 'REPEAT(00:00,23:59,120)';
  secondRoot.attributes.TimerMessage = 'project two';
  f.store.saveApplication(secondId, 0, secondModel);
  f.store.applyApplication(secondId, 1, f.model.document.id);
  const first = await f.start();
  const second = await f.store.startExecution(
    secondId,
    secondRoot.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { INITIAL: 'other' } },
    'owner',
  );
  expect(first.console!.lines.join('\n')).toContain('project one');
  expect(second.console!.lines.join('\n')).toContain('project two');
  const armed1 = await f.arm(first);
  const armed2 = await f.store.replyExecution(
    secondId,
    second.id,
    {
      stepId: second.pending!.stepId,
      cancel: false,
      choice: 0,
      values: {
        time: secondRoot.attributes.TimerOption,
        repeat: true,
        runNow: false,
        runOnOffDays: true,
      },
    },
    'owner',
  );
  expect(armed1.console!.schedule!.target).not.toBe(armed2.console!.schedule!.target);
  expect(() => f.store.executionState(f.id, second.id, 'owner')).toThrowError(
    expect.objectContaining({ status: 404 }),
  );
  expect(() =>
    f.store.stopTimer(f.id, second.id, armed2.console!.schedule!.generation, 'owner'),
  ).toThrowError(expect.objectContaining({ status: 404 }));
  const after1 = await f.tick(armed1);
  const schedule2 = armed2.console!.schedule!;
  f.setNow(schedule2.target!);
  const pending2 = f.store.replyExecution(
    secondId,
    second.id,
    {
      stepId: armed2.pending!.stepId,
      cancel: false,
      choice: 2,
      values: { generation: schedule2.generation, target: schedule2.target },
    },
    'owner',
  );
  f.setNow(schedule2.target! + 1);
  const after2 = await pending2;
  expect(after1.console!.lines.join('\n')).toContain('own 1');
  expect(after1.console!.lines.join('\n')).not.toContain('own 2');
  expect(after2.console!.lines.join('\n')).toContain('own 2');
  expect(after2.console!.lines.join('\n')).not.toContain('own 1');
  const stopped1 = await f.stop(after1);
  expect((await f.reply(stopped1, 1)).result?.RAN).toBe(1);
  expect(f.store.executionState(secondId, second.id, 'owner').console!.schedule!.armed).toBe(true);
  const stopped2 = await f.store.stopTimer(
    secondId,
    second.id,
    after2.console!.schedule!.generation,
    'owner',
  );
  expect(
    (
      await f.store.replyExecution(
        secondId,
        second.id,
        { stepId: stopped2.pending!.stepId, cancel: false, choice: 1, values: {} },
        'owner',
      )
    ).result?.RAN,
  ).toBe(2);
  expect(f.rows()).toEqual([{ ID: 1 }]);
  const db = openDatabase(join(f.store.root, secondId, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare(
          'SELECT ID FROM ' +
            quoteIdentifier(physicalTable(db, f.model.document.id, f.model.table.id)),
        )
        .all(),
    ).toEqual([{ ID: 2 }]);
  } finally {
    db.close();
  }
});

test('R02 C6.1: native imported and unrelated Web-authored timers run through the same scheduler', async () => {
  const xml = `<System Name="Imported timer"><Table ID="IMPORT_ROWS" Name="Native rows"><Field ID="N" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="N"/></Table><Function ID="NATIVE_JOB" Name="Native job" Type="XF000" TimerOption="REPEAT(00:00,23:59,60)" TimerMessage="native message" Script="var x=instance.createTableOperator('Insert','IMPORT_ROWS');x.setValueOf('N',11);x.execute();instance.commit();instance.setStatusMessage('native fired');"/></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Native timer',
    files: [{ name: 'timer.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  const webTable = newTable('WEB_NOTES', 'Web entries');
  webTable.fields = [{ ...newField('KEY', 'Key'), nullable: false }, newField('TEXT', 'Text')];
  webTable.keys = [{ type: 'PK', fields: ['KEY'] }];
  const web = newFunction('WEB_WORK', webTable, 'XF000');
  web.table = '';
  web.attributes.TimerOption = 'LIST(12:01,12:03)';
  web.attributes.TimerMessage = 'web message';
  web.scripts = [
    {
      id: 'web-script',
      name: 'Web script',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var x=instance.createTableOperator('Insert','WEB_NOTES');x.setValueOf('KEY','A');x.setValueOf('TEXT','web row');x.execute();instance.commit();instance.setStatusMessage('web fired');",
    },
  ];
  doc.tables.push(webTable);
  doc.functions.push(web);
  let now = Date.parse('2028-01-15T12:00:10Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'r02-generic-')),
    undefined,
    {},
    () => now,
  );
  const id = store.create({ name: 'Imported and authored' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  for (const [functionId, time, message, status] of [
    ['NATIVE_JOB', option, 'native message', 'native fired'],
    [web.id, web.attributes.TimerOption, 'web message', 'web fired'],
  ] as const) {
    const first = await store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(first.console!.lines.join('\n')).toContain(message);
    const armed = await store.replyExecution(
      id,
      first.id,
      {
        stepId: first.pending!.stepId,
        cancel: false,
        choice: 0,
        values: { time, repeat: true, runNow: false, runOnOffDays: true },
      },
      'owner',
    );
    const schedule = armed.console!.schedule!;
    now = schedule.target!;
    const firing = store.replyExecution(
      id,
      first.id,
      {
        stepId: armed.pending!.stepId,
        cancel: false,
        choice: 2,
        values: { generation: schedule.generation, target: schedule.target },
      },
      'owner',
    );
    now++;
    const after = await firing;
    expect(after.status, after.error).toBe('waiting');
    expect(after.console!.lines.join('\n')).toContain(status);
    const stopped = await store.stopTimer(
      id,
      first.id,
      after.console!.schedule!.generation,
      'owner',
    );
    expect(
      (
        await store.replyExecution(
          id,
          first.id,
          { stepId: stopped.pending!.stepId, cancel: false, choice: 1, values: {} },
          'owner',
        )
      ).status,
    ).toBe('completed');
  }
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const nativeRows = db
      .prepare('SELECT N FROM ' + quoteIdentifier(physicalTable(db, doc.id, 'IMPORT_ROWS')))
      .all();
    const webRows = db
      .prepare('SELECT KEY, TEXT FROM ' + quoteIdentifier(physicalTable(db, doc.id, webTable.id)))
      .all();
    expect(nativeRows).toEqual([{ N: 11 }]);
    expect(webRows).toEqual([{ KEY: 'A', TEXT: 'web row' }]);
    expect(nativeRows).toEqual(
      nativeTimerData(nativeTimerCase('native-import', timerReference)).nativeRows,
    );
    expect(webRows).toEqual(nativeTimerData(nativeTimerCase('authored', timerReference)).webRows);
  } finally {
    db.close();
  }
});

test.each(['complete', 'cancel', 'fail'] as const)(
  'R02 C5.7: %s report output is private, stable and never published on abort',
  async (outcome) => {
    let now = Date.parse('2028-01-15T12:00:10Z');
    const store = new ProjectStore(
      mkdtempSync(join(tmpdir(), 'r02-pdf-')),
      undefined,
      {},
      () => now,
    );
    const id = store.create({ name: 'Timer PDF' }).id;
    const m = reportFixture('NestedPDF');
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.parmMap.put('KEY','one');instance.callFunction('${m.report.id}');var d=session.getOptionDialog();d.addOption('finish');d.request('PDF child done');${outcome === 'fail' ? "throw Error('after PDF');" : ''}`;
    store.saveApplication(id, 0, m.definition);
    store.applyApplication(id, 1, m.document.id);
    store.writeApplicationRecord(id, m.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'one', TITLE: 'Private PDF' },
    });
    const start = await store.startExecution(
      id,
      m.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const armed = await store.replyExecution(
      id,
      start.id,
      {
        stepId: start.pending!.stepId,
        cancel: false,
        choice: 0,
        values: { time: option, repeat: true, runNow: false, runOnOffDays: true },
      },
      'owner',
    );
    const schedule = armed.console!.schedule!;
    now = schedule.target!;
    const tick = store.replyExecution(
      id,
      start.id,
      {
        stepId: armed.pending!.stepId,
        cancel: false,
        choice: 2,
        values: { generation: schedule.generation, target: schedule.target },
      },
      'owner',
    );
    now++;
    const waiting = await tick;
    expect(waiting.pending?.dialog.title, waiting.error).toBe('PDF child done');
    expect(waiting.outputs ?? []).toEqual([]);
    const internal = (
      store as unknown as {
        executions: Map<string, { execution: { outputs: Map<string, unknown> } }>;
      }
    ).executions.get(start.id)!.execution;
    const outputId = [...internal.outputs.keys()][0]!;
    expect(outputId).toBeTruthy();
    expect(() => store.executionOutput(id, start.id, outputId, 'owner')).toThrow();
    expect(() => store.executionOutput(id, start.id, outputId, 'other')).toThrow();
    if (outcome === 'cancel') {
      expect((await store.cancelExecution(id, start.id, 'owner')).status).toBe('cancelled');
      expect(store.executionState(id, start.id, 'owner').outputs ?? []).toEqual([]);
      expect(internal.outputs.size).toBe(0);
      expect(() => store.executionOutput(id, start.id, outputId, 'owner')).toThrow();
      return;
    }
    const after = await store.replyExecution(
      id,
      start.id,
      { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} },
      'owner',
    );
    if (outcome === 'fail') {
      expect(after.status).toBe('failed');
      expect(after.error).toContain('after PDF');
      expect(after.outputs ?? []).toEqual([]);
      expect(internal.outputs.size).toBe(0);
      expect(() => store.executionOutput(id, start.id, outputId, 'owner')).toThrow();
      return;
    }
    const stopped = await store.stopTimer(
      id,
      start.id,
      after.console!.schedule!.generation,
      'owner',
    );
    const done = await store.replyExecution(
      id,
      start.id,
      { stepId: stopped.pending!.stepId, cancel: false, choice: 1, values: {} },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.outputs).toHaveLength(1);
    const output = done.outputs![0]!;
    expect(output.id).toBe(outputId);
    const bytes = store.executionOutput(id, start.id, output.id, 'owner').bytes;
    expect(Buffer.from(bytes).subarray(0, 4).toString()).toBe('%PDF');
    expect(store.executionOutput(id, start.id, output.id, 'owner').bytes).toEqual(bytes);
    expect(() => store.executionOutput(id, start.id, output.id, 'other')).toThrow();
  },
);

test('R02 C4.12: a suspended tick excludes backup, apply and competing executions until Stop and Exit', async () => {
  const f = setup((m) => {
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${m.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${m.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      var d=session.getOptionDialog();d.addOption('continue');d.request('Busy tick');instance.rollback();
    `;
  });
  const initial = await f.start();
  const waiting = await f.tick(await f.arm(initial));
  expect(waiting.pending?.dialog.title).toBe('Busy tick');
  for (const operation of [
    () => f.store.exportBackup(f.id),
    () => f.store.applyApplication(f.id, 1, f.model.document.id),
    () => f.start(),
  ])
    expect(operation).toThrowError(
      expect.objectContaining({ status: 409, message: expect.stringContaining('入力待ち') }),
    );
  const stopped = await f.stop(waiting);
  expect(stopped.console!.schedule!.armed).toBe(false);
  const idle = await f.reply(stopped, 0);
  expect(idle.pending?.dialog.kind, idle.error).toBe('timerConsole');
  const done = await f.reply(idle, 1);
  expect(done.status, done.error).toBe('completed');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  expect(f.store.exportBackup(f.id).files.length).toBeGreaterThan(0);
  f.store.applyApplication(f.id, 1, f.model.document.id);
  const next = await f.start();
  expect(next.status).toBe('waiting');
  await f.store.cancelExecution(f.id, next.id, 'owner');
});
