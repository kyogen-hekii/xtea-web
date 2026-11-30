import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vite-plus/test';
import {
  newProjectPasswordSchema,
  userPasswordChangeSchema,
  type ProjectUserInput,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from '@xtea/storage';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { executionFixture } from '../../../tests/fixtures/execution';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import * as credentials from './owner-credentials';
import { ProjectUsers, PROJECT_USERS_FILE } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { classifyRuntimeProjectRoute } from './runtime-route-policy';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-user-auth-'));
}
const profile: ProjectUserInput = {
  id: 'alice',
  name: 'Alice',
  employeeNumber: '007',
  email: 'alice@example.test',
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  enabled: true,
  menuGrant: 'ALL',
};
const json = (body: unknown, cookie = '') => ({
  method: 'POST',
  headers: { origin, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
async function project(
  store: ProjectStore,
  controlled: boolean | 'bad-size' | 'char-controls' = false,
) {
  const f = executionFixture('UserAuth');
  if (controlled) {
    const table = (name: string, fields: string[]) =>
      `<Table ID="${name}" Name="${name}">${fields
        .map(
          (id) =>
            `<Field ID="${id}" Name="${id}" Type="${controlled === 'char-controls' && ['IDUSERKUBUN', 'IDVARIANT'].includes(id) ? 'CHAR' : 'VARCHAR'}" Size="${id === 'IDUSER' && controlled === 'bad-size' ? 'invalid' : id === 'IDUSER' ? 5 : 100}"/>`,
        )
        .join('')}<Key Type="PK" Fields="${fields[0]}"/></Table>`;
    const xml = `<System Name="Imported login controls" UserTable="UsersControl" UserVariantsTable="CategoriesControl" VariantsTable="VariantsControl">
      ${table('UsersControl', ['IDUSER', 'TXPASSWORD', 'DTVALID', 'DTEXPIRE', 'TXNAME', 'NREMPLOYEE', 'TXEMAIL', 'TXMENUS'])}
      ${table('CategoriesControl', ['IDUSERKUBUN'])}${table('VariantsControl', ['IDVARIANT', 'TXVALUE'])}</System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'controls',
      files: [{ name: 'controls.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const imported = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
    imported.tables.push(...f.document.tables);
    imported.functions = f.document.functions;
    imported.menus = f.document.menus;
    f.definition.documents = [imported];
    f.document = imported;
  }
  const id = store.create({ name: 'User access' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  return { id, f };
}
async function seed(
  users: ProjectUsers,
  project: string,
  user: ProjectUserInput = profile,
  password = 'private password',
) {
  return users.create(project, user, await credentials.createStrongCredential(password));
}

test('RV-S12-CP2C2B2-01: an old runtime label cannot dispatch under a real owner cookie', async () => {
  const directory = root();
  const store = new ProjectStore(directory);
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const { id, f } = await project(store);
    await seed(new ProjectUsers(directory), id);
    const app = createApp(store, [origin]);
    const runtimeLogin = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: 'alice', password: 'private password' }),
    );
    expect(runtimeLogin.status).toBe(200);
    const oldLifetime = (await runtimeLogin.json()).runtimeLifetime as string;
    const owner = await loginOwner(app, 'owner', 'owner secret');
    const start = vi.spyOn(store, 'startExecution');
    const before = readFileSync(join(directory, id, 'data.sqlite3'));
    const path = `${origin}/api/projects/${id}/execute/${f.root.id}/start`;
    const body = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
    for (const label of [oldLifetime, '']) {
      const refused = await app.request(path, {
        ...json(body, owner.cookie),
        headers: {
          origin,
          cookie: owner.cookie,
          'content-type': 'application/json',
          'x-xtea-runtime-lifetime': label,
        },
      });
      expect(refused.status).toBe(401);
      expect(refused.headers.get('set-cookie')).toBeNull();
      expect(start).not.toHaveBeenCalled();
      expect(readFileSync(join(directory, id, 'data.sqlite3'))).toEqual(before);
    }
    const create = vi.spyOn(store, 'create');
    const list = vi.spyOn(store, 'list');
    for (const [method, target] of [
      ['GET', '/api/projects'],
      ['POST', '/api/projects'],
      ['GET', '/api/auth/session'],
    ] as const) {
      const refused = await app.request(origin + target, {
        method,
        headers: {
          origin,
          cookie: owner.cookie,
          'content-type': 'application/json',
          'x-xtea-runtime-lifetime': oldLifetime,
        },
        ...(method === 'POST' ? { body: JSON.stringify({ name: 'must not exist' }) } : {}),
      });
      expect(refused.status, method + ' ' + target).toBe(401);
      expect(refused.headers.get('set-cookie')).toBeNull();
    }
    expect(create).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    // Ordinary owner traffic, including the existing start path, is unchanged.
    expect(
      (await app.request(origin + '/api/projects', { headers: { origin, cookie: owner.cookie } }))
        .status,
    ).toBe(200);
    const allowed = await app.request(path, json(body, owner.cookie));
    expect(allowed.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    await store.closeExecutions();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

test('password minimum follows Java UTF-16 length without imposing it on the current password', () => {
  expect(newProjectPasswordSchema.safeParse('1234').success).toBe(false);
  expect(newProjectPasswordSchema.safeParse('12345').success).toBe(true);
  expect(newProjectPasswordSchema.safeParse('😀😀').success).toBe(false);
  expect(newProjectPasswordSchema.safeParse('😀😀A').success).toBe(true);
  expect(newProjectPasswordSchema.safeParse('\ud800abcde').success).toBe(false);
  expect(
    userPasswordChangeSchema.safeParse({
      currentPassword: 'x',
      password: '12345',
      confirmation: '12345',
    }).success,
  ).toBe(true);
});

test('strict validity bounds and null expiry are enforced at login and each session request', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id } = await project(store),
      users = new ProjectUsers(directory);
    const start = Date.parse('2028-01-01T00:00:00.000Z'),
      end = start + 10_000;
    await seed(users, id, {
      ...profile,
      validFrom: new Date(start).toISOString(),
      validUntil: new Date(end).toISOString(),
    });
    let now = start - 1;
    const sessions = new RuntimeSessions(store, () => now);
    expect(await sessions.login(id, 'alice', 'private password')).toBeUndefined();
    now = start;
    expect(await sessions.login(id, 'alice', 'private password')).toBeUndefined();
    now = start + 1;
    const token = (await sessions.login(id, 'alice', 'private password'))!;
    expect(sessions.resolve(token)?.role).toBe('runtime');
    now = end;
    expect(sessions.resolve(token)).toBeUndefined();
    expect(await sessions.login(id, 'alice', 'private password')).toBeUndefined();
    now = end + 1;
    expect(await sessions.login(id, 'alice', 'private password')).toBeUndefined();
    await seed(users, id, { ...profile, id: 'no-expiry' });
    const idleToken = (await sessions.login(id, 'no-expiry', 'private password'))!;
    expect(new RuntimeSessions(store, () => now).resolve(idleToken)).toBeUndefined();
    now += 30 * 60_000 - 1;
    expect(sessions.resolve(idleToken)?.id).toBe('no-expiry');
    now += 30 * 60_000;
    expect(sessions.resolve(idleToken)).toBeUndefined();
    const absoluteToken = (await sessions.login(id, 'no-expiry', 'private password'))!;
    const issued = now;
    for (let minutes = 29; minutes < 12 * 60; minutes += 29) {
      now = issued + minutes * 60_000;
      expect(sessions.resolve(absoluteToken)?.id).toBe('no-expiry');
    }
    now = issued + 12 * 60 * 60_000;
    expect(sessions.resolve(absoluteToken)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('reset, disable, changed attributes, store replacement and password change revoke only the matching user', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id } = await project(store),
      users = new ProjectUsers(directory);
    await seed(users, id);
    await seed(users, id, { ...profile, id: 'bob', name: 'Bob' });
    const other = (await project(store)).id;
    await seed(users, other);
    await seed(users, other, { ...profile, id: 'long-web-user!' });
    const sessions = new RuntimeSessions(store);
    expect(await sessions.login(other, 'long-web-user!', 'private password')).toBeTruthy();
    const a = (await sessions.login(id, 'alice', 'private password'))!;
    const a2 = (await sessions.login(id, 'alice', 'private password'))!;
    expect(a).not.toBe(a2);
    const b = (await sessions.login(id, 'bob', 'private password'))!;
    const stored = JSON.stringify([
      ...(Reflect.get(sessions, 'sessions') as Map<string, unknown>).values(),
    ]);
    expect(stored).not.toMatch(/private password|"salt"|"verifier"/);
    const elsewhere = (await sessions.login(other, 'alice', 'private password'))!;
    expect(sessions.resolve(elsewhere)?.project).toBe(other);
    expect(await sessions.changePassword(a, 'private password', '1234')).toBe(false);
    expect(sessions.resolve(a)?.id).toBe('alice');
    expect(sessions.resolve(a2)?.id).toBe('alice');
    expect(await sessions.changePassword(a, 'wrong', 'changed password')).toBe(false);
    expect(sessions.resolve(a)?.id).toBe('alice');
    expect(await sessions.changePassword(a, 'private password', 'changed password')).toBe(true);
    expect(sessions.resolve(a)).toBeUndefined();
    expect(sessions.resolve(a2)).toBeUndefined();
    expect(sessions.resolve(b)?.id).toBe('bob');
    expect(sessions.resolve(elsewhere)?.project).toBe(other);
    expect(await sessions.login(id, 'alice', 'private password')).toBeUndefined();
    const next = (await sessions.login(id, 'alice', 'changed password'))!;
    const next2 = (await sessions.login(id, 'alice', 'changed password'))!;
    users.edit(id, { ...profile, enabled: false }, 2);
    expect(sessions.resolve(next)).toBeUndefined();
    expect(sessions.resolve(next2)).toBeUndefined();
    expect(sessions.resolve(b)?.id).toBe('bob');
    users.edit(id, { ...profile, enabled: true }, 3);
    const again = (await sessions.login(id, 'alice', 'changed password'))!;
    users.reset(id, 'alice', 4, await credentials.createStrongCredential('owner reset'));
    expect(sessions.resolve(again)).toBeUndefined();
    expect(sessions.resolve(b)?.id).toBe('bob');
    // Schema-valid tampering without a revision bump must also invalidate the affected principal.
    const file = join(directory, PROJECT_USERS_FILE),
      db = new DatabaseSync(file);
    db.prepare('UPDATE project_users SET name=? WHERE project_id=? AND user_id=?').run(
      'Tampered',
      id,
      'bob',
    );
    db.close();
    expect(sessions.resolve(b)).toBeUndefined();
    const last = (await sessions.login(id, 'alice', 'owner reset'))!;
    const replacement = join(directory, 'replacement.sqlite');
    copyFileSync(file, replacement);
    renameSync(replacement, file);
    expect(sessions.resolve(last)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a disable during scrypt and a logout during password change cannot create or mutate a session', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id } = await project(store),
      users = new ProjectUsers(directory);
    await seed(users, id);
    const sessions = new RuntimeSessions(store),
      original = credentials.verifyStrongCredential;
    let release!: () => void, entered!: () => void;
    let held = new Promise<void>((done) => {
      release = done;
    });
    let started = new Promise<void>((done) => {
      entered = done;
    });
    const spy = vi
      .spyOn(credentials, 'verifyStrongCredential')
      .mockImplementation(async (...args) => {
        entered();
        await held;
        return original(...args);
      });
    try {
      const pending = sessions.login(id, 'alice', 'private password');
      await started;
      users.edit(id, { ...profile, enabled: false }, 1);
      release();
      expect(await pending).toBeUndefined();
      users.edit(id, profile, 2);
      spy.mockRestore();
      const token = (await sessions.login(id, 'alice', 'private password'))!;
      held = new Promise<void>((done) => {
        release = done;
      });
      started = new Promise<void>((done) => {
        entered = done;
      });
      vi.spyOn(credentials, 'verifyStrongCredential').mockImplementation(async (...args) => {
        entered();
        await held;
        return original(...args);
      });
      const before = readFileSync(join(directory, PROJECT_USERS_FILE));
      const change = sessions.changePassword(token, 'private password', 'new password');
      await started;
      sessions.logout(token);
      release();
      expect(await change).toBe(false);
      expect(readFileSync(join(directory, PROJECT_USERS_FILE))).toEqual(before);
    } finally {
      release();
      vi.restoreAllMocks();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('runtime authentication confines control-plane routes and requires a lifetime before scoped allocation', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory),
      { id } = await project(store),
      runtimeSessions = new RuntimeSessions(store),
      app = createApp(store, [origin], { runtimeSessions });
    const owner = await loginOwner(app, 'owner', 'owner secret');
    const create = await app.request(
      `${origin}/api/projects/${id}/users`,
      json(
        { ...profile, password: 'private password', confirmation: 'private password' },
        owner.cookie,
      ),
    );
    expect(create.status).toBe(201);
    const businessBeforeLogin = readFileSync(join(directory, id, 'data.sqlite3'));
    const userLogin = (password: string) =>
      app.request(origin + '/api/auth/runtime/login', json({ project: id, id: 'alice', password }));
    const wrong = await userLogin('wrong');
    const unknown = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: 'unknown', password: 'wrong' }),
    );
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toBe(await unknown.text());
    expect(
      (
        await app.request(origin + '/api/auth/runtime/login', {
          ...json({ project: id, id: 'alice', password: 'private password' }),
          headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(403);
    const logged = await userLogin('private password');
    expect(logged.status).toBe(200);
    const cookie = logged.headers.get('set-cookie')!.split(';')[0]!;
    const loginBody = await logged.json();
    const lifetime = loginBody.runtimeLifetime as string;
    expect(lifetime).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(cookie).not.toContain(lifetime);
    expect(readFileSync(join(directory, id, 'data.sqlite3'))).toEqual(businessBeforeLogin);
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(logged.headers.get('set-cookie')).toContain('HttpOnly');
    expect(logged.headers.get('set-cookie')).toContain('SameSite=Strict');
    const status = await (
      await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
    ).json();
    expect(status).toEqual({
      authenticated: true,
      user: { id: 'alice', role: 'runtime', project: id },
      runtimeLifetime: lifetime,
      protection: 'enforced',
      ...(store.sessionWorkspaceRootsEnabled && { workspaceLogout: true }),
    });
    expect(JSON.stringify(status)).not.toMatch(/verifier|salt|private password|employeeNumber/);
    for (const invalidCookie of ['xtea-auth=malformed', cookie + '; ' + cookie])
      expect(
        (
          await (
            await app.request(origin + '/api/auth/session', {
              headers: { origin, cookie: invalidCookie },
            })
          ).json()
        ).authenticated,
      ).toBe(false);
    expect(
      (
        await app.request(origin + '/api/auth/logout', {
          ...json({}, cookie),
          headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
        ).json()
      ).authenticated,
    ).toBe(true);
    expect(
      (
        await app.request(origin + '/api/auth/password', {
          ...json(
            { currentPassword: 'private password', password: '12345', confirmation: '12345' },
            cookie,
          ),
          headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(403);
    const secure = createApp(store, ['https://localhost'], { runtimeSessions });
    const secureLogin = await secure.request('https://localhost/api/auth/runtime/login', {
      ...json({ project: id, id: 'alice', password: 'private password' }),
      headers: { origin: 'https://localhost', 'content-type': 'application/json' },
    });
    expect(secureLogin.status).toBe(200);
    expect(secureLogin.headers.get('set-cookie')).toContain('Secure');
    const dev = createApp(store, [origin], { devSkipLogin: true });
    expect(
      (
        await dev.request(
          origin + '/api/auth/runtime/login',
          json({ project: id, id: 'alice', password: 'private password' }),
        )
      ).status,
    ).toBe(401);
    expect(
      (await (await dev.request(origin + '/api/auth/session', { headers: { origin } })).json()).user
        .role,
    ).toBe('owner');
    const before = readFileSync(join(directory, id, 'data.sqlite3'));
    const routes = app.routes.filter(
      (route) => route.path.startsWith('/api') && route.method !== 'ALL',
    );
    // I04's new owner-only status endpoint must be included in the runtime denial audit.
    expect(
      routes.some((route) => route.method === 'GET' && route.path === '/api/projects/:id/subdb'),
    ).toBe(true);
    for (const route of routes) {
      const path = route.path.replace(/:[^/]+/g, id),
        method = route.method;
      if (
        (method === 'GET' && ['/api/health', '/api/auth/session'].includes(path)) ||
        (method === 'POST' &&
          [
            '/api/auth/login',
            '/api/auth/runtime/login',
            '/api/auth/password',
            '/api/auth/logout',
          ].includes(path))
      )
        continue;
      const response = await app.request(origin + path, {
        method,
        headers: {
          origin,
          cookie: cookie + '; xtea-runtime=' + randomUUID(),
          'x-xtea-tab': randomUUID(),
          'content-type': 'application/json',
        },
        ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { body: '{}' } : {}),
      });
      const retained = /^\/api\/projects\/[^/]+\/execute\/runs(?:\/|$)/.test(path);
      const scoped = classifyRuntimeProjectRoute(
        method,
        path,
        id,
        false,
        store.sessionWorkspaceRootsEnabled,
      );
      expect(response.status, method + ' ' + path).toBe(retained ? 404 : scoped ? 401 : 403);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect(
      (await app.request(origin + '/api/unregistered', { headers: { origin, cookie } })).status,
    ).toBe(403);
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    expect(readFileSync(join(directory, id, 'data.sqlite3'))).toEqual(before);
    expect((await app.request(origin + '/api/auth/recover', json({}, cookie))).status).toBe(403);
    const credentialFile = join(directory, PROJECT_USERS_FILE);
    const beforeWrong = readFileSync(credentialFile);
    const second = await userLogin('private password');
    expect(second.status).toBe(200);
    const secondCookie = second.headers.get('set-cookie')!.split(';')[0]!;
    const secondLifetime = (await second.json()).runtimeLifetime;
    expect(secondLifetime).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(secondLifetime).not.toBe(lifetime);
    const secondStatus = await (
      await app.request(origin + '/api/auth/session', { headers: { origin, cookie: secondCookie } })
    ).json();
    expect(secondStatus.runtimeLifetime).toBe(secondLifetime);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
        ).json()
      ).runtimeLifetime,
    ).toBe(lifetime);
    const tooShort = await app.request(
      origin + '/api/auth/password',
      json({ currentPassword: 'private password', password: '1234', confirmation: '1234' }, cookie),
    );
    expect(tooShort.status).toBe(422);
    expect(tooShort.headers.get('set-cookie')).toBeNull();
    expect((await tooShort.json()).error).toContain('5文字以上');
    expect(readFileSync(credentialFile)).toEqual(beforeWrong);
    expect(
      (
        await (
          await app.request(`${origin}/api/projects/${id}/users`, {
            headers: { origin, cookie: owner.cookie },
          })
        ).json()
      ).users[0].revision,
    ).toBe(1);
    for (const sessionCookie of [cookie, secondCookie])
      expect(
        (
          await (
            await app.request(origin + '/api/auth/session', {
              headers: { origin, cookie: sessionCookie },
            })
          ).json()
        ).authenticated,
      ).toBe(true);
    expect(
      (
        await app.request(
          origin + '/api/auth/password',
          json(
            { currentPassword: 'private password', password: '12345', confirmation: 'mismatch' },
            cookie,
          ),
        )
      ).status,
    ).toBe(422);
    const denied = await app.request(
      origin + '/api/auth/password',
      json({ currentPassword: 'wrong', password: '12345', confirmation: '12345' }, cookie),
    );
    expect(denied.status).toBe(422);
    expect(readFileSync(credentialFile)).toEqual(beforeWrong);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
        ).json()
      ).authenticated,
    ).toBe(true);
    const changed = await app.request(
      origin + '/api/auth/password',
      json(
        { currentPassword: 'private password', password: '12345', confirmation: '12345' },
        cookie,
      ),
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (await app.request(origin + '/api/projects', { headers: { origin, cookie: owner.cookie } }))
        .status,
    ).toBe(200);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', {
            headers: { origin, cookie: secondCookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect((await userLogin('private password')).status).toBe(401);
    const refreshed = await userLogin('12345');
    expect(refreshed.status).toBe(200);
    const nextCookie = refreshed.headers.get('set-cookie')!.split(';')[0]!;
    const usersPath = `${origin}/api/projects/${id}/users`;
    expect(
      (
        await app.request(usersPath, {
          ...json({ ...profile, enabled: false, revision: 2 }, owner.cookie),
          method: 'PUT',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', {
            headers: { origin, cookie: nextCookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect((await userLogin('12345')).status).toBe(401);
    expect(
      (
        await app.request(usersPath, {
          ...json({ ...profile, revision: 3 }, owner.cookie),
          method: 'PUT',
        })
      ).status,
    ).toBe(200);
    const enabled = await userLogin('12345');
    expect(enabled.status).toBe(200);
    const enabledCookie = enabled.headers.get('set-cookie')!.split(';')[0]!;
    expect(
      (
        await app.request(
          usersPath + '/reset',
          json(
            { id: 'alice', revision: 4, password: 'owner reset', confirmation: 'owner reset' },
            owner.cookie,
          ),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', {
            headers: { origin, cookie: enabledCookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect((await userLogin('12345')).status).toBe(401);
    const resetLogin = await userLogin('owner reset');
    expect(resetLogin.status).toBe(200);
    const resetCookie = resetLogin.headers.get('set-cookie')!.split(';')[0]!;
    expect((await testLogout(app.request.bind(app), origin, resetCookie)).status).toBe(200);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', {
            headers: { origin, cookie: resetCookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('existing short current credentials can be changed to a compliant password', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id } = await project(store),
      users = new ProjectUsers(directory);
    await seed(users, id, profile, 'abc');
    const app = createApp(store, [origin]);
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: 'alice', password: 'abc' }),
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect(
      (
        await app.request(
          origin + '/api/auth/password',
          json({ currentPassword: 'abc', password: '12345', confirmation: '12345' }, cookie),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          json({ project: id, id: 'alice', password: '12345' }),
        )
      ).status,
    ).toBe(200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an imported invalid native user-ID size fails closed rather than using the import default', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id, f } = await project(store, 'bad-size');
    const user = { ...profile, id: 'A'.repeat(100) };
    const users = new ProjectUsers(directory);
    await seed(users, id, user);
    const idField = f.document.tables
      .find((table) => table.id === 'UsersControl')!
      .fields.find((field) => field.id === 'IDUSER')!;
    expect(idField.size).toBe(100);
    expect(idField.attributes.Size).toBe('invalid');
    const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
    try {
      const categories = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.UserVariantsTable!),
      );
      const variants = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.VariantsTable!),
      );
      db.prepare(`INSERT INTO ${categories} (IDUSERKUBUN) VALUES (?)`).run('KBCALENDAR');
      db.prepare(`INSERT INTO ${variants} (IDVARIANT,TXVALUE) VALUES (?,?)`).run(
        'LOGIN_PERMITTED',
        'T',
      );
    } finally {
      db.close();
    }
    const sessions = new RuntimeSessions(store);
    expect(await sessions.login(id, user.id, 'private password')).toBeUndefined();
    idField.attributes.Size = '100';
    store.saveApplication(id, 1, f.definition);
    store.applyApplication(id, 2, f.document.id);
    expect(await sessions.login(id, user.id, 'private password')).toBeTruthy();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('configured CHAR control keys accept fixed-width space padding over HTTP login', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory),
      { id, f } = await project(store, 'char-controls');
    await seed(new ProjectUsers(directory), id);
    const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
    try {
      const categories = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.UserVariantsTable!),
      );
      const variants = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.VariantsTable!),
      );
      db.prepare(`INSERT INTO ${categories} (IDUSERKUBUN) VALUES (?)`).run(
        'KBCALENDAR'.padEnd(100),
      );
      db.prepare(`INSERT INTO ${variants} (IDVARIANT,TXVALUE) VALUES (?,?)`).run(
        'LOGIN_PERMITTED'.padEnd(100),
        'T',
      );
    } finally {
      db.close();
    }
    const response = await createApp(store, [origin]).request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: 'alice', password: 'private password' }),
    );
    expect(response.status).toBe(200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('owner login policy is revisioned, project-local and fences old cookies before reopening', async () => {
  const directory = root();
  const store = new ProjectStore(directory);
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const a = (await project(store)).id;
    const b = (await project(store)).id;
    const users = new ProjectUsers(directory);
    await seed(users, a);
    await seed(users, b);
    // A pre-M2 credential store reads as open and migrates on the first owner update.
    const previousStore = new DatabaseSync(join(directory, PROJECT_USERS_FILE));
    try {
      previousStore.exec('DROP TABLE project_login; PRAGMA user_version=2');
    } finally {
      previousStore.close();
    }
    const app = createApp(store, [origin]);
    const owner = (await loginOwner(app, 'owner', 'owner secret')).cookie;
    const login = (id: string) =>
      app.request(
        origin + '/api/auth/runtime/login',
        json({
          project: id,
          id: profile.id,
          password: 'private password',
        }),
      );
    const first = await login(a),
      other = await login(b);
    expect(first.status).toBe(200);
    expect(other.status).toBe(200);
    const cookie = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;
    const firstLabel = (await first.json()).runtimeLifetime as string;
    const otherLabel = (await other.json()).runtimeLifetime as string;
    const policy = `${origin}/api/projects/${a}/users/login-policy`;
    const update = (enabled: boolean, revision: number, who = owner) =>
      app.request(policy, {
        ...json({ enabled, revision }, who),
        method: 'PUT',
      });
    const presentation = (projectId: string, who: string, label?: string) =>
      app.request(`${origin}/api/projects/${projectId}/execute/presentation`, {
        headers: { origin, cookie: who, ...(label ? { 'x-xtea-runtime-lifetime': label } : {}) },
      });
    expect((await presentation(a, cookie(first), firstLabel)).status).toBe(200);
    expect((await update(false, 0, cookie(first))).status).toBe(403);
    expect(await (await update(false, 0)).json()).toEqual({ enabled: false, revision: 1 });
    expect(users.loginPolicy(a)).toEqual({ enabled: false, revision: 1 });
    expect((await update(true, 0)).status).toBe(409);
    expect((await login(a)).status).toBe(401);
    expect((await presentation(a, cookie(first), firstLabel)).status).toBe(401);
    expect((await presentation(a, owner)).status).toBe(200);
    expect((await presentation(b, cookie(other), otherLabel)).status).toBe(200);
    expect(await (await update(true, 1)).json()).toEqual({ enabled: true, revision: 2 });
    expect((await presentation(a, cookie(first), firstLabel)).status).toBe(401);
    expect((await login(a)).status).toBe(200);
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('configured LOGIN_PERMITTED gates only new runtime login, not existing sessions or owner login', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory),
      { id, f } = await project(store, true),
      users = new ProjectUsers(directory);
    await seed(users, id);
    for (const userId of ['alic', 'al!ce', 'A1B2C'])
      await seed(users, id, { ...profile, id: userId });
    const app = createApp(store, [origin]);
    const login = (userId = 'alice') =>
      app.request(
        origin + '/api/auth/runtime/login',
        json({ project: id, id: userId, password: 'private password' }),
      );
    expect((await login()).status).toBe(401);
    const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
    try {
      const categories = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.UserVariantsTable!),
      );
      const variants = quoteIdentifier(
        physicalTable(db, f.document.id, f.document.attributes.VariantsTable!),
      );
      db.prepare(`INSERT INTO ${categories} (IDUSERKUBUN) VALUES (?)`).run('KBCALENDAR ');
      db.prepare(`INSERT INTO ${variants} (IDVARIANT,TXVALUE) VALUES (?,?)`).run(
        'LOGIN_PERMITTED ',
        'T',
      );
      expect((await login()).status).toBe(401);
      db.prepare(`UPDATE ${categories} SET IDUSERKUBUN=?`).run('KBCALENDAR');
      expect((await login()).status).toBe(401); // A padded VARCHAR variant is not the control row.
      db.prepare(`INSERT INTO ${variants} (IDVARIANT,TXVALUE) VALUES (?,?)`).run(
        'LOGIN_PERMITTED',
        'F',
      );
      expect((await login()).status).toBe(401);
      db.prepare(`UPDATE ${variants} SET TXVALUE=? WHERE IDVARIANT=?`).run('', 'LOGIN_PERMITTED');
      expect((await login()).status).toBe(401);
      db.prepare(`UPDATE ${variants} SET TXVALUE=? WHERE IDVARIANT=?`).run('T', 'LOGIN_PERMITTED');
      expect((await login('alic')).status).toBe(401);
      expect((await login('al!ce')).status).toBe(401);
      expect((await login('A1B2C')).status).toBe(200);
      const allowed = await login();
      expect(allowed.status).toBe(200);
      const cookie = allowed.headers.get('set-cookie')!.split(';')[0]!;
      db.prepare(`UPDATE ${variants} SET TXVALUE=? WHERE IDVARIANT=?`).run('F', 'LOGIN_PERMITTED');
      expect((await login()).status).toBe(401);
      expect(
        (
          await (
            await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
          ).json()
        ).authenticated,
      ).toBe(true);
      expect((await loginOwner(app, 'owner', 'owner secret')).cookie).toBeTruthy();
      db.prepare(`UPDATE ${variants} SET TXVALUE=? WHERE IDVARIANT=?`).run('T', 'LOGIN_PERMITTED');
      expect((await login()).status).toBe(200);
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
