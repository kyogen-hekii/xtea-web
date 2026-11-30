import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction, type ModelScript } from '@xtea/model';
import { afterEach, expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ScriptExecution, type NativeFunctionCloseEvent } from './application-execution';
import { physicalTable, quoteIdentifier } from './application-store';
import { SessionLoginScriptLifecycle } from './application-session-login-script';
import { bindSession, newRuntimeSession } from './application-session';
import { closeDatabase, openDatabase } from './sqlite';
import { ProjectStore } from './index';

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function script(id: string, event: string, text: string): ModelScript {
  return { id, name: id, event, phase: '', text, attributes: {} };
}

function setup(prefix: string, failingClose = false, loginSource?: string) {
  const model = executionFixture(prefix);
  model.document.scripts = [
    script(
      prefix + '_Login',
      'LoginScript',
      loginSource ??
        `
      var status = session.getStatus();
      if (session.status !== status) throw Error('Session status alias mismatch');
      if (status === 'ACT') {
        var startupBinding = 'binding:' + session.getSessionID();
        session.setAttribute('S11_startStatus', status);
        session.setAttribute('S11_startBinding', startupBinding);
      } else {
        session.setAttribute('S11_closeStatus', status);
        session.setAttribute('S11_closeBinding', startupBinding);
        var receipt = session.createTableOperator('Select', '${model.table.id}');
        receipt.addKeyValue('ID', 9);
        if (!receipt.next()) throw Error('committed receipt is not visible');
        session.setAttribute('S11_closeReceipt', receipt.getValueOf('NOTE'));
        ${failingClose ? "throw Error('closing LoginScript failure');" : ''}
      }
    `,
    ),
  ];
  const directory = mkdtempSync(join(tmpdir(), 'xtea-session-login-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = new ProjectStore(directory);
  cleanups.push(() => store.closeExecutions());
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(directory, id, 'data.sqlite3'));
  cleanups.push(() => closeDatabase(db));
  const session = newRuntimeSession(db, model.document, 1);
  bindSession(db, session, model.document);
  const login = new SessionLoginScriptLifecycle(db, model.document);
  cleanups.push(() => login.discard());
  return { ...model, store, id, db, session, login };
}

function committedReceipt(
  db: ReturnType<typeof openDatabase>,
  document: ReturnType<typeof executionFixture>['document'],
  tableId: string,
  value: string,
) {
  const table = quoteIdentifier(physicalTable(db, document.id, tableId));
  db.prepare(`INSERT INTO ${table} (ID, COUNT, NOTE) VALUES (9, 1, ?)`).run(value);
  return { kind: 'committed' as const, receipt: { id: 'receipt-' + value } };
}

function executionWithCloseObserver(
  f: ReturnType<typeof setup>,
  functionId: string,
  observer: (event: NativeFunctionCloseEvent) => void,
  parameters: ConstructorParameters<typeof ScriptExecution>[4] = {},
) {
  return new ScriptExecution(
    f.db,
    f.document,
    f.session,
    functionId,
    parameters,
    () => {},
    () => {},
    undefined,
    undefined,
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    observer,
  );
}

function runWithCloseObserver(
  f: ReturnType<typeof setup>,
  functionId: string,
  observer: (event: NativeFunctionCloseEvent) => void,
  parameters: ConstructorParameters<typeof ScriptExecution>[4] = {},
) {
  return executionWithCloseObserver(f, functionId, observer, parameters).start();
}

test('startup ACT state and ACT bindings survive per Session through committed END evaluation', async () => {
  const first = setup('LoginIsolationOne');
  const second = setup('LoginIsolationTwo');
  expect(first.login.status).toBe('ACT');
  expect(second.login.status).toBe('ACT');
  expect(first.session.attributes.S11_startStatus).toBe('ACT');
  expect(second.session.attributes.S11_startStatus).toBe('ACT');

  const firstEnd = await first.login.explicitEnd(() =>
    committedReceipt(first.db, first.document, first.table.id, 'committed-one'),
  );
  const secondEnd = await second.login.explicitEnd(() =>
    committedReceipt(second.db, second.document, second.table.id, 'committed-two'),
  );

  expect(firstEnd).toMatchObject({
    kind: 'ended',
    status: 'END',
    receipt: { id: 'receipt-committed-one' },
  });
  expect(secondEnd).toMatchObject({
    kind: 'ended',
    status: 'END',
    receipt: { id: 'receipt-committed-two' },
  });
  expect(first.session.attributes).toMatchObject({
    S11_closeStatus: 'END',
    S11_closeBinding: first.session.attributes.S11_startBinding,
    S11_closeReceipt: 'committed-one',
  });
  expect(second.session.attributes).toMatchObject({
    S11_closeStatus: 'END',
    S11_closeBinding: second.session.attributes.S11_startBinding,
    S11_closeReceipt: 'committed-two',
  });
  expect(first.session.attributes.S11_startBinding).not.toBe(
    second.session.attributes.S11_startBinding,
  );
  expect(first.login.status).toBe('END');
  expect(second.login.status).toBe('END');
});

test('each retained LoginScript evaluation gets its own API call budget', async () => {
  const f = setup(
    'LoginApiBudget',
    false,
    `
    var status = session.getStatus();
    if (status === 'ACT') {
      for (var i = 0; i < 600; i++) session.getToday();
      session.setAttribute('S11_startApiBudget', 'ok');
    } else {
      for (var i = 0; i < 600; i++) session.getToday();
      session.setAttribute('S11_closeApiBudget', 'ok');
    }
    `,
  );

  const result = await f.login.explicitEnd(() =>
    committedReceipt(f.db, f.document, f.table.id, 'api-budget'),
  );

  expect(result).toMatchObject({ kind: 'ended', status: 'END' });
  expect(f.session.attributes).toMatchObject({
    S11_startApiBudget: 'ok',
    S11_closeApiBudget: 'ok',
  });
});

test('only a native 99 close sticks across child 00 and rollback; overwritten live Map code does not', async () => {
  const f = setup('LoginCloseEvents');
  const mapOnly = newFunction('LoginCloseEvents_MapOnly', f.table, 'XF000');
  mapOnly.scripts = [
    script(
      'LoginCloseEvents_MapOnlyScript',
      'execute',
      "instance.returnMap.put('RETURN_CODE','99'); instance.returnMap.put('RETURN_CODE','00');",
    ),
  ];
  const healthy = newFunction('LoginCloseEvents_Healthy', f.table, 'XF000');
  healthy.scripts = [
    script(
      'LoginCloseEvents_HealthyScript',
      'execute',
      "instance.returnMap.put('RETURN_CODE','00');",
    ),
  ];
  f.document.functions.push(mapOnly, healthy);
  const closes: { functionId: string; returnCode: unknown }[] = [];
  const judgments: boolean[] = [];
  const observe = (event: NativeFunctionCloseEvent) => {
    closes.push(event);
    f.login.observeFunctionClose(event);
    judgments.push(f.login.hasErrorJudgment);
  };

  f.root.scripts[0]!.text = `instance.callFunction('${mapOnly.id}');`;
  let result = await runWithCloseObserver(f, f.root.id, observe);
  expect(result.status).toBe('completed');
  expect(closes.map((event) => event.functionId)).toEqual([mapOnly.id, f.root.id]);
  expect(closes[0]).toEqual({ functionId: mapOnly.id, returnCode: '00' });
  expect(judgments).toEqual([false, false]);
  expect(f.login.hasErrorJudgment).toBe(false);

  closes.length = 0;
  judgments.length = 0;
  f.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','99');";
  f.root.scripts[0]!.text = `
    instance.callFunction('${f.child.id}');
    instance.callFunction('${healthy.id}');
    instance.rollback();
  `;

  result = await runWithCloseObserver(f, f.root.id, observe);
  expect(result.status).toBe('completed');
  expect(closes.map((event) => event.functionId)).toEqual([f.child.id, healthy.id, f.root.id]);
  expect(closes[0]).toEqual({ functionId: f.child.id, returnCode: '99' });
  expect(closes[1]).toEqual({ functionId: healthy.id, returnCode: '00' });
  expect(judgments).toEqual([true, true, true]);
  expect(f.login.hasErrorJudgment).toBe(true);
  expect(f.login.status).toBe('ACT');

  const ended = await f.login.explicitEnd(() =>
    committedReceipt(f.db, f.document, f.table.id, 'after-rewind'),
  );
  expect(ended).toMatchObject({ kind: 'ended', status: 'ERR' });
  expect(f.session.attributes).toMatchObject({
    S11_closeStatus: 'ERR',
    S11_closeBinding: f.session.attributes.S11_startBinding,
    S11_closeReceipt: 'after-rewind',
  });
});

test('a normal root function close with 99 is observed before its boundary rollback', async () => {
  const f = setup('LoginRootClose');
  f.root.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','99');";
  const closes: NativeFunctionCloseEvent[] = [];
  const result = await runWithCloseObserver(f, f.root.id, (event) => {
    closes.push(event);
    f.login.observeFunctionClose(event);
  });

  expect(result.status).toBe('completed');
  expect(closes).toEqual([{ functionId: f.root.id, returnCode: '99' }]);
  expect(f.login.hasErrorJudgment).toBe(true);
  const ended = await f.login.explicitEnd(() =>
    committedReceipt(f.db, f.document, f.table.id, 'root-error'),
  );
  expect(ended).toMatchObject({ kind: 'ended', status: 'ERR' });
});

test('ordinary script errors close both child and root functions with observed 99 results', async () => {
  const f = setup('LoginNormalErrorClose');
  f.child.scripts[0]!.text = "throw Error('ordinary child failure');";
  f.root.scripts[0]!.text = `instance.callFunction('${f.child.id}');`;
  const closes: NativeFunctionCloseEvent[] = [];
  const result = await runWithCloseObserver(f, f.root.id, (event) => {
    closes.push(event);
    f.login.observeFunctionClose(event);
  });

  expect(result.status).toBe('completed');
  expect(closes).toEqual([
    { functionId: f.child.id, returnCode: '99' },
    { functionId: f.root.id, returnCode: '99' },
  ]);
  expect(f.login.hasErrorJudgment).toBe(true);
  const ended = await f.login.explicitEnd(() =>
    committedReceipt(f.db, f.document, f.table.id, 'ordinary-error'),
  );
  expect(ended).toMatchObject({ kind: 'ended', status: 'ERR' });
});

test('recoverable XF200 execution errors notify the close observer with the finalized 99 result', async () => {
  const f = setup('LoginRecoveredErrorClose');
  const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
  edit.scripts = [
    script('LoginRecoveredErrorClose_Read', 'BR', "throw Error('record read failure');"),
  ];
  const closes: NativeFunctionCloseEvent[] = [];
  const result = await runWithCloseObserver(
    f,
    edit.id,
    (event) => {
      closes.push(event);
      f.login.observeFunctionClose(event);
    },
    { ID: 1, INSTANCE_MODE: 'EDIT' },
  );

  expect(result.status).toBe('completed');
  expect(closes).toEqual([{ functionId: edit.id, returnCode: '99' }]);
  expect(f.login.hasErrorJudgment).toBe(true);
  const ended = await f.login.explicitEnd(() =>
    committedReceipt(f.db, f.document, f.table.id, 'recovered-error'),
  );
  expect(ended).toMatchObject({ kind: 'ended', status: 'ERR' });
});

test('XF110 invalid null return code is rejected before the close observer runs', async () => {
  const f = setup('LoginInvalidClose');
  const batch = newFunction('LoginInvalidClose_Batch', f.table, 'XF110');
  f.document.functions.push(batch);
  const closes: NativeFunctionCloseEvent[] = [];
  const execution = executionWithCloseObserver(f, batch.id, (event) => {
    closes.push(event);
    f.login.observeFunctionClose(event);
  });
  const internals = execution as unknown as {
    batch: (...args: unknown[]) => Promise<{
      parameters: Record<string, unknown>;
      returnMap: Record<string, unknown>;
      normalErrorReturn: boolean;
    }>;
  };
  vi.spyOn(internals, 'batch').mockResolvedValue({
    parameters: {},
    returnMap: { RETURN_CODE: null },
    normalErrorReturn: false,
  });

  const result = await execution.start();

  expect(result.status).toBe('failed');
  expect(result.error).toContain('RETURN_CODE must be a non-null scalar');
  expect(closes).toEqual([]);
  expect(f.login.hasErrorJudgment).toBe(false);
});

test('forced close uses the retained ERR scope once, with projected identity and no external authority', () => {
  const f = setup(
    'ForcedClose',
    false,
    `
    if (session.status === 'ACT') {
      var binding = session.sessionID;
      session.setUserAttribute(' Region ', ' East ');
    }
    else {
      if (session.status !== 'ERR' || binding !== session.sessionID) throw Error('bad close scope');
      session.setAttribute('closeUser', session.getUserAttribute('Name'));
      session.setUserAttribute('closedRegion', session.getUserAttribute('Region'));
      try { session.createTableOperator('Select', '${'ForcedClose'}'); } catch (_) {}
    }
  `,
  );
  f.session.user = { ID: 'operator', Name: 'Operator' };
  expect(f.login.forceClose()).toMatchObject({ status: 'ERR', diagnostic: expect.any(String) });
  expect(f.session.attributes.closeUser).toBe('Operator');
  expect(f.session.attributes.closedRegion).toBe('East');
  expect(f.login.forceClose()).toBeUndefined();
});

test('LoginScript cannot override the authenticated identity with setUserAttribute', () => {
  const f = setup(
    'ProtectedIdentity',
    false,
    `
    if (session.status !== 'ACT') {
      try { session.setUserAttribute(' ID ', 'another-user'); } catch (_) {}
    }
  `,
  );
  f.session.user = { ID: 'operator' };
  expect(f.login.forceClose()).toMatchObject({ status: 'ERR', diagnostic: expect.any(String) });
  expect(f.session.user.ID).toBe('operator');
  expect(Object.hasOwn(f.session.attributes, 'ID')).toBe(false);
});

test('graceful store shutdown traces one ERR turn with the retained ACT binding', async () => {
  const f = setup(
    'ShutdownLogin',
    false,
    `
    if (session.status === 'ACT') {
      var bound=session.sessionID;
      session.setUserAttribute('site','east');
    } else if (session.status !== 'ERR' || bound !== session.sessionID || session.getUserAttribute('site') !== 'east') {
      throw Error('not the startup binding');
    }
  `,
  );
  f.store.enableSessionWorkspaceRoots();
  const session = f.store.activeApplication(f.id, 'host shutdown').session.id;
  await Promise.all([f.store.closeExecutions(), f.store.closeExecutions()]);
  expect(f.store.observedApplicationSession(f.id, 'host shutdown')).toBeUndefined();
  const history = f.store.operationalHistory(f.id).entries.map(({ record }) => record);
  const ends = history.filter(
    (record) => record.sessionId === session && record.sessionEvent === 'ERR',
  );
  expect(ends).toMatchObject([{ outcome: 'failed' }]);
  expect(ends[0]!.error).toBeUndefined();
  expect(
    history.filter((record) => record.sessionId === session && record.phase === 'login-end'),
  ).toMatchObject([{ outcome: 'completed' }]);
});

test('conflicted explicit end and forced discard do not run closing LoginScript', async () => {
  const f = setup('LoginDiscard');
  const conflict = await f.login.explicitEnd(() => ({
    kind: 'conflict',
    detail: 'pending work retained',
  }));
  expect(conflict).toEqual({
    kind: 'not-ended',
    outcome: { kind: 'conflict', detail: 'pending work retained' },
  });
  expect(f.login.status).toBe('ACT');
  expect(f.login.hasErrorJudgment).toBe(false);

  f.login.discard();
  f.login.discard();
  expect(f.login.lifecycle).toBe('discarded');
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();
  expect(f.session.attributes.S11_closeBinding).toBeUndefined();
});

test('failed and rejected commit attempts leave ACT active for retry without closing effects', async () => {
  const f = setup('LoginCommitRetry');
  let commits = 0;
  const failed = await f.login.explicitEnd(() => {
    commits++;
    return { kind: 'failed', detail: 'HTTP 503' };
  });
  expect(failed).toEqual({ kind: 'not-ended', outcome: { kind: 'failed', detail: 'HTTP 503' } });
  expect(f.login.status).toBe('ACT');
  expect(f.login.lifecycle).toBe('active');
  expect(f.login.hasErrorJudgment).toBe(false);
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();

  await expect(
    f.login.explicitEnd(() => {
      commits++;
      return Promise.reject(new Error('HTTP commit failure'));
    }),
  ).rejects.toThrow('HTTP commit failure');
  expect(f.login.status).toBe('ACT');
  expect(f.login.lifecycle).toBe('active');
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();

  const ended = await f.login.explicitEnd(() => {
    commits++;
    return committedReceipt(f.db, f.document, f.table.id, 'retry-committed');
  });
  expect(ended).toMatchObject({ kind: 'ended', status: 'END' });
  expect(f.session.attributes.S11_closeReceipt).toBe('retry-committed');
  expect(commits).toBe(3);
});

test('deferred commit keeps ACT until receipt and coalesces concurrent end calls', async () => {
  const f = setup('LoginDeferredCommit');
  let resolveReceipt!: (receipt: ReturnType<typeof committedReceipt>) => void;
  const pendingReceipt = new Promise<ReturnType<typeof committedReceipt>>((resolve) => {
    resolveReceipt = resolve;
  });
  let commits = 0;
  let duplicateCommits = 0;
  const ending = f.login.explicitEnd(() => {
    commits++;
    return pendingReceipt;
  });
  const duplicate = f.login.explicitEnd(() => {
    duplicateCommits++;
    return committedReceipt(f.db, f.document, f.table.id, 'duplicate');
  });

  expect(duplicate).toBe(ending);
  expect(f.login.status).toBe('ACT');
  expect(f.login.lifecycle).toBe('ending');
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();
  expect(f.session.attributes.S11_closeBinding).toBeUndefined();
  expect(commits).toBe(1);
  expect(duplicateCommits).toBe(0);

  resolveReceipt(committedReceipt(f.db, f.document, f.table.id, 'deferred-receipt'));
  const ended = await ending;
  expect(ended).toMatchObject({ kind: 'ended', status: 'END' });
  expect(f.login.status).toBe('END');
  expect(f.session.attributes.S11_closeReceipt).toBe('deferred-receipt');
});

test('forced discard during a pending commit suppresses closing evaluation', async () => {
  const f = setup('LoginPendingDiscard');
  let resolveReceipt!: (receipt: ReturnType<typeof committedReceipt>) => void;
  const pendingReceipt = new Promise<ReturnType<typeof committedReceipt>>((resolve) => {
    resolveReceipt = resolve;
  });
  const ending = f.login.explicitEnd(() => pendingReceipt);

  f.login.discard();
  expect(f.login.lifecycle).toBe('discarded');
  expect(f.login.status).toBe('ACT');
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();
  resolveReceipt(committedReceipt(f.db, f.document, f.table.id, 'committed-after-discard'));

  expect(await ending).toMatchObject({
    kind: 'discarded',
    receipt: { id: 'receipt-committed-after-discard' },
  });
  expect(f.login.lifecycle).toBe('discarded');
  expect(f.session.attributes.S11_closeStatus).toBeUndefined();
});

test('closing LoginScript failure is diagnostic after commit and cannot undo or repeat the receipt', async () => {
  const f = setup('LoginCloseFailure', true);
  let commits = 0;
  const commit = () => {
    commits++;
    return committedReceipt(f.db, f.document, f.table.id, 'committed-before-failure');
  };

  const ended = await f.login.explicitEnd(commit);
  expect(ended).toMatchObject({
    kind: 'ended',
    status: 'END',
    receipt: { id: 'receipt-committed-before-failure' },
    diagnostic: expect.stringContaining('closing LoginScript failure'),
  });
  expect(
    f.db
      .prepare(
        `SELECT NOTE FROM ${quoteIdentifier(physicalTable(f.db, f.document.id, f.table.id))} WHERE ID=9`,
      )
      .get(),
  ).toEqual({
    NOTE: 'committed-before-failure',
  });
  expect(f.session.attributes).toMatchObject({
    S11_closeStatus: 'END',
    S11_closeReceipt: 'committed-before-failure',
  });
  expect(await f.login.explicitEnd(commit)).toEqual(ended);
  expect(commits).toBe(1);
});
