import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { logoutLifetimeHeaders, ownerApp } from '../../../tests/fixtures/owner-auth';
import { OWNER_STORE_FILE, ownerIdentity, setupOwner } from './owner-credentials';

function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-owner-fixture-'));
}

test('unit owner fixture provisions once, logs in through HTTP and keeps auth separate from runtime cookies', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory);
    const app = ownerApp(store, ['http://localhost', 'http://foreign.test']);
    const concurrent = ownerApp(new ProjectStore(directory));
    const [status, other] = await Promise.all([
      app.request('/api/auth/session', {
        headers: { cookie: 'xtea-runtime=00000000-0000-4000-8000-000000000000' },
      }),
      concurrent.request('/api/auth/session'),
    ]);
    expect((await status.json()).authenticated).toBe(true);
    expect((await other.json()).authenticated).toBe(true);
    expect(ownerIdentity(directory)).toEqual({ id: 'test-owner', generation: 1 });
    expect(
      (
        await (
          await app.rawRequest('/api/auth/session', { headers: { origin: 'http://localhost' } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await (
          await app.request('/api/auth/session', { headers: { cookie: 'xtea-auth=invalid' } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await (
          await app.request('http://foreign.test/api/auth/session', {
            headers: { origin: 'http://foreign.test' },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    const crossSite = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(crossSite.status).toBe(403);
    const logoutHeaders = logoutLifetimeHeaders(
      await (await app.request('/api/auth/session')).json(),
    );
    const logout = await app.request(
      new Request('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...logoutHeaders },
        body: '{}',
      }),
    );
    expect(logout.status).toBe(200);
    expect((await (await app.request('/api/auth/session')).json()).authenticated).toBe(false);
    const restarted = ownerApp(new ProjectStore(directory));
    expect((await (await restarted.request('/api/auth/session')).json()).authenticated).toBe(true);
    expect(ownerIdentity(directory)?.generation).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('unit owner fixture refuses to replace an existing owner with unknown credentials', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'real-owner', 'private secret');
    const before = readFileSync(join(directory, OWNER_STORE_FILE));
    const app = ownerApp(new ProjectStore(directory));
    await expect(app.request('/api/auth/session')).rejects.toThrow('unknown owner');
    expect(readFileSync(join(directory, OWNER_STORE_FILE))).toEqual(before);
    expect(ownerIdentity(directory)).toEqual({ id: 'real-owner', generation: 1 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
