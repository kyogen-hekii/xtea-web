import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { workspaceSessionEndFixture } from '../../../tests/fixtures/workspace-session-end';
import { DatabaseSync } from 'node:sqlite';
import {
  physicalTable,
  quoteIdentifier as q,
} from '../../../packages/storage/src/application-store';
import type { ExecutionState } from '@xtea/model';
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
async function fixture(
  workspace?: ReturnType<typeof workspaceSessionEndFixture>,
  workspaceEnabled = !!workspace,
) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-evidence-'));
  const store = new ProjectStore(root);
  const f = workspace ?? executionFixture('AuthEvidence');
  if (workspaceEnabled) store.enableSessionWorkspaceRoots();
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

test.each(['END', 'ERR', 'failed', 'empty', 'conflict'] as const)(
  'W5 real authenticated explicit Session end: %s',
  async (mode) => {
    const f = workspaceSessionEndFixture('W5', mode === 'failed');
    const h = await fixture(f);
    try {
      const auth = await h.login();
      const makeClient = () => {
        const headers = {
          ...json({}, auth.cookie).headers,
          'x-xtea-tab': randomUUID(),
          'x-xtea-runtime-lifetime': auth.body.runtimeLifetime,
        };
        const request = async (tail: string, method = 'GET', body: unknown = {}) => {
          const response = await h.app.request(`${origin}/api/projects/${h.id}/execute${tail}`, {
            method,
            headers,
            ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
          });
          const cookie = response.headers.get('set-cookie')?.split(';')[0];
          if (cookie?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
            headers.cookie += '; ' + cookie;
          return response;
        };
        const start = async (id: string, parameters: Record<string, string> = {}) => {
          const res = await request('/' + id + '/start', 'POST', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters,
          });
          expect(res.status, await res.clone().text()).toBe(200);
          return (await res.json()) as ExecutionState;
        };
        return {
          request,
          start,
          boot: async () => {
            const res = await request('/presentation');
            expect(res.status, await res.clone().text()).toBe(200);
          },
        };
      };
      const client = makeClient(),
        peer = makeClient();
      const end = () => client.request('/session', 'DELETE');
      expect(await (await end()).json()).toEqual({ ended: true });
      const sessions = Reflect.get(h.store, 'sessions') as Map<
        string,
        { id: string; attributes: Record<string, string> }
      >;
      expect(sessions.size).toBe(0);
      await client.boot();
      const live = [...sessions.values()][0]!;
      await peer.boot();
      const other = [...sessions.values()][1]!;
      expect(live.attributes).toMatchObject({ startup: 'ACT' });
      expect(other.id).not.toBe(live.id);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const table = q(physicalTable(db, f.document.id, f.table.id));
      const rows = () => db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all();
      const receipts = () =>
        db
          .prepare('SELECT body FROM xtea_workspace_receipts WHERE lifetime=? ORDER BY rowid')
          .all(JSON.stringify([h.id, live.id, f.document.id, 1]))
          .map(({ body }) => JSON.parse(String(body)));
      expect(rows()).toEqual([]);
      expect(receipts()).toEqual([]);
      if (mode === 'ERR') {
        // The list needs a row in its view; the BR() error hide is followed by
        // child00 before initial display, then a normal (not 99) passive return.
        expect((await client.start(f.root.id)).status).toBe('completed');
        const waiting = await client.start(f.list.id);
        expect(waiting, JSON.stringify(waiting)).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'selection' } },
        });
        expect((await end()).status).toBe(409);
        expect(rows()).toEqual([]);
        const reply = await client.request(`/runs/${waiting.id}/reply`, 'POST', {
          stepId: waiting.pending!.stepId,
          cancel: true,
          values: {},
        });
        expect(reply.status, await reply.clone().text()).toBe(200);
        expect(await reply.json()).toMatchObject({
          status: 'completed',
          result: { RETURN_CODE: '00', CHILD_OK: 'yes' },
        });
        expect((await client.start(f.child.id)).result).toMatchObject({ RETURN_CODE: '00' });
      } else if (mode !== 'empty') expect((await client.start(f.root.id)).status).toBe('completed');
      expect(rows()).toEqual([]);
      if (mode === 'conflict') {
        expect((await peer.start(f.root.id, { MODE: 'external' })).status).toBe('completed');
        expect((await end()).status).toBe(409);
        expect((await end()).status).toBe(409);
        expect((await client.request('/presentation')).status).toBe(409);
        expect(rows()).toEqual([{ ID: 1, NOTE: 'external' }]);
        expect(receipts()).toEqual([]);
        expect(h.store.sessionWorkspaces.lookup(live.id)?.login?.lifecycle.status).toBe('ACT');
      } else {
        const response = await end();
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toEqual({
          ended: true,
          ...(mode === 'failed' ? { closingScriptFailed: true } : {}),
        });
        const phase = mode === 'ERR' ? 'ERR' : 'END';
        const marker = mode === 'ERR' ? 99 : 100;
        const image = [
          ...(mode === 'empty' ? [] : [{ ID: 1, NOTE: 'A' }]),
          { ID: marker, NOTE: `${phase}:${mode === 'empty' ? 'empty' : 'A'}:${live.id}` },
        ];
        expect(rows()).toEqual(image);
        expect(receipts()).toMatchObject([
          { reason: 'explicit-end', changedRows: mode === 'empty' ? 0 : 1 },
          { changedRows: 1, auditRows: 1, statementId: expect.any(String) },
        ]);
        expect(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(
          image.length,
        );
        expect(db.prepare('SELECT count(*) AS n FROM xtea_app_versions').get()?.n).toBe(
          image.length,
        );
        expect(h.store.sessionWorkspaces.lookup(live.id)).toBeUndefined();
        expect(await (await end()).json()).toEqual({ ended: true });
        expect(rows()).toEqual(image);
        expect(receipts()).toHaveLength(2);
      }
      await peer.boot();
      expect([...sessions.values()].some(({ id }) => id === other.id)).toBe(true);
      expect(await h.status(auth.cookie)).toBe(true);
    } finally {
      await h.close();
    }
  },
  30000,
);

test('W6 owner logout settles END, real intermediate ERR and empty lifetimes, but no missing or foreign lifetime', async () => {
  const f = workspaceSessionEndFixture('W6Err');
  const h = await fixture(f);
  try {
    const owner = async () =>
      (
        await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        )
      ).headers
        .get('set-cookie')!
        .split(';')[0]!;
    const login = await owner(),
      peer = await owner();
    const make = (cookie: string) => {
      const headers = { ...json({}, cookie).headers, 'x-xtea-tab': randomUUID() };
      return async (path: string, method = 'GET', data: unknown = {}) => {
        const r = await h.app.request(origin + path, {
          method,
          headers,
          ...(method === 'GET' ? {} : { body: JSON.stringify(data) }),
        });
        const runtime = r.headers.get('set-cookie')?.split(';')[0];
        if (runtime?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
          headers.cookie += '; ' + runtime;
        expect(r.status, await r.clone().text()).toBe(200);
        return r.json();
      };
    };
    const request = make(login),
      foreign = make(peer);
    const projects = ['Err', 'End', 'Empty', 'Missing'].map((kind, index) => {
      const fixture = index === 0 ? f : workspaceSessionEndFixture('W6' + kind, kind === 'End');
      const id = index === 0 ? h.id : h.store.create({ name: kind }).id;
      if (index !== 0) {
        h.store.saveApplication(id, 0, fixture.definition);
        h.store.applyApplication(id, 1, fixture.document.id);
      }
      return { kind, id, fixture, base: `/api/projects/${id}/execute` };
    });
    const [err, end, empty, missing] = projects as [
      (typeof projects)[number],
      (typeof projects)[number],
      (typeof projects)[number],
      (typeof projects)[number],
    ];
    const boot = async (project: typeof err, client = request) =>
      (await client(project.base)).session as { id: string; attributes: Record<string, string> };
    const start = async (project: typeof err, fn = project.fixture.root.id) =>
      (await request(project.base + '/' + fn + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      })) as ExecutionState;
    const others = await boot(err, foreign);
    const live = [await boot(err), await boot(end), await boot(empty)];
    expect(new Set([...live, others].map((s) => s.id)).size).toBe(4);
    expect(live.every((s) => s.attributes.startup === 'ACT')).toBe(true);
    expect(await start(err)).toMatchObject({ status: 'completed', commits: 0 });
    const waiting = await start(err, err.fixture.list.id);
    expect(waiting).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'selection' } },
    });
    expect(
      await request(err.base + '/runs/' + waiting.id + '/reply', 'POST', {
        stepId: waiting.pending!.stepId,
        cancel: true,
        values: {},
      }),
    ).toMatchObject({ status: 'completed', result: { RETURN_CODE: '00', CHILD_OK: 'yes' } });
    expect(await start(err, err.fixture.child.id)).toMatchObject({
      status: 'completed',
      result: { RETURN_CODE: '00' },
    });
    expect(await start(end)).toMatchObject({ status: 'completed', commits: 0 });
    const read = (project: typeof err, owner?: string) => {
      using db = new DatabaseSync(join(h.root, project.id, 'data.sqlite3'));
      const table = q(physicalTable(db, project.fixture.document.id, project.fixture.table.id));
      const ledger = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_workspace_receipts'")
        .get();
      return {
        rows: db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        receipts: ledger
          ? db
              .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
              .all()
              .map((r) => JSON.parse(String(r.body)))
              .filter((r) => !owner || r.session.sessionId === owner)
          : [],
      };
    };
    for (const project of projects)
      expect(read(project)).toEqual({ rows: [], audit: [], versions: [], receipts: [] });
    const result = await request('/api/auth/logout', 'POST');
    expect(result).toMatchObject({
      authenticated: false,
      logout: {
        complete: true,
        sessions: expect.arrayContaining([
          { project: err.id, name: 'Authentication evidence', status: 'ended' },
          { project: end.id, name: 'End', status: 'ended', closingScriptFailed: true },
          { project: empty.id, name: 'Empty', status: 'ended' },
        ]),
      },
    });
    expect(result.logout.sessions).toHaveLength(3);
    for (const [index, project] of [err, end, empty].entries()) {
      const image = read(project, live[index]!.id),
        isEmpty = project === empty,
        phase = project === err ? 'ERR' : 'END';
      expect(image.rows).toEqual([
        ...(isEmpty ? [] : [{ ID: 1, NOTE: 'A' }]),
        {
          ID: phase === 'ERR' ? 99 : 100,
          NOTE: `${phase}:${isEmpty ? 'empty' : 'A'}:${live[index]!.id}`,
        },
      ]);
      expect(image.audit).toHaveLength(isEmpty ? 1 : 2);
      expect(image.versions).toHaveLength(isEmpty ? 1 : 2);
      expect(image.receipts).toMatchObject([
        { reason: 'explicit-end', changedRows: isEmpty ? 0 : 1 },
        { statementId: expect.any(String), changedRows: 1, auditRows: 1 },
      ]);
      expect(h.store.sessionWorkspaces.lookup(live[index]!.id)).toBeUndefined();
    }
    expect(read(missing)).toEqual({ rows: [], audit: [], versions: [], receipts: [] });
    expect(await h.status(login)).toBe(false);
    expect(await h.status(peer)).toBe(true);
    expect((await boot(err, foreign)).id).toBe(others.id);
    const before = read(err);
    expect((await h.app.request(origin + '/api/auth/logout', json({}, login))).status).toBe(401);
    expect(read(err)).toEqual(before);
  } finally {
    await h.close();
  }
}, 30000);

test('W5 unswitched Session End never repeats the startup-only LoginScript', async () => {
  const f = workspaceSessionEndFixture('LegacyEnd');
  f.document.scripts[0]!.text = "session.setAttribute('startup','legacy');";
  const h = await fixture(f, false);
  try {
    const auth = await h.login();
    const headers = {
      ...json({}, auth.cookie).headers,
      'x-xtea-tab': randomUUID(),
      'x-xtea-runtime-lifetime': auth.body.runtimeLifetime,
    };
    const base = `${origin}/api/projects/${h.id}/execute`;
    const boot = await h.app.request(base + '/presentation', { headers });
    expect(boot.status, await boot.clone().text()).toBe(200);
    const cookie = boot.headers.get('set-cookie')?.split(';')[0];
    if (cookie?.startsWith('xtea-runtime=')) headers.cookie += '; ' + cookie;
    const sessions = Reflect.get(h.store, 'sessions') as Map<
      string,
      { id: string; attributes: Record<string, string> }
    >;
    const previous = [...sessions.values()][0]!;
    expect(previous.attributes.startup).toBe('legacy');
    expect(h.store.sessionWorkspaces.lookup(previous.id)).toBeUndefined();
    previous.attributes.startup = 'unchanged at end';
    const ended = await h.app.request(base + '/session', { method: 'DELETE', headers, body: '{}' });
    expect(await ended.json()).toEqual({ ended: true });
    expect(previous.attributes.startup).toBe('unchanged at end');
    expect(sessions.size).toBe(0);
    expect(await h.status(auth.cookie)).toBe(true);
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
