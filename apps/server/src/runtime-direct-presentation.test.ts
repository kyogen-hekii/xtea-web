import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { aggregateAdditionSchema, newFunction } from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';
import { runtimeErrorHandler, runtimeLifetimeGuard, runtimeResponseGuard } from './app';
import { OwnerSessions, type AuthEnvironment, type AuthPrincipal } from './auth';

const rmSync = runtimeRootRemover();
function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-direct-ref-'));
}
const profile = (id: string, menuGrant = 'MAIN') => ({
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
async function fixture() {
  const root = scratch(),
    store = new ProjectStore(root);
  const f = rowAdditionFixture('ScopedReference');
  const fn = f.document.functions.find(
    (item) => item.table === f.source.id && item.type === 'XF200',
  )!;
  const list = newFunction('ScopedReference_List', f.source, 'XF100');
  f.document.functions.push(list);
  f.child.scripts[0]!.text =
    "var d=session.getInputDialog();d.addField('Answer','KANJI');d.request('Borrowed child');instance.returnMap.put('RETURN_CODE','01');";
  f.document.attributes.SystemPassword = 'private-secret-value';
  f.dictionary.attributes.DBPassword = 'private-secret-value';
  f.dictionary.fields[1]!.description = 'private-secret-value';
  f.dictionary.fields[1]!.attributes.Private = 'do-not-copy';
  f.dictionary.scripts.push({
    id: 'secret',
    name: 'secret',
    event: 'BR',
    phase: '',
    text: "var hidden='secret-script-body';",
    attributes: { Private: 'do-not-copy' },
  });
  f.document.menus = [
    { id: 'MAIN', name: 'Main', functions: [fn.id, list.id] },
    { id: 'OTHER', name: 'Other', functions: [f.edit.id] },
  ];
  const id = store.create({ name: 'Scoped reference' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    f.dictionary.id + '_CRUD',
    'create',
    {
      definitionRevision: 1,
      values: { STATE: 'Y', DESCRIPTION: 'business value' },
    },
    'owner',
  );
  const users = new ProjectUsers(root);
  users.create(id, profile('alice'), await createStrongCredential('correct password'));
  users.create(id, profile('bob', 'OTHER'), await createStrongCredential('correct password'));
  const sessions = new RuntimeSessions(store);
  let onResolve: () => void = () => {};
  store.registerAuthenticatedIdentity((key) => {
    onResolve();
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
  store.registerExecutionFrameObserver((context) => {
    const sessionKey = /^xtea-auth:([0-9a-f]{64}):/.exec(context.client)?.[1];
    const principal = sessionKey
      ? sessions.authorizationBySessionKey(sessionKey)?.principal
      : undefined;
    return principal?.project === context.project
      ? authority.observeFrames(principal, context.project, context.client, context.executionId)
      : undefined;
  });
  return {
    root,
    store,
    f,
    fn,
    list,
    id,
    users,
    sessions,
    alice,
    bob,
    client,
    otherClient,
    service: new RuntimePresentationService(store, authority),
    authority,
    onResolve: (hook: () => void) => {
      onResolve = hook;
    },
  };
}

test('a real runtime start can commit before its return projection fails with 409', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('StartProjectionFailure');
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
      var write=instance.createTableOperator('Insert','${f.table.id}');
      write.setValueOf('ID',1);write.setValueOf('COUNT',2);write.execute();instance.commit();
    `;
    const id = store.create({ name: 'Start projection failure' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    new ProjectUsers(root).create(
      id,
      profile('alice'),
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const alice = sessions.resolve((await sessions.login(id, 'alice', 'correct password'))!)!;
    const client = clientOf(alice.sessionKey);
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(alice, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    // Inject an unrepresentable dynamic result only after the real engine has
    // completed its committing start. The real projector must then reject it.
    const start = store.startExecution.bind(store);
    vi.spyOn(store, 'startExecution').mockImplementation(async (...args) => {
      const state = await start(...args);
      return {
        ...state,
        result: { ...state.result, DATA: Object.fromEntries([['__proto__', 'business']]) },
      };
    });
    const requestId = randomUUID();
    await expect(
      service.start(alice, id, client, f.root.id, {
        requestId,
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toMatchObject({ status: 409 });
    const entries = [
      ...(
        Reflect.get(store, 'executions') as Map<
          string,
          {
            execution: { snapshot: () => { commits: number; status: string } };
          }
        >
      ).values(),
    ];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.execution.snapshot()).toMatchObject({ commits: 1, status: 'completed' });
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    expect(
      store.applicationList(id, list.id, {}, 'owner').records.map((row) => row.key.ID),
    ).toEqual(['1']);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('two different applications isolate the same user ID, grants, service operations and revocations', async () => {
  const h = await fixture();
  try {
    const other = executionFixture('SeparateWork');
    other.document.menus = [{ id: 'ALT', name: 'Other menu', functions: [other.root.id] }];
    const otherProject = h.store.create({ name: 'Another application' }).id;
    h.store.saveApplication(otherProject, 0, other.definition);
    h.store.applyApplication(otherProject, 1, other.document.id);
    h.users.create(
      otherProject,
      profile('alice', 'ALT'),
      await createStrongCredential('other password'),
    );
    const token = (await h.sessions.login(otherProject, 'alice', 'other password'))!;
    const otherAlice = h.sessions.resolve(token)!;
    const otherClient = clientOf(otherAlice.sessionKey);
    const firstView = h.service.view(h.alice, h.id, h.client);
    const secondView = h.service.view(otherAlice, otherProject, otherClient);
    expect(firstView.document.id).toBe(h.f.document.id);
    expect(firstView.menus.map((menu) => menu.id)).toEqual(['MAIN']);
    expect(secondView.document.id).toBe(other.document.id);
    expect(secondView.menus.map((menu) => menu.id)).toEqual(['ALT']);
    const startSpy = vi.spyOn(h.store, 'startExecution');
    await expect(
      h.service.start(h.alice, otherProject, h.client, other.root.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toThrow();
    await expect(
      h.service.start(otherAlice, h.id, otherClient, h.list.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toThrow();
    expect(startSpy).not.toHaveBeenCalled();
    const run = await h.service.start(otherAlice, otherProject, otherClient, other.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(run.status, run.error).toBe('waiting');
    h.users.edit(otherProject, profile('alice', ''), 1);
    expect(h.sessions.resolve(token)).toBeUndefined();
    await h.sessions.waitForRevocations();
    expect(h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0).total).toBe(1);
    await expect(
      h.service.retained(otherAlice, otherProject, otherClient, run.id),
    ).rejects.toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('runtime error boundary redacts known secrets, preserves field IDs and suppresses unexpected exception logs', async () => {
  const h = await fixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const owners = new OwnerSessions(h.root, { devSkipLogin: true });
    let principal: AuthPrincipal = h.alice;
    const app = new Hono<{ Variables: AuthEnvironment['Variables'] & { runtimeClient: string } }>();
    app.use('*', async (c, next) => {
      c.set('principal', principal);
      c.set('runtimeClient', h.client);
      await next();
    });
    app.get('/api/projects/:id/storage-error', () => {
      throw new StorageError('failure private-secret-value', 422, 'safe-field');
    });
    app.get('/api/projects/:id/unexpected', () => {
      throw Error('private-secret-value should not be logged');
    });
    app.onError(runtimeErrorHandler(h.authority));
    const diagnostic = await app.request(`http://localhost/api/projects/${h.id}/storage-error`);
    expect(diagnostic.status).toBe(422);
    const body = await diagnostic.json();
    expect(body.error).toContain('[redacted]');
    expect(body.fields['safe-field']).toBe(body.error);
    expect(JSON.stringify(body)).not.toContain('private-secret-value');
    const unknown = await app.request(
      `http://localhost/api/projects/${randomUUID()}/storage-error`,
    );
    const unknownBody = await unknown.json();
    expect(unknownBody.fields).toEqual({});
    expect(JSON.stringify(unknownBody)).not.toContain('private-secret-value');
    const unexpected = await app.request(`http://localhost/api/projects/${h.id}/unexpected`);
    expect(unexpected.status).toBe(500);
    expect(await unexpected.text()).not.toContain('private-secret-value');
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-secret-value');
    principal = owners.resolve(undefined)!;
    const owner = await app.request(`http://localhost/api/projects/${h.id}/storage-error`);
    expect((await owner.json()).error).toContain('private-secret-value');
  } finally {
    log.mockRestore();
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

for (const retained of [false, true])
  test(`runtime response barrier replaces ${retained ? 'retained' : 'project'} output after a grant change`, async () => {
    const h = await fixture();
    try {
      const owners = new OwnerSessions(h.root, { devSkipLogin: true });
      let principal: AuthPrincipal = h.alice;
      let change = false;
      const app = new Hono<AuthEnvironment>();
      app.use('*', async (c, next) => {
        c.set('principal', principal);
        await next();
      });
      app.use('/api/*', runtimeResponseGuard(owners, h.sessions));
      app.get('*', (c) => {
        if (change) h.users.edit(h.id, profile('alice', ''), 1);
        c.header('Set-Cookie', 'xtea-runtime=must-not-leak');
        c.header('Content-Disposition', 'attachment; filename="private.pdf"');
        c.header('X-Private', 'must-not-leak');
        return c.body('private-generated-output');
      });
      const path = retained
        ? `/api/projects/${h.id}/execute/runs/${randomUUID()}`
        : `/api/projects/${h.id}/execute/presentation`;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      change = true;
      const refused = await app.request('http://localhost' + path);
      expect(refused.status).toBe(retained ? 404 : 401);
      expect(refused.headers.get('set-cookie')).toBeNull();
      expect(refused.headers.get('content-disposition')).toBeNull();
      expect(refused.headers.get('x-private')).toBeNull();
      expect(await refused.text()).not.toContain('private-generated-output');
      await h.sessions.waitForRevocations();
      change = false;
      principal = h.bob;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      principal = owners.resolve(undefined)!;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      principal = h.alice;
      expect((await app.request('http://localhost/api/auth/logout')).status).toBe(200);
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  }, 30000);

test('the runtime lifetime fence rejects a stale shell even when the shared cookie now names the same user', async () => {
  const h = await fixture();
  try {
    const firstToken = (await h.sessions.login(h.id, 'alice', 'correct password'))!;
    const secondToken = (await h.sessions.login(h.id, 'alice', 'correct password'))!;
    const first = h.sessions.resolve(firstToken)!;
    const second = h.sessions.resolve(secondToken)!;
    const firstLifetime = h.sessions.sessionLifetime(first)!;
    const secondLifetime = h.sessions.sessionLifetime(second)!;
    expect(firstLifetime).not.toBe(secondLifetime);
    let principal: AuthPrincipal = first;
    let reached = 0;
    const app = new Hono<AuthEnvironment>();
    app.use('*', async (c, next) => {
      c.set('principal', principal);
      await next();
    });
    app.use('/api/projects/*', runtimeLifetimeGuard(h.sessions));
    app.all('/api/projects/*', (c) => {
      reached++;
      c.header('Set-Cookie', 'downstream=1');
      return c.json({ reached: true });
    });
    const path = `http://localhost/api/projects/${h.id}/execute/${h.list.id}/start`;
    const request = (lifetime?: string, url = path) =>
      app.request(url, {
        method: 'POST',
        headers: lifetime === undefined ? {} : { 'x-xtea-runtime-lifetime': lifetime },
      });
    for (const value of [undefined, '', 'invalid', secondLifetime]) {
      const denied = await request(value);
      expect(denied.status).toBe(401);
      expect(denied.headers.get('set-cookie')).toBeNull();
    }
    expect(reached).toBe(0);
    expect((await request(firstLifetime)).status).toBe(200);
    principal = second; // Same user/project, but a different authenticated lifetime.
    const old = await request(firstLifetime);
    expect(old.status).toBe(401);
    expect(old.headers.get('set-cookie')).toBeNull();
    const runPath = `http://localhost/api/projects/${h.id}/execute/runs/${randomUUID()}`;
    expect((await request(firstLifetime, runPath)).status).toBe(404);
    expect((await request(secondLifetime)).status).toBe(200);
    h.sessions.logout(secondToken);
    await h.sessions.waitForRevocations();
    expect(h.sessions.sessionLifetime(second)).toBeUndefined();
    expect((await request(secondLifetime)).status).toBe(401);
    expect(reached).toBe(2);
    principal = new OwnerSessions(h.root, { devSkipLogin: true }).resolve(undefined)!;
    expect((await request()).status).toBe(200);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('revocation response replacement strips the pre-dispatch start disposition', async () => {
  const h = await fixture();
  try {
    const owners = new OwnerSessions(h.root, { devSkipLogin: true });
    const app = new Hono<AuthEnvironment>();
    let revoke = false;
    const requestId = randomUUID();
    app.use('*', async (c, next) => {
      c.set('principal', h.alice);
      await next();
    });
    app.use('/api/*', runtimeResponseGuard(owners, h.sessions));
    app.post('*', (c) => {
      if (revoke) h.users.edit(h.id, profile('alice', ''), 1);
      return c.json({ error: 'stale', start: { requestId, disposition: 'not-dispatched' } }, 409);
    });
    const path = `http://localhost/api/projects/${h.id}/execute/${h.list.id}/start`;
    const valid = await app.request(path, { method: 'POST' });
    expect((await valid.json()).start).toEqual({ requestId, disposition: 'not-dispatched' });
    revoke = true;
    const replaced = await app.request(path, { method: 'POST' });
    expect(replaced.status).toBe(401);
    expect(await replaced.json()).not.toHaveProperty('start');
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct aggregate snapshot, candidate, preview, borrowed child, CHECK and SAVE preserve owned projected state', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'before' },
      },
      'owner',
    );
    for (const row of h.f.candidates)
      h.store.writeApplicationRecord(
        h.id,
        h.fn.id,
        'create',
        { definitionRevision: 1, values: row },
        'owner',
      );
    const original = h.store.applicationAggregate.bind(h.store);
    vi.spyOn(h.store, 'applicationAggregate').mockImplementationOnce((...args) => {
      const result = structuredClone(original(...args));
      Reflect.set(result, 'hiddenAggregate', 'not-visible');
      Reflect.set(result.header, 'hiddenRow', 'not-visible');
      return result;
    });
    expect(() => h.service.aggregate(h.alice, h.id, h.client, h.f.edit.id, h.f.key)).toThrow();
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    expect(JSON.stringify(snapshot)).not.toContain('not-visible');
    const base = { key: h.f.key, revision: snapshot.revision };
    const draft = { header: { ...h.f.key, TITLE: 'draft' }, rows: [] };
    const call = (input: object, client = h.otherClient) =>
      h.service.aggregateAddition(
        h.bob,
        h.id,
        client,
        h.f.edit.id,
        aggregateAdditionSchema.parse({ ...base, ...input }),
      );
    const originalAddition = h.store.aggregateAddition.bind(h.store);
    vi.spyOn(h.store, 'aggregateAddition').mockImplementationOnce(async (...args) => {
      const result = structuredClone(await originalAddition(...args));
      Reflect.set(result, 'hiddenAddition', 'not-visible');
      if (result.candidates?.[0]) Reflect.set(result.candidates[0], 'hiddenRow', 'not-visible');
      return result;
    });
    const options = await call({ action: 'list', draft });
    expect(options.candidates).toHaveLength(3);
    expect(JSON.stringify(options)).not.toContain('not-visible');
    await expect(call({ action: 'list', draft }, clientOf(h.bob.sessionKey))).rejects.toThrow();
    const selected = await call({
      action: 'select',
      offerId: options.offerId,
      selections: options.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
    });
    expect(selected.added).toHaveLength(1);
    const row = selected.added![0]!;
    const preview = h.service.aggregatePreview(h.bob, h.id, h.otherClient, h.f.edit.id, {
      ...base,
      rowId: row.rowId,
      version: 1,
      values: { ...row.values, LABEL: 'edited' },
      header: selected.draft!.header,
    });
    expect(preview.headerOffer).toBeTruthy();
    expect(() =>
      h.service.aggregatePreview(h.bob, h.id, clientOf(h.bob.sessionKey), h.f.edit.id, {
        ...base,
        rowId: row.rowId,
        version: 2,
        values: row.values,
      }),
    ).toThrow();
    const staged = {
      ...selected.draft!,
      rows: selected.draft!.rows.map((item) => ({
        ...item,
        values: { ...item.values, LABEL: 'edited' },
      })),
    };
    const childState = await call({ action: 'call', button: 0, draft: staged });
    expect(childState.child?.status, childState.child?.error).toBe('waiting');
    const child = childState.child!;
    expect(JSON.stringify(child)).not.toContain('secret-script-body');
    expect((await h.service.retained(h.bob, h.id, h.otherClient, child.id)).execution.id).toBe(
      child.id,
    );
    await h.service.reply(h.bob, h.id, h.otherClient, child.id, {
      stepId: child.pending!.stepId,
      cancel: false,
      values: {},
    });
    const terminalView = h.service.view(h.bob, h.id, h.otherClient);
    expect(terminalView.execution).toBeUndefined();
    expect(terminalView.aggregateRestore).toEqual({ functionId: h.f.edit.id, key: h.f.key });
    expect(terminalView.functions.some((fn) => fn.id === child.functionId)).toBe(false);
    expect(
      h.authority.activeChildToken(h.bob, h.id, h.otherClient, child.id, child.functionId),
    ).toBeUndefined();
    expect(
      h.service.view(h.bob, h.id, clientOf(h.bob.sessionKey)).aggregateRestore,
    ).toBeUndefined();
    expect(h.service.view(h.alice, h.id, h.client).aggregateRestore).toBeUndefined();
    const unfinished = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key, true);
    expect(unfinished.rowAddition?.child?.id).toBe(child.id);
    expect(unfinished.rowAddition?.draft).toEqual(staged);
    const finished = await call({ action: 'finish', executionId: child.id });
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toEqual({
      functionId: h.f.edit.id,
      key: h.f.key,
    });
    const restored = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key, true);
    expect(restored.rowAddition?.child).toBeUndefined();
    expect(restored.rowAddition?.draft).toEqual(finished.draft);
    await expect(call({ action: 'finish', executionId: child.id })).rejects.toThrow();
    const payload = { ...base, definitionRevision: 1, ...finished.draft! };
    expect(
      h.service.aggregateWrite(h.bob, h.id, h.otherClient, h.f.edit.id, payload, true),
    ).toEqual({ checked: true });
    expect(
      h.service.aggregateWrite(h.bob, h.id, h.otherClient, h.f.edit.id, payload, false),
    ).toMatchObject({ updated: true, key: h.f.key });
    expect(
      h.store.applicationList(h.id, h.f.detail.id + '_CRUD', {}, 'owner').records,
    ).toHaveLength(1);
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeUndefined();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('terminal aggregate restore is scoped to a current grant, session and unexpired owner frame', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      { definitionRevision: 1, values: { ...h.f.key, TITLE: 'before' } },
      'owner',
    );
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    const child = (
      await h.service.aggregateAddition(
        h.bob,
        h.id,
        h.otherClient,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          action: 'call',
          button: 0,
          key: h.f.key,
          revision: snapshot.revision,
          draft: { header: { ...h.f.key, TITLE: 'draft' }, rows: [] },
        }),
      )
    ).child!;
    await h.service.reply(h.bob, h.id, h.otherClient, child.id, {
      stepId: child.pending!.stepId,
      cancel: false,
      values: {},
    });
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeTruthy();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try {
      expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
    const original = h.store.terminalAggregateRestore.bind(h.store);
    vi.spyOn(h.store, 'terminalAggregateRestore').mockImplementationOnce((...args) => {
      const result = original(...args);
      h.users.edit(h.id, profile('bob', ''), 1);
      return result;
    });
    expect(() => h.service.view(h.bob, h.id, h.otherClient)).toThrow();
    await h.sessions.waitForRevocations();
    expect(() => h.service.view(h.bob, h.id, h.otherClient)).toThrow();
  } finally {
    vi.restoreAllMocks();
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('an aggregate addition result is withheld when its grant changes during an awaited operation', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'before' },
      },
      'owner',
    );
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    const original = h.store.aggregateAddition.bind(h.store);
    vi.spyOn(h.store, 'aggregateAddition').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      h.users.edit(h.id, profile('bob', ''), 1);
      return result;
    });
    await expect(
      h.service.aggregateAddition(
        h.bob,
        h.id,
        h.otherClient,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          key: h.f.key,
          revision: snapshot.revision,
          action: 'list',
          draft: { header: { ...h.f.key, TITLE: 'draft' }, rows: [] },
        }),
      ),
    ).rejects.toThrow();
    await h.sessions.waitForRevocations();
    expect((Reflect.get(h.store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct CRUD, picker, list and detail return explicit business projections without widening grants', async () => {
  const h = await fixture();
  try {
    const created = h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'create', {
      definitionRevision: 1,
      values: h.f.candidates[0]!,
    })!;
    expect(created.key).toEqual({ YEAR: '2026', ACCOUNT: 'A', CODE: 'P0', VER: '1' });
    const read = h.service.record(h.alice, h.id, h.client, h.fn.id, created.key);
    expect(read.values[h.f.source.id + '.NAME']).toBe('候補0');
    const picker = h.service.picker(h.alice, h.id, h.client, h.fn.id, {});
    expect(picker.total).toBe(1);
    const options = h.service.fieldOptions(h.alice, h.id, h.client, h.fn.id, '');
    expect(options.revision).toBe(1);
    const list = h.service.list(h.alice, h.id, h.client, h.list.id, {});
    expect(list.total).toBe(1);
    const updated = h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { NAME: 'updated' },
    })!;
    expect(updated.values.NAME).toBe('updated');
    expect(
      h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'delete', {
        definitionRevision: 1,
        key: updated.key,
        revision: updated.revision,
        values: {},
      }),
    ).toBeNull();
    expect(h.service.list(h.alice, h.id, h.client, h.list.id, {}).total).toBe(0);
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'header' },
      },
      'owner',
    );
    h.store.writeApplicationRecord(
      h.id,
      h.f.detail.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, SKU: 'S1', EDITION: '1', LABEL: 'detail' },
      },
      'owner',
    );
    const detailOptions = h.service.fieldOptions(h.bob, h.id, h.otherClient, h.f.edit.id, '');
    expect(detailOptions.details).toHaveProperty(h.f.edit.details[0]!.id);
    const detail = h.service.detail(
      h.bob,
      h.id,
      h.otherClient,
      h.f.edit.id,
      h.f.edit.details[0]!.id,
      h.f.key,
      {},
    );
    expect(detail.total).toBe(1);
    expect(() =>
      h.service.detail(h.alice, h.id, h.client, h.f.edit.id, h.f.edit.details[0]!.id, h.f.key, {}),
    ).toThrow();
    const detailSpy = vi.spyOn(h.store, 'applicationDetail');
    expect(() =>
      h.service.detail(h.bob, h.id, h.otherClient, h.f.edit.id, 'invented', h.f.key, {}),
    ).toThrow();
    expect(detailSpy).not.toHaveBeenCalled();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct pages and records discard unknown structural fields and recheck grant before delivery', async () => {
  const h = await fixture();
  try {
    h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'create', {
      definitionRevision: 1,
      values: h.f.candidates[0]!,
    });
    const original = h.store.applicationList.bind(h.store);
    const spy = vi.spyOn(h.store, 'applicationList');
    spy.mockImplementationOnce((...args) => {
      const page = structuredClone(original(...args));
      Reflect.set(page, 'hostOnly', 'not-visible');
      Reflect.set(page.records[0]!, 'script', 'not-visible');
      return page;
    });
    expect(JSON.stringify(h.service.list(h.alice, h.id, h.client, h.list.id, {}))).not.toContain(
      'not-visible',
    );
    const originalOptions = h.store.applicationFieldOptions.bind(h.store);
    vi.spyOn(h.store, 'applicationFieldOptions').mockImplementationOnce((...args) => {
      const options = structuredClone(originalOptions(...args));
      Reflect.set(options, 'privateStructure', 'not-visible');
      if (options.filterMetadata)
        Reflect.set(options.filterMetadata, 'diagnostic', 'private-secret-value');
      return options;
    });
    const safeOptions = h.service.fieldOptions(h.alice, h.id, h.client, h.list.id, '');
    expect(JSON.stringify(safeOptions)).not.toContain('not-visible');
    expect(JSON.stringify(safeOptions)).not.toContain('private-secret-value');
    spy.mockImplementationOnce((...args) => {
      const page = original(...args);
      h.users.edit(h.id, profile('alice', ''), 1);
      return page;
    });
    expect(() => h.service.list(h.alice, h.id, h.client, h.list.id, {})).toThrow();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct reference exposes business rows and rendering metadata, never raw scripts or unknown definition attributes', async () => {
  const h = await fixture();
  try {
    const original = h.store.applicationReference.bind(h.store);
    vi.spyOn(h.store, 'applicationReference').mockImplementationOnce((...args) => {
      const result = structuredClone(original(...args));
      Reflect.set(result.records[0]!, 'hostOnly', 'do-not-copy');
      return result;
    });
    const result = h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0);
    expect(result.total).toBe(1);
    expect(result.records[0]!.values.DESCRIPTION).toBe('business value');
    expect(result.table.id).toBe(h.f.dictionary.id);
    expect(result.reference.fields).toEqual(['STATE']);
    expect(result.table.scripts).toEqual([]);
    expect(result.table.references).toEqual([]);
    expect(result.table.attributes).not.toHaveProperty('DBPassword');
    expect(result.table.fields[1]!.attributes).not.toHaveProperty('Private');
    expect(JSON.stringify(result)).not.toContain('secret-script-body');
    expect(JSON.stringify(result)).not.toContain('private-secret-value');
    expect(JSON.stringify(result)).not.toContain('do-not-copy');
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('a grant change during the direct reference read prevents delivery of the already read rows', async () => {
  const h = await fixture();
  try {
    const original = h.store.applicationReference.bind(h.store);
    vi.spyOn(h.store, 'applicationReference').mockImplementationOnce((...args) => {
      const result = original(...args);
      h.users.edit(h.id, profile('alice', ''), 1);
      return result;
    });
    expect(() =>
      h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0),
    ).toThrow();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct record commit is rolled back when the runtime grant changes during its transaction', async () => {
  const h = await fixture();
  try {
    let reads = 0;
    h.onResolve(() => {
      if (++reads === 3) h.users.edit(h.id, profile('alice', ''), 1);
    });
    expect(() =>
      h.store.writeApplicationRecord(
        h.id,
        h.fn.id,
        'create',
        {
          definitionRevision: 1,
          values: h.f.candidates[0]!,
        },
        h.client,
      ),
    ).toThrow();
    expect(reads).toBe(3);
    await h.sessions.waitForRevocations();
    h.onResolve(() => {});
    expect(h.store.applicationList(h.id, h.fn.id, {}, 'owner').records).toEqual([]);
    h.store.writeApplicationRecord(
      h.id,
      h.fn.id,
      'create',
      {
        definitionRevision: 1,
        values: h.f.candidates[0]!,
      },
      'owner',
    );
    expect(h.store.applicationList(h.id, h.fn.id, {}, 'owner').records).toHaveLength(1);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('retained aggregate commit rolls back when its owner grant changes immediately before checkpoint', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'original' },
      },
      'owner',
    );
    const snapshot = h.store.applicationAggregate(h.id, h.f.edit.id, h.f.key, h.client);
    let reads = 0;
    h.onResolve(() => {
      if (++reads === 2) h.users.edit(h.id, profile('alice', ''), 1);
    });
    expect(() =>
      h.store.writeApplicationAggregate(
        h.id,
        h.f.edit.id,
        {
          key: h.f.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          header: { ...h.f.key, TITLE: 'must-roll-back' },
          rows: [],
        },
        h.client,
      ),
    ).toThrow();
    expect(reads).toBe(2);
    await h.sessions.waitForRevocations();
    h.onResolve(() => {});
    const header = h.store.applicationRecord(h.id, h.f.header.id + '_CRUD', h.f.key, 'owner');
    expect(header.values[h.f.header.id + '.TITLE']).toBe('original');
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('ungranted, invented and foreign reference requests fail before storage, and revoked grants stay denied', async () => {
  const h = await fixture();
  try {
    const spy = vi.spyOn(h.store, 'applicationReference');
    for (const attempt of [
      () => h.service.reference(h.bob, h.id, h.otherClient, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, randomUUID(), h.client, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.otherClient, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.client, h.f.edit.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.client, h.fn.id, 'invented', '', 0),
    ])
      expect(attempt).toThrow();
    expect(spy).not.toHaveBeenCalled();
    h.users.edit(h.id, profile('alice', ''), 1);
    expect(() =>
      h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0),
    ).toThrow();
    expect(spy).not.toHaveBeenCalled();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);
