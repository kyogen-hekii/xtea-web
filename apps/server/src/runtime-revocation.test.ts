import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { newField, newTable, type ExecutionState } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { admission, currentPrincipalAfterBody, OwnerSessions, type AuthEnvironment } from './auth';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const profile = (id: string) => ({
  id,
  name: id,
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant: 'MAIN',
});
function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-runtime-revoke-'));
}
function project(store: ProjectStore, prefix: string) {
  const f = executionFixture(prefix);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  f.root.scripts[0]!.text = `
    var existing=instance.createTableOperator('Select','${f.table.id}'); existing.addKeyValue('ID',1);
    if (!existing.next()) {
      var saved=instance.createTableOperator('Insert','${f.table.id}');
      saved.setValueOf('ID',1); saved.setValueOf('COUNT',1); saved.execute(); instance.commit();
    }
    var tail=instance.createTableOperator('Insert','${f.table.id}');
    tail.setValueOf('ID',2); tail.setValueOf('COUNT',2); tail.execute();
    var input=session.getInputDialog(); input.addField('Value','KANJI'); input.request('Waiting');
    var last=instance.createTableOperator('Insert','${f.table.id}');
    last.setValueOf('ID',3); last.setValueOf('COUNT',3); last.execute(); instance.commit();
  `;
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  return { id, f };
}
const clientOf = (key: string) => `xtea-auth:${key}:xtea-tab:${randomUUID()}:${randomUUID()}`;
const currentExecution = (store: ProjectStore, id: string) =>
  (Reflect.get(store, 'executions') as Map<string, { execution: { state: ExecutionState } }>).get(
    id,
  )!.execution;

test('post-body revalidation detects a grant change while revocation cleanup is awaited', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const target = project(store, 'PostBody');
    const users = new ProjectUsers(root);
    users.create(target.id, profile('alice'), await createStrongCredential('correct password'));
    users.create(target.id, profile('bob'), await createStrongCredential('correct password'));
    const owners = new OwnerSessions(root);
    const ownerToken = (await owners.login('owner', 'owner password'))!;
    const owner = owners.resolve(ownerToken)!;
    const runtime = new RuntimeSessions(store);
    const aliceToken = (await runtime.login(target.id, 'alice', 'correct password'))!;
    const bobToken = (await runtime.login(target.id, 'bob', 'correct password'))!;
    const alice = runtime.resolve(aliceToken)!,
      bob = runtime.resolve(bobToken)!;
    expect(await currentPrincipalAfterBody(owners, runtime, owner)).toBe(true);
    expect(await currentPrincipalAfterBody(owners, runtime, alice)).toBe(true);
    expect(await currentPrincipalAfterBody(owners, undefined, alice)).toBe(false);
    expect(await currentPrincipalAfterBody(owners, runtime, { ...alice, id: 'bob' })).toBe(false);
    let release!: () => void, entered!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observed = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = runtime.waitForRevocations.bind(runtime);
    const spy = vi.spyOn(runtime, 'waitForRevocations').mockImplementationOnce(async () => {
      entered();
      await wait;
      await original();
    });
    const staged = currentPrincipalAfterBody(owners, runtime, alice);
    await observed;
    users.edit(target.id, { ...profile('alice'), menuGrant: '' }, 1);
    release();
    expect(await staged).toBe(false);
    spy.mockRestore();
    expect(await currentPrincipalAfterBody(owners, runtime, bob)).toBe(true);
    expect(await currentPrincipalAfterBody(owners, runtime, owner)).toBe(true);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

for (const mode of ['logout', 'disable', 'grant', 'reset', 'expiry'] as const) {
  test(`${mode} revokes only the matching project session, rolls back its waiting tail and does not replay`, async () => {
    const root = scratch();
    const store = new ProjectStore(root);
    try {
      const a = project(store, 'LeaseA');
      const b = project(store, 'LeaseB');
      const users = new ProjectUsers(root);
      users.create(a.id, profile('alice'), await createStrongCredential('correct password'));
      users.create(b.id, profile('alice'), await createStrongCredential('correct password'));
      let now = Date.parse('2029-01-01T00:00:00Z');
      const sessions = new RuntimeSessions(store, () => now);
      store.registerAuthenticatedIdentity((key) => {
        const identity = sessions.identityBySessionKey(key);
        return identity && { role: 'runtime', ...identity };
      });
      const token = (await sessions.login(a.id, 'alice', 'correct password'))!;
      const otherToken = (await sessions.login(b.id, 'alice', 'correct password'))!;
      const principal = sessions.resolve(token)!;
      const other = sessions.resolve(otherToken)!;
      const client = clientOf(principal.sessionKey),
        otherClient = clientOf(other.sessionKey);
      const start = (target: typeof a, owner: string) =>
        store.startExecution(
          target.id,
          target.f.root.id,
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          },
          owner,
        );
      const first = await start(a, client);
      const second = await start(b, otherClient);
      expect(first.status, first.error).toBe('waiting');
      expect(first.commits).toBe(1);
      expect(second.status, second.error).toBe('waiting');
      const execution = currentExecution(store, first.id);
      if (mode === 'logout') sessions.logout(token);
      if (mode === 'disable') users.edit(a.id, { ...profile('alice'), enabled: false }, 1);
      if (mode === 'grant') users.edit(a.id, { ...profile('alice'), menuGrant: '' }, 1);
      if (mode === 'reset')
        users.reset(a.id, 'alice', 1, await createStrongCredential('changed password'));
      if (mode === 'expiry') now += 30 * 60_000;
      if (mode !== 'logout') expect(sessions.resolve(token)).toBeUndefined();
      expect(() =>
        store.replyExecution(
          a.id,
          first.id,
          { stepId: first.pending!.stepId, cancel: false, values: {} },
          client,
        ),
      ).toThrow();
      await sessions.waitForRevocations();
      expect(execution.state.status).toBe('cancelled');
      const list = a.f.document.functions.find((fn) => fn.type === 'XF100')!;
      expect(store.applicationList(a.id, list.id, {}).records.map((row) => row.key.ID)).toEqual([
        '1',
      ]);
      // The other project's independent runtime is not revoked by an account edit/logout.
      if (mode !== 'expiry') {
        expect(sessions.resolve(otherToken)?.project).toBe(b.id);
        expect(store.executionState(b.id, second.id, otherClient).status).toBe('waiting');
        await store.cancelExecution(b.id, second.id, otherClient);
      } else {
        expect(sessions.resolve(otherToken)).toBeUndefined();
        await sessions.waitForRevocations();
      }
      if (mode === 'logout') {
        const freshToken = (await sessions.login(a.id, 'alice', 'correct password'))!;
        const fresh = clientOf(sessions.resolve(freshToken)!.sessionKey);
        const resumed = await start(a, fresh);
        expect(resumed.status, resumed.error).toBe('waiting');
        const done = await store.replyExecution(
          a.id,
          resumed.id,
          { stepId: resumed.pending!.stepId, cancel: false, values: {} },
          fresh,
        );
        expect(done.status, done.error).toBe('completed');
        expect(store.applicationList(a.id, list.id, {}).records.map((row) => row.key.ID)).toEqual([
          '1',
          '2',
          '3',
        ]);
      }
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
}

test('repeated runtime host operations keep a valid authenticated invocation usable', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('RuntimeLoop');
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
      for (var i=0; i<250; i++) {
        if (session.getUserID() !== 'alice') throw Error('identity lost');
      }
      instance.returnMap.put('COUNT', 250);
    `;
    const id = store.create({ name: 'Runtime loop' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const users = new ProjectUsers(root);
    users.create(id, profile('alice'), await createStrongCredential('correct password'));
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const token = (await sessions.login(id, 'alice', 'correct password'))!;
    const client = clientOf(sessions.resolve(token)!.sessionKey);
    const result = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      client,
    );
    expect(result.status, result.error).toBe('completed');
    expect(result.result?.COUNT).toBe(250);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('credential-reading runtime LoginScript is refused before session publication while the owner path remains unchanged', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('LegacyFence');
    const users = newTable('USERS', 'Users');
    users.fields = [newField('IDUSER', 'Id'), newField('TXPASSWORD', 'Password')];
    users.keys = [{ type: 'PK', fields: ['IDUSER'] }];
    f.document.tables.push(users);
    f.document.attributes.UserTable = users.id;
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "var q=session.createTableOperator('SELECT TXPASSWORD FROM USERS'); q.execute(); session.setAttribute('ran', 'yes');",
      },
    ];
    const id = store.create({ name: 'Legacy fence' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const key = 'a'.repeat(64);
    const client = clientOf(key);
    store.registerAuthenticatedIdentity((candidate) =>
      candidate === key
        ? {
            role: 'runtime',
            project: id,
            user: { ID: 'alice', Name: 'Alice', EmployeeNo: '', EmailAddress: '' },
            menuGrant: 'MAIN',
          }
        : undefined,
    );
    expect(() => store.activeApplication(id, client)).toThrow();
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(() =>
      store.startExecution(
        id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        client,
      ),
    ).toThrow();
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(store.activeApplication(id).session.attributes.ran).toBe('yes');
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('a grant revoked after reply acceptance is rechecked before resumed dispatch and commit', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const target = project(store, 'ResumeRace');
    const users = new ProjectUsers(root);
    users.create(target.id, profile('alice'), await createStrongCredential('correct password'));
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const token = (await sessions.login(target.id, 'alice', 'correct password'))!;
    const owner = clientOf(sessions.resolve(token)!.sessionKey);
    const waiting = await store.startExecution(
      target.id,
      target.f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      owner,
    );
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.commits).toBe(1);
    const execution = currentExecution(store, waiting.id);
    // The reply is accepted synchronously; the resumed VM has not run its next
    // microtask yet. Revoke in that gap rather than just denying a later request.
    const reply = store.replyExecution(
      target.id,
      waiting.id,
      {
        stepId: waiting.pending!.stepId,
        cancel: false,
        values: {},
      },
      owner,
    );
    users.edit(target.id, { ...profile('alice'), menuGrant: '' }, 1);
    const ended = await reply;
    await sessions.waitForRevocations();
    expect(ended.status).toBe('cancelled');
    expect(execution.state.status).toBe('cancelled');
    const list = target.f.document.functions.find((fn) => fn.type === 'XF100')!;
    expect(store.applicationList(target.id, list.id, {}).records.map((row) => row.key.ID)).toEqual([
      '1',
    ]);
    expect(sessions.resolve(token)).toBeUndefined();
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('account changes during an awaited cleanup cannot issue a stale new runtime login', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const { id } = project(store, 'DrainRace');
    const users = new ProjectUsers(root);
    users.create(id, profile('alice'), await createStrongCredential('correct password'));
    let now = Date.parse('2029-01-01T00:00:00Z');
    const sessions = new RuntimeSessions(store, () => now);
    const token = (await sessions.login(id, 'alice', 'correct password'))!;
    expect(token).toBeTruthy();
    let release!: () => void, entered!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = store.revokeAuthenticatedSession.bind(store);
    const spy = vi.spyOn(store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      const work = original(key); // the real synchronous admission barrier is installed first
      entered();
      await hold;
      await work;
    });
    try {
      now += 30 * 60_000;
      const pending = sessions.login(id, 'alice', 'correct password');
      await started;
      users.edit(id, { ...profile('alice'), enabled: false }, 1);
      release();
      expect(await pending).toBeUndefined();
      await sessions.waitForRevocations();
    } finally {
      release();
      spy.mockRestore();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('admission rechecks a runtime principal after waiting for another cleanup', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const { id } = project(store, 'AdmissionRace');
    const users = new ProjectUsers(root);
    users.create(id, profile('alice'), await createStrongCredential('correct password'));
    users.create(id, profile('bob'), await createStrongCredential('correct password'));
    const runtime = new RuntimeSessions(store);
    const alice = (await runtime.login(id, 'alice', 'correct password'))!;
    const bob = (await runtime.login(id, 'bob', 'correct password'))!;
    const owner = new OwnerSessions(root);
    const app = new Hono<AuthEnvironment>();
    app.use('/api/*', admission(owner, [origin], runtime));
    let enteredRoute = false;
    app.get('/api/private', (c) => {
      enteredRoute = true;
      return c.json({ ok: true });
    });
    let release!: () => void, resolved!: () => void;
    const hold = new Promise<void>((done) => {
      release = done;
    });
    const resolvedPrincipal = new Promise<void>((done) => {
      resolved = done;
    });
    const originalRevoke = store.revokeAuthenticatedSession.bind(store);
    let first = true;
    const revoke = vi.spyOn(store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      const work = originalRevoke(key);
      if (first) {
        first = false;
        await hold;
      }
      await work;
    });
    const originalResolve = runtime.resolve.bind(runtime);
    const resolveSpy = vi.spyOn(runtime, 'resolve').mockImplementation((...args) => {
      const principal = originalResolve(...args);
      if (principal?.id === 'alice') resolved();
      return principal;
    });
    try {
      runtime.logout(bob);
      const pending = app.request(origin + '/api/private', {
        headers: { origin, cookie: 'xtea-auth=' + alice },
      });
      await resolvedPrincipal;
      users.edit(id, { ...profile('alice'), enabled: false }, 1);
      release();
      expect((await pending).status).toBe(401);
      expect(enteredRoute).toBe(false);
      await runtime.waitForRevocations();
    } finally {
      release();
      resolveSpy.mockRestore();
      revoke.mockRestore();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('failed runtime cleanup denies runtime work without locking the owner out', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const { id } = project(store, 'DrainFailure');
    const users = new ProjectUsers(root);
    users.create(id, profile('alice'), await createStrongCredential('correct password'));
    const runtime = new RuntimeSessions(store);
    const doomed = (await runtime.login(id, 'alice', 'correct password'))!;
    const other = (await runtime.login(id, 'alice', 'correct password'))!;
    const owner = new OwnerSessions(root);
    const ownerToken = (await owner.login('owner', 'owner password'))!;
    const app = new Hono<AuthEnvironment>();
    app.use('/api/*', admission(owner, [origin], runtime));
    app.get('/api/test', (c) => c.json({ role: c.get('principal').role }));
    const spy = vi
      .spyOn(store, 'revokeAuthenticatedSession')
      .mockRejectedValueOnce(new Error('failed'));
    try {
      runtime.logout(doomed);
      await expect(runtime.waitForRevocations()).rejects.toThrow('Runtime session cleanup failed');
      const read = (token: string) =>
        app.request(origin + '/api/test', { headers: { origin, cookie: 'xtea-auth=' + token } });
      expect((await read(other)).status).toBe(503);
      const ownerResponse = await read(ownerToken);
      expect(ownerResponse.status).toBe(200);
      expect(await ownerResponse.json()).toEqual({ role: 'owner' });
    } finally {
      spy.mockRestore();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
