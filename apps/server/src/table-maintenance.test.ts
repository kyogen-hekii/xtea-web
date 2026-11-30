import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { maintenanceFixture } from '../../../tests/fixtures/table-maintenance';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';

const origin = 'http://localhost';
const removeRoot = runtimeRootRemover();
test('maintenance routes require owner and current origin; reject malformed inputs and report stale commits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-maint-route-'));
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const f = maintenanceFixture('Route');
    const { id } = store.create({ name: 'Maintenance admission' });
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    await new ProjectUsers(root).create(
      id,
      {
        id: 'runtime',
        name: 'Runtime',
        employeeNumber: '',
        email: '',
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        enabled: true,
        menuGrant: 'ALL',
      },
      await createStrongCredential('runtime password'),
    );
    const app = createApp(store, [origin]);
    const owner = await loginOwner(app, 'owner', 'owner password');
    const login = await app.request(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project: id, id: 'runtime', password: 'runtime password' }),
    });
    expect(login.status).toBe(200);
    const runtime = login.headers
      .getSetCookie()
      .map((v) => v.split(';')[0])
      .join('; ');
    const base = `${origin}/api/projects/${id}/maintenance/`;
    const send = (name: string, body?: unknown, cookie = owner.cookie, proof = origin) =>
      app.request(base + name, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, origin: proof, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const target = { document: f.document.id, table: f.table.id, definitionRevision: 1 };
    const query = { ...target, offset: 0, order: [], filter: [] };
    const create = {
      ...target,
      operation: 'create',
      values: { GROUP_ID: 'a', SEQ: '1', PRICE: null },
    };
    for (const [name, body] of [
      ['tables', undefined],
      ['browse', query],
      ['preview', { ...target, order: [], filter: [], range: { offset: 0, count: 1 } }],
      ['commit', create],
    ] as const) {
      expect((await send(name, body, '')).status, name).toBe(401);
      expect((await send(name, body, runtime)).status, name).toBe(403);
      expect((await send(name, body, owner.cookie, 'https://other.example')).status, name).toBe(
        403,
      );
    }
    expect((await send('tables')).status).toBe(200);
    expect((await send('commit', { ...create, values: { GROUP_ID: 'a', SEQ: 1 } })).status).toBe(
      422,
    );
    expect(
      (await send('commit', { ...target, operation: 'compact', confirmed: false })).status,
    ).toBe(422);
    expect((await send('commit', create)).status).toBe(200);
    const browse = await send('browse', query);
    expect(browse.status).toBe(200);
    const { rows, history } = await browse.json();
    expect(rows).toHaveLength(1);
    expect(history).toHaveLength(1);
    expect(
      (await send('preview', { ...target, order: [], filter: [], range: { offset: 0, count: 1 } }))
        .status,
    ).toBe(200);
    expect(
      (
        await send('commit', {
          ...target,
          operation: 'delete',
          key: rows[0].key,
          revision: '0'.repeat(64),
        })
      ).status,
    ).toBe(409);
    expect(await (await send('browse', query)).json()).toMatchObject({ rows, history });
  } finally {
    await store.closeExecutions();
    removeRoot(root, { recursive: true, force: true });
  }
});
