import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { newFunction } from '@xtea/model';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(
  mode: 'CONSOLE' | 'NOW',
  script: string,
  configure?: (model: ReturnType<typeof executionFixture>) => void,
) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-console-')));
  const id = store.create({ name: 'Console owner' }).id;
  const model = executionFixture('TimerOwner');
  model.root.attributes.TimerOption = mode;
  model.root.attributes.TimerMessage = 'Custom notice';
  model.root.scripts[0]!.text = script.replaceAll('$TABLE', model.table.id);
  configure?.(model);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const start = (parameters: Record<string, unknown> = { INITIAL: 'original' }) =>
    store.startExecution(
      id,
      model.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const reply = (state: ExecutionState, choice: number) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        choice,
        values: {},
      },
      'owner',
    );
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
  const assertNoLock = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      db.exec('BEGIN IMMEDIATE; ROLLBACK');
    } finally {
      db.close();
    }
  };
  return { store, id, model, start, reply, rows, assertNoLock };
}

test('RV-06 host console message consumption does not dispatch the script Map remove hook', async () => {
  const numbers = numberingFixture('TimerProjection').numbers;
  const f = setup(
    'NOW',
    `
    function insert(id){const op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',id);op.setValueOf('COUNT',0);op.execute();}
    insert(1);instance.commit();insert(2);
    instance.returnMap.put('RETURN_MESSAGE','display once');
    instance.returnMap.remove=function(key){
      instance.setProcessLog('remove hook ran');
      try { session.getNextNumber('PLAIN'); } catch(e) {}
      try { session.deleteFile('kept.txt'); } catch(e) {}
      try { instance.commit(); } catch(e) {}
    };
    // Keep the method non-enumerable: it is not a public Map entry.
    Object.defineProperty(instance.returnMap,'remove',{enumerable:false});
  `,
    (model) => {
      model.document.tables.push(numbers);
      model.document.attributes.NumberingTable = numbers.id;
      model.document.functions.push(newFunction('TimerProjectionControl', numbers, 'XF200'));
    },
  );
  f.store.writeApplicationRecord(f.id, 'TimerProjectionControl', 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '7', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  f.store.putWorkspaceFile(f.id, 0, 'kept.txt', Buffer.from('kept').toString('base64'));
  const path = join(f.store.root, f.id, 'data.sqlite3');
  const journal = readFileSync(path + '.numbers'),
    workspace = readFileSync(path + '.workspace');
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return {
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        control: db
          .prepare(
            'SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.model.document.id, numbers.id)),
          )
          .all(),
      };
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  try {
    const failed = await f.reply(await f.start(), 0);
    expect(failed.status, failed.error).toBe('failed');
    expect(failed.error).toContain('未確定');
    expect(failed.commits).toBe(1);
    expect(failed.logs).not.toContain('remove hook ran');
    expect(f.rows()).toEqual([{ ID: 1 }]);
    const after = snapshot();
    expect(after.history.slice(0, -1)).toEqual(before.history);
    expect(after.history.at(-1)?.operation).toBe('operator-insert');
    expect(after.versions.slice(0, -1)).toEqual(before.versions);
    expect(after.versions.at(-1)?.record_key).toBe('["1"]');
    expect(after.control).toEqual(before.control);
    expect(readFileSync(path + '.numbers')).toEqual(journal);
    expect(readFileSync(path + '.workspace')).toEqual(workspace);
  } finally {
    await f.store.closeExecutions();
  }
});

for (const mode of ['CONSOLE', 'NOW'] as const) {
  test(`R02 C2.2/C2.23 ${mode}: open waits for Start, Exit before Start returns the mode-specific code, without a transaction lock`, async () => {
    const f = setup(mode, "instance.returnMap.put('RAN','yes');");
    const first = await f.start();
    expect(first.status, first.error).toBe('waiting');
    expect(first.pending?.dialog.kind).toBe('timerConsole');
    expect(first.console).toMatchObject({
      mode: mode.toLowerCase(),
      lines: ['Custom notice'],
      executed: false,
    });
    expect(f.rows()).toEqual([]);
    f.assertNoLock();
    expect(() => f.store.endApplicationSession(f.id, 'owner')).toThrow('実行中');
    expect(() => f.store.executionState(f.id, first.id, 'other')).toThrow('見つかりません');
    const done = await f.reply(first, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toEqual({
      INITIAL: 'original',
      RETURN_CODE: mode === 'CONSOLE' ? '01' : '00',
    });
    expect(done.logs).toContain('Custom notice');
    expect(f.rows()).toEqual([]);
    f.store.endApplicationSession(f.id, 'owner');
  });
}

test('R02 C4.6 partial: an idle console can exit or cancel while an outside connection owns the writer lock', async () => {
  for (const exit of [true, false]) {
    const f = setup('CONSOLE', "instance.returnMap.put('RAN','yes');");
    const first = await f.start();
    const writer = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      writer.exec('BEGIN IMMEDIATE');
      const done = exit
        ? await f.reply(first, 1)
        : await f.store.cancelExecution(f.id, first.id, 'owner');
      expect(done.status, done.error).toBe(exit ? 'completed' : 'cancelled');
      expect(done.result?.RAN).toBeUndefined();
    } finally {
      if (writer.isTransaction) writer.exec('ROLLBACK');
      writer.close();
    }
  }
});

test('R02 C4.3 partial: a competing writer rejects Start without executing and preserves the original lock error', async () => {
  const f = setup('NOW', "instance.returnMap.put('RAN','yes');");
  const first = await f.start();
  const writer = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    writer.exec('BEGIN IMMEDIATE');
    const failed = await f.reply(first, 0);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/locked|busy/i);
    expect(failed.error).not.toContain('savepoint');
    expect(failed.result?.RAN).toBeUndefined();
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
  f.assertNoLock();
}, 20000);

test('R02 C2.2/C2.3 and C3.3–C3.5: Start runs once, status replaces, process log stays separate and current return Map consumes its message', async () => {
  const f = setup(
    'CONSOLE',
    `
    instance.setStatusMessage('one'); instance.setStatusMessage('two'); instance.setStatusMessage('replacement',true);
    instance.setProcessLog('audit');
    instance.parmMap.put('RETURN_MESSAGE','argument stays');
    instance.returnMap.put('RETURN_MESSAGE','visible message');
    instance.returnMap.put('RESULT',instance.parmMap.get('RETURN_MESSAGE'));
  `,
  );
  const first = await f.start();
  const startReply = { stepId: first.pending!.stepId, cancel: false, choice: 0, values: {} };
  const after = await f.store.replyExecution(f.id, first.id, startReply, 'owner');
  expect(after.status, after.error).toBe('waiting');
  expect(after.console?.executed).toBe(true);
  const text = after.console!.lines.join('\n');
  expect(text).toContain('one');
  expect(text).toContain('replacement');
  expect(text).toMatch(/replacement \(\d{2}-\d{2}:\d{2}:\d{2}\) - \(\d{2}-\d{2}:\d{2}:\d{2}\)/);
  expect(text).not.toContain('two');
  expect(text).toContain('visible message');
  expect(text).not.toContain('audit');
  expect(after.logs).toContain('audit');
  expect(await f.store.replyExecution(f.id, first.id, startReply, 'owner')).toEqual(after);
  expect(() =>
    f.store.replyExecution(f.id, first.id, { ...startReply, choice: 1 }, 'owner'),
  ).toThrow('同じ入力ID');
  expect(() => f.reply(after, 0)).toThrow('実行できない');
  f.assertNoLock();
  const done = await f.reply(after, 1);
  expect(done.result).toEqual({ INITIAL: 'original', RETURN_CODE: '00', RESULT: 'argument stays' });
  expect(done.logs.join('\n')).toContain('audit');
  expect(done.logs.join('\n')).toContain('visible message');
});

test.each([
  [
    '99-message',
    "instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE','bad result');",
    'bad result',
    false,
    '99',
  ],
  ['99-default', "instance.returnMap.put('RETURN_CODE','99');", '異常終了', false, '99'],
  ['zero-message', "instance.returnMap.put('RETURN_MESSAGE',0);", '0', false, '00'],
  ['empty-message', "instance.returnMap.put('RETURN_MESSAGE','');", '正常に完了', true, '00'],
  ['numeric-99', "instance.returnMap.put('RETURN_CODE',99);", '正常に完了', false, 99],
  ['null-message', "instance.returnMap.put('RETURN_MESSAGE',null);", '正常に完了', true, '00'],
] as const)(
  'R02 C3.6/C3.7 %s: message branch and returned key presence',
  async (_label, script, expected, retained, code) => {
    const f = setup('NOW', script);
    const first = await f.start();
    const after = await f.reply(first, 0);
    expect(after.status, after.error).toBe('waiting');
    expect(after.console!.lines.join('\n')).toContain(expected);
    const done = await f.reply(after, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe(code);
    expect(Object.hasOwn(done.result!, 'RETURN_MESSAGE')).toBe(retained);
  },
);

test('R02 C3.7: boxed Long messages render exact decimal text without changing the argument Map', async () => {
  const f = setup('NOW', "instance.returnMap.put('RETURN_MESSAGE',instance.parmMap.get('LONG'));");
  const long = { $xteaLong: '9223372036854775807' };
  const first = await f.start({ LONG: long });
  const after = await f.reply(first, 0);
  expect(after.console!.lines.join('\n')).toContain(long.$xteaLong);
  const done = await f.reply(after, 1);
  expect(done.result).toEqual({ LONG: long, RETURN_CODE: '00' });
});

test('R02 C2.20: a new console gets fresh variants, Maps, global scope and error state', async () => {
  const f = setup(
    'CONSOLE',
    `
    if(instance.getVariant('n')!=='' || typeof marker!=='undefined') throw Error('owner leaked');
    if(instance.returnMap.get('RETURN_CODE')!=='00' || instance.returnMap.get('payload')!==instance.parmMap.get('payload')) throw Error('wrong initial Map');
    var marker='prior';instance.setVariant('n',1);
    if(instance.parmMap.get('fail')) instance.returnMap.put('RETURN_CODE','99');
    instance.returnMap.put('FRESH','yes');
  `,
  );
  const failedOwner = await f.start({ fail: true, payload: { value: 1 } });
  const failedTick = await f.reply(failedOwner, 0);
  expect(failedTick.console!.lines.join('\n')).toContain('異常終了');
  expect((await f.reply(failedTick, 1)).result?.RETURN_CODE).toBe('99');
  const newOwner = await f.start({ fail: false, payload: { value: 2 } });
  const freshTick = await f.reply(newOwner, 0);
  expect(freshTick.console!.lines.join('\n')).toContain('正常に完了');
  const done = await f.reply(freshTick, 1);
  expect(done.result).toMatchObject({ RETURN_CODE: '00', FRESH: 'yes', payload: { value: 2 } });
});

test('R02 C3.3: replacing with an empty console is safe', async () => {
  const f = setup(
    'NOW',
    `var d=session.getInputDialog();d.addField('value','KANJI');d.request('pause');instance.setStatusMessage('empty replacement',true);`,
  );
  const first = await f.start();
  const suspended = await f.reply(first, 0);
  expect(suspended.pending?.dialog.kind).toBe('input');
  // Unit-only edge: clear the retained console before the suspended script resumes.
  f.store.executionState(f.id, first.id, 'owner').console!.lines = [];
  const after = await f.store.replyExecution(
    f.id,
    first.id,
    { stepId: suspended.pending!.stepId, cancel: false, values: {} },
    'owner',
  );
  expect(after.status, after.error).toBe('waiting');
  expect(after.console!.lines.join('\n')).toContain('empty replacement');
  await f.reply(after, 1);
});

for (const mode of ['CONSOLE', 'NOW'] as const)
  test(`RV-R02-C-02: empty ${mode} retains an argument RETURN_MESSAGE without displaying it`, async () => {
    const f = setup(mode, '');
    const first = await f.start({ RETURN_MESSAGE: 'keep' });
    const after = await f.reply(first, 0);
    expect(after.status, after.error).toBe('waiting');
    expect(after.console!.lines.join('\n')).not.toContain('keep');
    const done = await f.reply(after, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '00', RETURN_MESSAGE: 'keep' });
    expect(done.logs.join('\n')).not.toContain('keep');
  });

test('R02 C6.4 partial: empty immediate-console Script is a no-op without a fabricated result message', async () => {
  const f = setup('NOW', '');
  const first = await f.start();
  const after = await f.reply(first, 0);
  expect(after.status, after.error).toBe('waiting');
  expect(after.console?.executed).toBe(true);
  expect(after.console!.lines.join('\n')).toContain('開始しました');
  expect(after.console!.lines.join('\n')).not.toContain('正常に完了');
  const done = await f.reply(after, 1);
  expect(done.result).toEqual({ INITIAL: 'original', RETURN_CODE: '00' });
});

test('R02 C3.3: replacing a multiline status keeps its preceding lines and reports long-message clipping', async () => {
  const f = setup(
    'NOW',
    `instance.setStatusMessage('first line\\nold last');instance.setStatusMessage('replacement',true);instance.setStatusMessage('x'.repeat(17000));instance.setProcessLog('p'.repeat(17000));`,
  );
  const first = await f.start();
  const after = await f.reply(first, 0);
  const visible = after.console!.lines.join('\n');
  expect(visible).toContain('first line');
  expect(visible).not.toContain('old last');
  expect(visible).toContain('replacement');
  expect(visible).toContain('616 characters omitted');
  expect(visible).not.toContain('ppppp');
  const done = await f.reply(after, 1);
  expect(done.logs.join('\n')).toContain('616 characters omitted');
});

test('R02 C3.12: exactly the log limit is retained without an unnecessary omission marker', async () => {
  const f = setup('NOW', `for(var i=0;i<197;i++) instance.setStatusMessage('line '+i);`);
  const first = await f.start();
  const after = await f.reply(first, 0);
  expect(after.console!.lines).toHaveLength(200);
  expect(after.console!.omitted).toBe(0);
  const done = await f.reply(after, 1);
  expect(done.logs).toHaveLength(200);
  expect(done.logs[0]).toBe('Custom notice');
  expect(done.logs.at(-1)).toContain('正常に完了');
});

test('R02 C3.12: console and process record explicitly report line overflow', async () => {
  const f = setup('NOW', `for(var i=0;i<205;i++) instance.setStatusMessage('line '+i);`);
  const first = await f.start();
  const after = await f.reply(first, 0);
  expect(after.status, after.error).toBe('waiting');
  expect(after.console!.lines).toHaveLength(200);
  expect(after.console!.omitted).toBeGreaterThan(0);
  expect(after.console!.lines.at(-1)).toContain('正常に完了');
  const done = await f.reply(after, 1);
  expect(done.logs[0]).toMatch(/^\d+ lines omitted$/);
  expect(done.logs.at(-1)).toContain('正常に完了');
});

test('R02 C5.3: normal string 99 rolls back the uncommitted tick before waiting for Exit', async () => {
  const f = setup(
    'NOW',
    `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.returnMap.put('RETURN_CODE','99');`,
  );
  const first = await f.start();
  const after = await f.reply(first, 0);
  expect(after.status, after.error).toBe('waiting');
  expect(after.console!.lines.join('\n')).toContain('異常終了');
  expect(f.rows()).toEqual([]);
  f.assertNoLock();
  expect((await f.reply(after, 1)).result?.RETURN_CODE).toBe('99');
});

test('R02 C4.3/C5.3: an explicit checkpoint survives an uncommitted tail error and the owner releases the database', async () => {
  const f = setup(
    'NOW',
    `
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
    var next=instance.createTableOperator('Insert','$TABLE');next.setValueOf('ID',2);next.setValueOf('COUNT',2);next.execute();
  `,
  );
  const first = await f.start();
  const failed = await f.reply(first, 0);
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('未確定');
  expect(failed.console!.lines.join('\n')).toContain('未確定');
  expect(f.rows()).toEqual([{ ID: 1 }]);
  f.assertNoLock();
});

test('R02 C4.2/C4.3: cancel and thrown exceptions abort the pending tail while preserving an explicit checkpoint', async () => {
  for (const end of [
    "instance.cancelWithMessage('bad');instance.commit();",
    "throw new Error('bad');",
  ]) {
    const f = setup(
      'NOW',
      `
      var a=instance.createTableOperator('Insert','$TABLE');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','$TABLE');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();${end}
    `,
    );
    const first = await f.start();
    const after = await f.reply(first, 0);
    expect(after.console!.lines.join('\n')).toContain('bad');
    const cancelled = end.startsWith('instance.cancel');
    expect(f.rows()).toEqual(cancelled ? [{ ID: 1 }, { ID: 2 }] : [{ ID: 1 }]);
    expect(after.commits).toBe(cancelled ? 2 : 1);
    if (cancelled) {
      expect(after.status, after.error).toBe('waiting');
      const done = await f.reply(after, 1);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe('99');
    } else {
      expect(after.status).toBe('failed');
      expect(after.error).toContain('bad');
    }
    f.assertNoLock();
  }
});

test.each(['NOW', 'CONSOLE'] as const)(
  'RV-FIX-1118a-01/03: %s cancel permits a real explicit commit and consumes RETURN_MESSAGE',
  async (mode) => {
    const f = setup(
      mode,
      `
      var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
      instance.cancelWithMessage('bad');instance.commit();
      instance.returnMap.put('AFTER',1);instance.returnMap.put('RETURN_MESSAGE','business notice');
    `,
    );
    const after = await f.reply(await f.start(), 0);
    expect(after.status, after.error).toBe('waiting');
    expect(after.commits).toBe(1);
    expect(f.rows()).toEqual([{ ID: 1 }]);
    expect(after.console!.lines.join('\n')).toContain('bad');
    expect(after.console!.lines.filter((line) => line.includes('business notice'))).toHaveLength(1);
    const done = await f.reply(after, 1);
    expect(done.result).toMatchObject({ RETURN_CODE: '99', AFTER: 1 });
    expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(done.commits).toBe(1);
    expect(f.rows()).toEqual([{ ID: 1 }]);
    f.assertNoLock();
  },
);

test('R02 C5.8: malformed final RETURN_CODE fails without committing a pending row', async () => {
  for (const code of [
    "instance.returnMap.remove('RETURN_CODE');",
    "instance.returnMap.put('RETURN_CODE',null);",
    "instance.returnMap.put('RETURN_CODE',{});",
  ]) {
    const f = setup(
      'NOW',
      `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();${code}`,
    );
    const first = await f.start();
    const failed = await f.reply(first, 0);
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('RETURN_CODE');
    expect(f.rows()).toEqual([]);
    f.assertNoLock();
  }
});
