import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { FunctionPreparation, newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const directFunctionBase = '/api/projects/:id/execute/:functionId';
const recordCancelPath = `${directFunctionBase}/record/cancel`;

function directFunctionRoutes(app: ReturnType<typeof createApp>, switched: boolean) {
  const routes = app.routes.filter(
    (route) => route.method !== 'ALL' && route.path.includes('/:functionId/'),
  );
  const direct = new Map(routes.map((route) => [`${route.method} ${route.path}`, route]));
  const expected = [
    ['POST', 'start'],
    ['GET', 'picker'],
    ['GET', 'records'],
    ['POST', 'records'],
    ['PUT', 'records'],
    ['DELETE', 'records'],
    ['GET', 'field-options'],
    ['POST', 'record'],
    ['POST', 'details/:detailId'],
    ['GET', 'references/:referenceId'],
    ['POST', 'aggregate'],
    ['PUT', 'aggregate'],
    ['POST', 'aggregate/row'],
    ['POST', 'aggregate/add'],
    ['POST', 'aggregate/check'],
    ...(switched
      ? [
          ['POST', 'aggregate/check/approval'],
          ['POST', 'aggregate/close'],
          ['POST', 'aggregate/delete'],
          ['POST', 'aggregate/open'],
          ['POST', 'record/cancel'],
        ]
      : []),
  ];
  expect([...direct.keys()].sort()).toEqual(
    expected.map(([method, suffix]) => `${method} ${directFunctionBase}/${suffix}`).sort(),
  );
  return [...direct.values()];
}

function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-cp2b-auth-'));
}
const profile = (id: string, menuGrant = 'Granted') => ({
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

test('owner decisions are no-op, including unknown functions and malformed delegation', () => {
  const fail = () => {
    throw new Error('Owner must not read authorization data');
  };
  const authority = new FunctionAuthority({
    identity: fail,
    applied: fail,
    run: fail,
    prepare: fail,
  });
  expect(
    authority.authorize(
      { role: 'owner', id: 'owner', generation: 1, sessionKey: 'owner' },
      'missing',
      'menu-less',
      '',
      'invented',
    ),
  ).toBe(true);
});

test('trusted runtime sessions get selected applied grants and server-owned child/grandchild frames only', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const prepared = vi.spyOn(FunctionPreparation.prototype, 'prepare');
  try {
    const f = executionFixture('DifferentApp');
    const grand = newFunction('DifferentApp_Grand', f.table, 'XF000');
    grand.table = '';
    grand.scripts = [
      {
        id: 'grand',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: "var x=session.getInputDialog();x.addField('Answer','KANJI');x.request('Grandchild waiting');",
      },
    ];
    f.child.scripts[0]!.text = `instance.callFunction('${grand.id}');`;
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    f.document.functions.push(grand);
    f.document.menus = [
      {
        id: 'Granted',
        name: 'Granted',
        functions: [f.root.id, list.id],
        attributes: { FunctionsToBeLoaded: `${f.root.id};${f.child.id};MISSING;${f.root.id}` },
      },
      {
        id: 'Private',
        name: 'Private',
        functions: [f.child.id],
        attributes: { FunctionsToBeLoaded: grand.id },
      },
    ];
    const project = store.create({ name: 'Owner and runtime grants' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const users = new ProjectUsers(root);
    const credential = await createStrongCredential('test password');
    users.create(project, profile('alice'), credential);
    users.create(project, profile('bob', 'Private'), await createStrongCredential('test password'));
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const runtime = sessions.identityBySessionKey(key);
      return runtime && { role: 'runtime', ...runtime };
    });
    const aliceToken = (await sessions.login(project, 'alice', 'test password'))!;
    const bobToken = (await sessions.login(project, 'bob', 'test password'))!;
    const alice = sessions.resolve(aliceToken)!,
      bob = sessions.resolve(bobToken)!;
    const client = clientOf(alice.sessionKey),
      otherClient = clientOf(bob.sessionKey),
      anotherTab = clientOf(alice.sessionKey);
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (id) => store.authorizationDefinition(id),
      run: (id, run, owner) => store.authorizationRun(id, run, owner),
      prepare: (id, user, grant) => store.authorizationPreparation(id, user, grant),
    });
    const file = join(root, project, 'data.sqlite3'),
      before = readFileSync(file);
    expect(authority.authorize(alice, project, f.root.id, client)).toBe(true);
    expect(authority.authorize(alice, project, f.child.id, client)).toBe(false);
    expect(authority.authorize(alice, project, grand.id, client)).toBe(false);
    expect(authority.authorize(alice, project, f.child.id, client, f.root.id)).toBe(false);
    expect(authority.authorize(alice, randomUUID(), f.root.id, client)).toBe(false);
    // A direct grant uses the authenticated principal even before an isolation
    // cookie exists; a client-supplied value cannot authorize an ungranted child.
    expect(authority.authorize(alice, project, f.root.id, '')).toBe(true);
    expect(
      authority.authorize(alice, project, f.child.id, 'xtea-auth:' + alice.sessionKey + ':fake'),
    ).toBe(false);
    expect(
      authority.preparation(alice, project, 'xtea-auth:' + alice.sessionKey + ':fake'),
    ).toBeUndefined();
    const summary = authority.preparation(alice, project, client)!;
    expect(summary.requested).toEqual([f.root.id, f.child.id, 'MISSING']);
    expect(summary.diagnostics).toMatchObject([{ functionId: 'MISSING', status: 'missing' }]);
    expect(summary.requested).not.toContain(grand.id);
    expect(authority.authorize(alice, project, f.child.id, client)).toBe(false); // Preparation never grants execution.
    expect(authority.preparation(bob, project, otherClient)!.requested).toEqual([grand.id]);
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(readFileSync(file)).toEqual(before);
    // Trusted storage calls also select the authenticated user's preparation;
    // CP2C1 will replace the full document with a safe runtime DTO before HTTP.
    const aliceActive = store.activeApplication(project, client);
    expect(aliceActive.preload.requested).toEqual([f.root.id, f.child.id, 'MISSING']);
    expect(JSON.stringify(aliceActive.session)).not.toContain('menuGrant');
    expect(store.activeApplication(project, otherClient).preload.requested).toEqual([grand.id]);
    const aliceRegistry = prepared.mock.contexts.find(
      (context) =>
        JSON.stringify((context as FunctionPreparation).summary.requested) ===
        JSON.stringify([f.root.id, f.child.id, 'MISSING']),
    )!;
    const beforeList = prepared.mock.calls.length;
    expect(store.applicationList(project, list.id, { offset: 0 }, client).records).toEqual([]);
    expect(
      prepared.mock.contexts.slice(beforeList).every((context) => context === aliceRegistry),
    ).toBe(true);
    expect(prepared.mock.calls.slice(beforeList).map(([id]) => id)).toContain(list.id);
    // Draft menus do not change applied decisions.
    const draft = structuredClone(f.definition);
    draft.documents[0]!.menus[0]!.functions = [f.child.id];
    store.saveApplication(project, 1, draft);
    expect(authority.authorize(alice, project, f.root.id, client)).toBe(true);
    expect(authority.authorize(alice, project, f.child.id, client)).toBe(false);
    expect(authority.openRoot(alice, project, client, randomUUID())).toBeUndefined();
    expect(authority.child({ id: f.root.id }, f.child.id)).toBeUndefined();
    const callsBeforeRun = prepared.mock.calls.length;
    const started = await store.startExecution(
      project,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      client,
    );
    expect(started.status, started.error).toBe('waiting');
    const rootFrame = authority.openRoot(alice, project, client, started.id)!;
    expect(rootFrame).toBeTruthy();
    expect(authority.openRoot(bob, project, otherClient, started.id)).toBeUndefined();
    expect(authority.openRoot(alice, project, anotherTab, started.id)).toBeUndefined();
    expect(authority.child(JSON.parse(JSON.stringify(rootFrame)), f.child.id)).toBeUndefined();
    expect(authority.child(rootFrame, f.child.id)).toBeUndefined(); // No child has actually been invoked.
    expect(authority.child(rootFrame, 'not-an-applied-function')).toBeUndefined();
    const nested = await store.replyExecution(
      project,
      started.id,
      { stepId: started.pending!.stepId, choice: 0, cancel: false, values: {} },
      client,
    );
    expect(nested.status, nested.error).toBe('waiting');
    expect(nested.pending?.dialog.title).toBe('Grandchild waiting');
    const entry = (Reflect.get(store, 'executions') as Map<string, { execution: object }>).get(
      started.id,
    )!;
    const registry = Reflect.get(entry.execution, 'preparation');
    expect(registry.summary.requested).toEqual([f.root.id, f.child.id, 'MISSING']);
    expect(
      prepared.mock.contexts.slice(callsBeforeRun).every((context) => context === registry),
    ).toBe(true);
    expect(prepared.mock.calls.slice(callsBeforeRun).map(([id]) => id)).toContain(grand.id);
    expect(store.activeApplication(project, client).preload.requested).toEqual([
      f.root.id,
      f.child.id,
      'MISSING',
    ]);
    const actualFrames = store.authorizationRun(project, started.id, client)!.frames;
    expect(actualFrames.map((frame) => frame.functionId)).toEqual([
      f.root.id,
      f.child.id,
      grand.id,
    ]);
    for (const frame of actualFrames) expect(JSON.stringify(nested)).not.toContain(frame.frameId);
    // The trusted caller can register only the actual next engine frame. CP2C2
    // will wire issuance to engine lifecycle rather than a browser parent ID.
    expect(authority.child(rootFrame, grand.id)).toBeUndefined(); // Cannot skip the real child.
    const child = authority.child(rootFrame, f.child.id)!;
    const grandchild = authority.child(child.frame, grand.id)!;
    expect(authority.authorize(alice, project, f.child.id, client, child.token)).toBe(true);
    expect(authority.authorize(alice, project, grand.id, client, grandchild.token)).toBe(true);
    expect(authority.authorize(alice, project, grand.id, client, child.token)).toBe(false);
    expect(authority.authorize(bob, project, grand.id, otherClient, grandchild.token)).toBe(false);
    expect(authority.authorize(alice, project, grand.id, anotherTab, grandchild.token)).toBe(false);
    expect(authority.authorize(alice, randomUUID(), grand.id, client, grandchild.token)).toBe(
      false,
    );
    expect(authority.authorize(alice, project, f.root.id, client, 'invented')).toBe(false);
    authority.close(child.frame);
    expect(authority.authorize(alice, project, grand.id, client, grandchild.token)).toBe(false);
    const nextChild = authority.child(rootFrame, f.child.id)!;
    await store.cancelExecution(project, started.id, client);
    expect(authority.authorize(alice, project, f.child.id, client, nextChild.token)).toBe(false);
    expect(authority.openRoot(alice, project, client, started.id)).toBeUndefined();
    sessions.logout(aliceToken);
    expect(authority.authorize(alice, project, f.root.id, client)).toBe(false);
    expect(authority.preparation(alice, project, client)).toBeUndefined();
  } finally {
    prepared.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live delegation fails closed on grant, account, applied revision or preparation races', () => {
  const f = executionFixture('RevisionTest');
  f.document.menus = [
    { id: 'Granted', name: 'Granted', functions: [f.root.id] },
    { id: 'Private', name: 'Private', functions: [f.child.id] },
  ];
  const principal = {
    role: 'runtime' as const,
    id: 'alice',
    project: 'project',
    sessionKey: 'a'.repeat(64),
    revision: 1,
  };
  const client = clientOf(principal.sessionKey);
  let account = { principal: { ...principal }, menuGrant: 'Granted' };
  let revision = 1,
    preparationRevision = 1,
    live = true;
  let document = f.document;
  let preparationTag = createHash('sha256').update(JSON.stringify(document)).digest('hex');
  const frames = [
    { functionId: f.root.id, frameId: 'root-frame', depth: 0 },
    { functionId: f.child.id, frameId: 'child-frame', depth: 1 },
  ];
  const authority = new FunctionAuthority({
    identity: () => account,
    applied: () => ({ document, revision }),
    run: () =>
      live
        ? {
            functionId: f.root.id,
            revision: 1,
            definitionTag: createHash('sha256').update(JSON.stringify(f.document)).digest('hex'),
            frames,
          }
        : undefined,
    prepare: () => ({
      revision: preparationRevision,
      definitionTag: preparationTag,
      preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
    }),
  });
  const root = authority.openRoot(principal, 'project', client, 'server-run')!;
  const child = authority.child(root, f.child.id)!;
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(true);
  const directScope = authority.presentationScope(principal, 'project', client)!;
  const recheck = (owner = client, fn = f.root.id) =>
    authority.recheckDirectScope(principal, 'project', owner, fn, directScope);
  expect(recheck()).toBe(true);
  expect(recheck(clientOf('other-key'))).toBe(false);
  expect(recheck(client, f.child.id)).toBe(false);
  account.menuGrant = 'Private';
  expect(recheck()).toBe(false);
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false); // root grant was lost
  account.menuGrant = 'Granted';
  account.principal.revision = 2;
  expect(recheck()).toBe(false);
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
  account.principal.revision = 1;
  revision = 2;
  expect(recheck()).toBe(false);
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
  revision = 1;
  document = structuredClone(f.document);
  document.functions[0]!.name = 'Restored different content under same revision';
  expect(recheck()).toBe(false);
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
  expect(authority.preparation(principal, 'project', client)).toBeUndefined();
  document = f.document;
  preparationTag = 'invalid';
  expect(authority.preparation(principal, 'project', client)).toBeUndefined();
  preparationRevision = 2;
  expect(authority.preparation(principal, 'project', client)).toBeUndefined();
  frames.pop(); // The child returned, although its parent run is still live.
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
  frames.push({ functionId: f.child.id, frameId: 'new-child-frame', depth: 1 });
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
  live = false;
  expect(authority.authorize(principal, 'project', f.child.id, client, child.token)).toBe(false);
});

test('missing lifetime and ungranted runtime functions deny every direct route before storage', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const spy = vi.spyOn(FunctionAuthority.prototype, 'authorize');
  try {
    await setupOwner(root, 'owner', 'owner secret');
    const f = executionFixture('RuntimeDenied');
    f.document.menus = [{ id: 'Granted', name: 'Granted', functions: [f.root.id] }];
    const project = store.create({ name: 'Denied runtime' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    new ProjectUsers(root).create(
      project,
      profile('alice'),
      await createStrongCredential('test password'),
    );
    const app = createApp(store, [origin]);
    const response = await app.request(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project, id: 'alice', password: 'test password' }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await response.json()).runtimeLifetime as string;
    const before = readFileSync(join(root, project, 'data.sqlite3'));
    const direct = directFunctionRoutes(app, store.sessionWorkspaceRootsEnabled);
    const cancel = vi.spyOn(store, 'cancelWorkspaceDirectRecord');
    for (const route of direct) {
      const path = route.path
        .replace(':id', project)
        .replace(':functionId', f.child.id)
        .replace(':detailId', 'detail')
        .replace(':referenceId', 'reference');
      const input = {
        method: route.method,
        headers: { origin, cookie, 'content-type': 'application/json' },
        ...(['POST', 'PUT', 'DELETE'].includes(route.method) ? { body: '{}' } : {}),
      };
      const count = spy.mock.calls.length;
      const noLifetime = await app.request(origin + path, input);
      expect(noLifetime.status, `${route.method} ${route.path}`).toBe(401);
      expect(noLifetime.headers.get('set-cookie')).toBeNull();
      expect(spy).toHaveBeenCalledTimes(count);
      const denied = await app.request(origin + path, {
        ...input,
        headers: { ...input.headers, 'x-xtea-runtime-lifetime': lifetime },
      });
      expect(denied.status, `${route.method} ${route.path}`).toBe(
        route.path.endsWith('/aggregate/close') ? 404 : 403,
      );
      expect(denied.headers.get('set-cookie')).toBeNull();
      expect(spy).toHaveBeenCalledTimes(count + 1);
    }
    expect(spy).toHaveBeenCalledTimes(direct.length);
    expect(cancel).not.toHaveBeenCalled();
    // A valid grant reaches storage, but identifiers alone cannot open a Session.
    const granted = await app.request(
      origin + recordCancelPath.replace(':id', project).replace(':functionId', f.root.id),
      {
        method: 'POST',
        headers: {
          origin,
          cookie,
          'content-type': 'application/json',
          'x-xtea-runtime-lifetime': lifetime,
        },
        body: JSON.stringify({ attemptId: randomUUID(), checkpointId: randomUUID() }),
      },
    );
    expect(granted.status).toBe(404);
    expect(spy).toHaveBeenCalledTimes(direct.length + 2);
    expect(spy.mock.calls.at(-1)?.[2]).toBe(f.root.id);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      project,
      expect.any(String),
      f.root.id,
      expect.any(String),
      expect.any(String),
    );
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(readFileSync(join(root, project, 'data.sqlite3'))).toEqual(before);
  } finally {
    spy.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('every registered direct function route reaches the one authorizer before project work', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const spy = vi.spyOn(FunctionAuthority.prototype, 'authorize').mockReturnValue(false);
  try {
    await setupOwner(root, 'owner', 'owner secret');
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const direct = directFunctionRoutes(app, store.sessionWorkspaceRootsEnabled);
    const guarded = new Set(
      app.routes
        .filter((route) => route.method === 'ALL' && route.path.includes('/:functionId/'))
        .map((route) => route.path),
    );
    expect(new Set(direct.map((route) => route.path))).toEqual(guarded);
    for (const route of direct) {
      const path = route.path
        .replace(':id', randomUUID())
        .replace(':functionId', 'someFunction')
        .replace(':detailId', 'detail')
        .replace(':referenceId', 'reference');
      const count = spy.mock.calls.length;
      const response = await app.request(origin + path, {
        method: route.method,
        headers: { origin, cookie, 'content-type': 'application/json' },
        ...(['POST', 'PUT', 'DELETE'].includes(route.method) ? { body: '{}' } : {}),
      });
      expect(response.status, `${route.method} ${route.path}`).toBe(
        route.path.endsWith('/aggregate/close') ? 404 : 403,
      );
      expect(response.headers.get('set-cookie'), `${route.method} ${route.path}`).toBeNull();
      expect(spy.mock.calls.length, `${route.method} ${route.path}`).toBe(count + 1);
      expect(spy.mock.calls.at(-1)?.[2]).toBe('someFunction');
    }
  } finally {
    spy.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
