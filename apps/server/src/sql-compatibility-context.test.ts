import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { setupOwner } from './owner-credentials';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
const origin = 'http://localhost';
const context = {
  version: 1 as const,
  connectionUser: 'ExplicitDBUser',
  currentSchema: 'ExplicitDBUser',
  sqlAuthorization: false,
  currentRole: null,
  territory: null,
  formatProfile: null,
};
const request = (method: string, cookie = '', body?: unknown) => ({
  method,
  headers: {
    origin,
    cookie,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
test('SQL context owner admission, confirmation, validation, revision conflict and stale-cookie refusal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-sql-context-route-'));
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const id = store.create({ name: 'Connection context' }).id;
    const app = createApp(store, [origin]);
    const path = origin + '/api/projects/' + id + '/sql-context';
    expect((await app.request(path)).status).toBe(401);
    expect(
      (await app.request(path, request('PUT', '', { revision: 0, context, confirmed: true })))
        .status,
    ).toBe(401);
    const owner = await loginOwner(app, 'owner', 'owner password');
    expect(await (await app.request(path, request('GET', owner.cookie))).json()).toMatchObject({
      revision: 0,
      context: null,
      candidates: [],
    });
    expect(
      (await app.request(path, request('PUT', owner.cookie, { revision: 0, context }))).status,
    ).toBe(422);
    expect(
      (
        await app.request(
          path,
          request('PUT', owner.cookie, {
            revision: 0,
            context: { ...context, territory: 'en_US' },
            confirmed: true,
          }),
        )
      ).status,
    ).toBe(422);
    const foreign = request('PUT', owner.cookie, { revision: 0, context, confirmed: true });
    foreign.headers.origin = 'https://foreign.test';
    expect((await app.request(path, foreign)).status).toBe(403);
    const saved = await app.request(
      path,
      request('PUT', owner.cookie, { revision: 0, context, confirmed: true }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ revision: 1, context });
    expect(
      (
        await app.request(
          path,
          request('PUT', owner.cookie, { revision: 0, context: null, confirmed: true }),
        )
      ).status,
    ).toBe(409);
    expect((await testLogout(app.request.bind(app), origin, owner.cookie)).status).toBe(200);
    expect(
      (
        await app.request(
          path,
          request('PUT', owner.cookie, { revision: 1, context: null, confirmed: true }),
        )
      ).status,
    ).toBe(401);
    expect(store.sqlCompatibilityContext(id).context).toEqual(context);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
