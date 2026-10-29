import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { aggregateAdditionSchema, newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';
import { runtimeRetainedGuard } from './app';
import type { AuthEnvironment } from './auth';

function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-frame-lifecycle-'));
}
const profile = (id: string, menuGrant = 'ROOT') => ({
  id,
  name: id,
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant,
});
const clientOf = (key: string) => `xtea-auth:${key}:xtea-tab:${randomUUID()}:${randomUUID()}`;

async function fixture(repeated = false, timer = false, selection = false) {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = executionFixture('FrameLifecycle');
  if (timer) f.root.attributes.TimerOption = 'REPEAT(00:00,23:59,60)';
  const grandchild = newFunction('FrameLifecycle_Grandchild', f.table, 'XF000');
  grandchild.table = '';
  grandchild.scripts = [
    {
      id: 'grand',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var input=session.getInputDialog();input.addField('Answer','KANJI');input.request('Grandchild');",
    },
  ];
  f.child.scripts[0]!.text = `instance.callFunction('${grandchild.id}');`;
  f.root.scripts[0]!.text = `
    var option=session.getOptionDialog();option.addOption('Go');option.request('Root');
    instance.callFunction('${f.child.id}');
    ${repeated ? `instance.callFunction('${f.child.id}');` : ''}
    instance.returnMap.put('DONE','yes');
  `;
  f.document.functions.push(grandchild);
  const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
  if (selection) {
    f.root.scripts[0]!.text = `instance.callFunction('${list.id}');`;
    list.buttons.push({ caption: 'Export', action: 'OUTPUT' });
    f.document.attributes.SystemPassword = 'confidential_token_value';
  }
  f.document.menus = [
    { id: 'ROOT', name: 'Root', functions: [f.root.id] },
    { id: 'PRIVATE', name: 'Private', functions: [f.child.id, grandchild.id, list.id] },
  ];
  const id = store.create({ name: 'Frame lifecycle' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  if (selection) {
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    store.writeApplicationRecord(
      id,
      edit.id,
      'create',
      {
        definitionRevision: 1,
        values: { ID: '1', COUNT: '2', NOTE: 'safe' },
      },
      'owner',
    );
  }
  const users = new ProjectUsers(root);
  users.create(id, profile('alice'), await createStrongCredential('correct password'));
  users.create(id, profile('bob'), await createStrongCredential('correct password'));
  const sessions = new RuntimeSessions(store);
  store.registerAuthenticatedIdentity((key) => {
    const identity = sessions.identityBySessionKey(key);
    return identity && { role: 'runtime', ...identity };
  });
  const aliceToken = (await sessions.login(id, 'alice', 'correct password'))!;
  const bobToken = (await sessions.login(id, 'bob', 'correct password'))!;
  const alice = sessions.resolve(aliceToken)!,
    bob = sessions.resolve(bobToken)!;
  const client = clientOf(alice.sessionKey),
    otherClient = clientOf(bob.sessionKey);
  const authority = new FunctionAuthority({
    identity: (key) => sessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
    run: (project, run, tab) => store.authorizationRun(project, run, tab),
  });
  const contexts: unknown[] = [];
  store.registerExecutionFrameObserver((context) => {
    if (context.client !== client || context.aggregateOwner) return undefined;
    contexts.push(context);
    return authority.observeFrames(alice, context.project, context.client, context.executionId);
  });
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      client,
    );
  const reply = (
    run: string,
    step: string,
    values: Record<string, unknown> = {},
    choice?: number,
  ) =>
    store.replyExecution(
      id,
      run,
      { stepId: step, cancel: false, values, ...(choice === undefined ? {} : { choice }) },
      client,
    );
  return {
    root,
    store,
    f,
    grandchild,
    list,
    id,
    users,
    sessions,
    aliceToken,
    alice,
    bob,
    client,
    otherClient,
    authority,
    contexts,
    start,
    reply,
  };
}

test('pre-cookie retained middleware admits only the real owning session/project/tab', async () => {
  const h = await fixture();
  try {
    const started = await h.start();
    const service = new RuntimePresentationService(h.store, h.authority);
    const app = new Hono<AuthEnvironment>();
    let principal = h.alice,
      reached = 0;
    app.use('*', async (c, next) => {
      c.set('principal', principal);
      await next();
    });
    const guard = runtimeRetainedGuard(service);
    app.use('/api/projects/:id/execute/runs/:executionId', guard);
    app.use('/api/projects/:id/execute/runs/:executionId/*', guard);
    app.get('/api/projects/:id/execute/runs/:executionId/reply-test', (c) => {
      reached++;
      return c.json({ ok: true });
    });
    app.onError((_error, c) => c.json({ error: 'missing' }, 404));
    const parts = h.client.split(':'),
      tab = parts[3]!,
      cookie = parts[4]!;
    const path = `/api/projects/${h.id}/execute/runs/${started.id}/reply-test`;
    const request = (url: string, runtimeCookie?: string, runtimeTab?: string) =>
      app.request('http://localhost' + url, {
        headers: {
          ...(runtimeCookie ? { cookie: `xtea-runtime=${runtimeCookie}` } : {}),
          ...(runtimeTab ? { 'x-xtea-tab': runtimeTab } : {}),
        },
      });
    const valid = await request(path, cookie, tab);
    expect(valid.status).toBe(200);
    expect(valid.headers.get('set-cookie')).toBeNull();
    for (const response of [
      await request(path),
      await request(path, cookie, randomUUID()),
      await request(path, cookie),
      await request(path.replace(started.id, randomUUID()), cookie, tab),
      await request(path.replace(h.id, randomUUID()), cookie, tab),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    principal = h.bob;
    const other = h.otherClient.split(':');
    const foreign = await request(path, other[4], other[3]);
    expect(foreign.status).toBe(404);
    expect(foreign.headers.get('set-cookie')).toBeNull();
    expect(reached).toBe(1);
    await h.store.cancelExecution(h.id, started.id, h.client);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('unmounted runtime result adapters project start, child reply, replay and cancel without exposing host state', async () => {
  const h = await fixture();
  try {
    const service = new RuntimePresentationService(h.store, h.authority);
    const start = vi.spyOn(h.store, 'startExecution');
    await expect(
      service.start(h.alice, h.id, h.client, h.f.child.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    expect((Reflect.get(h.store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    const original = h.store.startExecution.bind(h.store);
    start.mockImplementationOnce((...args) =>
      Promise.resolve(original(...args)).then((state) => {
        const copy = structuredClone(state);
        Reflect.set(copy, 'hostOnly', 'do-not-return');
        if (copy.pending) Reflect.set(copy.pending.dialog, 'unexpectedSecret', 'do-not-return');
        return copy;
      }),
    );
    const root = await service.start(h.alice, h.id, h.client, h.f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(root.status, root.error).toBe('waiting');
    expect(JSON.stringify(root)).not.toContain('do-not-return');
    const input = { stepId: root.pending!.stepId, cancel: false, values: {}, choice: 0 };
    const nested = await service.reply(h.alice, h.id, h.client, root.id, input);
    expect(nested.status, nested.error).toBe('waiting');
    await expect(service.reply(h.bob, h.id, h.otherClient, root.id, input)).rejects.toThrow();
    await expect(
      service.reply(h.alice, h.id, clientOf(h.alice.sessionKey), root.id, input),
    ).rejects.toThrow();
    await expect(service.cancel(h.alice, randomUUID(), h.client, root.id)).rejects.toThrow();
    expect(await service.reply(h.alice, h.id, h.client, root.id, input)).toEqual(nested);
    const stopped = await service.cancel(h.alice, h.id, h.client, root.id);
    expect(stopped.status).toBe('cancelled');
    expect((await service.retained(h.alice, h.id, h.client, root.id)).execution.status).toBe(
      'cancelled',
    );
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('unmounted runtime reply adapter rechecks after an awaited continuation and refuses a changed grant', async () => {
  const h = await fixture();
  try {
    const service = new RuntimePresentationService(h.store, h.authority);
    const root = await service.start(h.alice, h.id, h.client, h.f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    let release!: () => void, entered!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observed = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = h.store.replyExecution.bind(h.store);
    vi.spyOn(h.store, 'replyExecution').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      entered();
      await hold;
      return result;
    });
    const reply = service.reply(h.alice, h.id, h.client, root.id, {
      stepId: root.pending!.stepId,
      cancel: false,
      values: {},
      choice: 0,
    });
    await observed;
    h.users.edit(h.id, profile('alice', ''), 1);
    release();
    await expect(reply).rejects.toThrow();
    await h.sessions.waitForRevocations();
    expect(
      h.authority.activeChildToken(h.alice, h.id, h.client, root.id, h.grandchild.id),
    ).toBeUndefined();
    expect((Reflect.get(h.store, 'executions') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('runtime timer adapters enforce retained ownership and return projected heartbeat/stop states', async () => {
  const h = await fixture(false, true);
  try {
    const service = new RuntimePresentationService(h.store, h.authority);
    const root = await service.start(h.alice, h.id, h.client, h.f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(root.pending?.dialog.kind).toBe('timerConsole');
    const armed = await service.reply(h.alice, h.id, h.client, root.id, {
      stepId: root.pending!.stepId,
      cancel: false,
      choice: 0,
      values: { time: 'REPEAT(00:00,23:59,60)', repeat: true, runNow: false, runOnOffDays: true },
    });
    const generation = armed.console!.schedule!.generation;
    expect(armed.console!.schedule!.armed).toBe(true);
    expect(() => service.heartbeat(h.bob, h.id, h.otherClient, root.id, generation)).toThrow();
    expect(
      service.heartbeat(h.alice, h.id, h.client, root.id, generation).console!.schedule!.armed,
    ).toBe(true);
    const stopped = await service.stopTimer(h.alice, h.id, h.client, root.id, generation);
    expect(stopped.console!.schedule!.armed).toBe(false);
    await service.cancel(h.alice, h.id, h.client, root.id);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('retained selection query and Excel adapters use the actual child frame, scope and page projection', async () => {
  const h = await fixture(false, false, true);
  try {
    const service = new RuntimePresentationService(h.store, h.authority);
    const root = await service.start(h.alice, h.id, h.client, h.f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    const pending = root.pending!;
    expect(pending.dialog.kind).toBe('selection');
    if (pending.dialog.kind !== 'selection') throw Error('selection expected');
    expect(pending.dialog.functionId).toBe(h.list.id);
    const query = vi.spyOn(h.store, 'queryExecution');
    expect(() => service.query(h.bob, h.id, h.otherClient, root.id, pending.stepId, {})).toThrow();
    expect(query).not.toHaveBeenCalled();
    const original = h.store.queryExecution.bind(h.store);
    query.mockImplementationOnce((...args) => {
      const result = structuredClone(original(...args));
      Reflect.set(result, 'hostOnly', 'not-visible');
      if (result.records[0]) Reflect.set(result.records[0], 'privateMetadata', 'not-visible');
      return result;
    });
    const page = service.query(h.alice, h.id, h.client, root.id, pending.stepId, {});
    expect(page.total).toBe(1);
    expect(page.records[0]!.values[h.f.table.id + '.NOTE']).toBe('safe');
    expect(JSON.stringify(page)).not.toContain('not-visible');
    const button = pending.dialog.buttons?.find((item) => item.action === 'OUTPUT');
    expect(button).toBeTruthy();
    const input = { stepId: pending.stepId, source: button!.id, values: {} };
    const output = vi.spyOn(h.store, 'outputExecutionExcel');
    expect(() => service.excel(h.bob, h.id, h.otherClient, root.id, input)).toThrow();
    expect(output).not.toHaveBeenCalled();
    const excel = service.excel(h.alice, h.id, h.client, root.id, input);
    expect(excel.filename).toBe('Output.xlsx');
    expect(Buffer.from(excel.bytes).subarray(0, 2).toString()).toBe('PK');
    output.mockReturnValueOnce({
      bytes: Buffer.from('confidential_token_value'),
      filename: 'unsafe.xlsx',
      warnings: [],
    });
    expect(() => service.excel(h.alice, h.id, h.client, root.id, input)).toThrow();
    output.mockReturnValueOnce({
      bytes: Buffer.from('safe'),
      filename: 'unsafe.xlsx',
      warnings: ['confidential_token_value'],
    });
    const sanitized = service.excel(h.alice, h.id, h.client, root.id, input);
    expect(sanitized.filename).toBe('Output.xlsx');
    expect(sanitized.warnings.join(' ')).not.toContain('confidential_token_value');
    await service.cancel(h.alice, h.id, h.client, root.id);
    expect(() => service.query(h.alice, h.id, h.client, root.id, pending.stepId, {})).toThrow();
    expect(() => service.excel(h.alice, h.id, h.client, root.id, input)).toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('actual root/child/grandchild pushes issue only live top-frame tokens and reclaim them on return', async () => {
  const h = await fixture();
  try {
    const started = await h.start();
    expect(started.status, started.error).toBe('waiting');
    expect(h.contexts).toHaveLength(1);
    expect(
      h.authority.activeChildToken(h.alice, h.id, h.client, started.id, h.f.child.id),
    ).toBeUndefined();
    const nested = await h.reply(started.id, started.pending!.stepId, {}, 0);
    expect(nested.status, nested.error).toBe('waiting');
    const actual = h.store.authorizationRun(h.id, started.id, h.client)!;
    expect(actual.frames.map((frame) => frame.functionId)).toEqual([
      h.f.root.id,
      h.f.child.id,
      h.grandchild.id,
    ]);
    const token = h.authority.activeChildToken(
      h.alice,
      h.id,
      h.client,
      started.id,
      h.grandchild.id,
    )!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client, token)).toBe(true);
    expect(
      h.authority.activeChildToken(h.alice, h.id, h.client, started.id, h.f.child.id),
    ).toBeUndefined();
    expect(
      h.authority.activeChildToken(
        h.alice,
        h.id,
        clientOf(h.alice.sessionKey),
        started.id,
        h.grandchild.id,
      ),
    ).toBeUndefined();
    expect(
      h.authority.activeChildToken(h.bob, h.id, h.otherClient, started.id, h.grandchild.id),
    ).toBeUndefined();
    expect(
      h.authority.activeChildToken(h.alice, randomUUID(), h.client, started.id, h.grandchild.id),
    ).toBeUndefined();
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client)).toBe(false);
    expect(JSON.stringify(nested)).not.toContain(token);
    for (const frame of actual.frames) expect(JSON.stringify(nested)).not.toContain(frame.frameId);
    const done = await h.reply(started.id, nested.pending!.stepId);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.DONE).toBe('yes');
    expect(
      h.authority.activeChildToken(h.alice, h.id, h.client, started.id, h.grandchild.id),
    ).toBeUndefined();
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client, token)).toBe(false);
    expect((Reflect.get(h.authority, 'tokens') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(h.authority, 'managed') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('a live run selector authorizes only the actual top child, never an asserted parent or guessed run', async () => {
  const h = await fixture();
  try {
    const root = await h.start();
    expect(h.authority.authorizeRunSelection(h.alice, h.id, h.f.root.id, h.client)).toBe(true);
    expect(h.authority.authorizeRunSelection(h.alice, h.id, h.f.child.id, h.client)).toBe(false);
    expect(h.authority.authorizeRunSelection(h.alice, h.id, h.f.child.id, h.client, root.id)).toBe(
      false,
    );
    expect(
      h.authority.authorizeRunSelection(h.alice, h.id, h.f.root.id, h.client, 'not-a-run'),
    ).toBe(false);
    const nested = await h.reply(root.id, root.pending!.stepId, {}, 0);
    expect(nested.status, nested.error).toBe('waiting');
    expect(
      h.authority.authorizeRunSelection(h.alice, h.id, h.grandchild.id, h.client, root.id),
    ).toBe(true);
    expect(h.authority.authorizeRunSelection(h.alice, h.id, h.f.child.id, h.client, root.id)).toBe(
      false,
    );
    expect(
      h.authority.authorizeRunSelection(h.alice, h.id, h.grandchild.id, h.client, randomUUID()),
    ).toBe(false);
    expect(
      h.authority.authorizeRunSelection(
        h.alice,
        h.id,
        h.grandchild.id,
        clientOf(h.alice.sessionKey),
        root.id,
      ),
    ).toBe(false);
    expect(
      h.authority.authorizeRunSelection(h.bob, h.id, h.grandchild.id, h.otherClient, root.id),
    ).toBe(false);
    expect(
      h.authority.authorizeRunSelection(h.alice, randomUUID(), h.grandchild.id, h.client, root.id),
    ).toBe(false);
    expect(
      h.authority.authorizeRunSelection(
        { role: 'owner', id: 'owner', generation: 1, sessionKey: 'owner' },
        h.id,
        h.grandchild.id,
        '',
        'anything',
      ),
    ).toBe(true);
    await h.store.cancelExecution(h.id, root.id, h.client);
    expect(
      h.authority.authorizeRunSelection(h.alice, h.id, h.grandchild.id, h.client, root.id),
    ).toBe(false);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('forged lifecycle events and a direct private launch cannot manufacture a child grant', async () => {
  const h = await fixture();
  try {
    const root = await h.start();
    const actual = h.store.authorizationRun(h.id, root.id, h.client)!;
    const fake = h.authority.observeFrames(h.alice, h.id, h.client, root.id);
    expect(() => fake.enter({ ...actual.frames[0]!, functionId: h.f.child.id })).toThrow();
    expect(() => fake.enter(actual.frames[0]!)).toThrow();
    const foreign = h.authority.observeFrames(h.alice, h.id, clientOf(h.alice.sessionKey), root.id);
    expect(() => foreign.enter(actual.frames[0]!)).toThrow();
    expect(h.authority.authorize(h.alice, h.id, h.f.child.id, h.client)).toBe(false);
    // Failed synthetic observers must not disturb the real root.
    const nested = await h.reply(root.id, root.pending!.stepId, {}, 0);
    expect(nested.status, nested.error).toBe('waiting');
    await h.store.cancelExecution(h.id, root.id, h.client);
    const direct = await h.store.startExecution(
      h.id,
      h.f.child.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      h.client,
    );
    expect(direct.status).toBe('failed');
    expect(direct.pending).toBeUndefined();
    expect((Reflect.get(h.authority, 'tokens') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(h.authority, 'managed') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('ambiguous host observers fail closed before dispatch and release the project', async () => {
  const h = await fixture();
  try {
    let invoked = false;
    const unregister = h.store.registerExecutionFrameObserver((context) =>
      context.client === h.client
        ? {
            enter: () => {
              invoked = true;
            },
            leave: () => {},
          }
        : undefined,
    );
    expect(() => h.start()).toThrow('実行権限');
    expect(invoked).toBe(false);
    unregister();
    const run = await h.start();
    expect(run.status, run.error).toBe('waiting');
    await h.store.cancelExecution(h.id, run.id, h.client);
    expect(() =>
      h.store.startExecution(
        h.id,
        h.f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        clientOf(h.alice.sessionKey),
      ),
    ).toThrow('実行権限');
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('sequential child calls never reuse authority; cancellation reclaims the current chain', async () => {
  const h = await fixture(true);
  try {
    const root = await h.start();
    const first = await h.reply(root.id, root.pending!.stepId, {}, 0);
    const token1 = h.authority.activeChildToken(h.alice, h.id, h.client, root.id, h.grandchild.id)!;
    expect(token1).toBeTruthy();
    const second = await h.reply(root.id, first.pending!.stepId);
    expect(second.status, second.error).toBe('waiting');
    const token2 = h.authority.activeChildToken(h.alice, h.id, h.client, root.id, h.grandchild.id)!;
    expect(token2).toBeTruthy();
    expect(token2).not.toBe(token1);
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client, token1)).toBe(false);
    await h.store.cancelExecution(h.id, root.id, h.client);
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client, token2)).toBe(false);
    expect((Reflect.get(h.authority, 'tokens') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(h.authority, 'managed') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

for (const end of ['cancel', 'revocation'] as const)
  test(`detached aggregate authority is bound to its real owner and reclaimed on ${end}`, async () => {
    const root = scratch();
    const store = new ProjectStore(root);
    try {
      const f = rowAdditionFixture('FrameAggregate');
      f.child.scripts[0]!.text =
        "var d=session.getInputDialog();d.addField('Answer','KANJI');d.request('Detached');instance.returnMap.put('RETURN_CODE','01');";
      f.document.menus = [
        { id: 'ROOT', name: 'Root', functions: [f.edit.id] },
        { id: 'PRIVATE', name: 'Private', functions: [f.child.id] },
      ];
      const id = store.create({ name: 'Detached owner' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(
        id,
        f.header.id + '_CRUD',
        'create',
        {
          definitionRevision: 1,
          values: { ...f.key, TITLE: 'before' },
        },
        'owner',
      );
      const users = new ProjectUsers(root);
      users.create(id, profile('alice'), await createStrongCredential('correct password'));
      const sessions = new RuntimeSessions(store);
      store.registerAuthenticatedIdentity((key) => {
        const identity = sessions.identityBySessionKey(key);
        return identity && { role: 'runtime', ...identity };
      });
      const cookie = (await sessions.login(id, 'alice', 'correct password'))!;
      const alice = sessions.resolve(cookie)!;
      const client = clientOf(alice.sessionKey);
      const authority = new FunctionAuthority({
        identity: (key) => sessions.authorizationBySessionKey(key),
        applied: (project) => store.authorizationDefinition(project),
        prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
        run: (project, run, tab) => store.authorizationRun(project, run, tab),
      });
      const contexts: unknown[] = [];
      store.registerExecutionFrameObserver((context) => {
        if (context.client !== client) return undefined;
        contexts.push(context);
        return authority.observeFrames(alice, context.project, context.client, context.executionId);
      });
      const snapshot = store.applicationAggregate(id, f.edit.id, f.key, client);
      const result = await store.aggregateAddition(
        id,
        f.edit.id,
        aggregateAdditionSchema.parse({
          key: f.key,
          revision: snapshot.revision,
          action: 'call',
          button: 0,
          draft: { header: { ...f.key, TITLE: 'draft' }, rows: [] },
        }),
        client,
      );
      const child = result.child!;
      expect(child.status, child.error).toBe('waiting');
      expect(contexts).toHaveLength(1);
      expect(contexts[0]).toMatchObject({
        project: id,
        client,
        rootFunctionId: f.child.id,
        aggregateOwner: { functionId: f.edit.id, key: f.key },
      });
      const presentation = new RuntimePresentationService(store, authority);
      const view = presentation.view(alice, id, client);
      expect(view.functions.map((fn) => [fn.id, fn.access])).toContainEqual([f.edit.id, 'direct']);
      expect(view.functions.map((fn) => [fn.id, fn.access])).toContainEqual([f.child.id, 'child']);
      expect((await presentation.retained(alice, id, client, child.id)).execution.id).toBe(
        child.id,
      );
      await expect(
        presentation.retained(alice, id, clientOf(alice.sessionKey), child.id),
      ).rejects.toThrow();
      await expect(presentation.retained(alice, randomUUID(), client, child.id)).rejects.toThrow();
      const actual = store.authorizationRun(id, child.id, client)!;
      expect(actual.aggregateOwner?.functionId).toBe(f.edit.id);
      expect(actual.aggregateOwner?.frameId).toBeTruthy();
      const token = authority.activeChildToken(alice, id, client, child.id, f.child.id)!;
      expect(token).toBeTruthy();
      expect(authority.authorize(alice, id, f.child.id, client)).toBe(false);
      expect(authority.authorize(alice, id, f.child.id, client, token)).toBe(true);
      expect(JSON.stringify(child)).not.toContain(token);
      expect(JSON.stringify(child)).not.toContain(actual.aggregateOwner!.frameId);
      expect(JSON.stringify(view)).not.toContain(token);
      expect(JSON.stringify(view)).not.toContain(actual.aggregateOwner!.frameId);
      expect(
        authority.activeChildToken(alice, id, clientOf(alice.sessionKey), child.id, f.child.id),
      ).toBeUndefined();
      // An alleged owner/key that is not the live owning aggregate cannot anchor a token.
      const entry = (
        Reflect.get(store, 'executions') as Map<
          string,
          { execution: { state: { aggregateOwner?: unknown } } }
        >
      ).get(child.id)!;
      const savedOwner = entry.execution.state.aggregateOwner;
      entry.execution.state.aggregateOwner = {
        functionId: f.edit.id,
        key: { ...f.key, ACCOUNT: 'forged' },
      };
      expect(store.authorizationRun(id, child.id, client)).toBeUndefined();
      await expect(presentation.retained(alice, id, client, child.id)).rejects.toThrow();
      expect(() => presentation.view(alice, id, client)).toThrow();
      expect(authority.activeChildToken(alice, id, client, child.id, f.child.id)).toBeUndefined();
      entry.execution.state.aggregateOwner = savedOwner;
      expect(authority.activeChildToken(alice, id, client, child.id, f.child.id)).toBe(token);
      if (end === 'cancel') {
        await store.cancelExecution(id, child.id, client);
        expect((await presentation.retained(alice, id, client, child.id)).execution.status).toBe(
          'cancelled',
        );
      } else {
        users.edit(id, profile('alice', ''), 1);
        expect(authority.activeChildToken(alice, id, client, child.id, f.child.id)).toBeUndefined();
        await sessions.waitForRevocations();
        expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
      }
      expect(authority.authorize(alice, id, f.child.id, client, token)).toBe(false);
      expect((Reflect.get(authority, 'tokens') as Map<unknown, unknown>).size).toBe(0);
      expect((Reflect.get(authority, 'managed') as Map<unknown, unknown>).size).toBe(0);
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

test('grant revocation invalidates the active delegated chain and disposes its waiting invocation', async () => {
  const h = await fixture();
  try {
    const root = await h.start();
    await h.reply(root.id, root.pending!.stepId, {}, 0);
    const token = h.authority.activeChildToken(h.alice, h.id, h.client, root.id, h.grandchild.id)!;
    expect(token).toBeTruthy();
    h.users.edit(h.id, profile('alice', ''), 1);
    expect(
      h.authority.activeChildToken(h.alice, h.id, h.client, root.id, h.grandchild.id),
    ).toBeUndefined();
    await h.sessions.waitForRevocations();
    expect(h.authority.authorize(h.alice, h.id, h.grandchild.id, h.client, token)).toBe(false);
    expect((Reflect.get(h.authority, 'tokens') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(h.authority, 'managed') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);
