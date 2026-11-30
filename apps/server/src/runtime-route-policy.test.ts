import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { ProjectStore, StorageError } from '@xtea/storage';
import { newFunction } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import type { AuthEnvironment } from './auth';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions, type RuntimePrincipal } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';
import { classifyRuntimeProjectRoute, runtimeProjectAllowlist } from './runtime-route-policy';

const rmSync = runtimeRootRemover();
const project = randomUUID(),
  other = randomUUID(),
  run = randomUUID(),
  output = randomUUID();
const base = `/api/projects/${project}/execute`;
const recordCancelRoute = '/api/projects/:id/execute/:functionId/record/cancel';
const selectors: Record<string, string> = {
  id: project,
  functionId: 'actual%20function',
  executionId: run,
  outputId: output,
  by: 'selector',
  token: output,
  run,
  output,
};

function concretePaths(path: string) {
  const concrete = (by = selectors.by!) =>
    path.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_, key: string) =>
      key === 'by' ? by : (selectors[key] ?? 'selector'),
    );
  // S25 exposes only these two selectors on the shared Hono progress route.
  return path.includes('/:by/') ? [concrete('request'), concrete('run'), concrete()] : [concrete()];
}

function paths(switched = false) {
  return [
    ...(switched ? [['POST', `${base}/runs/${run}/checkpoint/retry`]] : []),
    ['GET', `${base}/host-feedback`],
    ['GET', `${base}/host-feedback/${output}/download`],
    ['POST', `${base}/host-feedback/${output}/ack`],
    ['GET', `${base}/presentation`],
    ['GET', `${base}/presentation/help`],
    ['GET', `${base}/presentation/help/download`],
    ['GET', `${base}/presentation/help/document`],
    ['GET', `${base}/presentation/images`],
    ['GET', `${base}/presentation/images/resolve`],
    ['GET', `${base}/presentation/images/download`],
    ['GET', `${base}/output-library`],
    ['GET', `${base}/output-library/${run}/${output}`],
    ['GET', `${base}/progress/request/${output}`],
    ['GET', `${base}/progress/run/${output}`],
    ['DELETE', `${base}/session`],
    ['POST', `${base}/session-recovery/intent`],
    ['POST', `${base}/session-recovery/marker`],
    ['POST', `${base}/session-recovery/confirm`],
    ['POST', `${base}/session-recovery/acknowledge`],
    ['POST', `${base}/session-recovery/check`],
    ['POST', `${base}/session-recovery/end`],
    ['GET', `${base}/runs/${run}`],
    ['DELETE', `${base}/runs/${run}`],
    ['POST', `${base}/runs/${run}/reply`],
    ['POST', `${base}/runs/${run}/host-chooser`],
    ['POST', `${base}/runs/${run}/query`],
    ['POST', `${base}/runs/${run}/timer/heartbeat`],
    ['POST', `${base}/runs/${run}/timer/stop`],
    ['POST', `${base}/runs/${run}/output/excel`],
    ['GET', `${base}/runs/${run}/presentation`],
    ['GET', `${base}/runs/${run}/presentation/outputs/${output}`],
  ] as const;
}

test('checkpoint retry is private and remains an exact retained-run route', () => {
  const path = `${base}/runs/${run}/checkpoint/retry`;
  expect(classifyRuntimeProjectRoute('POST', path, project)).toBeUndefined();
  expect(classifyRuntimeProjectRoute('POST', path, project, false, true)).toEqual({
    kind: 'retained',
    runId: run,
    operation: 'checkpoint/retry',
  });
  expect(classifyRuntimeProjectRoute('POST', path, other, false, true)).toBeUndefined();
  expect(classifyRuntimeProjectRoute('GET', path, project, false, true)).toBeUndefined();
  expect(
    classifyRuntimeProjectRoute('POST', path.replace('/retry', '/%72etry'), project, false, true),
  ).toBeUndefined();
});

test('retained aggregate open is a switched-only exact direct POST', () => {
  for (const fn of ['batch', 'runs']) {
    const path = `${base}/${fn}/aggregate/open`;
    expect(classifyRuntimeProjectRoute('POST', path, project)).toBeUndefined();
    expect(classifyRuntimeProjectRoute('POST', path, project, false, true)).toEqual({
      kind: 'function',
      functionId: fn,
      operation: 'aggregate/open',
    });
    expect(classifyRuntimeProjectRoute('POST', path, other, false, true)).toBeUndefined();
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE'])
      expect(classifyRuntimeProjectRoute(method, path, project, false, true)).toBeUndefined();
  }
});

test('direct aggregate DELETE alias is private, including a function named runs', () => {
  for (const fn of ['batch', 'runs']) {
    const path = `${base}/${fn}/aggregate/delete`;
    expect(classifyRuntimeProjectRoute('POST', path, project)).toBeUndefined();
    expect(classifyRuntimeProjectRoute('POST', path, project, false, true)).toEqual({
      kind: 'function',
      functionId: fn,
      operation: 'aggregate/delete',
    });
    expect(classifyRuntimeProjectRoute('GET', path, project, false, true)).toBeUndefined();
  }
});

test('direct record cancel is a switched-only exact POST, not a retained run or record write', () => {
  for (const fn of ['actual%20function', 'runs']) {
    const path = `${base}/${fn}/record/cancel`;
    expect(classifyRuntimeProjectRoute('POST', path, project, true, false)).toBeUndefined();
    expect(classifyRuntimeProjectRoute('POST', path, project, false, true)).toEqual({
      kind: 'function',
      functionId: decodeURIComponent(fn),
      operation: 'record/cancel',
    });
    expect(classifyRuntimeProjectRoute('POST', path, other, false, true)).toBeUndefined();
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])
      expect(classifyRuntimeProjectRoute(method, path, project, false, true)).toBeUndefined();
    for (const suffix of ['/record/%63ancel', '/%72ecord/cancel', '/record/cancel/extra'])
      expect(
        classifyRuntimeProjectRoute('POST', `${base}/${fn}${suffix}`, project, false, true),
      ).toBeUndefined();
  }
  expect(
    classifyRuntimeProjectRoute('POST', `${base}/runs/${run}/record/cancel`, project, false, true),
  ).toBeUndefined();
});

test.each([true, false])(
  'classifies every actual direct function method and proposed safe/retained operation (switched=%s)',
  (switched) => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's12-route-policy-'));
    try {
      const store = new ProjectStore(root);
      const app = (switched ? createApp : createLegacyApp)(store, ['http://localhost']);
      expect(store.sessionWorkspaceRootsEnabled).toBe(switched);
      const routes = [
        ...new Map(
          app.routes
            .filter((route) => route.method !== 'ALL')
            .map((route) => [`${route.method} ${route.path}`, route]),
        ).values(),
      ];
      const direct = routes.filter((route) => route.path.includes('/:functionId/'));
      expect(direct).toHaveLength(switched ? 20 : 15);
      expect(
        direct.filter(({ path }) => path === recordCancelRoute).map(({ method }) => method),
      ).toEqual(switched ? ['POST'] : []);
      for (const route of direct) {
        const concrete = route.path
          .replace(':id', project)
          .replace(':functionId', 'actual%20function')
          .replace(':detailId', 'detail')
          .replace(':referenceId', 'reference');
        expect(
          classifyRuntimeProjectRoute(route.method, concrete, project, false, switched),
          `${route.method} ${concrete}`,
        ).toMatchObject({ kind: 'function', functionId: 'actual function' });
        expect(classifyRuntimeProjectRoute(route.method, concrete, other)).toBeUndefined();
      }
      const actual = new Set(
        routes.flatMap(({ method, path }) => concretePaths(path).map((p) => `${method} ${p}`)),
      );
      for (const [method, path] of paths(switched)) {
        expect(actual.has(`${method} ${path}`), `${method} ${path}`).toBe(true);
        expect(
          classifyRuntimeProjectRoute(method, path, project, false, switched),
          `${method} ${path}`,
        ).toBeDefined();
        expect(classifyRuntimeProjectRoute(method, path, other)).toBeUndefined();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([true, false])(
  'the policy denies every other registered API method and every method confusion (switched=%s)',
  (switched) => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's12-route-matrix-'));
    try {
      const store = new ProjectStore(root);
      const app = (switched ? createApp : createLegacyApp)(store, ['http://localhost']);
      const routes = app.routes.filter(
        (route) => route.method !== 'ALL' && route.path.startsWith('/api/'),
      );
      const expected = new Set(paths(switched).map(([method, path]) => `${method} ${path}`));
      const [cancel] = concretePaths(recordCancelRoute);
      if (switched) expected.add(`POST ${cancel}`);
      for (const route of routes)
        if (route.path.includes('/:functionId/') && route.path !== recordCancelRoute)
          for (const path of concretePaths(route.path)) expected.add(`${route.method} ${path}`);
      for (const path of new Set([
        ...routes.flatMap((route) => concretePaths(route.path)),
        cancel!,
      ]))
        for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'])
          expect(
            !!classifyRuntimeProjectRoute(method, path, project, false, switched),
            `${method} ${path}`,
          ).toBe(expected.has(`${method} ${path}`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('all registered direct and retained Hono route overlaps are explicitly accounted for', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-route-overlaps-'));
  try {
    const production = createApp(new ProjectStore(root), ['http://localhost']);
    const routes = [
      ...new Map(
        production.routes
          .filter((route) => route.method !== 'ALL')
          .map((route) => [`${route.method} ${route.path}`, route]),
      ).values(),
    ];
    const direct = routes.filter((route) => route.path.includes('/:functionId/'));
    const retained = routes.filter((route) => route.path.includes('/execute/runs/:executionId'));
    const probe = new Hono();
    let matched: string[] = [];
    for (const route of retained)
      probe.on(route.method, route.path, async (_c, next) => {
        matched.push(`${route.method} ${route.path}`);
        await next();
      });
    const selectors = new Set([
      'selector',
      ...retained.flatMap((route) =>
        route.path.split('/').filter((part) => part && !part.startsWith(':')),
      ),
    ]);
    const collisions = new Set<string>();
    for (const route of direct)
      for (const selector of selectors) {
        const path = route.path
          .replace(':id', project)
          .replace(':functionId', 'runs')
          .replace(':detailId', selector)
          .replace(':referenceId', selector);
        matched = [];
        await probe.request('http://localhost' + path, { method: route.method });
        for (const otherRoute of matched)
          collisions.add(`${route.method} ${route.path} -> ${otherRoute}`);
      }
    expect([...collisions].sort()).toEqual([
      'DELETE /api/projects/:id/execute/:functionId/records -> DELETE /api/projects/:id/execute/runs/:executionId',
      'GET /api/projects/:id/execute/:functionId/field-options -> GET /api/projects/:id/execute/runs/:executionId',
      'GET /api/projects/:id/execute/:functionId/picker -> GET /api/projects/:id/execute/runs/:executionId',
      'GET /api/projects/:id/execute/:functionId/records -> GET /api/projects/:id/execute/runs/:executionId',
      'GET /api/projects/:id/execute/:functionId/references/:referenceId -> GET /api/projects/:id/execute/runs/:executionId/presentation',
      'POST /api/projects/:id/execute/:functionId/details/:detailId -> POST /api/projects/:id/execute/runs/:executionId/host-chooser',
      'POST /api/projects/:id/execute/:functionId/details/:detailId -> POST /api/projects/:id/execute/runs/:executionId/query',
      'POST /api/projects/:id/execute/:functionId/details/:detailId -> POST /api/projects/:id/execute/runs/:executionId/reply',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unknown, owner-only, raw definition/output/asset, malformed and method-confused routes fail closed', () => {
  const denied = [
    ['GET', '/api/projects'],
    ['GET', `/api/projects/${project}`],
    ['GET', `/api/projects/${project}/application`],
    ['GET', `/api/projects/${project}/assets`],
    ['GET', `/api/projects/${project}/workspace`],
    ['GET', `${base}`],
    ['GET', `${base}/runs/${run}/outputs/${output}`],
    ['GET', `${base}/runs/${run}/presentation/outputs/not-a-uuid`],
    ['POST', `${base}/presentation`],
    ['GET', `${base}/presentation/extra`],
    ['PUT', `${base}/session`],
    ['GET', `${base}/session-recovery/check`],
    ['POST', `${base}/session-recovery/unknown`],
    ['POST', `${base}/%73ession-recovery/check`],
    ['GET', `${base}/f/start`],
    ['POST', `${base}/f/field-options`],
    ['POST', `${base}/f/aggregate/other`],
    ['POST', `${base}/f/details/x/y`],
    ['POST', `${base}/runs/${run}/other`],
    ['POST', `${base}/runs/${run}/reply/extra`],
    ['GET', `${base}/runs/not-uuid/presentation`],
    ['GET', `${base}/runs/${run}/../presentation`],
    ['GET', `${base}/presentation/%2e%2e/help`],
    ['GET', `${base}/%2e%2e/records`],
    ['GET', `${base}/a%2fb/records`],
    ['GET', `${base}/a%5Cb/records`],
    ['GET', `${base}/%zz/records`],
    ['GET', `${base}/f/records/`],
    ['GET', `/api/projects/${other}/execute/f/records`],
  ] as const;
  for (const [method, path] of denied)
    expect(classifyRuntimeProjectRoute(method, path, project), `${method} ${path}`).toBeUndefined();
  expect(classifyRuntimeProjectRoute('GET', `${base}/runs/records`, project)).toMatchObject({
    kind: 'function',
    functionId: 'runs',
    operation: 'records',
  });
});

test('runtime allowlist fails before downstream handlers, while account routes and owner behavior remain intact', async () => {
  const app = new Hono<AuthEnvironment>();
  const user: RuntimePrincipal = {
    role: 'runtime',
    id: 'user',
    project,
    revision: 1,
    sessionKey: 'a'.repeat(64),
  };
  let principal: AuthEnvironment['Variables']['principal'] = user;
  let reached = 0;
  app.use('/api/*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  app.use('/api/*', runtimeProjectAllowlist());
  app.all('/api/*', (c) => {
    reached++;
    c.header('Set-Cookie', 'downstream=1');
    return c.json({ reached: true });
  });
  // This proves only the path boundary. Matching a retained route is not proof
  // that a run exists or is owned; its separate guard remains mandatory.
  for (const [method, path] of [
    ...paths(),
    ['GET', `${base}/runs/records`],
    ['GET', `${base}/function%20id/records`],
    ['GET', '/api/auth/session'],
    ['POST', '/api/auth/logout'],
    ['POST', '/api/auth/password'],
  ] as const) {
    const before = reached;
    const response = await app.request('http://localhost' + path, { method });
    expect(response.status, `${method} ${path}`).toBe(200);
    expect(reached, `${method} ${path}`).toBe(before + 1);
  }
  for (const [method, path] of [
    ['GET', '/api/projects'],
    ['GET', `/api/projects/${other}/execute/presentation`],
    ['GET', `/api/projects/${project}/application`],
    ['GET', `/api/projects/${project}/assets`],
    ['GET', `${base}/runs/${run}/outputs/${output}`],
    ['GET', `${base}/%70resentation/help`],
    ['GET', `${base}/%72uns/${run}/presentation`],
    ['GET', `${base}/a%2fb/records`],
    ['GET', `${base}/%zz/records`],
    ['POST', `${base}/presentation`],
    ['HEAD', `${base}/presentation`],
    ['POST', '/api/auth/unknown'],
  ] as const) {
    const before = reached;
    const response = await app.request('http://localhost' + path, { method });
    expect([403, 404], `${method} ${path}`).toContain(response.status);
    expect(response.headers.get('set-cookie'), `${method} ${path}`).toBeNull();
    expect(reached, `${method} ${path}`).toBe(before);
  }
  principal = { role: 'owner', id: 'owner', generation: 1, sessionKey: 'owner' };
  const owner = await app.request(`http://localhost/api/projects/${other}/application`);
  expect(owner.status).toBe(200);
  expect(owner.headers.get('set-cookie')).toContain('downstream=1');
});

test('real runtime route handlers distinguish a direct function named runs from owned retained runs', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-route-overlap-'));
  const store = new ProjectStore(root);
  const resolved = vi.spyOn(RuntimeSessions.prototype, 'resolve');
  try {
    const f = executionFixture('RouteOverlap');
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    edit.id = 'runs'; // A routing word is also a valid, content-defined function ID.
    const committed = newFunction('CommittedBeforeProjection', f.table, 'XF000');
    committed.table = '';
    committed.scripts = [
      {
        id: 'commit',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `var write=instance.createTableOperator('Insert','${f.table.id}');write.setValueOf('ID',3);write.setValueOf('COUNT',4);write.execute();instance.commit();`,
      },
    ];
    f.document.functions.push(committed);
    f.document.menus = [
      { id: 'MAIN', name: 'Main', functions: [edit.id, f.root.id, committed.id] },
    ];
    const id = store.create({ name: 'Route overlap' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const record = store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: '2', COUNT: '2', NOTE: 'before' },
    })!;
    new ProjectUsers(root).create(
      id,
      {
        id: 'user',
        name: 'User',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'MAIN',
      },
      await createStrongCredential('test password'),
    );
    const production = createLegacyApp(store, ['http://localhost']);
    const login = await production.request('http://localhost/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ project: id, id: 'user', password: 'test password' }),
    });
    expect(login.status).toBe(200);
    const principal = resolved.mock.results
      .map((result) => (result.type === 'return' ? result.value : undefined))
      .find((value): value is RuntimePrincipal => value?.role === 'runtime');
    expect(principal).toBeDefined();
    const authCookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime as string;
    const runtimeCookie = randomUUID(),
      tab = randomUUID();
    const client = `xtea-auth:${principal!.sessionKey}:xtea-tab:${tab}:${runtimeCookie}`;
    const headers = {
      origin: 'http://localhost',
      cookie: `${authCookie}; xtea-runtime=${runtimeCookie}`,
      'x-xtea-tab': tab,
      'content-type': 'application/json',
    };
    const actualBase = `/api/projects/${id}/execute`;
    // Production still refuses a real principal when its lifetime label is missing.
    expect(
      (await production.request('http://localhost' + actualBase + '/runs/records', { headers }))
        .status,
    ).toBe(404);
    // Host-only harness: reuse the actual production middleware/handlers in their
    // registered order, with the real principal and client but without admission.
    // This tests the collision; it is not admitted runtime HTTP evidence.
    type Env = { Variables: AuthEnvironment['Variables'] & { runtimeClient: string } };
    const host = new Hono<Env>();
    host.use('/api/*', async (c, next) => {
      c.set('principal', principal!);
      c.set('runtimeClient', client);
      await next();
    });
    host.use('/api/*', runtimeProjectAllowlist());
    const wanted = new Set([
      '/api/projects/:id/execute/:functionId/records',
      '/api/projects/:id/execute/:functionId/picker',
      '/api/projects/:id/execute/:functionId/field-options',
      '/api/projects/:id/execute/:functionId/start',
      '/api/projects/:id/execute/:functionId/details/:detailId',
      '/api/projects/:id/execute/:functionId/references/:referenceId',
      '/api/projects/:id/execute/runs/:executionId',
      '/api/projects/:id/execute/runs/:executionId/*',
      '/api/projects/:id/execute/runs/:executionId/presentation',
      '/api/projects/:id/execute/runs/:executionId/reply',
      '/api/projects/:id/execute/runs/:executionId/host-chooser',
      '/api/projects/:id/execute/runs/:executionId/query',
    ]);
    for (const route of production.routes) {
      if (!wanted.has(route.path) || !['ALL', 'GET', 'POST', 'DELETE'].includes(route.method))
        continue;
      if (route.method === 'ALL') host.use(route.path, route.handler);
      else host.on(route.method, route.path, route.handler);
    }
    host.onError((error, c) =>
      c.json({ error: 'refused' }, error instanceof StorageError ? error.status : 500),
    );
    // This one explicit disposition is issued before store dispatch or LoginScript;
    // other status codes alone do not classify a start outcome.
    const dispatch = vi.spyOn(store, 'startExecution');
    const requestId = randomUUID();
    const stale = await host.request('http://localhost' + actualBase + '/' + f.root.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId, definitionRevision: 2, parameters: {} }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      start: { requestId, disposition: 'not-dispatched' },
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect((Reflect.get(store, 'sessions') as Map<string, unknown>).has(client + ':' + id)).toBe(
      false,
    );
    const deniedStart = await host.request(
      'http://localhost' + actualBase + '/' + f.child.id + '/start',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
      },
    );
    expect(deniedStart.status).toBe(403);
    expect(await deniedStart.json()).not.toHaveProperty('start');
    expect(dispatch).not.toHaveBeenCalled();
    dispatch.mockRestore();
    const list = await host.request('http://localhost' + actualBase + '/runs/records', { headers });
    expect(list.status).toBe(200);
    expect((await list.json()).records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual([
      '2',
    ]);
    for (const path of ['/runs/picker', '/runs/field-options', '/%72uns/records'])
      expect(
        (await host.request('http://localhost' + actualBase + path, { headers })).status,
        path,
      ).toBe(200);
    // An encoded literal percent identifies a different function and does not
    // inherit the grant to `runs` after Hono decodes the route parameters.
    expect(
      (await host.request('http://localhost' + actualBase + '/%2572uns/records', { headers }))
        .status,
    ).toBe(403);
    const reads = vi.spyOn(store, 'applicationList');
    for (const [path, extra] of [
      ['/runs/records', { 'x-xtea-delegation': 'A'.repeat(43) }],
      ['/' + f.child.id + '/records', { 'x-xtea-delegation': 'A'.repeat(43) }],
      ['/' + f.child.id + '/records?parent=' + f.root.id, { 'x-xtea-parent': f.root.id }],
    ] as const) {
      const denied = await host.request('http://localhost' + actualBase + path, {
        headers: { ...headers, ...extra },
      });
      expect(denied.status, path).toBe(403);
      expect(denied.headers.get('set-cookie')).toBeNull();
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    // A valid direct reference/detail selector can itself be a static retained
    // route word. Both the retained handler and its body validator must yield.
    const reference = vi.spyOn(RuntimePresentationService.prototype, 'reference');
    const detail = vi.spyOn(RuntimePresentationService.prototype, 'detail');
    const retained = vi.spyOn(RuntimePresentationService.prototype, 'retained');
    const reply = vi.spyOn(RuntimePresentationService.prototype, 'reply');
    const query = vi.spyOn(RuntimePresentationService.prototype, 'query');
    const chooseHost = vi.spyOn(RuntimePresentationService.prototype, 'chooseHost');
    const noReference = await host.request(
      'http://localhost' + actualBase + '/runs/references/presentation',
      { headers },
    );
    // The fixture has no such reference/detail; 404 must come from the direct
    // service after routing, not from a guessed retained run.
    expect(noReference.status).toBe(404);
    expect(reference).toHaveBeenCalledOnce();
    expect(reference.mock.calls[0]?.[3]).toBe('runs');
    expect(reference.mock.calls[0]?.[4]).toBe('presentation');
    expect(retained).not.toHaveBeenCalled();
    for (const selector of ['reply', 'query', 'host-chooser']) {
      const response = await host.request(
        'http://localhost' + actualBase + '/runs/details/' + selector,
        { method: 'POST', headers, body: JSON.stringify({ key: { ID: '2' }, query: {} }) },
      );
      expect(response.status, selector).toBe(404);
      expect(detail.mock.calls.at(-1)?.[3]).toBe('runs');
      expect(detail.mock.calls.at(-1)?.[4]).toBe(selector);
    }
    expect(detail).toHaveBeenCalledTimes(3);
    expect(chooseHost).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    reference.mockRestore();
    detail.mockRestore();
    retained.mockRestore();
    reply.mockRestore();
    query.mockRestore();
    chooseHost.mockRestore();
    const deleted = await host.request('http://localhost' + actualBase + '/runs/records', {
      method: 'DELETE',
      headers,
      body: JSON.stringify({
        definitionRevision: 1,
        values: {},
        key: record.key,
        revision: record.revision,
      }),
    });
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });
    const directStart = await host.request('http://localhost' + actualBase + '/runs/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(directStart.status, await directStart.clone().text()).toBe(200);
    const directState = await directStart.json();
    expect(directState.functionId).toBe('runs');
    if (['running', 'waiting'].includes(directState.status))
      await store.cancelExecution(id, directState.id, client);
    const start = await host.request('http://localhost' + actualBase + '/' + f.root.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(start.status, await start.clone().text()).toBe(200);
    const state = await start.json();
    expect(state.status, state.error).toBe('waiting');
    const runPath = actualBase + '/runs/' + state.id;
    expect((await host.request('http://localhost' + runPath, { headers })).status).toBe(200);
    expect(
      (await host.request('http://localhost' + runPath + '/presentation', { headers })).status,
    ).toBe(200);
    expect(
      (
        await host.request('http://localhost' + runPath, {
          headers: { ...headers, 'x-xtea-tab': randomUUID() },
        })
      ).status,
    ).toBe(404);
    const queried = await host.request('http://localhost' + runPath + '/query', {
      method: 'POST',
      headers,
      body: JSON.stringify({ stepId: state.pending.stepId, query: {} }),
    });
    expect(queried.status).toBe(404); // The owning wait is an option, not a selection.
    const continued = await host.request('http://localhost' + runPath + '/reply', {
      method: 'POST',
      headers,
      body: JSON.stringify({ stepId: state.pending.stepId, choice: 0, values: {} }),
    });
    expect(continued.status, await continued.clone().text()).toBe(200);
    expect((await continued.json()).pending.dialog.kind).toBe('input');
    await store.cancelExecution(id, state.id, client);
    // Through real admission and the production handler, force the real
    // projector to reject only after a real start has committed. The injected
    // unrepresentable result is not a naturally produced application output.
    const originalStart = store.startExecution.bind(store);
    const projectionFault = vi
      .spyOn(store, 'startExecution')
      .mockImplementation(async (...args) => {
        const result = await originalStart(...args);
        return {
          ...result,
          result: { ...result.result, DATA: 1n },
        };
      });
    const failedProjection = await production.request(
      'http://localhost' + actualBase + '/' + committed.id + '/start',
      {
        method: 'POST',
        headers: { ...headers, 'x-xtea-runtime-lifetime': lifetime },
        body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
      },
    );
    expect(failedProjection.status).toBe(409);
    expect(await failedProjection.json()).not.toHaveProperty('start');
    expect(projectionFault).toHaveBeenCalledOnce();
    expect(
      store
        .applicationList(
          id,
          f.document.functions.find((fn) => fn.type === 'XF100')!.id,
          {},
          'owner',
        )
        .records.map((row) => row.key.ID),
    ).toContain('3');
    projectionFault.mockRestore();
  } finally {
    resolved.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
