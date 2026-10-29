import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';

const rmSync = runtimeRootRemover();
test('real admitted HTTP start can commit before projection returns unmarked 409', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-admitted-http-'));
  const store = new ProjectStore(root);
  let app: ReturnType<typeof createApp>;
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app.fetch(request) });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing test listener address');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await setupOwner(root, 'owner', 'owner password');
    const f = executionFixture('AdmittedHttpProjection');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
      var saved=instance.createTableOperator('Insert','${f.table.id}');
      saved.setValueOf('ID',1);saved.setValueOf('COUNT',1);saved.execute();instance.commit();
    `;
    const project = store.create({ name: 'Admitted HTTP projection' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    new ProjectUsers(root).create(
      project,
      {
        id: 'alice',
        name: 'Alice',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'MAIN',
      },
      await createStrongCredential('correct password'),
    );
    app = createApp(store, [origin]);
    const login = await fetch(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project, id: 'alice', password: 'correct password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime as string;
    const original = store.startExecution.bind(store);
    // Fault injection occurs only after the real start committed. The actual
    // projector and production HTTP admission/handler produce the 409; this is
    // not a naturally occurring application output or a browser interception.
    const fault = vi.spyOn(store, 'startExecution').mockImplementation(async (...args) => {
      const state = await original(...args);
      return {
        ...state,
        result: { ...state.result, DATA: Object.fromEntries([['__proto__', 'business']]) },
      };
    });
    const requestId = randomUUID();
    const response = await fetch(origin + `/api/projects/${project}/execute/${f.root.id}/start`, {
      method: 'POST',
      headers: {
        origin,
        cookie,
        'content-type': 'application/json',
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': lifetime,
      },
      body: JSON.stringify({ requestId, definitionRevision: 1, parameters: {} }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty('start');
    expect(fault).toHaveBeenCalledOnce();
    expect(
      store
        .applicationList(project, f.document.functions.find((fn) => fn.type === 'XF100')!.id, {})
        .records.map((row) => row.key.ID),
    ).toEqual(['1']);
  } finally {
    vi.restoreAllMocks();
    await store.closeExecutions();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>((resolveClose, reject) =>
      server.close((error) => (error ? reject(error) : resolveClose())),
    );
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
