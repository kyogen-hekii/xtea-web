import { mkdtempSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import * as consoleProcess from '../../../packages/storage/src/sql-console-process';
import { ProjectStore } from '@xtea/storage';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { executionFixture } from '../../../tests/fixtures/execution';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { createApp } from './app';
const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('SQLite transaction-admission errors retain the database message and do not change data', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'e18-busy-'));
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const project = store.create({ name: 'Busy console' });
    const app = createApp(store, [origin]);
    const owner = await loginOwner(app, 'owner', 'owner password');
    const writer = new DatabaseSync(join(root, project.id, 'data.sqlite3'));
    try {
      const before = writer.prepare('SELECT * FROM sqlite_schema').all();
      writer.exec('BEGIN IMMEDIATE');
      const response = await app.request(origin + '/api/projects/' + project.id + '/sql/execute', {
        method: 'POST',
        headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ document: '', id: '', sql: 'SELECT 1', confirmed: false }),
      });
      expect(response.status).toBe(422);
      expect(await response.text()).toContain('database is locked');
      expect(writer.prepare('SELECT * FROM sqlite_schema').all()).toEqual(before);
    } finally {
      if (writer.isTransaction) writer.exec('ROLLBACK');
      writer.close();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('RV-02 endless owner query leaves unrelated project requests responsive and times out without locks', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'e18-responsive-'));
  const store = new ProjectStore(root);
  const started = deferred();
  const original = consoleProcess.runConsoleProcess;
  const spy = vi
    .spyOn(consoleProcess, 'runConsoleProcess')
    .mockImplementation((job, options) =>
      original(job, { ...options, onStarted: () => started.resolve() }),
    );
  let pending: Promise<Response> | undefined;
  try {
    await setupOwner(root, 'owner', 'owner password');
    const project = store.create({ name: 'Endless SQL' });
    const other = store.create({ name: 'Other user project' });
    const app = createApp(store, [origin]);
    const owner = await loginOwner(app, 'owner', 'owner password');
    let finished = false;
    pending = Promise.resolve(
      app.request(origin + '/api/projects/' + project.id + '/sql/execute', {
        method: 'POST',
        headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          document: '',
          id: '',
          sql: 'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n',
          confirmed: false,
        }),
      }),
    ).then((response) => {
      finished = true;
      return response;
    });
    await started.promise;
    const unrelated = await app.request(origin + '/api/projects/' + other.id + '/application', {
      headers: { cookie: owner.cookie, origin },
    });
    expect(unrelated.status).toBe(200);
    expect(finished).toBe(false);
    const response = await pending;
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('制限時間（5000ms）');
    const db = new DatabaseSync(join(root, project.id, 'data.sqlite3'));
    try {
      db.exec('BEGIN IMMEDIATE');
      expect(db.prepare('SELECT name FROM sqlite_schema').all()).toEqual([]);
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  } finally {
    await store.closeExecutions();
    await pending?.catch(() => {});
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('RV-02 another owner session logout neither cancels nor awaits the running console', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'e18-foreign-logout-'));
  const store = new ProjectStore(root);
  const started = deferred();
  const original = consoleProcess.runConsoleProcess;
  const spy = vi
    .spyOn(consoleProcess, 'runConsoleProcess')
    .mockImplementation((job, options) =>
      original(job, { ...options, onStarted: () => started.resolve() }),
    );
  let pending: Promise<Response> | undefined;
  try {
    await setupOwner(root, 'owner', 'owner password');
    const project = store.create({ name: 'Separate owner sessions' });
    const app = createApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'owner password');
    const second = await loginOwner(app, 'owner', 'owner password');
    let finished = false;
    pending = Promise.resolve(
      app.request(origin + '/api/projects/' + project.id + '/sql/execute', {
        method: 'POST',
        headers: { cookie: first.cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          document: '',
          id: '',
          sql: 'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n',
          confirmed: false,
        }),
      }),
    ).then((response) => {
      finished = true;
      return response;
    });
    await started.promise;
    expect(
      (
        await app.request(origin + '/api/auth/logout', {
          method: 'POST',
          headers: { cookie: second.cookie, origin, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(200);
    expect(finished).toBe(false);
    await store.closeExecutions();
    expect((await pending).status).toBe(422);
  } finally {
    await store.closeExecutions();
    await pending?.catch(() => {});
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const shutdown of [false, true])
  test(`RV-02 ${shutdown ? 'shutdown' : 'owner logout'} cancels and reaps a running console; same-project writes stay excluded`, async () => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 'e18-cancel-'));
    const store = new ProjectStore(root);
    const started = deferred();
    const original = consoleProcess.runConsoleProcess;
    const spy = vi
      .spyOn(consoleProcess, 'runConsoleProcess')
      .mockImplementation((job, options) =>
        original(job, { ...options, onStarted: () => started.resolve() }),
      );
    let pending: Promise<Response> | undefined;
    try {
      await setupOwner(root, 'owner', 'owner password');
      const project = store.create({ name: 'Cancel SQL' });
      const app = createApp(store, [origin]);
      const owner = await loginOwner(app, 'owner', 'owner password');
      const state = store.application(project.id);
      pending = Promise.resolve(
        app.request(origin + '/api/projects/' + project.id + '/sql/execute', {
          method: 'POST',
          headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify({
            document: '',
            id: '',
            sql: 'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n',
            confirmed: false,
          }),
        }),
      );
      await started.promise;
      expect(() => store.saveApplication(project.id, state.revision, state.definition)).toThrow(
        '入力待ち',
      );
      if (shutdown) await store.closeExecutions();
      else
        expect(
          (
            await app.request(origin + '/api/auth/logout', {
              method: 'POST',
              headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
              body: '{}',
            })
          ).status,
        ).toBe(200);
      const response = await pending;
      expect([401, 422]).toContain(response.status);
      const db = new DatabaseSync(join(root, project.id, 'data.sqlite3'));
      try {
        db.exec('BEGIN IMMEDIATE');
        db.exec('ROLLBACK');
      } finally {
        db.close();
      }
    } finally {
      await store.closeExecutions();
      await pending?.catch(() => {});
      spy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('all SQL routes require S12 owner admission, origin and current identity; runtime and anonymous cannot bypass', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'e18-auth-'));
  const store = new ProjectStore(root);
  try {
    await setupOwner(root, 'owner', 'owner password');
    const f = executionFixture('ConsoleAuth');
    const project = store.create({ name: 'Owner console' });
    store.saveApplication(project.id, 0, f.definition);
    store.applyApplication(project.id, 1, f.document.id);
    await new ProjectUsers(root).create(
      project.id,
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
      body: JSON.stringify({ project: project.id, id: 'runtime', password: 'runtime password' }),
    });
    expect(login.status).toBe(200);
    const runtimeCookie = login.headers
      .getSetCookie()
      .map((v) => v.split(';')[0])
      .join('; ');
    for (const [suffix, method, body] of [
      ['databases', 'GET', undefined],
      ['modules', 'POST', { document: '', id: '' }],
      ['execute', 'POST', { document: '', id: '', sql: 'SELECT 1 AS value', confirmed: false }],
    ] as const) {
      const path = origin + '/api/projects/' + project.id + '/sql/' + suffix;
      const request = (cookie: string, proof: string | null = origin) =>
        app.request(path, {
          method,
          headers: {
            cookie,
            ...(proof ? { origin: proof } : {}),
            'content-type': 'application/json',
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      expect((await request('')).status, suffix + ' anonymous').toBe(401);
      expect((await request(runtimeCookie)).status, suffix + ' runtime').toBe(403);
      expect((await request(owner.cookie, 'https://evil.example')).status).toBe(403);
      if (method === 'POST') expect((await request(owner.cookie, null)).status).toBe(403);
      expect((await request(owner.cookie)).status, suffix + ' owner').toBe(200);
    }
    const execute = origin + '/api/projects/' + project.id + '/sql/execute';
    const error = await app.request(execute, {
      method: 'POST',
      headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        document: '',
        id: '',
        sql: 'SELECT * FROM nonexistent_relation',
        confirmed: false,
      }),
    });
    expect(error.status).toBe(422);
    expect(await error.text()).toContain('no such table');
    await app.request(origin + '/api/auth/logout', {
      method: 'POST',
      headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(
      (
        await app.request(execute, {
          method: 'POST',
          headers: { cookie: owner.cookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify({ document: '', id: '', sql: 'SELECT 1', confirmed: false }),
        })
      ).status,
    ).toBe(401);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
