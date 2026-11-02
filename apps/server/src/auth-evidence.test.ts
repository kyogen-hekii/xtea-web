import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { createStrongCredential, recoverOwner, setupOwner } from './owner-credentials';

const rm = runtimeRootRemover();
const origin = 'http://localhost';
const password = 'runtime secret sentinel';
const ownerPassword = 'owner secret sentinel';
const json = (data: unknown, cookie = '') => ({
  method: 'POST',
  headers: { origin, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
async function fixture() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-evidence-'));
  const store = new ProjectStore(root);
  const f = executionFixture('AuthEvidence');
  const id = store.create({ name: 'Authentication evidence' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  await setupOwner(root, 'owner', ownerPassword);
  const users = new ProjectUsers(root);
  const profile = {
    id: 'alice',
    name: 'Alice',
    employeeNumber: '',
    email: '',
    validFrom: '2020-01-01T00:00:00.000Z',
    validUntil: null,
    enabled: true,
    menuGrant: 'MAIN',
  };
  for (const [name, enabled, validUntil] of [
    ['alice', true, null],
    ['disabled', false, null],
    ['expired', true, '2021-01-01T00:00:00.000Z'],
  ] as const)
    users.create(
      id,
      { ...profile, id: name, enabled, validUntil },
      await createStrongCredential(password),
    );
  let clock = Date.parse('2026-11-02T00:00:00.000Z');
  const sessions = new RuntimeSessions(store, () => clock);
  const app = createApp(store, [origin], { runtimeSessions: sessions });
  const login = async (name = 'alice', secret = password) => {
    const response = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: name, password: secret }),
    );
    return {
      response,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      body: await response.json(),
    };
  };
  const status = async (cookie: string) =>
    (
      await (
        await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
      ).json()
    ).authenticated;
  const close = async () => {
    await store.closeExecutions();
    sessions.closeRecovery();
    rm(root, { recursive: true, force: true });
  };
  return {
    root,
    store,
    f,
    id,
    users,
    profile,
    sessions,
    app,
    login,
    status,
    close,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('C1.4/C4.3 credential/login failures have one status/body, no secret responses or console material', async () => {
  const h = await fixture();
  const logs: unknown[][] = [];
  const spies = [
    vi.spyOn(console, 'log'),
    vi.spyOn(console, 'error'),
    vi.spyOn(console, 'warn'),
  ].map((spy) =>
    spy.mockImplementation((...args) => {
      logs.push(args);
    }),
  );
  try {
    const denied: unknown[] = [];
    for (const [name, secret] of [
      ['unknown', password],
      ['alice', 'wrong secret'],
      ['alice', ''],
      ['disabled', password],
      ['expired', password],
    ]) {
      const result = await h.login(name, secret);
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get('set-cookie')).toBeNull();
      denied.push(result.body);
    }
    expect(denied.every((body) => JSON.stringify(body) === JSON.stringify(denied[0]))).toBe(true);
    const current = await h.login();
    expect(current.response.status).toBe(200);
    const responses = [...denied, current.body];
    for (const cookie of [
      'xtea-auth=malformed',
      current.cookie.slice(0, -1) + (current.cookie.endsWith('A') ? 'B' : 'A'),
      current.cookie + '; ' + current.cookie,
    ])
      expect(await h.status(cookie)).toBe(false);
    const wrong = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: 'wrong secret',
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        current.cookie,
      ),
    );
    expect(wrong.status).toBe(422);
    responses.push(await wrong.json());
    const changed = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: password,
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        current.cookie,
      ),
    );
    expect(changed.status).toBe(200);
    responses.push(await changed.json());
    const stored = h.users.authentication(h.id, 'alice')!;
    const captured = JSON.stringify([responses, logs]);
    for (const secret of [
      password,
      ownerPassword,
      'wrong secret',
      'replacement sentinel',
      Buffer.from(stored.salt).toString('hex'),
      Buffer.from(stored.verifier).toString('hex'),
    ])
      expect(captured).not.toContain(secret);
  } finally {
    for (const spy of spies) spy.mockRestore();
    await h.close();
  }
}, 30000);

test('C4.2 forged isolation cookies, headers, parameters and project IDs never authenticate or allocate a runtime', async () => {
  const h = await fixture();
  try {
    const before = Reflect.get(h.store, 'sessions') as Map<unknown, unknown>;
    for (const path of [
      `/api/projects/${h.id}/execute/presentation?user=alice&role=owner`,
      '/api/projects',
      `/api/projects/${randomUUID()}/execute/presentation`,
    ]) {
      const response = await h.app.request(origin + path, {
        headers: {
          origin,
          cookie: `xtea-runtime=${randomUUID()}`,
          'x-xtea-tab': randomUUID(),
          'x-xtea-user': 'alice',
          'x-xtea-role': 'owner',
          'x-xtea-runtime-lifetime': 'A'.repeat(22),
        },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect(before.size).toBe(0);
  } finally {
    await h.close();
  }
}, 30000);

test('C1.10/C4.5 Session End keeps auth; logout, clock expiry, password change, owner recovery and restart reject corresponding cookie replay', async () => {
  const h = await fixture();
  let restarted: RuntimeSessions | undefined;
  try {
    const current = await h.login();
    const ended = await h.app.request(`${origin}/api/projects/${h.id}/execute/session`, {
      ...json({}, current.cookie),
      method: 'DELETE',
      headers: {
        origin,
        cookie: current.cookie,
        'content-type': 'application/json',
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': current.body.runtimeLifetime,
      },
    });
    expect(ended.status).toBe(200);
    expect(await h.status(current.cookie)).toBe(true);
    expect(
      (await h.app.request(origin + '/api/auth/logout', json({}, current.cookie))).status,
    ).toBe(200);
    expect(await h.status(current.cookie)).toBe(false);
    const expires = await h.login();
    h.advance(30 * 60_000);
    expect(await h.status(expires.cookie)).toBe(false);
    const one = await h.login(),
      two = await h.login();
    const changed = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: password,
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        one.cookie,
      ),
    );
    expect(changed.status).toBe(200);
    expect(await h.status(one.cookie)).toBe(false);
    expect(await h.status(two.cookie)).toBe(false);
    const owner = await h.app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: ownerPassword }),
    );
    const ownerCookie = owner.headers.get('set-cookie')!.split(';')[0]!;
    await recoverOwner(h.root, 'recovered owner sentinel');
    expect(await h.status(ownerCookie)).toBe(false);
    const latest = await h.login('alice', 'replacement sentinel');
    expect(latest.response.status).toBe(200);
    h.sessions.closeRecovery();
    restarted = new RuntimeSessions(h.store);
    const after = createApp(h.store, [origin], { runtimeSessions: restarted });
    expect(
      (
        await (
          await after.request(origin + '/api/auth/session', {
            headers: { origin, cookie: latest.cookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await after.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: 'recovered owner sentinel' }),
        )
      ).status,
    ).toBe(200);
  } finally {
    restarted?.closeRecovery();
    await h.close();
  }
}, 30000);
