import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';

const rmSync = runtimeRootRemover();
test('RV15 ordinary-script: a real runtime HTTP reply publishes literal result keys after one commit', async () => {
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
      var dialog=session.getOptionDialog();dialog.addOption('Save');dialog.request('Confirm write');
      instance.returnMap.put('__proto__','business');
      instance.returnMap.put('DATA',JSON.parse('{"__proto__":"nested business","constructor":"not a constructor"}'));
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
    const headers = {
      origin,
      cookie,
      'content-type': 'application/json',
      'x-xtea-tab': randomUUID(),
      'x-xtea-runtime-lifetime': lifetime,
    };
    const base = origin + `/api/projects/${project}/execute`;
    const response = await fetch(base + `/${f.root.id}/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    headers.cookie += '; ' + response.headers.get('set-cookie')!.split(';')[0]!;
    const waiting = await response.json();
    expect(waiting).toMatchObject({ status: 'waiting', commits: 0 });
    const path = base + `/runs/${waiting.id}`;
    const input = JSON.stringify({ stepId: waiting.pending.stepId, choice: 0, values: {} });
    const send = () => fetch(path + '/reply', { method: 'POST', headers, body: input });
    const reply = await send();
    expect(reply.status, await reply.clone().text()).toBe(200);
    const done = await reply.json();
    expect(done).toMatchObject({ status: 'completed', commits: 1, result: { RETURN_CODE: '00' } });
    expect(Object.hasOwn(done.result, '__proto__')).toBe(true);
    expect(done.result.__proto__).toBe('business');
    expect(Object.hasOwn(done.result.DATA, '__proto__')).toBe(true);
    expect(done.result.DATA.__proto__).toBe('nested business');
    expect(done.result.DATA.constructor).toBe('not a constructor');
    expect(await (await send()).json()).toEqual(done);
    expect(await (await fetch(path, { headers })).json()).toEqual(done);
    expect(
      (await fetch(path, { headers: { ...headers, 'x-xtea-tab': randomUUID() } })).status,
    ).toBe(404);
    expect(
      store
        .applicationList(project, f.document.functions.find((fn) => fn.type === 'XF100')!.id, {})
        .records.map((row) => row.key.ID),
    ).toEqual(['1']);
  } finally {
    await store.closeExecutions();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>((resolveClose, reject) =>
      server.close((error) => (error ? reject(error) : resolveClose())),
    );
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
