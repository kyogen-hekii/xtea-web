import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';

const rmSync = runtimeRootRemover();

test('only the authenticated owner can read or change operational settings and missing projects do not allocate logs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-ops-http-'));
  const store = new ProjectStore(root);
  try {
    const app = ownerApp(store);
    const id = store.create({ name: 'Owner operations' }).id;
    const path = `http://localhost/api/projects/${id}/operation-history`;
    const policy = { logDays: 7, segmentKiB: 32, outputSeconds: 120 };
    const put = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify(policy),
    };
    expect((await app.rawRequest(path)).status).toBe(401);
    expect((await app.rawRequest(path + '/retention', put)).status).toBe(401);
    const initial = await app.request(path);
    expect(initial.status).toBe(200);
    expect(initial.headers.get('cache-control')).toBe('no-store');
    expect(await initial.json()).toMatchObject({ entries: [], policy: { logDays: 30 } });
    expect((await app.request(path + '/retention', put)).status).toBe(200);
    expect(
      (
        await app.request(path + '/retention', {
          ...put,
          body: JSON.stringify({ ...policy, outputSeconds: -1 }),
        })
      ).status,
    ).toBe(422);
    expect(await (await app.request(path)).json()).toMatchObject({ policy });
    const f = executionFixture('RestrictedHistory');
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    await new ProjectUsers(root).create(
      id,
      {
        id: 'operator',
        name: 'Operator',
        employeeNumber: '',
        email: '',
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        enabled: true,
        menuGrant: 'ALL',
      },
      await createStrongCredential('test operator password'),
    );
    const login = await app.rawRequest('http://localhost/api/auth/runtime/login', {
      method: 'POST',
      headers: put.headers,
      body: JSON.stringify({ project: id, id: 'operator', password: 'test operator password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    expect((await app.rawRequest(path, { headers: { cookie } })).status).toBe(403);
    expect(
      (await app.rawRequest(path + '/retention', { ...put, headers: { ...put.headers, cookie } }))
        .status,
    ).toBe(403);
    expect(
      (await app.request(path.replace(id, '00000000-0000-4000-8000-000000000000'))).status,
    ).toBe(404);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
