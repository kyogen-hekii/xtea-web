import { scryptSync } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import * as credentials from './owner-credentials';
import { PROJECT_USERS_FILE } from './project-users';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-project-users-'));
}
const input = {
  id: 'alice',
  name: 'Alice',
  employeeNumber: 'E100',
  email: 'alice@example.test',
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  enabled: true,
  menuGrant: 'MAIN, SECOND',
  password: 'private password',
  confirmation: 'private password',
};
const req = (method: string, cookie: string, body?: unknown) => ({
  method,
  headers: {
    origin,
    cookie,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test('owner reset rejects four characters without mutation and accepts five', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory),
      project = store.create({ name: 'Reset' }).id;
    const app = createApp(store, [origin]),
      { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = `${origin}/api/projects/${project}/users`;
    // Provisioning keeps its previous compatibility contract; only replacement passwords have the source minimum.
    expect(
      (
        await app.request(
          path,
          req('POST', cookie, { ...input, password: 'abc', confirmation: 'abc' }),
        )
      ).status,
    ).toBe(201);
    const file = join(directory, PROJECT_USERS_FILE),
      before = readFileSync(file);
    expect(
      (
        await app.request(
          path + '/reset',
          req('POST', cookie, { id: 'alice', revision: 1, password: '1234', confirmation: '1234' }),
        )
      ).status,
    ).toBe(422);
    expect(readFileSync(file)).toEqual(before);
    expect((await (await app.request(path, req('GET', cookie))).json()).users[0].revision).toBe(1);
    expect(
      (
        await app.request(
          path + '/reset',
          req('POST', cookie, {
            id: 'alice',
            revision: 1,
            password: '12345',
            confirmation: '12345',
          }),
        )
      ).status,
    ).toBe(200);
    expect((await (await app.request(path, req('GET', cookie))).json()).users[0].revision).toBe(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('owner provisions, edits and resets project-scoped credentials without exposing them', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const ownerStore = join(directory, credentials.OWNER_STORE_FILE);
    const ownerBefore = readFileSync(ownerStore);
    const store = new ProjectStore(directory);
    const a = store.create({ name: 'A' }).id;
    const b = store.create({ name: 'B' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = (project: string) => `${origin}/api/projects/${project}/users`;
    const file = join(directory, PROJECT_USERS_FILE);
    expect(await (await app.request(path(a), req('GET', cookie))).json()).toEqual({ users: [] });
    expect(existsSync(file)).toBe(false); // Read-only inventory does not create credentials.
    for (const invalid of [
      { id: '' },
      { id: ' bad' },
      { id: '\ud800' },
      { name: '   ' },
      { email: 'broken' },
      { validFrom: '2020-01-01' },
      { validFrom: '2020-02-30T00:00:00.000Z' },
      { validFrom: '+010000-01-01T00:00:00.000Z' },
      { validUntil: '2019-01-01T00:00:00.000Z' },
      { validUntil: '2020-01-01T00:00:00.000Z' },
      { menuGrant: ',MAIN' },
      { menuGrant: 'MAIN,,NEXT' },
      { menuGrant: 'ALL,MAIN' },
      { role: 'owner' },
      { confirmation: 'different' },
    ]) {
      const response = await app.request(path(a), req('POST', cookie, { ...input, ...invalid }));
      expect(response.status, JSON.stringify(invalid)).toBe(422);
      expect(await response.text()).not.toContain(input.password);
      expect(existsSync(file)).toBe(false);
    }
    const first = await app.request(path(a), req('POST', cookie, input));
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody.user).toMatchObject({
      id: 'alice',
      name: 'Alice',
      menuGrant: 'MAIN, SECOND',
      revision: 1,
    });
    expect(JSON.stringify(firstBody)).not.toMatch(
      /private password|confirmation|verifier|salt|algorithm/,
    );
    const second = await app.request(
      path(b),
      req('POST', cookie, { ...input, name: 'Other project' }),
    );
    expect(second.status).toBe(201);
    const raw = new DatabaseSync(file, { readOnly: true });
    let firstSalt: Buffer;
    try {
      const rows = raw
        .prepare(
          'SELECT project_id,algorithm,salt,verifier,revision FROM project_users ORDER BY project_id',
        )
        .all();
      expect(rows).toHaveLength(2);
      expect(rows[0]!.algorithm).toBe('scrypt-v1');
      firstSalt = Buffer.from(rows.find((row) => row.project_id === a)!.salt as Uint8Array);
      expect(Buffer.from(rows[0]!.salt as Uint8Array)).not.toEqual(
        Buffer.from(rows[1]!.salt as Uint8Array),
      );
      const derived = scryptSync(input.password, rows[0]!.salt as Uint8Array, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 128 * 1024 * 1024,
      });
      expect(derived).toEqual(Buffer.from(rows[0]!.verifier as Uint8Array));
    } finally {
      raw.close();
    }
    const backup = JSON.stringify(store.exportBackup(a));
    expect(backup).not.toContain(input.password);
    expect(backup).not.toContain('project_users');
    const beforeDuplicate = readFileSync(file);
    expect(beforeDuplicate.includes(Buffer.from(input.password))).toBe(false);
    expect((await app.request(path(a), req('POST', cookie, input))).status).toBe(409);
    expect(readFileSync(file)).toEqual(beforeDuplicate);
    const { password, confirmation, ...profile } = input;
    expect(password).toBe(confirmation);
    for (const invalid of [
      { email: 'broken' },
      { validUntil: '2019-01-01T00:00:00.000Z' },
      { menuGrant: ',MAIN' },
    ]) {
      expect(
        (await app.request(path(a), req('PUT', cookie, { ...profile, ...invalid, revision: 1 })))
          .status,
      ).toBe(422);
      expect(readFileSync(file)).toEqual(beforeDuplicate);
    }
    const changedProfile = {
      ...profile,
      name: 'Changed',
      employeeNumber: '008',
      email: 'changed@example.test',
      validFrom: '2021-01-01T00:00:00.000Z',
      validUntil: '2030-01-01T00:00:00.000Z',
      menuGrant: 'SECOND',
    };
    const edited = await app.request(
      path(a),
      req('PUT', cookie, { ...changedProfile, revision: 1, enabled: false }),
    );
    expect(edited.status).toBe(200);
    expect((await edited.json()).user).toMatchObject({
      ...changedProfile,
      enabled: false,
      revision: 2,
    });
    expect(
      (await app.request(path(a), req('PUT', cookie, { ...profile, revision: 1 }))).status,
    ).toBe(409);
    expect(
      (
        await app.request(
          path(a) + '/reset',
          req('POST', cookie, {
            id: 'alice',
            revision: 1,
            password: 'new secret',
            confirmation: 'new secret',
          }),
        )
      ).status,
    ).toBe(409);
    const reset = await app.request(
      path(a) + '/reset',
      req('POST', cookie, {
        id: 'alice',
        revision: 2,
        password: 'new secret',
        confirmation: 'new secret',
      }),
    );
    expect(reset.status).toBe(200);
    expect((await reset.json()).user).toMatchObject({ id: 'alice', enabled: false, revision: 3 });
    const updated = new DatabaseSync(file, { readOnly: true });
    try {
      const row = updated
        .prepare('SELECT salt,verifier FROM project_users WHERE project_id = ? AND user_id = ?')
        .get(a, 'alice')!;
      expect(Buffer.from(row.salt as Uint8Array)).not.toEqual(firstSalt);
      const hash = scryptSync('new secret', row.salt as Uint8Array, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 128 * 1024 * 1024,
      });
      expect(hash).toEqual(Buffer.from(row.verifier as Uint8Array));
    } finally {
      updated.close();
    }
    const enabled = await app.request(
      path(a),
      req('PUT', cookie, {
        ...changedProfile,
        enabled: true,
        revision: 3,
      }),
    );
    expect(enabled.status).toBe(200);
    expect((await enabled.json()).user).toMatchObject({ enabled: true, revision: 4 });
    expect((await (await app.request(path(b), req('GET', cookie))).json()).users).toMatchObject([
      { name: 'Other project', revision: 1 },
    ]);
    const restarted = createApp(new ProjectStore(directory), [origin]);
    expect((await restarted.request(path(a), req('GET', cookie))).status).toBe(401);
    const next = await loginOwner(restarted, 'owner', 'owner secret');
    const persisted = await (await restarted.request(path(a), req('GET', next.cookie))).json();
    expect(persisted.users).toMatchObject([{ ...changedProfile, enabled: true, revision: 4 }]);
    expect(JSON.stringify(persisted)).not.toMatch(
      /private password|new secret|verifier|salt|algorithm/,
    );
    expect(readFileSync(ownerStore)).toEqual(ownerBefore);
    // A project user cannot authenticate as owner, and a design-only project cannot issue a runtime session.
    for (const user of [
      { id: 'alice', password: 'new secret' },
      { id: 'alice', password: 'new secret', project: a },
    ])
      expect((await app.request(origin + '/api/auth/login', req('POST', '', user))).status).toBe(
        401,
      );
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          req('POST', '', {
            id: 'alice',
            password: 'new secret',
            project: a,
          }),
        )
      ).status,
    ).toBe(401);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('overlapping duplicate creates have one winner without replacing credentials', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'A' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = `${origin}/api/projects/${project}/users`;
    const responses = await Promise.all([
      app.request(path, req('POST', cookie, input)),
      app.request(
        path,
        req('POST', cookie, { ...input, password: 'different', confirmation: 'different' }),
      ),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect((await (await app.request(path, req('GET', cookie))).json()).users).toHaveLength(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('all user-management routes reject anonymous and cross-origin requests before creating data', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'A' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const base = `${origin}/api/projects/${project}/users`;
    for (const [method, path, body] of [
      ['GET', base, undefined],
      ['POST', base, input],
      ['PUT', base, { ...input, revision: 1 }],
      [
        'POST',
        base + '/reset',
        { id: 'alice', revision: 1, password: 'new secret', confirmation: 'new secret' },
      ],
    ] as const) {
      expect((await app.request(path, req(method, 'xtea-runtime=forged', body))).status).toBe(401);
      if (method !== 'GET')
        expect(
          (
            await app.request(path, {
              ...req(method, cookie, body),
              headers: {
                cookie,
                origin: 'http://evil.example',
                'content-type': 'application/json',
              },
            })
          ).status,
        ).toBe(403);
    }
    expect(
      (await app.request(`${origin}/api/projects/not-a-uuid/users`, req('GET', cookie))).status,
    ).toBe(404);
    expect(existsSync(join(directory, PROJECT_USERS_FILE))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('development skip manages users only as the synthetic owner and never logs in as a runtime user', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'Dev' }).id;
    const app = createApp(store, [origin], { devSkipLogin: true });
    const path = `${origin}/api/projects/${project}/users`;
    expect((await app.request(path, req('POST', '', input))).status).toBe(201);
    expect((await (await app.request(path, req('GET', ''))).json()).users).toMatchObject([
      { id: 'alice' },
    ]);
    const login = await app.request(
      origin + '/api/auth/login',
      req('POST', '', { id: 'alice', password: input.password }),
    );
    expect((await login.json()).user).toEqual({ id: 'dev-owner', role: 'owner' });
    expect(existsSync(join(directory, credentials.OWNER_STORE_FILE))).toBe(false);
    const normal = createApp(store, [origin]);
    expect((await normal.request(path, req('GET', ''))).status).toBe(401);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['logout', 'recovery'] as const)(
  '%s during password derivation prevents a delayed owner create',
  async (end) => {
    const directory = root();
    const original = credentials.createStrongCredential;
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const started = new Promise<void>((done) => {
      entered = done;
    });
    try {
      await credentials.setupOwner(directory, 'owner', 'owner secret');
      const store = new ProjectStore(directory);
      const project = store.create({ name: 'A' }).id;
      const app = createApp(store, [origin]);
      const { cookie } = await loginOwner(app, 'owner', 'owner secret');
      const spy = vi
        .spyOn(credentials, 'createStrongCredential')
        .mockImplementation(async (password) => {
          entered();
          await held;
          return original(password);
        });
      try {
        const pending = app.request(
          `${origin}/api/projects/${project}/users`,
          req('POST', cookie, input),
        );
        await started;
        if (end === 'logout')
          expect(
            (await app.request(origin + '/api/auth/logout', req('POST', cookie, {}))).status,
          ).toBe(200);
        else await credentials.recoverOwner(directory, 'replacement owner secret');
        release();
        expect((await pending).status).toBe(401);
        expect(existsSync(join(directory, PROJECT_USERS_FILE))).toBe(false);
      } finally {
        release();
        spy.mockRestore();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('owner logout during a password reset cannot change the existing verifier', async () => {
  const directory = root();
  const original = credentials.createStrongCredential;
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const started = new Promise<void>((done) => {
    entered = done;
  });
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'A' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = `${origin}/api/projects/${project}/users`;
    expect((await app.request(path, req('POST', cookie, input))).status).toBe(201);
    const file = join(directory, PROJECT_USERS_FILE);
    const before = readFileSync(file);
    const spy = vi
      .spyOn(credentials, 'createStrongCredential')
      .mockImplementation(async (password) => {
        entered();
        await held;
        return original(password);
      });
    try {
      const pending = app.request(
        path + '/reset',
        req('POST', cookie, {
          id: input.id,
          revision: 1,
          password: 'replacement',
          confirmation: 'replacement',
        }),
      );
      await started;
      expect((await app.request(origin + '/api/auth/logout', req('POST', cookie, {}))).status).toBe(
        200,
      );
      release();
      expect((await pending).status).toBe(401);
      expect(readFileSync(file)).toEqual(before);
    } finally {
      release();
      spy.mockRestore();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a reset delayed by derivation cannot overwrite a newer user edit', async () => {
  const directory = root();
  const original = credentials.createStrongCredential;
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const started = new Promise<void>((done) => {
    entered = done;
  });
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'A' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = `${origin}/api/projects/${project}/users`;
    expect((await app.request(path, req('POST', cookie, input))).status).toBe(201);
    const spy = vi
      .spyOn(credentials, 'createStrongCredential')
      .mockImplementation(async (password) => {
        entered();
        await held;
        return original(password);
      });
    try {
      const pending = app.request(
        path + '/reset',
        req('POST', cookie, {
          id: input.id,
          revision: 1,
          password: 'replacement',
          confirmation: 'replacement',
        }),
      );
      await started;
      const { password, confirmation, ...profile } = input;
      expect(password).toBe(confirmation);
      expect(
        (await app.request(path, req('PUT', cookie, { ...profile, enabled: false, revision: 1 })))
          .status,
      ).toBe(200);
      const file = join(directory, PROJECT_USERS_FILE),
        afterEdit = readFileSync(file);
      release();
      expect((await pending).status).toBe(409);
      expect(readFileSync(file)).toEqual(afterEdit);
      expect((await (await app.request(path, req('GET', cookie))).json()).users).toMatchObject([
        { id: input.id, enabled: false, revision: 2 },
      ]);
    } finally {
      release();
      spy.mockRestore();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an existing empty or non-file credential store is not silently initialized', async () => {
  for (const kind of ['empty', 'directory'] as const) {
    const directory = root();
    try {
      await credentials.setupOwner(directory, 'owner', 'owner secret');
      const store = new ProjectStore(directory);
      const project = store.create({ name: 'A' }).id;
      const app = createApp(store, [origin]);
      const { cookie } = await loginOwner(app, 'owner', 'owner secret');
      const path = `${origin}/api/projects/${project}/users`;
      const file = join(directory, PROJECT_USERS_FILE);
      if (kind === 'empty') writeFileSync(file, '', { mode: 0o600 });
      else mkdirSync(file);
      expect((await app.request(path, req('GET', cookie))).status).toBe(503);
      expect((await app.request(path, req('POST', cookie, input))).status).toBe(503);
      if (kind === 'empty') expect(readFileSync(file)).toHaveLength(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('corrupt schema and hard-linked user stores fail closed without replacing credentials', async () => {
  const directory = root();
  try {
    await credentials.setupOwner(directory, 'owner', 'owner secret');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'A' }).id;
    const app = createApp(store, [origin]);
    const { cookie } = await loginOwner(app, 'owner', 'owner secret');
    const path = `${origin}/api/projects/${project}/users`;
    expect((await app.request(path, req('POST', cookie, input))).status).toBe(201);
    const file = join(directory, PROJECT_USERS_FILE),
      alias = join(directory, 'hardlink');
    linkSync(file, alias);
    expect((await app.request(path, req('GET', cookie))).status).toBe(503);
    unlinkSync(alias);
    const db = new DatabaseSync(file);
    db.exec('CREATE VIEW sqliteX_hidden AS SELECT user_id FROM project_users');
    db.close();
    const before = readFileSync(file);
    expect((await app.request(path, req('GET', cookie))).status).toBe(503);
    expect((await app.request(path, req('POST', cookie, { ...input, id: 'bob' }))).status).toBe(
      503,
    );
    expect(readFileSync(file)).toEqual(before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
