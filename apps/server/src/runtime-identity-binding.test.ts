import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { filterHistoryFixture } from '../../../tests/fixtures/filter-history';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { setupOwner } from './owner-credentials';
import { RuntimeSessions } from './runtime-auth';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const json = (data: unknown, cookie = '', method = 'POST') => ({
  method,
  headers: { origin, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
const script = (id: string, event: string, text: string) => ({
  id,
  name: id,
  event,
  phase: '',
  attributes: {},
  text,
});
const values = ['ID', 'Name', 'EmployeeNo', 'EmailAddress'] as const;
const read = (prefix: string) =>
  values
    .map(
      (name) =>
        `session.setAttribute('${prefix}${name}', session.getUser${name === 'EmailAddress' ? 'EmailAddress' : name}());`,
    )
    .join('\n');
const pairs = (prefix: string, values: [string, string, string, string]) =>
  Object.fromEntries(
    ['ID', 'Name', 'EmployeeNo', 'EmailAddress'].map((name, i) => [prefix + name, values[i]]),
  );
const clientOf = (cookie: string) => {
  const token = cookie.slice('xtea-auth='.length);
  return `xtea-auth:${createHash('sha256').update(token, 'ascii').digest('hex')}:xtea-tab:${randomUUID()}:${randomUUID()}`;
};

test('HTTP-authenticated project identity feeds login, rules, nested scripts and isolated durable R26 histories without opening routes', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-bound-user-'));
  // A hostile-looking legacy host adapter must never override a real runtime principal.
  const store = new ProjectStore(root, () => ({
    ID: 'forged',
    Name: 'Wrong',
    EmployeeNo: 'x',
    EmailAddress: 'wrong@example.test',
  }));
  const sessions = new RuntimeSessions(store);
  let restarted: ProjectStore | undefined;
  let restartedSessions: RuntimeSessions | undefined;
  try {
    await setupOwner(root, 'owner', 'owner password');
    const app = createApp(store, [origin], { runtimeSessions: sessions });
    const owner = await loginOwner(app, 'owner', 'owner password');
    const f = filterHistoryFixture('BoundUser');
    f.document.scripts = [
      script(
        'login',
        'LoginScript',
        read('Login') +
          `
      session.setAttribute('LoginRemembered', session.getFilterValueMap('${f.list.id}').get('${f.table.id}.NOTE') || '');
    `,
      ),
    ];
    f.list.scripts = [script('rule', 'BR', read('Rule'))];
    const parent = newFunction('IdentityRoot', f.table, 'XF000');
    const child = newFunction('IdentityChild', f.table, 'XF000');
    parent.table = child.table = '';
    parent.scripts = [
      script(
        'parent',
        'execute',
        `
      instance.callFunction('${child.id}');
      ${values.map((name) => `instance.returnMap.put('Root${name}',session.getUser${name}());`).join('\n')}
      instance.returnMap.put('Remembered',session.getFilterValueMap('${f.list.id}').get('${f.table.id}.NOTE'));
    `,
      ),
    ];
    child.scripts = [
      script(
        'child',
        'execute',
        values
          .map(
            (name) =>
              `instance.returnMap.put('Child${name}',instance.getSession().getUser${name}());`,
          )
          .join('\n'),
      ),
    ];
    const otherList = { ...structuredClone(f.list), id: 'OtherList' };
    f.document.functions.push(parent, child, otherList);
    f.document.menus = [
      {
        id: 'MAIN',
        name: 'Prepared',
        functions: [f.list.id, parent.id],
        attributes: { FunctionsToBeLoaded: [f.list.id, parent.id, child.id].join(';') },
      },
    ];
    const project = () => {
      const id = store.create({ name: 'Bound project' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      for (const value of ['A', 'B', 'C'])
        store.writeApplicationRecord(id, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: value, NOTE: value, N: '0', FLAG: 'N' },
        });
      return id;
    };
    const a = project(),
      b = project();
    const profile = (id: string, name: string, employeeNumber: string, email: string) => ({
      id,
      name,
      employeeNumber,
      email,
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      enabled: true,
      menuGrant: 'ALL',
    });
    const alice = profile('alice', 'Alice A', 'A-007', 'alice-a@example.test');
    const bob = profile('bob', 'Bob A', 'A-008', 'bob@example.test');
    const otherAlice = profile('alice', 'Alice B', 'B-009', 'alice-b@example.test');
    for (const [projectId, user] of [
      [a, alice],
      [a, bob],
      [b, otherAlice],
    ] as const) {
      const result = await app.request(
        origin + `/api/projects/${projectId}/users`,
        json(
          { ...user, password: 'private password', confirmation: 'private password' },
          owner.cookie,
        ),
      );
      expect(result.status).toBe(201);
    }
    const login = async (
      target: ReturnType<typeof createApp>,
      projectId: string,
      userId: string,
    ) => {
      const result = await target.request(
        origin + '/api/auth/runtime/login',
        json({ project: projectId, id: userId, password: 'private password' }),
      );
      expect(result.status).toBe(200);
      const cookie = result.headers.get('set-cookie')!.split(';')[0]!;
      return { cookie, client: clientOf(cookie) };
    };
    const aAlice = await login(app, a, 'alice');
    const aBob = await login(app, a, 'bob');
    const bAlice = await login(app, b, 'alice');
    const aAliceTab = clientOf(aAlice.cookie);
    const expectedA: [string, string, string, string] = [
      'alice',
      'Alice A',
      'A-007',
      'alice-a@example.test',
    ];
    const expectedBob: [string, string, string, string] = [
      'bob',
      'Bob A',
      'A-008',
      'bob@example.test',
    ];
    const expectedB: [string, string, string, string] = [
      'alice',
      'Alice B',
      'B-009',
      'alice-b@example.test',
    ];
    const active = (id: string, client: string) => store.activeApplication(id, client).session;
    const prepared = store.activeApplication(a, aAlice.client);
    expect(prepared.preload.prepared.map((item) => item.functionId)).toEqual([
      f.list.id,
      parent.id,
      child.id,
    ]);
    expect(prepared.session.attributes).toMatchObject(pairs('Login', expectedA));
    expect(active(a, aAliceTab).attributes).toMatchObject(pairs('Login', expectedA));
    expect(active(a, aAliceTab).id).not.toBe(active(a, aAlice.client).id);
    const forgedSuffix = aAlice.client.slice(0, 'xtea-auth:'.length + 64) + ':bob';
    expect(active(a, forgedSuffix).attributes).toMatchObject(pairs('Login', expectedA));
    expect(active(a, aBob.client).attributes).toMatchObject(pairs('Login', expectedBob));
    expect(active(b, bAlice.client).attributes).toMatchObject(pairs('Login', expectedB));
    expect(() => active(b, aAlice.client)).toThrow('プロジェクト');
    expect(() => active(a, `xtea-auth:${'f'.repeat(64)}:${randomUUID()}`)).toThrow(
      '認証セッション',
    );
    expect(() => active(a, 'xtea-auth:malformed:alice')).toThrow('認証セッション');
    const denied = await app.request(origin + `/api/projects/${a}/execute`, {
      headers: {
        origin,
        cookie: aAlice.cookie + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        'x-xtea-user': 'forged',
      },
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('set-cookie')).toBeNull();
    const save = (projectId: string, client: string, value: string, functionId = f.list.id) =>
      store.applicationList(
        projectId,
        functionId,
        { filters: JSON.stringify({ 0: value }), refresh: randomUUID(), remember: true },
        client,
      );
    const remembered = (projectId: string, client: string, functionId = f.list.id) =>
      store.applicationFieldOptions(projectId, functionId, client).filterMetadata?.filterDefaults?.[
        '0'
      ];
    save(a, aAlice.client, 'A');
    save(a, aBob.client, 'B');
    save(b, bAlice.client, 'C');
    save(a, aAlice.client, 'C', otherList.id);
    expect(remembered(a, aAlice.client)).toBe('A');
    expect(remembered(a, aAliceTab)).toBe('A');
    expect(remembered(a, aBob.client)).toBe('B');
    expect(remembered(b, bAlice.client)).toBe('C');
    expect(remembered(a, aAlice.client, otherList.id)).toBe('C');
    expect(active(a, aAlice.client).attributes).toMatchObject({
      ...pairs('Login', expectedA),
      ...pairs('Rule', expectedA),
    });
    const [execution, executionB] = await Promise.all([
      store.startExecution(
        a,
        parent.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { ID: 'forged', userID: 'bob' },
        },
        aAlice.client,
      ),
      store.startExecution(
        b,
        parent.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { userID: 'alice from A' },
        },
        bAlice.client,
      ),
    ]);
    expect(execution.status, execution.error).toBe('completed');
    expect(execution.result).toMatchObject({
      ...pairs('Root', expectedA),
      ...pairs('Child', expectedA),
      Remembered: 'A',
    });
    expect(executionB.status, executionB.error).toBe('completed');
    expect(executionB.result).toMatchObject({
      ...pairs('Root', expectedB),
      ...pairs('Child', expectedB),
      Remembered: 'C',
    });
    expect(JSON.stringify(execution)).not.toMatch(/private password|verifier|salt|menuGrant/);
    const updated = await app.request(
      origin + `/api/projects/${a}/users`,
      json({ ...alice, name: 'Alice revised', revision: 1 }, owner.cookie, 'PUT'),
    );
    expect(updated.status).toBe(200);
    expect(() => active(a, aAlice.client)).toThrow('認証セッション');
    expect(() => store.executionState(a, execution.id, aAlice.client)).toThrow('認証セッション');
    expect(active(a, aBob.client).attributes).toMatchObject(pairs('Login', expectedBob));
    expect(active(b, bAlice.client).attributes).toMatchObject(pairs('Login', expectedB));
    const again = await login(app, a, 'alice');
    expect(active(a, again.client).attributes).toMatchObject({
      ...pairs('Login', ['alice', 'Alice revised', 'A-007', 'alice-a@example.test']),
      LoginRemembered: 'A',
    });
    expect((await testLogout(app.request.bind(app), origin, aBob.cookie)).status).toBe(200);
    expect(() => active(a, aBob.client)).toThrow('認証セッション');
    expect(active(b, bAlice.client).attributes).toMatchObject(pairs('Login', expectedB));
    expect(remembered(a, again.client)).toBe('A');
    await store.closeExecutions();
    sessions.closeRecovery();
    restarted = new ProjectStore(root, () => ({ ID: 'forged' }));
    restartedSessions = new RuntimeSessions(restarted);
    const restartedApp = createApp(restarted, [origin], { runtimeSessions: restartedSessions });
    const reopened = restarted;
    expect(() => reopened.activeApplication(a, again.client)).toThrow('認証セッション');
    const afterRestart = await login(restartedApp, a, 'alice');
    expect(restarted.activeApplication(a, afterRestart.client).session.attributes).toMatchObject({
      ...pairs('Login', ['alice', 'Alice revised', 'A-007', 'alice-a@example.test']),
      LoginRemembered: 'A',
    });
    expect(
      restarted.applicationFieldOptions(a, f.list.id, afterRestart.client).filterMetadata
        ?.filterDefaults?.['0'],
    ).toBe('A');
    expect(
      (
        await restartedApp.request(origin + `/api/projects/${a}/execute`, {
          headers: { origin, cookie: afterRestart.cookie },
        })
      ).status,
    ).toBe(403);
  } finally {
    await restarted?.closeExecutions();
    restartedSessions?.closeRecovery();
    await store.closeExecutions();
    sessions.closeRecovery();
    rmSync(root, { recursive: true, force: true });
  }
});
