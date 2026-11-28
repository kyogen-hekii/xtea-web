import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import {
  aggregateAdditionSchema,
  executeQuerySchema,
  newFunction,
  newField,
  newTable,
  type ApplicationDefinition,
  type RecordWrite,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { DatabaseSync } from 'node:sqlite';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ApplicationTransactionCoordinator } from '../../../packages/storage/src/application-transaction-coordinator';
import { RuleExecution } from '../../../packages/storage/src/application-rule-execution';
import { OwnedListInvocation } from '../../../packages/storage/src/application-list-invocation';
import {
  bindSession,
  newRuntimeSession,
  runtimeSession,
} from '../../../packages/storage/src/application-session';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { ProjectStore, StorageError } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { executionFixture } from '../../../tests/fixtures/execution';
import { syncRecordFixture } from '../../../tests/fixtures/sync-record-owner';
import { workspaceRootFixture } from '../../../tests/fixtures/workspace-root';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import type { ExecutionState } from '@xtea/model';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';
import { createApp, runtimeErrorHandler, runtimeLifetimeGuard, runtimeResponseGuard } from './app';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import { OwnerSessions, type AuthEnvironment, type AuthPrincipal } from './auth';

const rmSync = runtimeRootRemover();
function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-direct-ref-'));
}
const profile = (id: string, menuGrant = 'MAIN') => ({
  id,
  name: id,
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant,
});
test.each(['commit', 'conflict'] as const)(
  'a same-Session picker arriving during a record POST waits for %s, not for a retained reply',
  async (outcome) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f = workspaceRootFixture(false);
    const id = store.create({ name: 'Record handoff' }).id;
    const origin = 'http://localhost';
    try {
      const app = createApp(store, [origin], { devSkipLogin: true });
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const headers = {
        origin,
        cookie: 'xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        'content-type': 'application/json',
        'x-xtea-record-attempt': randomUUID(),
      };
      const url = `${origin}/api/projects/${id}/execute/${f.edit}`;
      const picker = () => app.request(url + '/picker', { headers });
      const boot = await picker();
      expect(boot.status).toBe(200);
      const sessionId = boot.headers.get('x-xtea-session-id')!;
      const port = store.sessionWorkspaces.lookup(sessionId)!.port;
      const realCommit = port.commit.bind(port);
      if (outcome === 'conflict') {
        using peer = new DatabaseSync(join(root, id, 'data.sqlite3'));
        const edit = f.document.functions.find(({ id }) => id === f.edit)!;
        const table = quoteIdentifier(physicalTable(peer, f.document.id, edit.table));
        vi.spyOn(port, 'commit').mockImplementationOnce((request) => {
          peer.exec(`INSERT INTO ${table}(TENANT,CODE,TITLE) VALUES (2026,'A       ','peer')`);
          return realCommit(request);
        });
        // Keep the peer connection alive through the injected checkpoint.
        await exercise();
      } else await exercise();

      async function exercise() {
        let entered!: () => void, release!: () => void;
        const entry = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const original = RuleExecution.prototype.enableAsync;
        const hold = vi
          .spyOn(RuleExecution.prototype, 'enableAsync')
          .mockImplementationOnce(async function (this: RuleExecution, ...args) {
            entered();
            await held;
            return original.apply(this, args);
          });
        const write = app.request(url + '/records', {
          method: 'POST',
          headers,
          body: JSON.stringify({ definitionRevision: 1, values: { ...f.key, TITLE: 'new row' } }),
        });
        try {
          await entry;
          const overlapping = picker();
          // Let the read reach admission before the record can settle.
          await new Promise<void>((resolve) => setImmediate(resolve));
          release();
          const result = await write;
          if (outcome === 'commit') {
            expect(result.status, await result.clone().text()).toBe(201);
            expect(result.headers.get('x-xtea-session-id')).toBe(sessionId);
            for (const response of [await overlapping, await picker()]) {
              expect(response.status, await response.clone().text()).toBe(200);
              expect(await response.json()).toMatchObject({ records: [{ key: f.key }] });
            }
          } else {
            expect(result.status).toBe(409);
            expect(await result.json()).toMatchObject({ kind: 'checkpoint-conflict' });
            expect((await overlapping).status).toBe(409);
          }
        } finally {
          release();
          hold.mockRestore();
        }
      }
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('W1a authenticated runtime frame admission and committed asset reads during a wait', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  store.enableSessionWorkspaceRoots();
  const f = workspaceRootFixture(false, ({ table }) => {
    const field = table.fields.find(({ id }) => id === 'TITLE')!;
    field.type = 'CHAR';
    field.attributes.TypeOptions = 'IMAGE';
  });
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.writer, f.edit, f.read] }];
  const id = store.create({ name: 'Image and runtime wait' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.edit, 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'seed' },
    });
    const asset = {
      path: 'images/sample.png',
      name: 'sample.png',
      kind: 'image',
      mime: 'image/png',
      base64: assetImageFixture.toString('base64'),
      metadata: {},
    } as const;
    store.putAsset(id, store.assets(id).revision, asset);
    await setupOwner(root, 'owner', 'fixture secret password');
    new ProjectUsers(root).create(
      id,
      profile('alice'),
      await createStrongCredential('fixture password'),
    );
    const origin = 'http://localhost';
    const app = createApp(store, [origin]);
    const request = (
      path: string,
      method: string,
      headers: Record<string, string> = {},
      data?: object,
    ) =>
      app.request(origin + path, {
        method,
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(data && { body: JSON.stringify(data) }),
      });
    const login = await request(
      '/api/auth/runtime/login',
      'POST',
      {},
      { project: id, id: 'alice', password: 'fixture password' },
    );
    expect(login.status).toBe(200);
    const headers = {
      cookie: login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
      'x-xtea-tab': randomUUID(),
      'x-xtea-runtime-lifetime': (await login.json()).runtimeLifetime as string,
    };
    const owner = await request(
      '/api/auth/login',
      'POST',
      {},
      { id: 'owner', password: 'fixture secret password' },
    );
    expect(owner.status).toBe(200);
    const ownerHeaders = { cookie: owner.headers.get('set-cookie')!.split(';')[0]! };
    const base = '/api/projects/' + id;
    const start = (fn: string, parameters = {}) =>
      request(base + '/execute/' + fn + '/start', 'POST', headers, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      });
    expect(await (await start(f.writer)).json()).toMatchObject({ status: 'completed', commits: 0 });
    expect((await start(f.header.id, { TENANT: null, CODE: 'A' })).status).toBe(403);
    const observeFrames = FunctionAuthority.prototype.observeFrames;
    const deny = vi
      .spyOn(FunctionAuthority.prototype, 'observeFrames')
      .mockImplementationOnce(function (this: FunctionAuthority, ...args) {
        const observer = observeFrames.apply(this, args);
        return {
          ...observer,
          enter: (frame) => {
            observer.enter(frame);
            observer.leave(frame);
            throw new StorageError('fixture observer refused', 401);
          },
        };
      });
    try {
      const refused = await start(f.edit, { ...f.key, INSTANCE_MODE: 'INQ' });
      expect(await refused.json()).toMatchObject({
        status: 'failed',
        error: 'fixture observer refused',
      });
    } finally {
      deny.mockRestore();
    }
    const launched = await start(f.edit, { ...f.key, INSTANCE_MODE: 'INQ' });
    expect(launched.status, await launched.clone().text()).toBe(200);
    const waiting: ExecutionState = await launched.json();
    expect(waiting).toMatchObject({ status: 'waiting', pending: { dialog: { kind: 'record' } } });
    const inventory = await request(base + '/assets', 'GET', ownerHeaders);
    expect(inventory.status).toBe(200);
    const { revision, assets } = await inventory.json();
    expect(assets).toMatchObject([{ path: asset.path }]);
    expect((await request(base + '/assets', 'PUT', ownerHeaders, { revision, asset })).status).toBe(
      409,
    );
    const gallery = await request(
      base + '/execute/presentation/images?run=' + waiting.id,
      'GET',
      headers,
    );
    expect(gallery.status, await gallery.clone().text()).toBe(200);
    const { images } = await gallery.json();
    expect(images).toMatchObject([{ name: expect.stringContaining('sample.png') }]);
    const download = await request(images[0].preview, 'GET', headers);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(assetImageFixture);
    const done = await request(base + '/execute/runs/' + waiting.id + '/reply', 'POST', headers, {
      stepId: waiting.pending!.stepId,
      cancel: true,
      values: {},
    });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ status: 'completed', commits: 0 });
    expect(await (await start(f.read)).json()).toMatchObject({ result: { TITLE: 'A' } });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('W1b numbered CREATE binds retries to each checkpoint and reserves only once', async () => {
  const root = scratch();
  const f = numberingFixture('DirectNumber');
  const edit = f.document.functions[1]!;
  const control = newFunction('Control', f.numbers, 'XF200');
  f.document.functions.push(control);
  f.document.scripts.push({
    id: 'login',
    name: 'LoginScript',
    event: 'LoginScript',
    phase: '',
    attributes: {},
    text: "session.setAttribute('startup','yes');",
  });
  const store = new ProjectStore(root);
  store.enableSessionWorkspaceRoots(() => true);
  const id = store.create({ name: 'Numbered direct write' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, control.id, 'create', {
      definitionRevision: 1,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    });
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { LABEL: 'seed' },
    });
    // Each checkpoint must have actually observed the row the peer changes.
    // AC runs after the BC checkpoint rebase, so it needs its own read.
    const readSeed = `
      var seed = instance.createTableOperator('Select', '${f.rows.id}');
      seed.addKeyValue('ID', 'N001');
      if (!seed.next() || seed.getValueOf('LABEL') !== 'seed') throw Error('missing seed');
    `;
    for (const event of ['BC', 'AC'])
      f.rows.scripts.push({
        id: event,
        name: event,
        event,
        phase: '',
        attributes: {},
        text: readSeed + (event === 'BC' ? 'instance.commit();' : ''),
      });
    store.saveApplication(id, 1, f.definition);
    store.applyApplication(id, 2, f.document.id);
    const origin = 'http://localhost';
    const app = createApp(store, [origin], { devSkipLogin: true });
    const cookie = 'xtea-runtime=' + randomUUID();
    const tab = randomUUID();
    const headers = { origin, cookie, 'content-type': 'application/json', 'x-xtea-tab': tab };
    const base = origin + '/api/projects/' + id + '/execute/';
    const launch = await app.request(base + edit.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: { ID: 'N001', INSTANCE_MODE: 'INQ' },
      }),
    });
    const waiting = await launch.json();
    expect(waiting.status, waiting.error).toBe('waiting');
    await app.request(base + 'runs/' + waiting.id, { method: 'DELETE', headers, body: '{}' });
    const sessions = (store as unknown as { sessions: Map<string, { id: string }> }).sessions;
    const runtime = [...sessions].find(([key]) => key.includes(tab))![1];
    const port = store.sessionWorkspaces.lookup(runtime.id)!.port;
    using observer = new DatabaseSync(join(root, id, 'data.sqlite3'));
    const table = quoteIdentifier(physicalTable(observer, f.document.id, f.rows.id));
    const setLabel = (value: string) =>
      observer.prepare(`UPDATE ${table} SET LABEL=? WHERE rtrim(ID)='N001'`).run(value);
    const real = port.commit.bind(port);
    const changed = new Set<string>();
    vi.spyOn(port, 'commit').mockImplementation((request) => {
      if (!changed.has(request.checkpointId)) {
        changed.add(request.checkpointId);
        setLabel('peer');
      }
      return real(request);
    });
    const attempt = randomUUID();
    const send = (checkpoint?: string, retryId = randomUUID(), sender = headers) =>
      app.request(base + edit.id + '/records', {
        method: 'POST',
        headers: {
          ...sender,
          'x-xtea-record-attempt': attempt,
          ...(checkpoint && {
            'x-xtea-record-checkpoint': checkpoint,
            'x-xtea-record-retry': retryId,
          }),
        },
        body: JSON.stringify({ definitionRevision: 2, values: { LABEL: 'numbered' } }),
      });
    const first = await send();
    expect(first.status, await first.clone().text()).toBe(409);
    const one = await first.json();
    expect(one).toMatchObject({ kind: 'checkpoint-conflict', checkpointId: expect.any(String) });
    const magnitude = () =>
      observer
        .prepare("SELECT count(*) AS n FROM xtea_app_history WHERE operation='number-reservation'")
        .get()!.n;
    expect(magnitude()).toBe(1);
    const size = sessions.size;
    expect(
      (await send(one.checkpointId, randomUUID(), { ...headers, 'x-xtea-tab': randomUUID() }))
        .status,
    ).toBe(409);
    expect(sessions.size).toBe(size);
    setLabel('seed');
    const retryOne = randomUUID();
    const second = await send(one.checkpointId, retryOne);
    expect(second.status, await second.clone().text()).toBe(409);
    const two = await second.json();
    expect(two).toMatchObject({ kind: 'checkpoint-conflict', checkpointId: expect.any(String) });
    expect(two.checkpointId).not.toBe(one.checkpointId);
    expect(magnitude()).toBe(2);
    expect((await send(one.checkpointId)).status).toBe(409);
    expect(await (await send(one.checkpointId, retryOne)).json()).toEqual(two);
    expect(await (await send()).json()).toEqual(one);
    expect(magnitude()).toBe(2);
    expect(
      observer.prepare(`SELECT LABEL FROM ${table} WHERE rtrim(ID)='N002'`).get(),
    ).toBeUndefined();
    setLabel('seed');
    const retryTwo = randomUUID();
    const done = await send(two.checkpointId, retryTwo);
    expect(done.status, await done.clone().text()).toBe(201);
    expect(await done.json()).toMatchObject({ record: { key: { ID: 'N002' } } });
    expect((await send(two.checkpointId, retryTwo)).status).toBe(201);
    expect(magnitude()).toBe(2);
    expect(observer.prepare(`SELECT LABEL FROM ${table} WHERE rtrim(ID)='N002'`).get()).toEqual({
      LABEL: 'numbered',
    });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('W1b bounded direct history refuses old attempts across eviction, Session end and apply', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  store.enableSessionWorkspaceRoots();
  const f = workspaceRootFixture(false);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.edit] }];
  const project = store.create({ name: 'Operation history' }).id;
  const origin = 'http://localhost';
  const base = `${origin}/api/projects/${project}/execute`;
  const headers = {
    origin,
    cookie: 'xtea-runtime=' + randomUUID(),
    'x-xtea-tab': randomUUID(),
    'content-type': 'application/json',
  };
  try {
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const app = createApp(store, [origin], { devSkipLogin: true });
    const startId = randomUUID();
    const send = (attempt: string, key: string, revision = 1) =>
      app.request(`${base}/${f.edit}/records`, {
        method: 'POST',
        headers: { ...headers, 'x-xtea-record-attempt': attempt },
        body: JSON.stringify({
          definitionRevision: revision,
          values: { ...f.key, CODE: key, TITLE: 'fresh' },
        }),
      });
    const first = await send(startId, 'A');
    expect(first.status, await first.clone().text()).toBe(201);
    const record = (await first.json()).record;
    const remove = await app.request(`${base}/${f.edit}/records`, {
      method: 'DELETE',
      headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
      body: JSON.stringify({
        definitionRevision: 1,
        key: record.key,
        revision: record.revision,
        values: {},
      }),
    });
    expect(remove.status).toBe(200);
    for (let i = 0; i < 129; i++) {
      const next = await send(randomUUID(), String(i));
      expect(next.status, await next.clone().text()).toBe(201);
    }
    expect((await send(startId, 'A')).status).toBe(409);
    expect(
      (await app.request(base + '/session', { method: 'DELETE', headers, body: '{}' })).status,
    ).toBe(200);
    expect((await send(startId, 'A')).status).toBe(409);
    expect((await send(randomUUID(), 'current')).status).toBe(201);
    store.saveApplication(project, 1, f.definition);
    store.applyApplication(project, 2, f.document.id);
    expect((await send(startId, 'A', 2)).status).toBe(409);
    expect((await send(randomUUID(), 'new', 2)).status).toBe(201);
    expect((await send(randomUUID(), 'old', 1)).status).toBe(409);
    await setupOwner(root, 'owner', 'fixture secret password');
    const off = createLegacyApp(new ProjectStore(root), [origin]);
    const ownerLogin = await off.request(origin + '/api/auth/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'owner', password: 'fixture secret password' }),
    });
    expect(ownerLogin.status).toBe(200);
    const missing = await off.request(base + '/runs/' + randomUUID() + '/checkpoint/retry', {
      method: 'POST',
      headers: {
        ...headers,
        cookie: ownerLogin.headers.get('set-cookie')!.split(';')[0]! + '; ' + headers.cookie,
      },
      body: '{}',
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'APIが見つかりません。' });
    new ProjectUsers(root).create(
      project,
      profile('alice'),
      await createStrongCredential('fixture password'),
    );
    const login = await off.request(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project, id: 'alice', password: 'fixture password' }),
    });
    expect(login.status).toBe(200);
    const runtimeMissing = await off.request(base + '/runs/' + randomUUID() + '/checkpoint/retry', {
      method: 'POST',
      headers: {
        ...headers,
        cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'x-xtea-runtime-lifetime': (await login.json()).runtimeLifetime,
      },
      body: '{}',
    });
    expect(runtimeMissing.status).toBe(404);
    expect(await runtimeMissing.json()).toEqual({ error: 'この操作は許可されていません。' });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

const clientOf = (key: string) => `xtea-auth:${key}:xtea-tab:${randomUUID()}:${randomUUID()}`;
async function fixture() {
  const root = scratch(),
    store = new ProjectStore(root);
  const f = rowAdditionFixture('ScopedReference');
  const fn = f.document.functions.find(
    (item) => item.table === f.source.id && item.type === 'XF200',
  )!;
  const list = newFunction('ScopedReference_List', f.source, 'XF100');
  f.document.functions.push(list);
  f.child.scripts[0]!.text =
    "var d=session.getInputDialog();d.addField('Answer','KANJI');d.request('Borrowed child');instance.returnMap.put('RETURN_CODE','01');";
  f.document.attributes.SystemPassword = 'private-secret-value';
  f.dictionary.attributes.DBPassword = 'private-secret-value';
  f.dictionary.fields[1]!.description = 'private-secret-value';
  f.dictionary.fields[1]!.attributes.Private = 'do-not-copy';
  f.dictionary.scripts.push({
    id: 'secret',
    name: 'secret',
    event: 'BR',
    phase: '',
    text: "var hidden='secret-script-body';",
    attributes: { Private: 'do-not-copy' },
  });
  f.document.menus = [
    { id: 'MAIN', name: 'Main', functions: [fn.id, list.id] },
    { id: 'OTHER', name: 'Other', functions: [f.edit.id] },
  ];
  const id = store.create({ name: 'Scoped reference' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    f.dictionary.id + '_CRUD',
    'create',
    {
      definitionRevision: 1,
      values: { STATE: 'Y', DESCRIPTION: 'business value' },
    },
    'owner',
  );
  const users = new ProjectUsers(root);
  users.create(id, profile('alice'), await createStrongCredential('correct password'));
  users.create(id, profile('bob', 'OTHER'), await createStrongCredential('correct password'));
  const sessions = new RuntimeSessions(store);
  let onResolve: () => void = () => {};
  store.registerAuthenticatedIdentity((key) => {
    onResolve();
    const identity = sessions.identityBySessionKey(key);
    return identity && { role: 'runtime', ...identity };
  });
  const aliceToken = (await sessions.login(id, 'alice', 'correct password'))!;
  const bobToken = (await sessions.login(id, 'bob', 'correct password'))!;
  const alice = sessions.resolve(aliceToken)!,
    bob = sessions.resolve(bobToken)!;
  const client = clientOf(alice.sessionKey),
    otherClient = clientOf(bob.sessionKey);
  const authority = new FunctionAuthority({
    identity: (key) => sessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
    run: (project, run, tab) => store.authorizationRun(project, run, tab),
  });
  store.registerExecutionFrameObserver((context) => {
    const sessionKey = /^xtea-auth:([0-9a-f]{64}):/.exec(context.client)?.[1];
    const principal = sessionKey
      ? sessions.authorizationBySessionKey(sessionKey)?.principal
      : undefined;
    return principal?.project === context.project
      ? authority.observeFrames(principal, context.project, context.client, context.executionId)
      : undefined;
  });
  return {
    root,
    store,
    f,
    fn,
    list,
    id,
    users,
    sessions,
    alice,
    bob,
    client,
    otherClient,
    service: new RuntimePresentationService(store, authority),
    authority,
    onResolve: (hook: () => void) => {
      onResolve = hook;
    },
  };
}

test.each(
  [false, true].flatMap((runtime) =>
    [false, true].flatMap((bypass) =>
      [
        'close',
        'evict',
        'commit',
        'conflict',
        'eof',
        ...(bypass
          ? []
          : [
              'history',
              'reclaim',
              'revoke',
              'shutdown',
              ...(runtime ? ['logout', 'retry-swap'] : []),
            ]),
      ].map((mode) => ({ runtime, bypass, mode })),
    ),
  ),
)(
  'W2 real list $mode (runtime=$runtime, bypass=$bypass)',
  async ({ runtime, bypass, mode }) => {
    const root = scratch(),
      store = new ProjectStore(root);
    const f = executionFixture('WorkspaceList');
    const list = newFunction('W2_LIST', f.table, 'XF100');
    const effects = { ...structuredClone(f.table), id: 'W2_EFFECT' };
    const write = (sql: string) =>
      `if(instance.createTableOperator(${JSON.stringify(sql)}).execute()!==1)throw Error('effect');`;
    const last = bypass ? 2 : 51;
    const conflictMode = ['conflict', 'revoke', 'shutdown', 'logout', 'retry-swap'].includes(mode);
    const commit = mode === 'commit' || conflictMode;
    const short = newFunction('W2_SHORT', f.table, 'XF100');
    short.attributes.InitialReadCount = '100';
    if (mode === 'history') {
      const history = newTable('W2_FILTERS', 'Filter history');
      history.fields = ['IDUSER', 'IDFUNCTION', 'IDFILTER', 'TXVALUE'].map((key) => ({
        ...newField(key, key),
        nullable: false,
      }));
      history.keys = [{ type: 'PK', fields: ['IDUSER', 'IDFUNCTION', 'IDFILTER'] }];
      f.document.tables.push(history);
      f.document.attributes.UserFilterValueTable = history.id;
      list.filters = [
        { source: f.table.id + '.NOTE', caption: 'Note', options: '', visible: true },
      ];
    }
    list.attributes.InitialReadCount = bypass ? '1' : '0';
    list.scripts = [
      {
        id: 'br',
        name: 'br',
        event: 'BR',
        phase: '',
        attributes: {},
        text: `
    var n=Number(session.getAttribute('W2_COUNT')||0)+1;
    session.setAttribute('W2_COUNT',String(n));
    if(n===1){${write("UPDATE W2_EFFECT SET NOTE='A' WHERE ID=1")}}
    if(n===${last}){
      ${
        mode === 'eof'
          ? `var a=instance.createTableOperator('Select','W2_EFFECT');a.addKeyValue('ID',1);if(!a.next() || a.getValueOf('NOTE')!=='A')throw Error('lost pending A');
        var duplicate=instance.createTableOperator('Insert','W2_EFFECT');duplicate.setValueOf('ID',1);duplicate.setValueOf('COUNT',1);if(duplicate.execute()!==-1)throw Error('expected statement rejection');
        session.setAttribute('W2_CONTINUED','yes');`
          : ''
      }
      ${mode === 'close' ? "if(instance.createTableOperator('Select','MISSING_TABLE')!==null)throw Error('not native null');" : ''}
      ${
        commit
          ? `try { instance.commit(); } catch(e) { session.setAttribute('W2_CATCH','yes');throw e; } finally { session.setAttribute('W2_FINALLY','yes'); }
        ${mode === 'retry-swap' ? '' : write('INSERT INTO W2_EFFECT (ID, "COUNT", NOTE) VALUES (3,3,\'B\')')}`
          : ''
      }
    }
  `,
      },
    ];
    f.root.scripts[0]!.text = `if(instance.parmMap.get('MODE')==='write'){${write('INSERT INTO W2_EFFECT (ID, "COUNT", NOTE) VALUES (4,4,\'other\')')}} instance.commit();`;
    f.document.functions.push(list, short);
    f.document.tables.push(effects);
    f.document.menus = [
      {
        id: 'MAIN',
        name: 'Main',
        functions: [list.id, f.root.id, short.id],
        options: [
          { functionId: list.id, index: '1' },
          { functionId: f.root.id, index: '2' },
          { functionId: short.id, index: '3' },
        ],
      },
    ];
    const definition = runtime
      ? (() => {
          const { bundle, sources } = importLegacyFiles({
            name: 'W2',
            files: [
              {
                name: 'w2.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
              },
            ],
          });
          return applicationFromLegacy(
            bundle,
            Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
          );
        })()
      : f.definition;
    const doc = definition.documents[0]!;
    doc.menus = f.document.menus;
    const project = store.create({ name: 'W2 real lists' }).id;
    store.saveApplication(project, 0, definition);
    store.applyApplication(project, 1, doc.id);
    const path = join(root, project, 'data.sqlite3');
    let mayRetry = false;
    let expectedClient = '';
    store.enableSessionWorkspaceRoots(
      ({ client, functionId }) => mayRetry && client === expectedClient && functionId === list.id,
    );
    const sessions = new RuntimeSessions(store);
    try {
      using observer = new DatabaseSync(path);
      const data = quoteIdentifier(physicalTable(observer, doc.id, f.table.id));
      const effect = quoteIdentifier(physicalTable(observer, doc.id, effects.id));
      for (let n = 1; n <= (conflictMode ? (bypass ? 3 : 101) : last); n++)
        observer
          .prepare(`INSERT INTO ${data} (ID,"COUNT",NOTE) VALUES (?,?,?)`)
          .run(n, n, 'row' + n);
      observer.exec(`INSERT INTO ${effect} (ID,"COUNT",NOTE) VALUES (1,1,'P'),(2,2,'X')`);
      const snapshot = (db: DatabaseSync) => ({
        rows: db
          .prepare(`SELECT NOTE FROM ${effect} ORDER BY ID`)
          .all()
          .map(({ NOTE }) => NOTE),
        audit: db
          .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY rowid')
          .all()
          .map(({ operation, before_json, after_json }) => ({
            operation,
            before: JSON.parse(String(before_json)),
            after: JSON.parse(String(after_json)),
          })),
        versions: db
          .prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key')
          .all(),
      });
      const durable = snapshot(observer);
      const origin = 'http://localhost';
      const users = new ProjectUsers(root);
      if (runtime)
        users.create(project, profile('alice'), await createStrongCredential('fixture password'));
      else await setupOwner(root, 'owner', 'fixture password');
      const app = createApp(store, [origin], { runtimeSessions: sessions });
      const json = (body: object, headers: Record<string, string> = {}) => ({
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const login = await app.request(
        origin + '/api/auth/' + (runtime ? 'runtime/login' : 'login'),
        json({
          ...(runtime ? { project } : {}),
          id: runtime ? 'alice' : 'owner',
          password: 'fixture password',
        }),
      );
      expect(login.status, await login.clone().text()).toBe(200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const namespace = () => ({
        cookie: cookie + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
      });
      const headers: Record<string, string> = namespace(),
        other: Record<string, string> = namespace();
      if (runtime)
        headers['x-xtea-runtime-lifetime'] = other['x-xtea-runtime-lifetime'] = (
          await login.json()
        ).runtimeLifetime;
      const scope = vi.spyOn(store, 'applicationWorkspaceList');
      const search = randomUUID();
      const base = `${origin}/api/projects/${project}/execute/`;
      let checkpointId = '';
      const get = (
        operation: string,
        suffix = '',
        retry?: string,
        from = headers,
        refresh = search,
        method = 'GET',
      ) =>
        app.request(`${base}${list.id}/records?refresh=${refresh}${suffix}`, {
          method,
          headers: {
            ...from,
            origin,
            'x-xtea-list-operation': operation,
            ...(retry
              ? { 'x-xtea-list-retry': retry, 'x-xtea-list-checkpoint': checkpointId }
              : {}),
          },
        });
      const pref =
        mode === 'history'
          ? '&remember=true&filters=' + encodeURIComponent(JSON.stringify({ '0': 'row1' }))
          : '';
      // Owner HEAD actually makes the first read. The following GET uses the
      // same attempt to retrieve the otherwise suppressed page without replaying BR.
      const head = await get(
        mode === 'history' ? 'remember' : 'first',
        pref,
        undefined,
        headers,
        search,
        'HEAD',
      );
      expect(head.status).toBe(runtime ? 403 : 200);
      expect(await head.text()).toBe('');
      if (runtime) expect(scope).not.toHaveBeenCalled();
      else expect(scope).toHaveBeenCalledOnce();
      expect(snapshot(observer)).toEqual(durable);
      if (mode === 'history') {
        const remembered = await get('remember', pref);
        expect(remembered.status, await remembered.clone().text()).toBe(200);
        const preference = () => {
          using db = new DatabaseSync(path + '.filters', { readOnly: true });
          return db
            .prepare(
              `SELECT user,function,source,value FROM ${runtime ? 'filter_values' : 'owner_filter_values'}`,
            )
            .all();
        };
        const saved = [
          {
            user: runtime ? 'alice' : 'owner',
            function: list.id,
            source: f.table.id + '.NOTE',
            value: 'row1',
          },
        ];
        expect(preference()).toEqual(saved);
        const client = scope.mock.calls.at(-1)![1];
        const workspace = store.sessionWorkspaces.lookup(
          store.activeApplication(project, client).session.id,
        )!;
        const loan = workspace.port.borrow({
          session: workspace.coordinator.session,
          ownerId: randomUUID(),
        });
        if (loan.kind !== 'borrowed') throw Error('Expected pending history workspace');
        try {
          const pending = snapshot(loan.borrow.view);
          expect(pending.rows).toEqual(['A', 'X']);
          expect(pending.audit).toHaveLength(1);
          expect(pending.versions).toHaveLength(1);
          expect(
            observer.prepare('SELECT COUNT(*) AS n FROM xtea_workspace_receipts').get()?.n,
          ).toBe(0);
        } finally {
          expect(workspace.port.returnBorrow(loan.borrow).kind).toBe('returned');
        }
        expect(
          (await get('bad', '&remember=true&filters=not-json', undefined, headers, randomUUID()))
            .status,
        ).not.toBe(200);
        expect(preference()).toEqual(saved);
        const reopened = await get('open', '', undefined, headers, randomUUID());
        expect(reopened.status, await reopened.clone().text()).toBe(200);
        expect(await reopened.json()).toMatchObject({ filterDefaults: { '0': 'row1' } });
        expect(snapshot(observer)).toEqual(durable);
        return;
      }
      const first = await get('first');
      expect(first.status, await first.clone().text()).toBe(200);
      expect(await first.json()).toMatchObject({
        hasMore: true,
        readCount: last - 1,
        records: Array(last - 1).fill(expect.any(Object)),
      });
      expectedClient = scope.mock.calls[0]![1];
      expect(snapshot(observer)).toEqual(durable);
      const id = store.activeApplication(project, expectedClient).session.id;
      const entry = store.sessionWorkspaces.lookup(id)!;
      const privateImage = () => {
        const loan = entry.port.borrow({
          session: entry.coordinator.session,
          ownerId: randomUUID(),
        });
        if (loan.kind !== 'borrowed')
          throw Error('Expected diagnostic borrow: ' + JSON.stringify(loan));
        try {
          return snapshot(loan.borrow.view as unknown as DatabaseSync);
        } finally {
          expect(entry.port.returnBorrow(loan.borrow).kind).toBe('returned');
        }
      };
      const a = privateImage();
      expect(a).toEqual({
        rows: ['A', 'X'],
        audit: [
          {
            operation: 'operator-update',
            before: expect.objectContaining({
              rows: [expect.objectContaining({ ID: '1', NOTE: 'P' })],
            }),
            after: expect.objectContaining({
              rows: [expect.objectContaining({ ID: '1', NOTE: 'A' })],
            }),
          },
        ],
        versions: [{ record_key: '["1"]', token: expect.any(String) }],
      });
      const receipts = () =>
        observer
          .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
          .all()
          .map(({ body }) => JSON.parse(String(body)));
      expect(receipts()).toEqual([]);
      const suffix = `&more=true&offset=${last - 1}`;
      expect((await get('stale', '&more=true&offset=0')).status).toBe(409);
      expect((await get('first', suffix)).status).toBe(409);
      expect(privateImage()).toEqual(a);
      expect((await get('next', suffix, undefined, other)).status).toBe(409);
      const rootStart = (from: Record<string, string>, MODE?: string) =>
        app.request(
          base + f.root.id + '/start',
          json(
            { requestId: randomUUID(), definitionRevision: 1, parameters: MODE ? { MODE } : {} },
            from,
          ),
        );
      if (mode === 'evict') {
        store.evictWorkspaceList(project, expectedClient);
        expect((await get('next', suffix)).status).toBe(409);
        expect(privateImage()).toEqual(a);
        const end = await rootStart(headers);
        expect(end.status, await end.clone().text()).toBe(200);
        expect(await end.json()).toMatchObject({ status: 'completed' });
        expect(snapshot(observer)).toEqual(a);
        expect(receipts()).toMatchObject([{ reason: 'explicit', auditRows: 1 }]);
        return;
      }
      if (conflictMode) observer.exec(`UPDATE ${effect} SET NOTE='changed' WHERE ID=2`);
      if (mode === 'close') {
        const otherWrite = await rootStart(other, 'write');
        expect(otherWrite.status, await otherWrite.clone().text()).toBe(200);
        const state = await otherWrite.json();
        expect(state.status, JSON.stringify(state)).toBe('completed');
        expect(snapshot(observer).rows).toEqual(['P', 'X', 'other']);
      }
      let second = await get('next', suffix);
      if (mode === 'close') {
        expect(second.status, await second.clone().text()).toBe(409);
        expect(await second.json()).toMatchObject({ kind: 'closed' });
        expect(privateImage()).toEqual(snapshot(observer));
        expect(receipts()).toMatchObject([{ reason: 'explicit', auditRows: 1 }]);
        return;
      }
      if (conflictMode) {
        expect(second.status, await second.clone().text()).toBe(409);
        const conflict = await second.json();
        expect(conflict).toMatchObject({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
        });
        expect(conflict).not.toHaveProperty('records');
        checkpointId = randomUUID();
        expect((await get('next', suffix, 'wrong-checkpoint')).status).toBe(409);
        checkpointId = conflict.checkpointId;
        expect(privateImage()).toEqual(a);
        expect(runtimeSession(entry.view).attributes).toMatchObject({ W2_COUNT: String(last) });
        expect(runtimeSession(entry.view).attributes).not.toHaveProperty('W2_FINALLY');
        expect(runtimeSession(entry.view).attributes).not.toHaveProperty('W2_CATCH');
        expect(await (await get('next', suffix)).json()).toEqual(conflict);
        expect((await get('next', suffix, 'denied')).status).toBe(401);
        expect((await get('next', suffix, 'foreign', other)).status).toBe(409);
        expect(snapshot(observer)).toEqual({ ...durable, rows: ['P', 'changed'] });
        expect(receipts()).toEqual([]);
        if (mode === 'logout') {
          const logout = (body: object) =>
            app.request(origin + '/api/auth/logout', json(body, headers));
          const before = privateImage();
          const existing = receipts();
          expect(await (await logout({})).json()).toMatchObject({
            logout: { sessions: [{ status: 'busy' }] },
          });
          expect((await get('next', suffix, randomUUID())).status).toBe(409);
          const dispose = vi.spyOn(OwnedListInvocation.prototype, 'disposeWorkspace');
          try {
            expect(await (await logout({ releaseBusy: true })).json()).toMatchObject({
              released: 1,
            });
            expect(dispose).toHaveBeenCalledOnce();
            const loan = entry.coordinator.borrow(randomUUID());
            if (loan.kind !== 'owned') throw new Error('Conflicted list borrow was not returned');
            try {
              expect(entry.coordinator.manual(loan.owner, snapshot)).toEqual(before);
            } finally {
              expect(entry.coordinator.retire(loan.owner).kind).toBe('returned');
            }
            expect(receipts()).toEqual(existing);
            expect(snapshot(observer)).toEqual({ ...durable, rows: ['P', 'changed'] });
            observer.exec(`UPDATE ${effect} SET NOTE='X' WHERE ID=2`);
            expect((await logout({ retryId: randomUUID() })).status).toBe(200);
          } finally {
            dispose.mockRestore();
          }
          return;
        }
        if (mode === 'revoke' || mode === 'shutdown') {
          let unblock!: () => void, entered!: () => void;
          const hold = new Promise<void>((resolve) => {
            unblock = resolve;
          });
          const disposing = new Promise<void>((resolve) => {
            entered = resolve;
          });
          const dispose = OwnedListInvocation.prototype.disposeWorkspace;
          const reader = vi
            .spyOn(OwnedListInvocation.prototype, 'disposeWorkspace')
            .mockImplementationOnce(async function (this: OwnedListInvocation) {
              entered();
              await hold;
              await dispose.call(this);
            });
          const otherDrain = vi
            .spyOn(
              store as unknown as { closeWorkspaceDirectRecords(): Promise<void> },
              'closeWorkspaceDirectRecords',
            )
            .mockRejectedValueOnce(Error('other drain failed'));
          const teardown = (
            mode === 'shutdown'
              ? store.closeExecutions()
              : store.revokeAuthenticatedSession(expectedClient.split(':')[1]!)
          ).catch((error) => error);
          try {
            await disposing;
            expect(store.sessionWorkspaces.lookup(id)).toBe(entry);
            expect(await (await get('next', suffix)).json()).not.toHaveProperty('records');
            expect(store.sessionWorkspaces.lookup(id)).toBe(entry);
          } finally {
            unblock();
            await teardown;
            reader.mockRestore();
            otherDrain.mockRestore();
          }
          expect(await teardown).toBeInstanceOf(Error);
          expect(store.sessionWorkspaces.lookup(id)).toBeUndefined();
          expect(snapshot(observer)).toEqual({ ...durable, rows: ['P', 'changed'] });
          expect(receipts()).toEqual([]);
          return;
        }
        if (mode === 'retry-swap') expect((await rootStart(headers)).status).toBe(409);
        // The real port validates against the exact committed baseline on retry.
        mayRetry = true;
        expect(await (await get('next', suffix, 'still-conflicted')).json()).toEqual(conflict);
        observer.exec(`UPDATE ${effect} SET NOTE='X' WHERE ID=2`);
        let release!: () => void, reached!: () => void;
        const hold = new Promise<void>((done) => {
          release = done;
        });
        const resumed = new Promise<void>((done) => {
          reached = done;
        });
        const evaluate = RuleExecution.prototype.evaluateAsync;
        const after = vi
          .spyOn(RuleExecution.prototype, 'evaluateAsync')
          .mockImplementation(async function (this: RuleExecution, ...args) {
            const result = await evaluate.apply(this, args);
            if (
              args[1].id === list.id &&
              runtimeSession(entry.view).attributes.W2_FINALLY === 'yes'
            ) {
              reached();
              await hold;
            }
            return result;
          });
        const resolving = Promise.resolve(get('next', suffix, 'resolved'));
        try {
          await Promise.race([
            resumed,
            resolving.then(() => {
              throw Error('retry did not resume the held rule');
            }),
          ]);
          expect(await (await get('next', suffix)).json()).toEqual(conflict);
          expect(await (await get('next', suffix, 'still-conflicted')).json()).toEqual(conflict);
          expect(receipts()).toHaveLength(1);
        } finally {
          release();
          second = await resolving;
          after.mockRestore();
        }
        const heldPage = await second.clone().json();
        if (mode === 'retry-swap') {
          const lastPage = await get('tail', '&more=true&offset=100');
          expect(lastPage.status, await lastPage.clone().text()).toBe(200);
          expect(await lastPage.json()).toMatchObject({ hasMore: false });
          // A peer receipt forces an actual new reader for the same search.
          expect(await (await rootStart(other, 'write')).json()).toMatchObject({
            status: 'completed',
            commits: 1,
          });
          const rules = vi.spyOn(RuleExecution.prototype, 'evaluateAsync');
          const checkpoints = vi.spyOn(entry.port, 'commit');
          try {
            const fresh = await get('fresh');
            expect(fresh.status, await fresh.clone().text()).toBe(200);
            expect(rules).toHaveBeenCalled();
            rules.mockClear();
            expect(checkpoints).not.toHaveBeenCalled();
            const afterSwap = snapshot(observer);
            const committed = receipts();
            expect((await get('next', suffix, 'resolved', other)).status).toBe(409);
            expect((await get('wrong-operation', suffix, 'resolved')).status).toBe(409);
            expect((await get('next', '&more=true&offset=49', 'resolved')).status).toBe(409);
            mayRetry = false;
            expect((await get('next', suffix, 'resolved')).status).toBe(401);
            mayRetry = true;
            const resend = await get('next', suffix, 'resolved');
            expect(resend.status, await resend.clone().text()).toBe(200);
            expect(await resend.json()).toEqual(heldPage);
            expect(rules).not.toHaveBeenCalled();
            expect(checkpoints).not.toHaveBeenCalled();
            expect(snapshot(observer)).toEqual(afterSwap);
            expect(receipts()).toEqual(committed);
          } finally {
            rules.mockRestore();
            checkpoints.mockRestore();
          }
          return;
        }
        let releaseLater!: () => void, reachedLater!: () => void;
        const laterHold = new Promise<void>((done) => {
          releaseLater = done;
        });
        const laterEntered = new Promise<void>((done) => {
          reachedLater = done;
        });
        const laterSpy = vi
          .spyOn(RuleExecution.prototype, 'evaluateAsync')
          .mockImplementationOnce(async function (this: RuleExecution, ...args) {
            reachedLater();
            await laterHold;
            return evaluate.apply(this, args);
          });
        const later = Promise.resolve(get('later', `&more=true&offset=${bypass ? 2 : 100}`));
        try {
          await Promise.race([
            laterEntered,
            later.then(() => {
              throw Error('later window was not held');
            }),
          ]);
          expect(await (await get('next', suffix, 'resolved')).json()).toEqual(heldPage);
          expect(receipts()).toHaveLength(1);
        } finally {
          releaseLater();
          await later;
          laterSpy.mockRestore();
        }
        expect((await later).status).toBe(200);
      }
      expect(second.status, await second.clone().text()).toBe(200);
      const page = await second.json();
      expect(page).toMatchObject({ hasMore: mode === 'conflict' });
      expect(await (await get('next', suffix)).json()).toEqual(page);
      if (mode === 'eof' || mode === 'reclaim') {
        expect(privateImage()).toEqual(a);
        expect(snapshot(observer)).toEqual(durable);
        expect(receipts()).toEqual([]);
        if (mode === 'eof') {
          expect(runtimeSession(entry.view).attributes.W2_CONTINUED).toBe('yes');
          const feedback = await app.request(base + 'host-feedback', {
            headers: { ...headers, origin },
          });
          expect(await feedback.text()).toMatch(/primary-key.*診断/);
        } else {
          for (let i = 0; i < 8; i++) {
            const fill = await app.request(base + short.id + '/records', {
              headers: { ...headers, 'x-xtea-tab': randomUUID(), origin },
            });
            expect(fill.status, await fill.clone().text()).toBe(200);
          }
          expect((await get('old', suffix)).status).toBe(409);
          expect(privateImage()).toEqual(a);
          const fresh: Record<string, string> = namespace();
          if (runtime) fresh['x-xtea-runtime-lifetime'] = headers['x-xtea-runtime-lifetime']!;
          for (const fn of [short.id, list.id]) {
            const response = await app.request(base + fn + '/records', {
              headers: { ...fresh, origin },
            });
            expect(response.status, await response.clone().text()).toBe(200);
          }
        }
        const end = await rootStart(headers);
        expect(await end.json()).toMatchObject({ status: 'completed' });
        expect(snapshot(observer)).toEqual(a);
        expect(receipts()).toMatchObject([{ reason: 'explicit', auditRows: 1 }]);
        return;
      }
      if (mode === 'conflict')
        expect(await (await get('next', suffix, 'resolved')).json()).toEqual(page);
      expect(snapshot(observer)).toEqual(a);
      const pending = privateImage();
      expect(pending.rows).toEqual(['A', 'X', 'B']);
      expect(pending.audit.map(({ operation }) => operation)).toEqual([
        'operator-update',
        'operator-insert',
      ]);
      expect(pending.versions).toHaveLength(2);
      expect(receipts()).toMatchObject([{ reason: 'explicit', auditRows: 1 }]);
      const end = await rootStart(headers);
      expect(end.status, await end.clone().text()).toBe(200);
      expect(await end.json()).toMatchObject({ status: 'completed' });
      expect(snapshot(observer)).toEqual(pending);
      expect(receipts()).toMatchObject([
        { reason: 'explicit', auditRows: 1 },
        { reason: 'explicit', auditRows: 1 },
      ]);
    } finally {
      await store.closeExecutions();
      sessions.closeRecovery();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['PUT', 'DELETE'])(
  'granted runtime can cancel its parked direct record %s and continue',
  async (method) => {
    const root = scratch();
    const store = new ProjectStore(root);
    try {
      store.enableSessionWorkspaceRoots();
      const f = workspaceRootFixture(false);
      f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.edit, f.read] }];
      const project = store.create({ name: 'Direct record cancellation' }).id;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      store.writeApplicationRecord(project, f.edit, 'create', {
        definitionRevision: 1,
        values: { ...f.key, TITLE: 'seed' },
      });
      await setupOwner(root, 'owner', 'fixture secret password');
      new ProjectUsers(root).create(
        project,
        profile('alice'),
        await createStrongCredential('fixture password'),
      );
      const app = createApp(store, ['http://localhost']);
      const send = (url: string, body: object, headers = {}, verb = 'POST') =>
        app.request('http://localhost' + url, {
          method: verb,
          headers: { origin: 'http://localhost', 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
      const login = await send('/api/auth/runtime/login', {
        project,
        id: 'alice',
        password: 'fixture password',
      });
      expect(login.status).toBe(200);
      const lifetime = (await login.json()).runtimeLifetime;
      const caller = {
        cookie: login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': lifetime,
      };
      const peer = { ...caller, 'x-xtea-tab': randomUUID() };
      const base = `/api/projects/${project}/execute/`;
      const record = base + f.edit;
      const read = async (headers: typeof caller) => {
        const response = await send(record + '/record', f.key, headers);
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      };
      const stale = await read(caller);
      const before = await read(peer);
      const write = (
        verb: string,
        revision: string,
        title: string,
        attempt: string,
        headers = caller,
      ) =>
        send(
          record + '/records',
          { definitionRevision: 1, key: f.key, revision, values: { TITLE: title } },
          { ...headers, 'x-xtea-record-attempt': attempt },
          verb,
        );
      const winner = await write('PUT', before.revision, 'winner', randomUUID(), peer);
      expect(winner.status, await winner.clone().text()).toBe(200);
      using db = openDatabase(join(root, project, 'data.sqlite3'), true);
      const receipts = () =>
        db.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
      const checkpointReceipts = receipts();
      expect(checkpointReceipts).toHaveLength(1);
      const attemptId = randomUUID();
      const original = () => write(method, stale.revision, 'discard me', attemptId);
      const response = await original();
      expect(response.status, await response.clone().text()).toBe(409);
      const conflict = await response.json();
      expect(conflict).toMatchObject({
        kind: 'checkpoint-conflict',
        checkpointId: expect.any(String),
      });
      const cancel = (headers: typeof caller, checkpointId = conflict.checkpointId) =>
        send(record + '/record/cancel', { attemptId, checkpointId }, headers);
      expect((await cancel(peer)).status).toBe(404);
      expect((await cancel(caller, randomUUID())).status).toBe(404);
      expect(await (await original()).json()).toEqual(conflict);
      const launch = () =>
        send(
          base + f.read + '/start',
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          },
          caller,
        );
      expect((await launch()).status).toBe(409);
      for (let delivery = 0; delivery < 2; delivery++) {
        const cancelled = await cancel(caller);
        expect(cancelled.status, await cancelled.clone().text()).toBe(200);
        expect(await cancelled.json()).toEqual({ cancelled: true });
      }
      expect(await (await original()).json()).toEqual(conflict);
      const resumed = await launch();
      expect(resumed.status, await resumed.clone().text()).toBe(200);
      expect(await resumed.json()).toMatchObject({ status: 'completed', commits: 0 });
      expect((await read(peer)).values[f.header.table + '.TITLE']).toBe('winner');
      expect(receipts()).toEqual(checkpointReceipts);
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([
  ['explicit', false, false],
  ['explicit', true, false],
  ['automatic', false, false],
  ['automatic', true, false],
  ['create', false, false],
  ['create', true, false],
  ['update', false, false],
  ['update', true, false],
  ['delete', false, false],
  ['delete', true, false],
  ['explicit', false, true],
] as const)(
  'W1b real %s conflict (imported=%s, rebase fault=%s)',
  async (kind, imported, failRebase) => {
    const root = scratch();
    let resolutionGranted = false;
    const f = workspaceRootFixture(imported, ({ child, table }) => {
      for (const event of ['BC', 'AC', 'BU', 'AU', 'BD', 'AD'])
        table.scripts.push({
          id: event,
          name: event,
          event,
          phase: '',
          attributes: {},
          text: `session.setAttribute('trace',String(session.getAttribute('trace')||'')+'${event} ');
            ${kind === 'update' && event === 'BU' ? `if (${table.id}_TITLE.value==='A') { try { const op=instance.createTableOperator('Select','${table.id}'); op.addWhere('TENANT IN (SELECT TENANT FROM ${table.id} ORDER BY 2)'); session.setAttribute('sqlResult',String(op.execute())); } catch(e) { session.setAttribute('sqlResult',String(e)); } }` : ''}`,
        });
      child.scripts[0]!.text = child.scripts[0]!.text.replace(
        "if(mode==='commit') instance.commit();",
        `if(mode==='commit') {
        instance.setStatusMessage('before checkpoint');
        try { instance.commit(); instance.setStatusMessage('after checkpoint'); }
        catch(e) { instance.setStatusMessage('guest catch'); }
        finally { instance.setStatusMessage('guest finally'); }
      }`,
      );
      if (kind === 'explicit' && imported)
        child.scripts[0]!.text += `if(mode==='commit') { instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A'); instance.parmMap.put('INSTANCE_MODE','INQ'); session.executeFunction('WorkspaceRoot_PROJECT_EDIT',instance.parmMap); }`;
    });
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.writer, f.read, f.edit] }];
    const seed = new ProjectStore(root);
    const project = seed.create({ name: 'Retained merge' }).id;
    seed.saveApplication(project, 0, f.definition);
    seed.applyApplication(project, 1, f.document.id);
    for (const CODE of ['A', 'X'])
      seed.writeApplicationRecord(project, f.edit, 'create', {
        definitionRevision: 1,
        values: { ...f.key, CODE, TITLE: 'seed ' + CODE },
      });
    await seed.closeExecutions();
    const store = new ProjectStore(root);
    store.enableSessionWorkspaceRoots(
      ({ project: id, functionId }) =>
        resolutionGranted &&
        id === project &&
        functionId === (kind === 'explicit' ? f.read : f.edit),
    );
    const origin = 'http://localhost';
    const path = join(root, project, 'data.sqlite3');
    try {
      await setupOwner(root, 'owner', 'fixture secret password');
      const users = new ProjectUsers(root);
      users.create(project, profile('alice'), await createStrongCredential('fixture password'));
      const app = createApp(store, [origin]);
      const post = (body: object, headers: Record<string, string> = {}) => ({
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const owner = await app.request(
        origin + '/api/auth/login',
        post({ id: 'owner', password: 'fixture secret password' }),
      );
      expect(owner.status).toBe(200);
      const ownerHeaders = {
        cookie: owner.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
      };
      const login = await app.request(
        origin + '/api/auth/runtime/login',
        post({ project, id: 'alice', password: 'fixture password' }),
      );
      expect(login.status).toBe(200);
      const runtimeHeaders = {
        cookie: login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': (await login.json()).runtimeLifetime as string,
      };
      const headers = imported ? runtimeHeaders : ownerHeaders;
      const foreign = { ...headers, 'x-xtea-tab': randomUUID() };
      const base = origin + '/api/projects/' + project + '/execute/';
      const launch = (fn: string, parameters = {}, requestId = randomUUID()) =>
        app.request(
          base + fn + '/start',
          post({ requestId, definitionRevision: 1, parameters }, headers),
        );
      const notices = async () => {
        const reply = await app.request(base + 'host-feedback', {
          headers: { origin, ...headers },
        });
        expect(reply.status).toBe(200);
        return (await reply.json()).entries;
      };
      const stateOf = async (result: Response): Promise<ExecutionState> => {
        expect(result.status, await result.clone().text()).toBe(200);
        return result.json();
      };
      using observer = new DatabaseSync(path);
      const name = quoteIdentifier(physicalTable(observer, f.document.id, f.header.table));
      const image = (db: DatabaseSync) => ({
        rows: db.prepare(`SELECT rtrim(CODE) AS CODE,TITLE FROM ${name} ORDER BY CODE`).all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      });
      const receipts = () =>
        observer
          .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
          .all()
          .map(({ body }) => JSON.parse(String(body)));
      const direct = kind !== 'explicit' && kind !== 'automatic';
      const attempt = randomUUID();
      let directCheckpoint: string | undefined;
      let sendDirect:
        | ((retry?: string, sender?: typeof headers) => Promise<Response> | Response)
        | undefined;
      let dispatch: () => Promise<Response> | Response;
      if (direct) {
        expect(await stateOf(await launch(f.read))).toMatchObject({ status: 'completed' });
        const before = store.applicationRecord(project, f.edit, f.key, 'fixture-B');
        const data: RecordWrite = {
          definitionRevision: 1,
          ...(kind === 'create'
            ? { values: { ...f.key, CODE: 'C', TITLE: 'new' } }
            : {
                key: f.key,
                revision: before.revision,
                values: kind === 'update' ? { TITLE: 'A' } : {},
              }),
        };
        sendDirect = (retry, sender = headers) =>
          app.request(base + f.edit + '/records', {
            ...post(data, {
              ...sender,
              'x-xtea-record-attempt': attempt,
              ...(retry
                ? { 'x-xtea-record-retry': retry, 'x-xtea-record-checkpoint': directCheckpoint! }
                : {}),
            }),
            method: kind === 'delete' ? 'DELETE' : kind === 'update' ? 'PUT' : 'POST',
          });
        dispatch = () => sendDirect!();
      } else if (kind === 'explicit') {
        const written = await stateOf(await launch(f.writer));
        expect(written, JSON.stringify(written)).toMatchObject({
          status: 'completed',
          commits: 0,
        });
        const requestId = randomUUID();
        dispatch = () => launch(f.read, { MODE: 'commit' }, requestId);
      } else {
        const wait = await stateOf(await launch(f.edit, { ...f.key, INSTANCE_MODE: 'EDIT' }));
        expect(wait, JSON.stringify(wait)).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'record' } },
        });
        dispatch = () =>
          app.request(
            base + 'runs/' + wait.id + '/reply',
            post(
              {
                stepId: wait.pending!.stepId,
                action: 'save',
                values: { [f.header.table + '.TITLE']: 'A' },
              },
              headers,
            ),
          );
      }
      const cache = (
        store as unknown as {
          sessions: Map<string, { id: string; attributes: Record<string, string> }>;
        }
      ).sessions;
      const session = [...cache.values()][0]!;
      const attributes = () => [...cache.values()].find(({ id }) => id === session.id)?.attributes;
      const traceOf = () => attributes()?.trace;
      const registration = store.sessionWorkspaces.lookup(session.id)!;
      const commit = registration.port.commit.bind(registration.port);
      const privateImages: ReturnType<typeof image>[] = [];
      const conflicts: string[] = [];
      vi.spyOn(registration.port, 'commit').mockImplementation((request) => {
        if (request.session.sessionId === session.id) privateImages.push(image(registration.view));
        const result = commit(request);
        if (result.kind === 'merge-conflict') conflicts.push(result.reason);
        return result;
      });
      const rewind = vi.spyOn(registration.port, 'rewind');
      const initial = image(observer);
      // B commits after A captured its baseline. On the automatic path use a
      // different key, so the draft's offered row itself has not changed.
      const target = kind === 'explicit' ? 'A' : 'X';
      const key = { ...f.key, CODE: target };
      const rawBaseline = observer
        .prepare(`SELECT * FROM ${name} WHERE rtrim(CODE)=?`)
        .get(target)!;
      const prior = store.applicationRecord(project, f.edit, key, 'fixture-B');
      const b = await app.request(base + f.edit + '/records', {
        ...post(
          {
            definitionRevision: 1,
            key,
            revision: prior.revision,
            values: { TITLE: 'changed by B' },
          },
          {
            ...foreign,
            'x-xtea-record-attempt': randomUUID(),
          },
        ),
        method: 'PUT',
      });
      expect(b.status, await b.clone().text()).toBe(200);
      const outside = image(observer);
      const bReceipts = receipts();
      expect(bReceipts).toMatchObject([{ changedRows: 1, auditRows: 1 }]);
      const first = await dispatch();
      const conflictStatus = kind === 'explicit' ? 200 : 409;
      expect(first.status, await first.clone().text()).toBe(conflictStatus);
      const conflict: ExecutionState & { checkpointId?: string } = await first.json();
      const retained = async () =>
        stateOf(
          await app.request(base + 'runs/' + conflict.id, { headers: { origin, ...headers } }),
        );
      if (direct) {
        directCheckpoint = conflict.checkpointId;
        expect(
          directCheckpoint,
          JSON.stringify({ conflict, attributes: attributes(), notices: await notices() }),
        ).toEqual(expect.stringMatching(/^[a-f0-9-]{36}$/));
        expect(conflict).toMatchObject({ kind: 'checkpoint-conflict' });
        expect(conflict).not.toHaveProperty('record');
        expect(conflict).not.toHaveProperty('deleted');
      } else
        expect(conflict).toMatchObject({
          status: 'waiting',
          commits: 0,
          checkpointConflict: { message: 'Not committed; pending work retained.' },
        });
      expect(conflict).not.toHaveProperty('result');
      if (!direct) {
        expect(await retained()).toEqual(conflict);
        expect(conflict.logs).not.toContain('guest catch');
        expect(conflict.logs).not.toContain('guest finally');
        expect(conflict.logs).not.toContain('after checkpoint');
      }
      expect(image(observer)).toEqual(outside);
      expect(receipts()).toEqual(bReceipts);
      expect(privateImages).toHaveLength(1);
      if (kind === 'create')
        expect(privateImages[0]?.rows).toContainEqual({ CODE: 'C', TITLE: 'new' });
      else if (kind === 'delete')
        expect(privateImages[0]?.rows).toEqual([{ CODE: 'X', TITLE: 'seed X' }]);
      else expect(privateImages[0]?.rows[0]).toEqual({ CODE: 'A', TITLE: 'A' });
      expect(privateImages[0]?.audit).toHaveLength(initial.audit.length + 1);
      expect(privateImages[0]?.versions).not.toEqual(initial.versions);
      const trace = kind === 'create' ? 'BCAC' : kind === 'delete' ? 'BDAD' : 'BUAU';
      if (direct) expect(traceOf()).toBe(trace);
      const diagnostic = kind === 'update' ? await notices() : undefined;
      if (diagnostic) {
        expect(attributes()?.sqlResult).toBe('-1');
        expect(diagnostic).toEqual([
          expect.objectContaining({
            message: expect.stringMatching(/position|TableOperator|ORDER BY/i),
          }),
        ]);
      }
      if (direct || kind === 'automatic') {
        const rowAudit = privateImages[0]!.audit.at(-1)!;
        const key = { ...f.key, CODE: kind === 'create' ? 'C' : 'A' };
        const version = privateImages[0]!.versions.find(
          (row) => row.record_key === JSON.stringify([key.TENANT, key.CODE]),
        )!;
        const previous = initial.versions.find((row) => row.record_key === version.record_key);
        expect(version).toEqual({
          document: f.document.id,
          table_id: f.header.table,
          record_key: JSON.stringify([key.TENANT, key.CODE]),
          token: expect.stringMatching(/^[a-f0-9-]{36}$/),
        });
        expect(version.token).not.toBe(previous?.token);
        const prior = initial.audit.find(
          (row) => JSON.parse(String(row.after_json)).key.CODE === 'A',
        )!;
        expect(rowAudit).toMatchObject({
          document: f.document.id,
          function_id: f.edit,
          operation: direct ? kind : 'update',
          before_json: kind === 'create' ? null : prior.after_json,
        });
        if (kind === 'delete') expect(rowAudit.after_json).toBeNull();
        else
          expect(JSON.parse(String(rowAudit.after_json))).toEqual({
            ...JSON.parse(String(prior.after_json)),
            key,
            values: { ...key, TITLE: kind === 'create' ? 'new' : 'A' },
            revision: expect.any(String),
          });
      }
      const input = {
        checkpointId: conflict.checkpointConflict?.checkpointId,
        retryId: randomUUID(),
      };
      const retry = (sender = headers, retryId = input.retryId) =>
        sendDirect
          ? sendDirect(retryId, sender)
          : app.request(
              base + 'runs/' + conflict.id + '/checkpoint/retry',
              post({ ...input, retryId }, sender),
            );
      expect((await retry(foreign)).status).toBe(direct ? 409 : 404);
      expect((await retry()).status).toBe(401);
      const resent = await dispatch();
      expect(resent.status, await resent.clone().text()).toBe(conflictStatus);
      expect(await resent.json()).toEqual(conflict);
      expect(privateImages).toHaveLength(1);
      expect(receipts()).toEqual(bReceipts);
      expect((await launch(f.writer)).status).toBe(409);
      const peer = await stateOf(
        await app.request(
          base + f.read + '/start',
          post({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }, foreign),
        ),
      );
      expect(peer).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { TITLE: target === 'A' ? 'changed by B' : 'seed A' },
      });
      resolutionGranted = true;
      const stillBlocked = randomUUID();
      const blockedResponse = await retry(headers, stillBlocked);
      expect(blockedResponse.status).toBe(409);
      const blockedBody = await blockedResponse.json();
      expect(await (await retry(headers, stillBlocked)).json()).toEqual(blockedBody);
      expect(receipts()).toEqual(bReceipts);
      expect(privateImages).toEqual([privateImages[0], privateImages[0]]);
      // Resolution fixture, not a product overwrite policy: restore the exact
      // pre-B dependency, since raw-view reads conservatively validate history
      // and key versions as well as business values.
      observer.exec('BEGIN IMMEDIATE');
      const restoreColumns = Object.keys(rawBaseline).filter(
        (column) => !['CODE', 'TENANT'].includes(column),
      );
      observer
        .prepare(
          `UPDATE ${name} SET ${restoreColumns.map((column) => quoteIdentifier(column) + '=?').join(',')} WHERE rtrim(CODE)=?`,
        )
        .run(...restoreColumns.map((column) => rawBaseline[column]!), target);
      observer.prepare('DELETE FROM xtea_app_history WHERE id=?').run(outside.audit.at(-1)!.id!);
      for (const row of initial.versions)
        observer
          .prepare(
            'UPDATE xtea_app_versions SET token=? WHERE document=? AND table_id=? AND record_key=?',
          )
          .run(row.token!, row.document!, row.table_id!, row.record_key!);
      observer.exec('COMMIT');
      expect(image(observer)).toEqual(initial);
      if (failRebase)
        vi.spyOn(registration.port, 'rebase').mockReturnValueOnce({
          kind: 'failed',
          cause: new Error('fixture: rebase failed after receipt'),
        });
      const resumed = await retry();
      expect(resumed.status, conflicts.join('; ') + ' ' + (await resumed.clone().text())).toBe(
        kind === 'create' ? 201 : 200,
      );
      const done = await resumed.json();
      if (failRebase) {
        expect(done).toMatchObject({
          status: 'failed',
          commits: 1,
          error: 'fixture: rebase failed after receipt',
        });
        expect(done).not.toHaveProperty('result');
        expect(done.logs).not.toContain('after checkpoint');
      } else if (kind === 'explicit' && imported) {
        expect(done).toMatchObject({
          status: 'waiting',
          commits: 1,
          pending: { dialog: { kind: 'record' } },
        });
        expect(await retained()).toEqual(done);
        const reply = () =>
          app.request(
            base + 'runs/' + conflict.id + '/reply',
            post({ stepId: done.pending.stepId, cancel: true, values: {} }, headers),
          );
        const closed = await stateOf(await reply());
        expect(closed).toMatchObject({ status: 'completed', commits: 1 });
        expect(await retained()).toEqual(closed);
        const replay = await stateOf(await retry());
        expect(replay).toEqual({
          id: done.id,
          functionId: done.functionId,
          status: 'waiting',
          sequence: done.sequence,
          commits: 1,
          logs: [],
        });
        const stale = await app.request(
          base + 'runs/' + conflict.id + '/reply',
          post({ stepId: done.pending.stepId, cancel: false, values: {} }, headers),
        );
        expect(stale.status).toBe(409);
        expect(await retained()).toEqual(closed);
        expect(receipts()).toMatchObject([
          ...bReceipts,
          { changedRows: 1, auditRows: 1, reason: 'explicit', checkpointId: input.checkpointId },
        ]);
        return;
      } else if (kind === 'delete') expect(done).toEqual({ deleted: true });
      else if (direct)
        expect(done).toMatchObject({
          record: { key: { ...f.key, CODE: kind === 'create' ? 'C' : 'A' } },
        });
      else
        expect(done).toMatchObject({
          status: 'completed',
          commits: 1,
          result: { RETURN_CODE: kind === 'automatic' ? '20' : '00' },
        });
      if (kind === 'explicit' && !failRebase)
        expect(done.logs).toEqual(['before checkpoint', 'after checkpoint', 'guest finally']);
      if (!direct) expect(await retained()).toEqual(done);
      expect(await (await retry()).json()).toEqual(done);
      expect(await (await dispatch()).json()).toEqual(conflict);
      expect(await (await retry(headers, stillBlocked)).json()).toEqual(blockedBody);
      expect(privateImages).toEqual([privateImages[0], privateImages[0], privateImages[0]]);
      if (direct) expect(traceOf()).toBe(trace);
      if (diagnostic) expect(await notices()).toEqual(diagnostic);
      expect(rewind).not.toHaveBeenCalled();
      const durable = receipts();
      expect(durable).toMatchObject([
        ...bReceipts,
        {
          id: expect.stringMatching(/^[a-f0-9-]{36}$/),
          changedRows: 1,
          auditRows: 1,
          checkpointId: direct ? directCheckpoint : input.checkpointId,
          reason: kind === 'explicit' ? 'explicit' : 'native-automatic',
          outputIds: [],
          session: {
            projectId: project,
            sessionId: session.id,
            definitionId: f.document.id,
            definitionRevision: 1,
          },
        },
      ]);
      expect(durable.at(-1).revision).toBe(durable.at(-1).id);
      expect(image(observer)).toEqual(privateImages[0]);
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const imported of [false, true]) {
  test(`5b public imported=${imported}: private headers are ignored without a resolver`, async () => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f = syncRecordFixture(store, imported);
    f.close(); // Release the private test port; these are the unchanged public handlers.
    const origin = 'http://localhost';
    const app = createLegacyApp(store, [origin], { devSkipLogin: true });
    const path = `${origin}/api/projects/${f.project}/execute/${f.fn}/records`;
    const send = (method: string, input: RecordWrite) =>
      app.request(path, {
        method,
        body: JSON.stringify(input),
        headers: {
          origin,
          'content-type': 'application/json',
          'x-xtea-record-attempt': 'ignored',
          'x-xtea-record-retry': 'ignored',
        },
      });
    try {
      const created = await send('POST', {
        definitionRevision: 1,
        values: { ID: '7', COUNT: '2', NOTE: 'created' },
      });
      expect(created.status).toBe(201);
      const createdBody = await created.json();
      expect(createdBody).toEqual({ record: expect.objectContaining({ key: { ID: '7' } }) });
      const row = createdBody.record;
      // The validation prefix's business marker is deliberately a duplicate
      // on each subsequent turn; clear it before testing a fresh action.
      const clearMarks = () => {
        const db = openDatabase(join(root, f.project, 'data.sqlite3'));
        try {
          db.exec(
            `DELETE FROM ${quoteIdentifier(physicalTable(db, f.document.id, 'DirectMarkers'))}`,
          );
        } finally {
          db.close();
        }
      };
      const refused = await send('PUT', {
        definitionRevision: 1,
        key: row.key,
        revision: 'stale',
        values: {},
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: expect.any(String), fields: {} });
      clearMarks();
      const saved = await send('PUT', {
        definitionRevision: 1,
        key: row.key,
        revision: row.revision,
        values: { NOTE: 'updated' },
      });
      expect(saved.status, await saved.clone().text()).toBe(200);
      const updated = await saved.json();
      expect(updated).toEqual({ record: expect.objectContaining({ key: { ID: '7' } }) });
      clearMarks();
      const removed = await send('DELETE', {
        definitionRevision: 1,
        key: row.key,
        revision: updated.record.revision,
        values: {},
      });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ deleted: true });
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  });
  test.each([
    ['POST', 'normal', false, false],
    ['PATCH', 'normal', false, false],
    ['DELETE', 'normal', false, false],
    ['PATCH', 'erase', false, false],
    ['PATCH', 'invalid', false, false],
    ['PATCH', 'protected', true, false],
    ['PATCH', 'grant', true, false],
    ['POST', 'normal', false, true],
    ['PATCH', 'normal', false, true],
    ['DELETE', 'normal', false, true],
    ['POST', 'close', false, false],
    ['PATCH', 'close', false, false],
    ['DELETE', 'close', false, false],
    ['PATCH', 'explicit', false, false],
    ['PATCH', 'prefix', false, false],
    ['PATCH', 'prefix', false, true],
    ['DELETE', 'fault', false, false],
    ['POST', 'normal', true, true],
    ['PATCH', 'normal', true, true],
    ['DELETE', 'normal', true, true],
  ] as const)(
    '5b imported=' + imported + ' %s %s runtime=%s conflict=%s',
    async (method, mode, runtime, conflict) => {
      const root = scratch();
      const store = new ProjectStore(root);
      const f = syncRecordFixture(store, imported, mode);
      const origin = 'http://localhost';
      const tab = randomUUID(),
        client = randomUUID();
      let registered: ReturnType<typeof f.resolve>;
      const users = new ProjectUsers(root);
      let userRevision: number | undefined;
      let revoked = false;
      const app = createLegacyApp(store, [origin], {
        devSkipLogin: !runtime,
        directRecord: (project, current, fn, authorize) => {
          if (project === f.project && fn === f.fn && registered) return registered;
          return project === f.project &&
            fn === f.fn &&
            current.endsWith(`:xtea-tab:${tab}:${client}`)
            ? (registered = f.resolve(current, () => {
                if (mode === 'grant' && f.session.attributes.REVOKE && !revoked) {
                  revoked = true;
                  users.edit(f.project, profile('alice', 'OTHER'), userRevision!);
                }
                authorize();
              }))
            : undefined;
        },
      });
      let cookie = `xtea-runtime=${client}`;
      let lifetime: string | undefined;
      const base = `${origin}/api/projects/${f.project}/execute/${f.fn}/records`;
      const data: RecordWrite = {
        definitionRevision: 1,
        ...(method === 'POST' ? {} : { key: f.existing.key, revision: f.existing.revision }),
        values:
          method === 'POST'
            ? { ID: '7', COUNT: '2', NOTE: 'created' }
            : method === 'PATCH'
              ? { NOTE: mode === 'invalid' ? 'reject' : 'submitted' }
              : {},
      };
      const id = randomUUID();
      const send = (retry = false, attempt = id, targetTab = tab, input = data) =>
        app.request(base, {
          method,
          body: JSON.stringify(input),
          headers: {
            origin,
            cookie,
            'content-type': 'application/json',
            'x-xtea-tab': targetTab,
            'x-xtea-record-attempt': attempt,
            ...(retry ? { 'x-xtea-record-retry': '1' } : {}),
            ...(lifetime ? { 'x-xtea-runtime-lifetime': lifetime } : {}),
          },
        });
      try {
        if (runtime) {
          userRevision = users.create(
            f.project,
            profile('alice'),
            await createStrongCredential('fixture password'),
          ).revision;
          const login = await app.request(origin + '/api/auth/runtime/login', {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ project: f.project, id: 'alice', password: 'fixture password' }),
          });
          expect(login.status).toBe(200);
          cookie += '; ' + login.headers.get('set-cookie')!.split(';')[0];
          lifetime = (await login.json()).runtimeLifetime;
        }
        const durable = f.durable();
        const query = executeQuerySchema.parse({ refresh: randomUUID() });
        const cache = () => store.applicationList(f.project, f.list, query);
        const initialPage = cache();
        const invalidate = vi.spyOn(
          store as unknown as { invalidateListingCache: (id: string) => void },
          'invalidateListingCache',
        );
        if (mode === 'prefix' && conflict) f.stagePending();
        f.workspace.conflicts.remaining = Number(conflict);
        const response = await send();
        const first = await response.json();
        if (mode === 'protected' || mode === 'grant') {
          expect(response.ok, JSON.stringify(first)).toBe(false);
          expect(first).not.toHaveProperty('record');
          expect(JSON.stringify(first)).not.toContain('fixture protected value');
          expect(f.session.attributes.AU).toBe('1');
          if (mode === 'grant') expect(revoked).toBe(true);
          expect(f.workspace.commits).toEqual([]);
          expect(f.pending()).toEqual(durable);
          expect(f.durable()).toEqual(durable);
          expect(invalidate).not.toHaveBeenCalled();
          return;
        }
        if (mode === 'invalid') {
          expect(response.status).toBe(422);
          expect(first).toMatchObject({ error: expect.stringContaining('action refused') });
          const prefix = f.durable();
          expect(prefix.marks).toEqual([{ ID: 1 }]);
          expect(prefix.rows).toEqual(durable.rows);
          expect(f.pending()).toEqual(prefix);
          const suffix = f.images.find(({ kind }) => kind === 'rewind')!.pending;
          expect(suffix.marks).toEqual([{ ID: 1 }, { ID: 6 }]);
          expect(suffix.audit.slice(prefix.audit.length)).toMatchObject([
            { operation: 'operator-insert' },
          ]);
          expect(suffix.versions.some(({ record_key }) => record_key === '["6"]')).toBe(true);
          const next = await send(false, randomUUID(), tab, {
            ...data,
            values: { NOTE: 'corrected' },
          });
          expect(next.status, await next.clone().text()).toBe(200);
          expect(f.durable().marks).toEqual([{ ID: 1 }, { ID: 2 }, { ID: 4 }]);
          expect(f.durable().versions.some(({ record_key }) => record_key === '["6"]')).toBe(false);
          expect(
            f.durable().audit.some(({ after_json }) => String(after_json).includes('"ID":"6"')),
          ).toBe(false);
          return;
        }
        if (!conflict && (mode === 'normal' || mode === 'erase')) {
          expect(response.status, JSON.stringify(first)).toBe(method === 'POST' ? 201 : 200);
          if (mode === 'erase') {
            expect(first).toEqual({ record: null });
            expect(f.durable().rows).toEqual([]);
            expect(
              f
                .durable()
                .audit.slice(durable.audit.length)
                .map(({ operation }) => operation),
            ).toEqual(['operator-insert', 'update', 'operator-insert', 'operator-delete']);
          } else if (method === 'DELETE') expect(first).toEqual({ deleted: true });
          else
            expect(first.record.revision).toBe(
              store.applicationRecord(
                f.project,
                f.fn,
                method === 'POST' ? { ID: '7' } : { ID: '1' },
              ).revision,
            );
          expect(f.workspace.commits).toHaveLength(1);
          expect(f.workspace.receipts).toHaveLength(1);
          expect(invalidate).toHaveBeenCalledTimes(1);
          expect(await (await send()).json()).toEqual(first);
          return;
        }
        if (mode === 'prefix' && conflict) {
          expect(response.status).toBe(409);
          expect(first).toMatchObject({ kind: 'checkpoint-conflict' });
          const pending = f.pending();
          expect(pending.rows).toEqual([{ ID: 1, NOTE: 'submitted' }]);
          expect(pending.marks).toEqual([{ ID: 2 }, { ID: 9 }]);
          expect(
            pending.audit.slice(durable.audit.length).map(({ operation }) => operation),
          ).toEqual(['operator-insert', 'operator-insert', 'update']);
          expect(
            pending.versions.find(
              ({ table_id, record_key }) => table_id === 'DirectMarkers' && record_key === '["9"]',
            )?.token,
          ).toMatch(/^[a-f0-9-]{36}$/);
          expect(await (await send()).json()).toEqual(first);
          expect((await send(true)).status).toBe(409);
          expect(f.workspace.commits).toHaveLength(1);
          expect(f.workspace.receipts).toEqual([]);
          expect(f.session.attributes).not.toHaveProperty('COMMIT_RETURNED');
          expect(f.session.attributes).not.toHaveProperty('COMMIT_CATCH');
          expect(f.session.attributes).not.toHaveProperty('COMMIT_FINALLY');
          expect(f.durable()).toEqual(durable);
          expect(f.pending()).toEqual(pending);
          expect(invalidate).not.toHaveBeenCalled();
          f.permitRetry();
          expect(await (await send(true)).json()).toMatchObject({
            kind: 'closed',
            returnCode: '99',
          });
          expect(f.workspace.receipts.map(({ reason }) => reason)).toEqual(['explicit']);
          expect(f.workspace.commits).toHaveLength(2);
          expect(f.workspace.calls).not.toContain('discard');
          expect(f.durable()).toEqual(pending);
          expect(f.pending()).toEqual(pending);
          expect(f.session.attributes).toMatchObject({
            BU: '1',
            AU: '1',
            COMMIT_RETURNED: 'yes',
            COMMIT_FINALLY: 'yes',
          });
          expect(f.session.attributes).not.toHaveProperty('COMMIT_CATCH');
          return;
        }
        const suffix = method === 'POST' ? 'C' : method === 'PATCH' ? 'U' : 'D';
        expect(f.session.attributes, JSON.stringify(first)).toMatchObject({
          ['B' + suffix]: '1',
          ['A' + suffix]: '1',
        });
        if (conflict) {
          expect(first).toEqual({
            kind: 'checkpoint-conflict',
            error: expect.stringContaining('保持'),
          });
          expect(response.status).toBe(409);
          expect(f.durable()).toEqual(durable);
          const pending = f.pending();
          expect(pending.rows).toEqual(
            method === 'POST'
              ? [
                  { ID: 1, NOTE: 'seed' },
                  { ID: 7, NOTE: 'created' },
                ]
              : method === 'PATCH'
                ? [{ ID: 1, NOTE: 'after rule' }]
                : [],
          );
          expect(pending.marks).toEqual([{ ID: 2 }, { ID: 4 }]);
          expect(pending.audit).toHaveLength(durable.audit.length + (method === 'PATCH' ? 4 : 3));
          expect(pending.versions).not.toEqual(durable.versions);
          expect(cache()).toEqual(initialPage);
          expect(invalidate).not.toHaveBeenCalled();
          expect(await (await send()).json()).toEqual(first);
          const denied = await send(true);
          expect(denied.status).toBe(409);
          expect(await denied.json()).toMatchObject({ error: 'Retry denied.' });
          expect((await send(true, id, randomUUID())).status).toBe(409);
          expect((await send(false, id, tab, { ...data, definitionRevision: 2 })).status).toBe(409);
          expect(f.workspace.commits).toHaveLength(1);
          expect(f.workspace.receipts).toHaveLength(0);
          f.permitRetry();
          const success = await send(true);
          const body = await success.json();
          expect(success.status, JSON.stringify(body)).toBe(method === 'POST' ? 201 : 200);
          if (method === 'DELETE') expect(body).toEqual({ deleted: true });
          else {
            const key = { ID: method === 'POST' ? '7' : '1' };
            const current = store.applicationRecord(f.project, f.fn, key);
            expect(body).toEqual({
              record: expect.objectContaining({
                revision: current.revision,
                values: expect.objectContaining({
                  NOTE: method === 'POST' ? 'created' : 'after rule',
                }),
              }),
            });
          }
          expect(await (await send()).json()).toEqual(body);
          expect(
            await registered!.run(
              method === 'POST' ? 'create' : method === 'PATCH' ? 'update' : 'delete',
              id,
              data,
            ),
          ).toMatchObject({
            value: {
              returnMap: {
                RETURN_CODE: method === 'POST' ? '10' : method === 'PATCH' ? '20' : '30',
              },
            },
          });
          expect(f.durable()).toEqual(pending);
          expect(f.workspace.commits).toHaveLength(2);
          expect(f.workspace.receipts).toHaveLength(1);
          expect(f.workspace.calls).not.toContain('rewind');
          expect(invalidate).toHaveBeenCalledTimes(1);
          expect(cache()).not.toEqual(initialPage);
        } else {
          expect(response.status, JSON.stringify(first)).toBe(409);
          expect(first).toEqual({ kind: 'closed', returnCode: '99', error: expect.any(String) });
          expect(await (await send()).json()).toEqual(first);
          const prefix = mode === 'explicit' || mode === 'prefix';
          expect(f.workspace.calls.filter((call) => call === 'rewind')).toHaveLength(1);
          expect(f.workspace.receipts.map(({ reason }) => reason)).toEqual(
            mode === 'explicit' ? ['explicit', 'explicit'] : prefix ? ['explicit'] : [],
          );
          expect(invalidate).toHaveBeenCalledTimes(mode === 'explicit' ? 2 : prefix ? 1 : 0);
          expect(f.pending()).toEqual(f.durable());
          if (prefix) {
            expect(f.durable().rows).toEqual([{ ID: 1, NOTE: 'submitted' }]);
            expect(f.durable().marks).toEqual(
              mode === 'explicit' ? [{ ID: 1 }, { ID: 2 }, { ID: 3 }] : [{ ID: 2 }],
            );
            expect(f.durable().audit).toHaveLength(
              durable.audit.length + (mode === 'explicit' ? 4 : 2),
            );
          } else expect(f.durable()).toEqual(durable);
          if (mode === 'explicit') {
            expect(f.session.attributes.AFTER_SIGNAL).toBe('99');
            const [beforeSignal, afterSignal, tail] = f.images;
            expect(beforeSignal!.kind).toBe('commit');
            expect(afterSignal!.kind).toBe('commit');
            expect(tail!.kind).toBe('rewind');
            expect(afterSignal!.durable).toEqual(beforeSignal!.pending);
            expect(afterSignal!.durable.marks).toEqual([{ ID: 1 }]);
            expect(afterSignal!.pending).toEqual(f.durable());
            expect(tail!.durable).toEqual(afterSignal!.pending);
            expect(tail!.pending.marks).toEqual([{ ID: 1 }, { ID: 2 }, { ID: 3 }, { ID: 4 }]);
            const changes = tail!.pending.audit.slice(beforeSignal!.pending.audit.length);
            expect(changes.map(({ operation }) => operation)).toEqual([
              'operator-insert',
              'update',
              'operator-insert',
              'operator-insert',
            ]);
            const marker = (ID: string) => ({
              table: 'DirectMarkers',
              rows: [{ ID, COUNT: '0', NOTE: null, UPDCOUNTER: '0' }],
            });
            for (const [index, id] of [
              [0, '2'],
              [2, '3'],
              [3, '4'],
            ] as const) {
              expect(JSON.parse(String(changes[index]!.before_json))).toEqual({
                table: 'DirectMarkers',
                rows: [],
              });
              expect(JSON.parse(String(changes[index]!.after_json))).toEqual(marker(id));
            }
            expect(JSON.parse(String(changes[1]!.before_json))).toEqual(f.existing);
            const current = store.applicationRecord(f.project, f.fn, { ID: '1' });
            expect(JSON.parse(String(changes[1]!.after_json))).toEqual({
              key: { ID: '1' },
              revision: current.revision,
              values: { ID: '1', COUNT: '1', NOTE: 'submitted' },
            });
            const versions = (snapshot: typeof durable) =>
              Object.fromEntries(
                snapshot.versions.map(({ table_id, record_key, token }) => [
                  String(table_id) + String(record_key),
                  token,
                ]),
              );
            const a = versions(afterSignal!.pending),
              b = versions(tail!.pending);
            const token = expect.stringMatching(/^[a-f0-9-]{36}$/);
            expect(a).toEqual({
              ...versions(beforeSignal!.pending),
              'DirectRecord_Rows["1"]': token,
              'DirectMarkers["2"]': token,
              'DirectMarkers["3"]': token,
            });
            expect(a['DirectRecord_Rows["1"]']).not.toBe(
              versions(durable)['DirectRecord_Rows["1"]'],
            );
            expect(b).toEqual({
              ...a,
              'DirectMarkers["4"]': expect.stringMatching(/^[a-f0-9-]{36}$/),
            });
            expect(versions(f.durable())).toEqual(a);
          }
        }
        expect(f.session.attributes).toMatchObject({ ['B' + suffix]: '1', ['A' + suffix]: '1' });
      } finally {
        f.close();
        await store.closeExecutions();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

for (const imported of [false, true])
  for (const scenario of [
    'two-window',
    'first-close',
    'handoff',
    'child-commit',
    'conflict',
    'dispatch',
    'denied',
    'map99',
    'restore00',
    'xf110-null',
    'revoked',
    'expired',
  ] as const) {
    test(`7b real records bypass: ${scenario}, imported=${imported}`, async () => {
      const root = scratch();
      const store = new ProjectStore(root);
      const f = executionFixture('OwnedBypass');
      const effects = { ...structuredClone(f.table), id: 'BYPASS_EFFECT' };
      const list = newFunction(
        'BYPASS_LIST',
        f.table,
        scenario === 'restore00' || scenario === 'xf110-null' ? 'XF110' : 'XF100',
      );
      const handoff = ['handoff', 'child-commit', 'conflict', 'revoked', 'expired'].includes(
        scenario,
      );
      const firstPage = !['first-close', 'dispatch', 'denied'].includes(scenario);
      list.attributes.InitialReadCount = '2';
      const write = (statement: string) =>
        `if(instance.createTableOperator(${JSON.stringify(statement)}).execute()!==1) throw Error('effect');`;
      const a =
        write("UPDATE BYPASS_EFFECT SET NOTE='A' WHERE ID=1") +
        write('DELETE FROM BYPASS_EFFECT WHERE ID=2');
      const b = write('INSERT INTO BYPASS_EFFECT (ID, "COUNT", NOTE) VALUES (4, 4, \'B\')');
      const observe = `const op=instance.createTableOperator('SELECT NOTE FROM BYPASS_EFFECT WHERE ID=1');if(!op.next())throw Error('read');`;
      const failAt = scenario === 'first-close' ? 1 : 3;
      f.root.scripts[0]!.text =
        scenario === 'map99'
          ? "instance.returnMap.put('RETURN_CODE','99');"
          : scenario === 'restore00'
            ? "instance.returnMap.put('RETURN_CODE','00');"
            : `instance.returnMap.put('CHILD','done'); ${write('INSERT INTO BYPASS_EFFECT (ID, "COUNT", NOTE) VALUES (5, 5, \'child\')')}
          ${scenario === 'child-commit' || scenario === 'conflict' ? "instance.commit(); session.setAttribute('childCommitted','yes');" : ''}`;
      list.scripts = [
        {
          id: 'BR',
          name: 'BR',
          event: 'BR',
          phase: '',
          attributes: {},
          text: `
      if(session.getAttribute('private')) {
        const n=Number(session.getAttribute('steps')||0)+1;
        session.setAttribute('steps',String(n));
        if(n===1){ ${a} ${observe} session.setAttribute('before',op.getValueOf('NOTE')); }
        ${
          handoff
            ? `if(n===3){
          instance.callFunction('${f.root.id}');
          if(instance.returnMap.get('CHILD')!=='done')throw Error('missing child Map');
          const d=session.getOptionDialog();d.addOption('Continue');
          if(d.request('Owned list continued')!==0) throw Error('unexpected reply');
          ${b}
        }`
            : scenario === 'map99' || scenario === 'restore00'
              ? `if(n===1){
              ${scenario === 'restore00' ? "if(instance.createTableOperator('Select','MISSING_TABLE')!==null)throw Error('expected null');" : ''}
              instance.callFunction('${f.root.id}');
              session.setAttribute('code',instance.returnMap.get('RETURN_CODE'));
            } if(n===3){${b}}`
              : `if(n===${firstPage ? failAt : 1}){
          ${scenario === 'dispatch' || scenario === 'denied' ? "instance.callFunction('MissingChild');session.setAttribute('code',instance.returnMap.get('RETURN_CODE'));" : "if(instance.createTableOperator('Select','MISSING_TABLE')!==null)throw Error('expected null');"}
          ${observe} session.setAttribute('after',op.getValueOf('NOTE')); ${b}
        }`
        }
      }
    `,
        },
      ];
      f.document.tables.push(effects);
      f.document.functions.push(list);
      f.document.menus[0]!.functions.push(list.id);
      let definition: ApplicationDefinition = f.definition;
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: '7b',
          files: [
            {
              name: 'bypass.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
      }
      const document = definition.documents[0]!;
      const id = store.create({ name: 'Owned bypass' }).id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, document.id);
      const file = join(root, id, 'data.sqlite3');
      const db = openDatabase(file);
      const observer = new DatabaseSync(file, { readOnly: true });
      const name = (table: string) => quoteIdentifier(physicalTable(db, document.id, table));
      const effectTable = name(effects.id);
      db.exec(`INSERT INTO ${name(f.table.id)} (ID,"COUNT",NOTE) VALUES (1,1,'one'),(2,2,'two'),(3,3,'three');
      INSERT INTO ${effectTable} (ID,"COUNT",NOTE) VALUES (1,1,'first'),(2,2,'second'),(3,3,'P')`);
      const snapshot = (view: DatabaseSync) => ({
        rows: view
          .prepare(`SELECT ID,NOTE FROM ${effectTable} ORDER BY ID`)
          .all()
          .map((row) => row.NOTE),
        audit: view
          .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY rowid')
          .all(),
        versions: view
          .prepare(
            'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
          )
          .all(effects.id),
      });
      const durable = snapshot(observer);
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      session.attributes.private = 'yes';
      const identity = {
        sessionId: session.id,
        projectId: id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      const separatePath = join(root, 'other-list.sqlite3');
      const otherDb =
        scenario === 'two-window'
          ? (() => {
              db.prepare('VACUUM INTO ?').run(separatePath);
              return openDatabase(separatePath);
            })()
          : undefined;
      const port = testApplicationWorkspacePort(db, identity);
      let busyCount = 0;
      const dialogResumes: unknown[] = [];
      let busyReturns = 0;
      const coordinator = new ApplicationTransactionCoordinator(
        {
          ...port.port,
          resume(step) {
            if (dialogResumes.length || busyCount > 0) dialogResumes.push(step);
            if (busyCount > 0) {
              busyCount--;
              busyReturns++;
              return { kind: 'refused', reason: 'busy' } as const;
            }
            return port.port.resume(step);
          },
        },
        identity,
      );
      const fresh = () => {
        let done!: (value: unknown) => void;
        const promise = new Promise<unknown>((resolve) => {
          done = resolve;
        });
        return { promise, done };
      };
      const dialog = fresh(),
        reply = fresh();
      const searchId = randomUUID();
      const lease = store.openApplicationListBypassOnOwner(
        id,
        {
          coordinator,
          currentView: () => db,
          authorize: (fn) => {
            expect(fn).toBe(list.id);
          },
        },
        list.id,
        executeQuerySchema.parse({}),
        {
          authorizeChild: (fn) => {
            if (scenario === 'denied') throw new StorageError('child denied', 401);
            expect(fn).toBe(scenario === 'dispatch' ? 'MissingChild' : f.root.id);
          },
          dialog: async (offer) => {
            dialog.done(offer);
            return reply.promise;
          },
        },
      );
      const otherSearch = randomUUID();
      const other =
        otherDb &&
        (() => {
          const otherSession = newRuntimeSession(otherDb, document, 1);
          bindSession(otherDb, otherSession, document);
          const otherIdentity = { ...identity, sessionId: otherSession.id };
          const port = testApplicationWorkspacePort(otherDb, otherIdentity);
          const lease = store.openApplicationListBypassOnOwner(
            id,
            {
              coordinator: new ApplicationTransactionCoordinator(port.port, otherIdentity),
              currentView: () => otherDb,
              authorize: () => {},
            },
            list.id,
            executeQuerySchema.parse({}),
          );
          return { port, lease };
        })();
      const origin = 'http://localhost';
      const uid = randomUUID(),
        tab = randomUUID();
      let registered = true;
      const logout = scenario === 'revoked' && imported;
      const realOwner = logout || scenario === 'two-window';
      if (realOwner) await setupOwner(root, 'owner', 'fixture secret password');
      const sessions = new RuntimeSessions(store);
      const app = createLegacyApp(store, [origin], {
        devSkipLogin: !realOwner,
        runtimeSessions: sessions,
        directListBypass: (project, client, fn, search) =>
          registered &&
          project === id &&
          fn === list.id &&
          client.endsWith(`:xtea-tab:${tab}:${uid}`)
            ? search === searchId
              ? lease
              : search === otherSearch
                ? other?.lease
                : undefined
            : undefined,
      });
      const post = (body: object, cookie = '') => ({
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const login = realOwner
        ? await app.request(
            origin + '/api/auth/login',
            post({ id: 'owner', password: 'fixture secret password' }),
          )
        : undefined;
      if (login) expect(login.status).toBe(200);
      const ownerCookie = login?.headers.get('set-cookie')?.split(';')[0];
      const cookie = (ownerCookie ? ownerCookie + '; ' : '') + `xtea-runtime=${uid}`;
      const base = `${origin}/api/projects/${id}/execute/${list.id}/records`;
      const get = async (
        operation: string,
        more = false,
        search = searchId,
        extra = '',
        targetTab = tab,
      ) =>
        app.request(`${base}?refresh=${search}${more ? '&more=true&offset=2&sort=' : ''}${extra}`, {
          headers: {
            origin,
            cookie,
            'x-xtea-tab': targetTab,
            ...(search === searchId || search === otherSearch
              ? { 'x-xtea-list-operation': operation }
              : {}),
          },
        });
      try {
        const first = await get('first');
        if (scenario === 'denied') {
          expect(first.status).toBe(401);
          expect(session.attributes.code).toBeUndefined();
          expect(session.attributes.after).toBeUndefined();
          expect(snapshot(db)).toEqual(durable);
          expect(port.calls).toContain('discard');
          expect(port.calls).not.toContain('rewind');
          return;
        }
        if (!firstPage) {
          expect(first.status).toBe(409);
          const closed = await first.json();
          expect(closed).toEqual({ kind: 'closed', error: expect.any(String) });
          expect(await (await get('first')).json()).toEqual(closed);
          expect(session.attributes).toMatchObject({ before: 'A', after: 'first', steps: '2' });
          if (scenario === 'dispatch') expect(session.attributes.code).toBe('99');
          expect(port.calls.filter((kind) => kind === 'rewind')).toHaveLength(1);
        } else {
          expect(first.status).toBe(200);
          const page = await first.json();
          expect(page).toMatchObject({
            records: [{ key: { ID: '1' } }, { key: { ID: '2' } }],
            hasMore: true,
            readCount: 2,
          });
          const pending = snapshot(db);
          if (scenario === 'map99') expect(pending).toEqual(durable); // XF000's own 99 rewinds; XF100 still shows
          else {
            expect(pending.rows).toEqual(['A', 'P']);
            expect(pending.audit.map((row) => row.operation)).toEqual([
              'operator-update',
              'operator-delete',
            ]);
            expect(pending.versions).toEqual([
              { record_key: '["1"]', token: expect.any(String) },
              { record_key: '["2"]', token: expect.any(String) },
            ]);
          }
          expect(snapshot(observer)).toEqual(durable);
          const turns = [...port.turns];
          expect(await (await get('first')).json()).toEqual(page);
          expect(port.turns).toEqual(turns);
          if (scenario === 'conflict') port.conflicts.remaining = 1;
          if (scenario === 'map99' || scenario === 'restore00')
            expect(session.attributes.code).toBe(scenario === 'map99' ? '99' : '00');
          if (scenario === 'two-window') {
            const otherPage = await get('other-first', false, otherSearch);
            expect(otherPage.status).toBe(200);
            const otherBody = await otherPage.json();
            const otherTurns = [...other!.port.turns];
            const otherBorrowers = other!.port.borrowers();
            expect(otherBorrowers.parked).toHaveLength(1);
            const calls = [...port.calls];
            for (const [op, suffix] of [
              ['bad', '&readAll=true'],
              ['bad', '&more=true&offset=1'],
              ['first', '&more=true&offset=2'],
            ]) {
              expect((await get(op!, false, searchId, suffix)).status).toBe(409);
            }
            expect((await get('first', false, searchId, '', randomUUID())).status).toBe(404);
            // Runtime admission must never resolve the injected owner lease, even
            // with the same tab, search and operation ID.
            new ProjectUsers(root).create(
              id,
              profile('alice'),
              await createStrongCredential('fixture password'),
            );
            const runtime = await app.request(
              origin + '/api/auth/runtime/login',
              post({ project: id, id: 'alice', password: 'fixture password' }),
            );
            expect(runtime.status).toBe(200);
            const runtimeCookie = runtime.headers.get('set-cookie')!.split(';')[0]!;
            const { runtimeLifetime } = await runtime.json();
            const runtimeRead = await app.request(base + '?refresh=' + searchId, {
              headers: {
                origin,
                cookie: runtimeCookie + `; xtea-runtime=${uid}`,
                'x-xtea-runtime-lifetime': runtimeLifetime,
                'x-xtea-tab': tab,
                'x-xtea-list-operation': 'first',
              },
            });
            expect(runtimeRead.status).toBe(imported ? 403 : 404);
            const replay = await get('other-first', false, otherSearch);
            expect(replay.status).toBe(200);
            expect(await replay.json()).toEqual(otherBody);
            expect(other!.port.turns).toEqual(otherTurns);
            expect(other!.port.borrowers()).toEqual(otherBorrowers);
            expect(port.calls).toEqual(calls);
            expect(port.turns).toEqual(turns);
            expect(snapshot(db)).toEqual(pending);
          }
          const continuation = get('next', true);
          if (handoff && scenario !== 'conflict') {
            // If no dialog is reached, surface the real HTTP failure rather than timing out.
            const delivered = await Promise.race([
              dialog.promise,
              continuation.then(async (response) => ({
                status: response.status,
                body: await response.clone().text(),
              })),
            ]);
            expect(delivered).toMatchObject({
              stepId: expect.any(String),
              dialog: { kind: 'option', title: 'Owned list continued' },
            });
            expect(port.borrowers().parked).toHaveLength(1);
            expect(snapshot(db).rows).toEqual(['A', 'P', 'child']);
            if (scenario === 'child-commit') {
              expect(snapshot(observer)).toEqual(snapshot(db));
              expect(port.receipts).toEqual([
                expect.objectContaining({ reason: 'explicit', auditRows: 3 }),
              ]);
            } else expect(snapshot(observer)).toEqual(durable);
            expect((await get('next', true)).status).toBe(409);
            if (scenario === 'handoff') busyCount = 2;
            if (scenario === 'revoked') {
              if (logout)
                expect(
                  (await app.request(origin + '/api/auth/logout', post({}, cookie))).status,
                ).toBe(200);
              else registered = false;
            } else {
              if (scenario === 'expired') {
                // The workspace expires the old epoch (including A), then
                // admits different pending work before the old reply arrives.
                port.expireWait({ discard: true });
                const nextCoordinator = new ApplicationTransactionCoordinator(port.port, identity);
                const successor = nextCoordinator.borrow('successor');
                if (successor.kind !== 'owned') throw Error('expected successor right');
                db.exec(`UPDATE ${effectTable} SET NOTE='successor' WHERE ID=3`);
                expect(nextCoordinator.retire(successor.owner).kind).toBe('returned');
              }
              reply.done({ cancel: false, choice: 0 });
            }
          }
          const end = await continuation;
          if (scenario === 'revoked' || scenario === 'expired' || scenario === 'conflict') {
            expect(end.status).toBe(scenario === 'revoked' ? 404 : 409);
            expect(await end.json()).not.toHaveProperty('records');
            expect(snapshot(observer)).toEqual(durable);
            expect(snapshot(db).rows).toEqual(
              scenario === 'revoked'
                ? durable.rows
                : scenario === 'expired'
                  ? ['first', 'second', 'successor']
                  : ['A', 'P', 'child'],
            );
            expect(port.receipts).toEqual([]);
            expect(session.attributes.childCommitted).toBeUndefined();
            expect(port.borrowers()).toEqual({ active: [], parked: [] });
            return;
          }
          if (scenario === 'handoff') {
            expect(busyReturns).toBe(2);
            expect(dialogResumes).toHaveLength(3);
            expect(dialogResumes).toEqual(Array(3).fill(dialogResumes[0]));
          }
          const pageEnd = handoff || scenario === 'map99' || scenario === 'restore00';
          expect(end.status).toBe(pageEnd ? 200 : 409);
          const body = await end.json();
          if (pageEnd)
            expect(body).toMatchObject({
              records: [{ key: { ID: '3' } }],
              hasMore: false,
              readCount: 1,
              offset: 2,
            });
          else expect(body).toEqual({ kind: 'closed', error: expect.any(String) });
          expect(await (await get('next', true)).json()).toEqual(body);
          expect((await get('first')).status).toBe(409);
          expect(session.attributes.steps).toBe('3');
        }
        const tail = snapshot(db);
        const retainedA = handoff || ['xf110-null', 'restore00'].includes(scenario);
        expect(tail.rows).toEqual(
          handoff
            ? ['A', 'P', 'B', 'child']
            : retainedA
              ? ['A', 'P', 'B']
              : ['first', 'second', 'P', 'B'],
        );
        if (scenario === 'xf110-null') {
          expect(session.attributes.after).toBe('A');
          expect(port.calls).not.toContain('rewind');
        }
        expect(tail.audit.map((row) => row.operation)).toEqual(
          handoff
            ? ['operator-update', 'operator-delete', 'operator-insert', 'operator-insert']
            : retainedA
              ? ['operator-update', 'operator-delete', 'operator-insert']
              : ['operator-insert'],
        );
        expect(tail.versions.map((row) => row.record_key)).toEqual(
          handoff
            ? ['["1"]', '["2"]', '["4"]', '["5"]']
            : retainedA
              ? ['["1"]', '["2"]', '["4"]']
              : ['["4"]'],
        );
        if (scenario === 'child-commit') {
          const committed = snapshot(observer);
          expect(committed.rows).toEqual(['A', 'P', 'child']);
          expect(committed.audit).toEqual(tail.audit.slice(0, 3));
          expect(committed.versions).toEqual(
            tail.versions.filter(({ record_key }) => record_key !== '["4"]'),
          );
          expect(port.receipts).toHaveLength(1);
        } else {
          expect(snapshot(observer)).toEqual(durable);
          expect(port.receipts).toEqual([]);
        }
        expect(port.borrowers()).toEqual({ active: [], parked: [] });
        const turns = [...port.turns];
        const publicSearch = randomUUID();
        const publicResponse = await get('first', false, publicSearch);
        expect(publicResponse.status).toBe(200);
        const publicPage = await publicResponse.json();
        expect(publicPage).toMatchObject({
          records: [{ key: { ID: '1' } }, { key: { ID: '2' } }],
          hasMore: true,
        });
        expect(publicPage).not.toHaveProperty('kind');
        const publicNext = await (await get('next', true, publicSearch)).json();
        expect(publicNext).toMatchObject({
          records: [{ key: { ID: '3' } }],
          hasMore: false,
          readCount: 1,
        });
        expect(await (await get('next', true, publicSearch)).json()).toEqual(publicNext);
        expect(port.turns).toEqual(turns);
        expect(snapshot(db)).toEqual(tail);
      } finally {
        reply.done({ cancel: true });
        lease.close();
        other?.lease.close();
        otherDb?.close();
        await store.closeExecutions();
        sessions.closeRecovery();
        observer.close();
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

test('a real runtime start can commit before its return projection fails with 409', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('StartProjectionFailure');
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
      var write=instance.createTableOperator('Insert','${f.table.id}');
      write.setValueOf('ID',1);write.setValueOf('COUNT',2);write.execute();instance.commit();
    `;
    const id = store.create({ name: 'Start projection failure' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    new ProjectUsers(root).create(
      id,
      profile('alice'),
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const alice = sessions.resolve((await sessions.login(id, 'alice', 'correct password'))!)!;
    const client = clientOf(alice.sessionKey);
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(alice, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    // Inject an unrepresentable dynamic result only after the real engine has
    // completed its committing start. The real projector must then reject it.
    const start = store.startExecution.bind(store);
    vi.spyOn(store, 'startExecution').mockImplementation(async (...args) => {
      const state = await start(...args);
      return {
        ...state,
        result: { ...state.result, DATA: 1n },
      };
    });
    const requestId = randomUUID();
    await expect(
      service.start(alice, id, client, f.root.id, {
        requestId,
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toMatchObject({ status: 409 });
    const entries = [
      ...(
        Reflect.get(store, 'executions') as Map<
          string,
          {
            execution: { snapshot: () => { commits: number; status: string } };
          }
        >
      ).values(),
    ];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.execution.snapshot()).toMatchObject({ commits: 1, status: 'completed' });
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    expect(
      store.applicationList(id, list.id, {}, 'owner').records.map((row) => row.key.ID),
    ).toEqual(['1']);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('two different applications isolate the same user ID, grants, service operations and revocations', async () => {
  const h = await fixture();
  try {
    const other = executionFixture('SeparateWork');
    other.document.menus = [{ id: 'ALT', name: 'Other menu', functions: [other.root.id] }];
    const otherProject = h.store.create({ name: 'Another application' }).id;
    h.store.saveApplication(otherProject, 0, other.definition);
    h.store.applyApplication(otherProject, 1, other.document.id);
    h.users.create(
      otherProject,
      profile('alice', 'ALT'),
      await createStrongCredential('other password'),
    );
    const token = (await h.sessions.login(otherProject, 'alice', 'other password'))!;
    const otherAlice = h.sessions.resolve(token)!;
    const otherClient = clientOf(otherAlice.sessionKey);
    const firstView = h.service.view(h.alice, h.id, h.client);
    const secondView = h.service.view(otherAlice, otherProject, otherClient);
    expect(firstView.document.id).toBe(h.f.document.id);
    expect(firstView.menus.map((menu) => menu.id)).toEqual(['MAIN']);
    expect(secondView.document.id).toBe(other.document.id);
    expect(secondView.menus.map((menu) => menu.id)).toEqual(['ALT']);
    const startSpy = vi.spyOn(h.store, 'startExecution');
    await expect(
      h.service.start(h.alice, otherProject, h.client, other.root.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toThrow();
    await expect(
      h.service.start(otherAlice, h.id, otherClient, h.list.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      }),
    ).rejects.toThrow();
    expect(startSpy).not.toHaveBeenCalled();
    const run = await h.service.start(otherAlice, otherProject, otherClient, other.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(run.status, run.error).toBe('waiting');
    h.users.edit(otherProject, profile('alice', ''), 1);
    expect(h.sessions.resolve(token)).toBeUndefined();
    await h.sessions.waitForRevocations();
    expect(h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0).total).toBe(1);
    await expect(
      h.service.retained(otherAlice, otherProject, otherClient, run.id),
    ).rejects.toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('runtime error boundary redacts known secrets, preserves field IDs and suppresses unexpected exception logs', async () => {
  const h = await fixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const owners = new OwnerSessions(h.root, { devSkipLogin: true });
    let principal: AuthPrincipal = h.alice;
    const app = new Hono<{ Variables: AuthEnvironment['Variables'] & { runtimeClient: string } }>();
    app.use('*', async (c, next) => {
      c.set('principal', principal);
      c.set('runtimeClient', h.client);
      await next();
    });
    app.get('/api/projects/:id/storage-error', () => {
      throw new StorageError('failure private-secret-value', 422, 'safe-field');
    });
    app.get('/api/projects/:id/unexpected', () => {
      throw Error('private-secret-value should not be logged');
    });
    app.onError(runtimeErrorHandler(h.authority));
    const diagnostic = await app.request(`http://localhost/api/projects/${h.id}/storage-error`);
    expect(diagnostic.status).toBe(422);
    const body = await diagnostic.json();
    expect(body.error).toContain('[redacted]');
    expect(body.fields['safe-field']).toBe(body.error);
    expect(JSON.stringify(body)).not.toContain('private-secret-value');
    const unknown = await app.request(
      `http://localhost/api/projects/${randomUUID()}/storage-error`,
    );
    const unknownBody = await unknown.json();
    expect(unknownBody.fields).toEqual({});
    expect(JSON.stringify(unknownBody)).not.toContain('private-secret-value');
    const unexpected = await app.request(`http://localhost/api/projects/${h.id}/unexpected`);
    expect(unexpected.status).toBe(500);
    expect(await unexpected.text()).not.toContain('private-secret-value');
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-secret-value');
    principal = owners.resolve(undefined)!;
    const owner = await app.request(`http://localhost/api/projects/${h.id}/storage-error`);
    expect((await owner.json()).error).toContain('private-secret-value');
  } finally {
    log.mockRestore();
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

for (const retained of [false, true])
  test(`runtime response barrier replaces ${retained ? 'retained' : 'project'} output after a grant change`, async () => {
    const h = await fixture();
    try {
      const owners = new OwnerSessions(h.root, { devSkipLogin: true });
      let principal: AuthPrincipal = h.alice;
      let change = false;
      const app = new Hono<AuthEnvironment>();
      app.use('*', async (c, next) => {
        c.set('principal', principal);
        await next();
      });
      app.use('/api/*', runtimeResponseGuard(owners, h.sessions));
      app.get('*', (c) => {
        if (change) h.users.edit(h.id, profile('alice', ''), 1);
        c.header('Set-Cookie', 'xtea-runtime=must-not-leak');
        c.header('Content-Disposition', 'attachment; filename="private.pdf"');
        c.header('X-Private', 'must-not-leak');
        return c.body('private-generated-output');
      });
      const path = retained
        ? `/api/projects/${h.id}/execute/runs/${randomUUID()}`
        : `/api/projects/${h.id}/execute/presentation`;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      change = true;
      const refused = await app.request('http://localhost' + path);
      expect(refused.status).toBe(retained ? 404 : 401);
      expect(refused.headers.get('set-cookie')).toBeNull();
      expect(refused.headers.get('content-disposition')).toBeNull();
      expect(refused.headers.get('x-private')).toBeNull();
      expect(await refused.text()).not.toContain('private-generated-output');
      await h.sessions.waitForRevocations();
      change = false;
      principal = h.bob;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      principal = owners.resolve(undefined)!;
      expect((await app.request('http://localhost' + path)).status).toBe(200);
      principal = h.alice;
      expect((await app.request('http://localhost/api/auth/logout')).status).toBe(200);
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  }, 30000);

test('the runtime lifetime fence rejects a stale shell even when the shared cookie now names the same user', async () => {
  const h = await fixture();
  try {
    const firstToken = (await h.sessions.login(h.id, 'alice', 'correct password'))!;
    const secondToken = (await h.sessions.login(h.id, 'alice', 'correct password'))!;
    const first = h.sessions.resolve(firstToken)!;
    const second = h.sessions.resolve(secondToken)!;
    const firstLifetime = h.sessions.sessionLifetime(first)!;
    const secondLifetime = h.sessions.sessionLifetime(second)!;
    expect(firstLifetime).not.toBe(secondLifetime);
    let principal: AuthPrincipal = first;
    let reached = 0;
    const app = new Hono<AuthEnvironment>();
    app.use('*', async (c, next) => {
      c.set('principal', principal);
      await next();
    });
    app.use('/api/projects/*', runtimeLifetimeGuard(h.sessions));
    app.all('/api/projects/*', (c) => {
      reached++;
      c.header('Set-Cookie', 'downstream=1');
      return c.json({ reached: true });
    });
    const path = `http://localhost/api/projects/${h.id}/execute/${h.list.id}/start`;
    const request = (lifetime?: string, url = path) =>
      app.request(url, {
        method: 'POST',
        headers: lifetime === undefined ? {} : { 'x-xtea-runtime-lifetime': lifetime },
      });
    for (const value of [undefined, '', 'invalid', secondLifetime]) {
      const denied = await request(value);
      expect(denied.status).toBe(401);
      expect(denied.headers.get('set-cookie')).toBeNull();
    }
    expect(reached).toBe(0);
    expect((await request(firstLifetime)).status).toBe(200);
    principal = second; // Same user/project, but a different authenticated lifetime.
    const old = await request(firstLifetime);
    expect(old.status).toBe(401);
    expect(old.headers.get('set-cookie')).toBeNull();
    const runPath = `http://localhost/api/projects/${h.id}/execute/runs/${randomUUID()}`;
    expect((await request(firstLifetime, runPath)).status).toBe(404);
    expect((await request(secondLifetime)).status).toBe(200);
    h.sessions.logout(secondToken);
    await h.sessions.waitForRevocations();
    expect(h.sessions.sessionLifetime(second)).toBeUndefined();
    expect((await request(secondLifetime)).status).toBe(401);
    expect(reached).toBe(2);
    principal = new OwnerSessions(h.root, { devSkipLogin: true }).resolve(undefined)!;
    expect((await request()).status).toBe(200);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('revocation response replacement strips the pre-dispatch start disposition', async () => {
  const h = await fixture();
  try {
    const owners = new OwnerSessions(h.root, { devSkipLogin: true });
    const app = new Hono<AuthEnvironment>();
    let revoke = false;
    const requestId = randomUUID();
    app.use('*', async (c, next) => {
      c.set('principal', h.alice);
      await next();
    });
    app.use('/api/*', runtimeResponseGuard(owners, h.sessions));
    app.post('*', (c) => {
      if (revoke) h.users.edit(h.id, profile('alice', ''), 1);
      return c.json({ error: 'stale', start: { requestId, disposition: 'not-dispatched' } }, 409);
    });
    const path = `http://localhost/api/projects/${h.id}/execute/${h.list.id}/start`;
    const valid = await app.request(path, { method: 'POST' });
    expect((await valid.json()).start).toEqual({ requestId, disposition: 'not-dispatched' });
    revoke = true;
    const replaced = await app.request(path, { method: 'POST' });
    expect(replaced.status).toBe(401);
    expect(await replaced.json()).not.toHaveProperty('start');
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct aggregate snapshot, candidate, preview, borrowed child, CHECK and SAVE preserve owned projected state', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'before' },
      },
      'owner',
    );
    for (const row of h.f.candidates)
      h.store.writeApplicationRecord(
        h.id,
        h.fn.id,
        'create',
        { definitionRevision: 1, values: row },
        'owner',
      );
    const original = h.store.applicationAggregate.bind(h.store);
    vi.spyOn(h.store, 'applicationAggregate').mockImplementationOnce((...args) => {
      const result = structuredClone(original(...args));
      Reflect.set(result, 'hiddenAggregate', 'not-visible');
      Reflect.set(result.header, 'hiddenRow', 'not-visible');
      return result;
    });
    expect(() => h.service.aggregate(h.alice, h.id, h.client, h.f.edit.id, h.f.key)).toThrow();
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    expect(JSON.stringify(snapshot)).not.toContain('not-visible');
    const base = { key: h.f.key, revision: snapshot.revision };
    const draft = { header: { ...h.f.key, TITLE: 'draft' }, rows: [] };
    const call = (input: object, client = h.otherClient) =>
      h.service.aggregateAddition(
        h.bob,
        h.id,
        client,
        h.f.edit.id,
        aggregateAdditionSchema.parse({ ...base, ...input }),
      );
    const originalAddition = h.store.aggregateAddition.bind(h.store);
    vi.spyOn(h.store, 'aggregateAddition').mockImplementationOnce(async (...args) => {
      const result = structuredClone(await originalAddition(...args));
      Reflect.set(result, 'hiddenAddition', 'not-visible');
      if (result.candidates?.[0]) Reflect.set(result.candidates[0], 'hiddenRow', 'not-visible');
      return result;
    });
    const options = await call({ action: 'list', draft });
    expect(options.candidates).toHaveLength(3);
    expect(JSON.stringify(options)).not.toContain('not-visible');
    await expect(call({ action: 'list', draft }, clientOf(h.bob.sessionKey))).rejects.toThrow();
    const selected = await call({
      action: 'select',
      offerId: options.offerId,
      selections: options.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
    });
    expect(selected.added).toHaveLength(1);
    const row = selected.added![0]!;
    const preview = h.service.aggregatePreview(h.bob, h.id, h.otherClient, h.f.edit.id, {
      ...base,
      rowId: row.rowId,
      version: 1,
      values: { ...row.values, LABEL: 'edited' },
      header: selected.draft!.header,
    });
    expect(preview.headerOffer).toBeTruthy();
    expect(() =>
      h.service.aggregatePreview(h.bob, h.id, clientOf(h.bob.sessionKey), h.f.edit.id, {
        ...base,
        rowId: row.rowId,
        version: 2,
        values: row.values,
      }),
    ).toThrow();
    const staged = {
      ...selected.draft!,
      rows: selected.draft!.rows.map((item) => ({
        ...item,
        values: { ...item.values, LABEL: 'edited' },
      })),
    };
    const childState = await call({ action: 'call', button: 0, draft: staged });
    expect(childState.child?.status, childState.child?.error).toBe('waiting');
    const child = childState.child!;
    expect(JSON.stringify(child)).not.toContain('secret-script-body');
    expect((await h.service.retained(h.bob, h.id, h.otherClient, child.id)).execution.id).toBe(
      child.id,
    );
    await h.service.reply(h.bob, h.id, h.otherClient, child.id, {
      stepId: child.pending!.stepId,
      cancel: false,
      values: {},
    });
    const terminalView = h.service.view(h.bob, h.id, h.otherClient);
    expect(terminalView.execution).toBeUndefined();
    expect(terminalView.aggregateRestore).toEqual({ functionId: h.f.edit.id, key: h.f.key });
    expect(terminalView.functions.some((fn) => fn.id === child.functionId)).toBe(false);
    expect(
      h.authority.activeChildToken(h.bob, h.id, h.otherClient, child.id, child.functionId),
    ).toBeUndefined();
    expect(
      h.service.view(h.bob, h.id, clientOf(h.bob.sessionKey)).aggregateRestore,
    ).toBeUndefined();
    expect(h.service.view(h.alice, h.id, h.client).aggregateRestore).toBeUndefined();
    const unfinished = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key, true);
    expect(unfinished.rowAddition?.child?.id).toBe(child.id);
    expect(unfinished.rowAddition?.draft).toEqual(staged);
    const finished = await call({ action: 'finish', executionId: child.id });
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toEqual({
      functionId: h.f.edit.id,
      key: h.f.key,
    });
    const restored = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key, true);
    expect(restored.rowAddition?.child).toBeUndefined();
    expect(restored.rowAddition?.draft).toEqual(finished.draft);
    await expect(call({ action: 'finish', executionId: child.id })).rejects.toThrow();
    const payload = { ...base, definitionRevision: 1, ...finished.draft! };
    expect(
      h.service.aggregateWrite(h.bob, h.id, h.otherClient, h.f.edit.id, payload, true),
    ).toEqual({ checked: true });
    expect(
      h.service.aggregateWrite(h.bob, h.id, h.otherClient, h.f.edit.id, payload, false),
    ).toMatchObject({ updated: true, key: h.f.key });
    expect(
      h.store.applicationList(h.id, h.f.detail.id + '_CRUD', {}, 'owner').records,
    ).toHaveLength(1);
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeUndefined();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('terminal aggregate restore is scoped to a current grant, session and unexpired owner frame', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      { definitionRevision: 1, values: { ...h.f.key, TITLE: 'before' } },
      'owner',
    );
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    const child = (
      await h.service.aggregateAddition(
        h.bob,
        h.id,
        h.otherClient,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          action: 'call',
          button: 0,
          key: h.f.key,
          revision: snapshot.revision,
          draft: { header: { ...h.f.key, TITLE: 'draft' }, rows: [] },
        }),
      )
    ).child!;
    await h.service.reply(h.bob, h.id, h.otherClient, child.id, {
      stepId: child.pending!.stepId,
      cancel: false,
      values: {},
    });
    expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeTruthy();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    try {
      expect(h.service.view(h.bob, h.id, h.otherClient).aggregateRestore).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
    const original = h.store.terminalAggregateRestore.bind(h.store);
    vi.spyOn(h.store, 'terminalAggregateRestore').mockImplementationOnce((...args) => {
      const result = original(...args);
      h.users.edit(h.id, profile('bob', ''), 1);
      return result;
    });
    expect(() => h.service.view(h.bob, h.id, h.otherClient)).toThrow();
    await h.sessions.waitForRevocations();
    expect(() => h.service.view(h.bob, h.id, h.otherClient)).toThrow();
  } finally {
    vi.restoreAllMocks();
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('an aggregate addition result is withheld when its grant changes during an awaited operation', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'before' },
      },
      'owner',
    );
    const snapshot = h.service.aggregate(h.bob, h.id, h.otherClient, h.f.edit.id, h.f.key);
    const original = h.store.aggregateAddition.bind(h.store);
    vi.spyOn(h.store, 'aggregateAddition').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      h.users.edit(h.id, profile('bob', ''), 1);
      return result;
    });
    await expect(
      h.service.aggregateAddition(
        h.bob,
        h.id,
        h.otherClient,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          key: h.f.key,
          revision: snapshot.revision,
          action: 'list',
          draft: { header: { ...h.f.key, TITLE: 'draft' }, rows: [] },
        }),
      ),
    ).rejects.toThrow();
    await h.sessions.waitForRevocations();
    expect((Reflect.get(h.store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct CRUD, picker, list and detail return explicit business projections without widening grants', async () => {
  const h = await fixture();
  try {
    const created = h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'create', {
      definitionRevision: 1,
      values: h.f.candidates[0]!,
    })!;
    expect(created.key).toEqual({ YEAR: '2026', ACCOUNT: 'A', CODE: 'P0', VER: '1' });
    const read = h.service.record(h.alice, h.id, h.client, h.fn.id, created.key);
    expect(read.values[h.f.source.id + '.NAME']).toBe('候補0');
    const picker = h.service.picker(h.alice, h.id, h.client, h.fn.id, {});
    expect(picker.total).toBe(1);
    const options = h.service.fieldOptions(h.alice, h.id, h.client, h.fn.id, '');
    expect(options.revision).toBe(1);
    const list = h.service.list(h.alice, h.id, h.client, h.list.id, {});
    expect(list.total).toBe(1);
    const updated = h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { NAME: 'updated' },
    })!;
    expect(updated.values.NAME).toBe('updated');
    expect(
      h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'delete', {
        definitionRevision: 1,
        key: updated.key,
        revision: updated.revision,
        values: {},
      }),
    ).toBeNull();
    expect(h.service.list(h.alice, h.id, h.client, h.list.id, {}).total).toBe(0);
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'header' },
      },
      'owner',
    );
    h.store.writeApplicationRecord(
      h.id,
      h.f.detail.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, SKU: 'S1', EDITION: '1', LABEL: 'detail' },
      },
      'owner',
    );
    const detailOptions = h.service.fieldOptions(h.bob, h.id, h.otherClient, h.f.edit.id, '');
    expect(detailOptions.details).toHaveProperty(h.f.edit.details[0]!.id);
    const detail = h.service.detail(
      h.bob,
      h.id,
      h.otherClient,
      h.f.edit.id,
      h.f.edit.details[0]!.id,
      h.f.key,
      {},
    );
    expect(detail.total).toBe(1);
    expect(() =>
      h.service.detail(h.alice, h.id, h.client, h.f.edit.id, h.f.edit.details[0]!.id, h.f.key, {}),
    ).toThrow();
    const detailSpy = vi.spyOn(h.store, 'applicationDetail');
    expect(() =>
      h.service.detail(h.bob, h.id, h.otherClient, h.f.edit.id, 'invented', h.f.key, {}),
    ).toThrow();
    expect(detailSpy).not.toHaveBeenCalled();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct pages and records discard unknown structural fields and recheck grant before delivery', async () => {
  const h = await fixture();
  try {
    h.service.writeRecord(h.alice, h.id, h.client, h.fn.id, 'create', {
      definitionRevision: 1,
      values: h.f.candidates[0]!,
    });
    const original = h.store.applicationList.bind(h.store);
    const spy = vi.spyOn(h.store, 'applicationList');
    spy.mockImplementationOnce((...args) => {
      const page = structuredClone(original(...args));
      Reflect.set(page, 'hostOnly', 'not-visible');
      Reflect.set(page.records[0]!, 'script', 'not-visible');
      return page;
    });
    expect(JSON.stringify(h.service.list(h.alice, h.id, h.client, h.list.id, {}))).not.toContain(
      'not-visible',
    );
    const originalOptions = h.store.applicationFieldOptions.bind(h.store);
    vi.spyOn(h.store, 'applicationFieldOptions').mockImplementationOnce((...args) => {
      const options = structuredClone(originalOptions(...args));
      Reflect.set(options, 'privateStructure', 'not-visible');
      if (options.filterMetadata)
        Reflect.set(options.filterMetadata, 'diagnostic', 'private-secret-value');
      return options;
    });
    const safeOptions = h.service.fieldOptions(h.alice, h.id, h.client, h.list.id, '');
    expect(JSON.stringify(safeOptions)).not.toContain('not-visible');
    expect(JSON.stringify(safeOptions)).not.toContain('private-secret-value');
    spy.mockImplementationOnce((...args) => {
      const page = original(...args);
      h.users.edit(h.id, profile('alice', ''), 1);
      return page;
    });
    expect(() => h.service.list(h.alice, h.id, h.client, h.list.id, {})).toThrow();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct reference exposes business rows and rendering metadata, never raw scripts or unknown definition attributes', async () => {
  const h = await fixture();
  try {
    const original = h.store.applicationReference.bind(h.store);
    vi.spyOn(h.store, 'applicationReference').mockImplementationOnce((...args) => {
      const result = structuredClone(original(...args));
      Reflect.set(result.records[0]!, 'hostOnly', 'do-not-copy');
      return result;
    });
    const result = h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0);
    expect(result.total).toBe(1);
    expect(result.records[0]!.values.DESCRIPTION).toBe('business value');
    expect(result.table.id).toBe(h.f.dictionary.id);
    expect(result.reference.fields).toEqual(['STATE']);
    expect(result.table.scripts).toEqual([]);
    expect(result.table.references).toEqual([]);
    expect(result.table.attributes).not.toHaveProperty('DBPassword');
    expect(result.table.fields[1]!.attributes).not.toHaveProperty('Private');
    expect(JSON.stringify(result)).not.toContain('secret-script-body');
    expect(JSON.stringify(result)).not.toContain('private-secret-value');
    expect(JSON.stringify(result)).not.toContain('do-not-copy');
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('a grant change during the direct reference read prevents delivery of the already read rows', async () => {
  const h = await fixture();
  try {
    const original = h.store.applicationReference.bind(h.store);
    vi.spyOn(h.store, 'applicationReference').mockImplementationOnce((...args) => {
      const result = original(...args);
      h.users.edit(h.id, profile('alice', ''), 1);
      return result;
    });
    expect(() =>
      h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0),
    ).toThrow();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('direct record commit is rolled back when the runtime grant changes during its transaction', async () => {
  const h = await fixture();
  try {
    let reads = 0;
    h.onResolve(() => {
      if (++reads === 3) h.users.edit(h.id, profile('alice', ''), 1);
    });
    expect(() =>
      h.store.writeApplicationRecord(
        h.id,
        h.fn.id,
        'create',
        {
          definitionRevision: 1,
          values: h.f.candidates[0]!,
        },
        h.client,
      ),
    ).toThrow();
    expect(reads).toBe(3);
    await h.sessions.waitForRevocations();
    h.onResolve(() => {});
    expect(h.store.applicationList(h.id, h.fn.id, {}, 'owner').records).toEqual([]);
    h.store.writeApplicationRecord(
      h.id,
      h.fn.id,
      'create',
      {
        definitionRevision: 1,
        values: h.f.candidates[0]!,
      },
      'owner',
    );
    expect(h.store.applicationList(h.id, h.fn.id, {}, 'owner').records).toHaveLength(1);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('retained aggregate commit rolls back when its owner grant changes immediately before checkpoint', async () => {
  const h = await fixture();
  try {
    h.store.writeApplicationRecord(
      h.id,
      h.f.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...h.f.key, TITLE: 'original' },
      },
      'owner',
    );
    const snapshot = h.store.applicationAggregate(h.id, h.f.edit.id, h.f.key, h.client);
    let reads = 0;
    h.onResolve(() => {
      if (++reads === 2) h.users.edit(h.id, profile('alice', ''), 1);
    });
    expect(() =>
      h.store.writeApplicationAggregate(
        h.id,
        h.f.edit.id,
        {
          key: h.f.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          header: { ...h.f.key, TITLE: 'must-roll-back' },
          rows: [],
        },
        h.client,
      ),
    ).toThrow();
    expect(reads).toBe(2);
    await h.sessions.waitForRevocations();
    h.onResolve(() => {});
    const header = h.store.applicationRecord(h.id, h.f.header.id + '_CRUD', h.f.key, 'owner');
    expect(header.values[h.f.header.id + '.TITLE']).toBe('original');
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('ungranted, invented and foreign reference requests fail before storage, and revoked grants stay denied', async () => {
  const h = await fixture();
  try {
    const spy = vi.spyOn(h.store, 'applicationReference');
    for (const attempt of [
      () => h.service.reference(h.bob, h.id, h.otherClient, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, randomUUID(), h.client, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.otherClient, h.fn.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.client, h.f.edit.id, 'category', '', 0),
      () => h.service.reference(h.alice, h.id, h.client, h.fn.id, 'invented', '', 0),
    ])
      expect(attempt).toThrow();
    expect(spy).not.toHaveBeenCalled();
    h.users.edit(h.id, profile('alice', ''), 1);
    expect(() =>
      h.service.reference(h.alice, h.id, h.client, h.fn.id, 'category', '', 0),
    ).toThrow();
    expect(spy).not.toHaveBeenCalled();
    await h.sessions.waitForRevocations();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);
