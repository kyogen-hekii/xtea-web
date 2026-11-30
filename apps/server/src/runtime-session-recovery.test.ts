import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import {
  durableWorkspaceImage,
  executionClient,
  pendingWorkspaceImage,
  sessionFor,
  workspaceDiscardFixture,
} from '../../../tests/fixtures/workspace-discard';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import {
  recoveryStorage,
  runtimeHostStorage,
  RuntimeHostLock,
  RuntimeSessions,
} from './runtime-auth';

const origin = 'http://localhost';
const password = 'private password';
const headers = (cookie: string, lifetime?: string) => ({
  origin,
  cookie,
  'content-type': 'application/json',
  ...(lifetime ? { 'x-xtea-runtime-lifetime': lifetime } : {}),
});
const post = (body: unknown, cookie = '', lifetime?: string) => ({
  method: 'POST',
  headers: headers(cookie, lifetime),
  body: JSON.stringify(body),
});
async function fixture(
  workspace?: ReturnType<typeof workspaceDiscardFixture>,
  authorizeRetry?: Parameters<ProjectStore['enableSessionWorkspaceRoots']>[0],
  addition?: ReturnType<typeof rowAdditionFixture>,
) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-session-recovery-'));
  const store = new ProjectStore(root);
  await setupOwner(root, 'owner', 'owner secret');
  const f = workspace ?? executionFixture('SessionRecovery');
  if (workspace) store.enableSessionWorkspaceRoots(authorizeRetry);
  else
    f.root.scripts[0]!.text = `
    var write=instance.createTableOperator('Insert','${f.table.id}');
    write.setValueOf('ID',1);write.setValueOf('COUNT',1);write.execute();instance.commit();
    var input=session.getInputDialog();input.request('Recovery wait');
    var tail=instance.createTableOperator('Insert','${f.table.id}');
    tail.setValueOf('ID',2);tail.setValueOf('COUNT',2);tail.execute();
  `;
  if (addition) {
    f.document.tables.push(...addition.document.tables);
    f.document.functions.push(...addition.document.functions);
    f.document.menus[0]!.functions.push(addition.edit.id);
  }
  const project = store.create({ name: 'Recovery' }).id;
  const other = store.create({ name: 'Other project' }).id;
  for (const id of [project, other]) {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
  }
  const users = new ProjectUsers(root);
  for (const [p, id] of [
    [project, 'alice'],
    [project, 'bob'],
    [other, 'alice'],
  ] as const)
    users.create(
      p,
      {
        id,
        name: id,
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'ALL',
      },
      await createStrongCredential(password),
    );
  let clock = Date.now();
  const runtimeSessions = new RuntimeSessions(store, workspace ? () => clock : undefined);
  const app = createApp(store, [origin], { runtimeSessions });
  if (addition)
    store.writeApplicationRecord(project, addition.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...addition.key, TITLE: 'Detached parent' },
    });
  async function login(id: string, p = project, secret = password) {
    const response = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: p, id, password: secret }),
    );
    expect(response.status).toBe(200);
    return {
      cookie: response.headers.get('set-cookie')!.split(';')[0]!,
      lifetime: (await response.json()).runtimeLifetime as string,
    };
  }
  async function request(
    client: { cookie: string; lifetime: string },
    op: string,
    data: unknown,
    p = project,
  ) {
    return app.request(
      `${origin}/api/projects/${p}/execute/session-recovery/${op}`,
      post(
        op === 'intent'
          ? { functionId: f.root.id, ...(data as object) }
          : op === 'marker'
            ? data
            : op === 'confirm'
              ? {
                  attemptId: (data as { attemptId: string }).attemptId,
                  runId: (data as { runId: string }).runId,
                }
              : { attemptId: (data as { attemptId: string }).attemptId },
        client.cookie,
        client.lifetime,
      ),
    );
  }
  return {
    root,
    store,
    app,
    runtimeSessions,
    users,
    project,
    other,
    f,
    login,
    request,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

async function close(h: Awaited<ReturnType<typeof fixture>>) {
  await h.store.closeExecutions();
  h.runtimeSessions.closeRecovery();
  vi.restoreAllMocks();
  rmSync(h.root, { recursive: true, force: true });
}

test('RV-I05-1102A-04: another project can authenticate, read, run and log out after an execution disposal failure', async () => {
  const h = await fixture();
  try {
    const start = (client: Awaited<ReturnType<typeof h.login>>, project: string) =>
      h.app.request(
        `${origin}/api/projects/${project}/execute/${h.f.root.id}/start`,
        post(
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          client.cookie,
          client.lifetime,
        ),
      );
    const alice = await h.login('alice');
    const first = await (await start(alice, h.project)).json();
    expect(first.status, first.error).toBe('waiting');
    const entries = Reflect.get(h.store, 'executions') as Map<
      string,
      {
        client: string;
        execution: { disposalFailure?: Error };
        active: { session: { id: string } };
      }
    >;
    const broken = entries.get(first.id)!;
    const injected = new Error('injected owner disposal failure');
    const workspace = h.store.sessionWorkspaces.lookup(broken.active.session.id);
    if (h.store.sessionWorkspaceRootsEnabled) {
      expect(workspace).toBeDefined();
      const port = workspace!.port;
      const release = port.returnBorrow.bind(port);
      vi.spyOn(port, 'returnBorrow').mockImplementationOnce((use) => {
        expect(release(use).kind).toBe('returned');
        return { kind: 'failed', cause: injected };
      });
    } else {
      Reflect.set(broken.execution, 'selectionRules', {
        close: () => {
          throw injected;
        },
      });
    }
    const cancelled = await h.store.cancelExecution(h.project, first.id, broken.client);
    if (workspace) {
      expect(cancelled.status).toBe('cancelled');
      const failure = broken.execution.disposalFailure;
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors).toContain(injected);
    } else expect(cancelled.error).toContain(injected.message);

    // Real password/DB login controls, including another principal in A's project.
    expect(await h.login('bob')).toBeTruthy();
    const other = await h.login('alice', h.other);
    expect(h.store.application(h.other).revision).toBe(1);
    expect(
      (await h.app.request(origin + '/api/auth/session', { headers: headers(other.cookie) }))
        .status,
    ).toBe(200);
    const secondResponse = await start(other, h.other);
    expect(secondResponse.status).toBe(200);
    const second = await secondResponse.json();
    expect(second.status, second.error).toBe('waiting');
    const secondEntry = entries.get(second.id)!;
    const db = Reflect.get(secondEntry.execution, 'db') as DatabaseSync;
    const logout = (input: object) =>
      h.app.request(origin + '/api/auth/logout', post(input, other.cookie, other.lifetime));
    if (workspace) {
      const busy = await logout({});
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({
        logout: { sessions: [expect.objectContaining({ status: 'busy' })] },
      });
      const release = await logout({ releaseBusy: true });
      expect(release.status).toBe(409);
      expect(await release.json()).toMatchObject({ released: 1 });
    }
    expect((await logout(workspace ? { retryId: randomUUID() } : {})).status).toBe(200);
    if (workspace)
      expect(h.store.sessionWorkspaces.lookup(secondEntry.active.session.id)).toBeUndefined();
    else expect(db.isOpen).toBe(false);
    expect(entries.has(second.id)).toBe(false);
    await expect(h.store.closeExecutions()).rejects.toThrow('disposal failed');
  } finally {
    await h.store.closeExecutions().catch(() => undefined);
    h.runtimeSessions.closeRecovery(false);
    vi.restoreAllMocks();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('RV-I05-1102A-01: failed shutdown durably blocks a real successor until P3 owner confirmation', async () => {
  const h = await fixture();
  let successor: RuntimeSessions | undefined;
  const nextStore = new ProjectStore(h.root);
  try {
    expect(await h.login('alice')).toBeTruthy();
    await h.store.closeExecutions();
    h.runtimeSessions.closeRecovery(false);
    const reader = new DatabaseSync(runtimeHostStorage.lockPath(h.root), {
      readOnly: true,
      timeout: 0,
    });
    try {
      const record = JSON.parse(
        String(reader.prepare('SELECT payload FROM host_record WHERE singleton=1').get()!.payload),
      );
      expect(record.state).toBe('blocked');
      expect(record.predecessor.generation).toBe(record.generation);
    } finally {
      reader.close();
    }
    successor = new RuntimeSessions(nextStore);
    const status = await successor.ownerRecoveryStatus();
    expect(status.state).toBe('blocked');
    await expect(successor.login(h.project, 'alice', password)).rejects.toThrow('停止');
    if (status.state !== 'blocked') throw Error('blocked successor required');
    expect(await successor.attestStopped(status.revision, 'owner', () => false)).toBe(false);
    expect(await successor.attestStopped(status.revision, 'owner', () => true)).toBe(true);
    expect((await successor.ownerRecoveryStatus()).state).toBe('ready');
    expect(await successor.login(h.project, 'alice', password)).toBeTruthy();
  } finally {
    await nextStore.closeExecutions();
    successor?.closeRecovery();
    await close(h);
  }
}, 30000);

test('RV-I05-1102A-01: failed blocked-record persistence retains the lock and cannot be weakened by a later clean-close call', async () => {
  const h = await fixture();
  const successors: RuntimeSessions[] = [];
  const nextStore = new ProjectStore(h.root);
  const original = RuntimeHostLock.prototype.writeRecord;
  let fault: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await h.login('alice');
    await h.store.closeExecutions();
    fault = vi.spyOn(RuntimeHostLock.prototype, 'writeRecord').mockImplementation(function (
      this: RuntimeHostLock,
      record,
    ) {
      if (record.state === 'blocked') throw Error('blocked host record I/O failure');
      return original.call(this, record);
    });
    expect(() => h.runtimeSessions.closeRecovery(false)).toThrow('blocked host record I/O failure');
    const denied = new RuntimeSessions(nextStore);
    successors.push(denied);
    expect((await denied.ownerRecoveryStatus()).state).toBe('unavailable');
    await expect(denied.login(h.project, 'alice', password)).rejects.toThrow();
    fault.mockRestore();
    // The first failure is sticky: default true is not proof for this old host.
    h.runtimeSessions.closeRecovery();
    const blocked = new RuntimeSessions(nextStore);
    successors.push(blocked);
    expect((await blocked.ownerRecoveryStatus()).state).toBe('blocked');
    await expect(blocked.login(h.project, 'alice', password)).rejects.toThrow('停止');
  } finally {
    fault?.mockRestore();
    h.runtimeSessions.closeRecovery(false);
    await nextStore.closeExecutions();
    for (const successor of successors) successor.closeRecovery();
    await close(h);
  }
}, 30000);

test('recovery is attempt- and principal-bound; the caller may inspect but not end itself or another user', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    const intentResponse = await h.request(old, 'intent', { requestId: randomUUID() });
    expect(intentResponse.status).toBe(200);
    expect(intentResponse.headers.get('set-cookie')).toBeNull();
    const intent = await intentResponse.json();
    expect(intent.lifetime).toBe(old.lifetime);
    expect((await (await h.request(old, 'check', intent)).json()).status).toBe('current');
    expect((await (await h.request(old, 'end', intent)).json()).status).toBe('current');
    const current = await h.login('alice');
    const bob = await h.login('bob');
    const crossProject = await h.login('alice', h.other);
    expect((await (await h.request(current, 'check', intent)).json()).status).toBe('alive');
    for (const client of [bob, crossProject]) {
      const targetProject = client === bob ? h.project : h.other;
      const check = await h.request(client, 'check', intent, targetProject);
      const end = await h.request(client, 'end', intent, targetProject);
      expect(check.status).toBe(404);
      expect(end.status).toBe(404);
      expect(await check.json()).toEqual(await end.json());
    }
    const changed = { ...intent, attemptId: randomUUID() };
    expect((await h.request(current, 'check', changed)).status).toBe(404);
    expect((await h.request(current, 'end', changed)).status).toBe(404);
    const forged = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/end`,
      post(
        { attemptId: intent.attemptId, lifetime: 'A'.repeat(22) },
        current.cookie,
        current.lifetime,
      ),
    );
    expect(forged.status).toBe(422); // Client-supplied authority fields are rejected.
    expect((await (await h.request(current, 'check', intent)).json()).status).toBe('alive');
    expect(
      (await h.app.request(origin + '/api/auth/session', { headers: headers(bob.cookie) })).status,
    ).toBe(200);
    const owner = await loginOwner(h.app, 'owner', 'owner secret');
    const ownerDenied = await h.request({ cookie: owner.cookie, lifetime: '' }, 'end', intent);
    expect(ownerDenied.status).toBe(404);
    expect(ownerDenied.headers.get('set-cookie')).toBeNull();
    expect((await (await h.request(current, 'check', intent)).json()).status).toBe('alive');
  } finally {
    await close(h);
  }
}, 30000);

test('only the caller’s durable row blocks starts; stale cookies are ignored', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    const created = await h.request(old, 'intent', { requestId: randomUUID() });
    expect(created.headers.get('set-cookie')).toBeNull();
    const intent = await created.json();
    const stale = { ...old, cookie: old.cookie + '; xtea-recovery-deadbeef=stale' };
    expect((await (await h.request(stale, 'marker', {})).json()).marker).toEqual(intent);
    const bob = await h.login('bob');
    expect(
      (
        await (
          await h.request(
            { ...bob, cookie: bob.cookie + '; xtea-recovery-deadbeef=stale' },
            'marker',
            {},
          )
        ).json()
      ).marker,
    ).toBeNull();
    const start = vi.spyOn(h.store, 'startExecution');
    const blocked = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        stale.cookie,
        stale.lifetime,
      ),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.headers.get('set-cookie')).toBeNull();
    expect(start).not.toHaveBeenCalled();
    const current = await h.login('alice');
    expect(
      (await h.request(current, 'acknowledge', { ...intent, attemptId: randomUUID() })).status,
    ).toBe(404);
    expect((await h.request(bob, 'acknowledge', intent)).status).toBe(404);
    expect(await (await h.request(current, 'acknowledge', intent)).json()).toEqual({
      acknowledged: true,
      attemptId: intent.attemptId,
    });
    expect(await (await h.request(current, 'marker', {})).json()).toMatchObject({
      marker: intent,
      acknowledged: true,
    });
    expect(
      (
        await h.app.request(
          `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
          post(
            { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            current.cookie,
            current.lifetime,
          ),
        )
      ).status,
    ).toBe(409);
    expect((await h.request(current, 'end', { ...intent, attemptId: randomUUID() })).status).toBe(
      404,
    );
    expect((await (await h.request(current, 'marker', {})).json()).marker).toEqual(intent);
    const result = await h.request(current, 'end', intent);
    expect((await result.json()).status).toBe('ended');
    expect(result.headers.get('set-cookie')).toBeNull();
  } finally {
    await close(h);
  }
}, 30000);

test('two data roots with the same project and user ignore each other’s attempts and old cookies', async () => {
  const a = await fixture();
  const root = mkdtempSync(join(resolve('.scratch'), 's12-other-root-'));
  const bStore = new ProjectStore(root);
  const bSessions = new RuntimeSessions(bStore);
  try {
    cpSync(join(a.root, a.project), join(root, a.project), { recursive: true });
    cpSync(join(a.root, '.xtea-project-users.sqlite3'), join(root, '.xtea-project-users.sqlite3'));
    await setupOwner(root, 'other-owner', 'other password');
    const aUser = await a.login('alice');
    const intent = await (await a.request(aUser, 'intent', { requestId: randomUUID() })).json();
    const b = createApp(bStore, [origin], { runtimeSessions: bSessions });
    const login = await b.request(
      origin + '/api/auth/runtime/login',
      post({ project: a.project, id: 'alice', password }),
    );
    expect(login.status).toBe(200);
    const oldShadowName =
      'xtea-recovery-' +
      createHash('sha256')
        .update(JSON.stringify([a.project, 'alice']))
        .digest('hex')
        .slice(0, 32);
    const cookie =
      login.headers.get('set-cookie')!.split(';')[0]! + '; ' + oldShadowName + '=old-root';
    const lifetime = (await login.json()).runtimeLifetime;
    const marker = await b.request(
      `${origin}/api/projects/${a.project}/execute/session-recovery/marker`,
      post({}, cookie, lifetime),
    );
    expect((await marker.json()).marker).toBeNull();
    const started = await b.request(
      `${origin}/api/projects/${a.project}/execute/${a.f.root.id}/start`,
      post({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }, cookie, lifetime),
    );
    expect(started.status, await started.text()).toBe(200);
    expect((await (await a.request(aUser, 'marker', {})).json()).marker).toEqual(intent);
  } finally {
    await bStore.closeExecutions();
    bSessions.closeRecovery();
    rmSync(root, { recursive: true, force: true });
    await close(a);
  }
}, 30000);

test('an abandoned pre-publication temp is retained and needs proof before first admission', async () => {
  const h = await fixture();
  try {
    const abandoned = join(h.root, `.xtea-runtime-intents.${randomUUID()}.tmp`);
    writeFileSync(abandoned, 'interrupted schema initialization');
    expect(
      (
        await h.app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const status = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(
      (
        await h.app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const alice = await h.login('alice');
    expect((await (await h.request(alice, 'marker', {})).json()).marker).toBeNull();
    const result = await h.request(alice, 'intent', { requestId: randomUUID() });
    expect(result.status).toBe(200);
    expect(lstatSync(abandoned).isFile()).toBe(true);
    expect((await (await h.request(alice, 'marker', {})).json()).marker.attemptId).toBe(
      (await result.json()).attemptId,
    );
  } finally {
    await close(h);
  }
}, 30000);

test('failure between schema creation and publication leaves no partial registry or dispatch', async () => {
  const h = await fixture();
  const restartedStore = new ProjectStore(h.root);
  const restarted = new RuntimeSessions(restartedStore);
  try {
    const link = vi.spyOn(recoveryStorage, 'link').mockImplementationOnce(() => {
      throw Error('injected publication interruption');
    });
    const failed = await h.app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(failed.status).toBe(503);
    expect(
      lstatSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { throwIfNoEntry: false }),
    ).toBeUndefined();
    link.mockRestore();
    expect(
      (
        await h.app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    h.runtimeSessions.closeRecovery(); // No dispatch happened; simulate a fresh server.
    await restarted.prepareRecoveryAtStartup();
    const app = createApp(restartedStore, [origin], { runtimeSessions: restarted });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    expect(
      (
        await (
          await app.request(
            `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
            post({}, cookie, lifetime),
          )
        ).json()
      ).marker,
    ).toBeNull();
    expect(
      (
        await app.request(
          `${origin}/api/projects/${h.project}/execute/session-recovery/intent`,
          post({ requestId: randomUUID(), functionId: h.f.root.id }, cookie, lifetime),
        )
      ).status,
    ).toBe(200);
  } finally {
    await restartedStore.closeExecutions();
    restarted.closeRecovery();
    await close(h);
  }
}, 30000);

test('a durable intent admits its exact detached dispatch once, even with all browser copies removed', async () => {
  const f = rowAdditionFixture('IntentParent');
  const h = await fixture(undefined, undefined, f);
  try {
    const old = await h.login('alice');
    const url = `${origin}/api/projects/${h.project}/execute/${f.edit.id}/aggregate`;
    const opened = await h.app.request(url, post(f.key, old.cookie, old.lifetime));
    expect(opened.status, await opened.clone().text()).toBe(200);
    const offer = await opened.json();
    const body = {
      action: 'call',
      // A nonexistent button rejects the actual business operation after the durable claim.
      button: 1,
      key: f.key,
      revision: offer.revision,
      draft: { header: {}, rows: [] },
    };
    const cookie = [old.cookie, opened.headers.get('set-cookie')?.split(';')[0]]
      .filter(Boolean)
      .join('; ');
    const attempt = randomUUID();
    const call = (detached?: string) =>
      h.app.request(url + '/add', {
        ...post(body, cookie, old.lifetime),
        headers: {
          ...headers(cookie, old.lifetime),
          ...(offer.directWrite && {
            'x-xtea-aggregate-owner': offer.frameId,
            'x-xtea-aggregate-attempt': attempt,
          }),
          ...(detached && { 'x-xtea-detached-request': detached }),
        },
      });
    expect((await call()).status).toBe(409);
    const created = await h.request({ ...old, cookie }, 'intent', {
      requestId: randomUUID(),
      functionId: f.edit.id,
    });
    expect(created.status).toBe(200);
    const intent = await created.json();
    const missingHeader = await call();
    expect(missingHeader.status).toBe(409);
    expect(missingHeader.headers.get('set-cookie')).toBeNull();
    const first = await call(intent.attemptId);
    expect(first.status, await first.clone().text()).toBe(422);
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { readOnly: true });
    expect(db.prepare('SELECT state,child_id FROM detached_intents').get()).toMatchObject({
      state: 'claimed',
      child_id: null,
    });
    db.close();
    const second = await call(intent.attemptId);
    expect(second.status).toBe(409);
    expect((await (await h.request({ ...old, cookie }, 'marker', {})).json()).marker).toEqual(
      intent,
    );
  } finally {
    await close(h);
  }
}, 30000);

test('detected damaged registry blocks every principal until restart', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    await h.request(old, 'intent', { requestId: randomUUID() });
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'));
    db.prepare("UPDATE detached_intents SET intent = 'damaged'").run();
    db.close();
    // Bob has no row: a damaged different row must not masquerade as a safe
    // empty registry and clear his browser marker.
    const bob = await h.login('bob');
    expect((await h.request(bob, 'marker', {})).status).toBe(503);
    expect((await h.request(old, 'marker', {})).status).toBe(503);
    const blocked = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        old.cookie,
        old.lifetime,
      ),
    );
    expect(blocked.status).toBe(503);
    expect((await blocked.json()).error).toContain('管理者がサーバーを再起動');
  } finally {
    await close(h);
  }
}, 30000);

test('logout revokes a session but withholds recovery confirmation when the registry is damaged', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    await h.request(old, 'intent', { requestId: randomUUID() });
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'));
    db.prepare("UPDATE detached_intents SET intent = 'damaged'").run();
    db.close();
    const response = await h.app.request(
      origin + '/api/auth/logout',
      post({}, old.cookie, old.lifetime),
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain('管理者がサーバーを再起動');
    expect(
      (
        await (
          await h.app.request(origin + '/api/auth/session', { headers: headers(old.cookie) })
        ).json()
      ).authenticated,
    ).toBe(false);
  } finally {
    await close(h);
  }
}, 30000);

test('a missing observed registry fails closed without regenerating it while running', async () => {
  const h = await fixture();
  const fresh = new RuntimeSessions(h.store);
  try {
    const old = await h.login('alice');
    const created = await h.request(old, 'intent', { requestId: randomUUID() });
    const intent = await created.json();
    const path = join(h.root, '.xtea-runtime-intents.sqlite3');
    renameSync(path, path + '.held');
    expect((await h.request(old, 'marker', {})).status).toBe(503);
    expect(lstatSync(path, { throwIfNoEntry: false })).toBeUndefined();
    renameSync(path + '.held', path);
    expect((await h.request(old, 'marker', {})).status).toBe(503);
    h.runtimeSessions.closeRecovery(); // No child was dispatched.
    await fresh.prepareRecoveryAtStartup();
    const app = createApp(h.store, [origin], { runtimeSessions: fresh });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    expect(
      (
        await (
          await app.request(
            `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
            post({}, cookie, lifetime),
          )
        ).json()
      ).marker,
    ).toEqual(intent);
  } finally {
    fresh.closeRecovery();
    await close(h);
  }
}, 30000);

test('confirmation cannot clear the registry using an unrelated owned run', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    const start = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        old.cookie,
        old.lifetime,
      ),
    );
    expect(start.status).toBe(200);
    const executionCookie = start.headers.get('set-cookie')!.split(';')[0]!;
    const run = await start.json();
    expect(run.status).toBe('waiting');
    const created = await h.request(old, 'intent', { requestId: randomUUID() });
    const intent = await created.json();
    const client = { ...old, cookie: [old.cookie, executionCookie].join('; ') };
    const forged = await h.request(client, 'confirm', { ...intent, runId: run.id });
    expect(forged.status).toBe(404);
    expect(forged.headers.get('set-cookie')).toBeNull();
    expect((await (await h.request(client, 'marker', {})).json()).marker).toEqual(intent);
  } finally {
    await close(h);
  }
}, 30000);

test('ending the old session publishes no ended evidence until its real revocation drain completes', async () => {
  const h = await fixture();
  let release!: () => void, observed!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const entered = new Promise<void>((resolve) => (observed = resolve));
  try {
    const old = await h.login('alice');
    const start = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        old.cookie,
        old.lifetime,
      ),
    );
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ status: 'waiting', commits: 1 });
    const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
    const rows = () =>
      h.store
        .applicationList(
          h.project,
          h.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
          {},
        )
        .records.map((row) => Number(row.key.ID));
    const current = await h.login('alice');
    const bob = await h.login('bob');
    const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
    const spy = vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      const actual = revoke(key);
      observed();
      await actual;
      await held;
    });
    let settled = false;
    const ending = h.request(current, 'end', intent).then((response) => {
      settled = true;
      return response;
    });
    await entered;
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(settled).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    release();
    const response = await ending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ended', attemptId: intent.attemptId });
    const checked = await h.request(current, 'check', intent);
    expect(checked.status).toBe(404);
    expect((await (await h.request(current, 'marker', {})).json()).marker).toBeNull();
    expect(rows()).toEqual([1]); // Explicit checkpoint survives; the uncommitted tail never runs.
    const oldStatus = await h.app.request(origin + '/api/auth/session', {
      headers: headers(old.cookie),
    });
    expect((await oldStatus.json()).authenticated).toBe(false);
    const bobStatus = await h.app.request(origin + '/api/auth/session', {
      headers: headers(bob.cookie),
    });
    expect((await bobStatus.json()).user.id).toBe('bob');
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await close(h);
  }
}, 30000);

test('caller revocation during the old drain suppresses ended evidence', async () => {
  const h = await fixture();
  let release!: () => void, observed!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const entered = new Promise<void>((resolve) => (observed = resolve));
  try {
    const old = await h.login('alice');
    const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
    const current = await h.login('alice');
    const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      const work = revoke(key);
      observed();
      await work;
      await held;
    });
    const ending = h.request(current, 'end', intent);
    await entered;
    const account = h.users.list(h.project).find((user) => user.id === 'alice')!;
    const { revision, ...profile } = account;
    h.users.edit(h.project, { ...profile, enabled: false }, revision);
    release();
    const response = await ending;
    expect(response.status).toBe(401);
    expect(await response.json()).not.toHaveProperty('status', 'ended');
  } finally {
    release();
    await close(h);
  }
}, 30000);

test('a failed old-session drain returns no ended evidence', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
    const current = await h.login('alice');
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockRejectedValue(
      Error('injected drain failure'),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await h.request(current, 'end', intent);
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty('status', 'ended');
    error.mockRestore();
  } finally {
    await close(h);
  }
}, 30000);

test('concurrent servers on one root have exactly one runtime holder and two working owners', async () => {
  const h = await fixture();
  const secondRuntime = new RuntimeSessions(h.store);
  try {
    const second = createApp(h.store, [origin], { runtimeSessions: secondRuntime });
    const login = (app: typeof h.app) =>
      app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    const responses = await Promise.all([login(h.app), login(second)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 503]);
    for (const app of [h.app, second]) {
      const owner = await loginOwner(app, 'owner', 'owner secret', origin);
      expect((await app.request(origin + '/api/projects', { headers: owner.headers })).status).toBe(
        200,
      );
    }
  } finally {
    secondRuntime.closeRecovery();
    await close(h);
  }
}, 30000);

test('a second host stays owner-accessible and enables runtime only after restart', async () => {
  const h = await fixture();
  const blocked = new RuntimeSessions(h.store);
  const restarted = new RuntimeSessions(h.store);
  try {
    await h.login('alice');
    const second = createApp(h.store, [origin], { runtimeSessions: blocked });
    const owner = await loginOwner(second, 'owner', 'owner secret', origin);
    expect(
      (await second.request(origin + '/api/projects', { headers: owner.headers })).status,
    ).toBe(200);
    const login = () =>
      second.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    const denied = await login();
    expect(denied.status).toBe(503);
    expect((await denied.json()).error).toMatch(new RegExp(`PID ${process.pid}.*起動`));
    h.runtimeSessions.closeRecovery(); // No execution was dispatched.
    expect((await login()).status).toBe(503); // Failure stays disabled until restart.
    blocked.closeRecovery();
    const after = createApp(h.store, [origin], { runtimeSessions: restarted });
    expect(
      (
        await after.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
  } finally {
    blocked.closeRecovery();
    restarted.closeRecovery();
    await close(h);
  }
}, 30000);

test('a previous host resolves all of its users despite a still-live reused PID', async () => {
  const h = await fixture();
  const successor = new RuntimeSessions(h.store);
  try {
    const oldAlice = await h.login('alice');
    const oldBob = await h.login('bob');
    const aliceIntent = await (
      await h.request(oldAlice, 'intent', { requestId: randomUUID() })
    ).json();
    const bobIntent = await (await h.request(oldBob, 'intent', { requestId: randomUUID() })).json();
    expect(aliceIntent.processId).toBe(process.pid);
    h.runtimeSessions.closeRecovery(); // No child dispatched; the PID stays alive as a reuse surrogate.
    const second = createApp(h.store, [origin], { runtimeSessions: successor });
    for (const [id, intent] of [
      ['alice', aliceIntent],
      ['bob', bobIntent],
    ] as const) {
      const login = await second.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id, password }),
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const lifetime = (await login.json()).runtimeLifetime;
      const check = await second.request(
        `${origin}/api/projects/${h.project}/execute/session-recovery/check`,
        post({ attemptId: intent.attemptId }, cookie, lifetime),
      );
      expect((await check.json()).status).toBe('ended');
    }
  } finally {
    successor.closeRecovery();
    await close(h);
  }
}, 30000);

test('a live foreign host blocks runtime admission until a restart after it dies', async () => {
  const h = await fixture();
  let next: RuntimeSessions | undefined;
  const portProbe = createServer();
  await new Promise<void>((done) => portProbe.listen(0, '127.0.0.1', done));
  const address = portProbe.address();
  if (!address || typeof address === 'string') throw Error('No test port');
  const port = address.port;
  await new Promise<void>((done) => portProbe.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [resolve('dist/server/index.mjs')], {
    env: { ...process.env, XTEA_DATA_DIR: h.root, XTEA_PORT: String(port) },
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    await vi.waitFor(async () => expect((await fetch(url + '/api/health')).status).toBe(200), {
      timeout: 15_000,
      interval: 100,
    });
    const login = await fetch(url + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin: url, 'content-type': 'application/json' },
      body: JSON.stringify({ project: h.project, id: 'alice', password }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    const remotePost = (body: unknown) => ({
      method: 'POST',
      headers: {
        origin: url,
        cookie,
        'content-type': 'application/json',
        'x-xtea-runtime-lifetime': lifetime,
      },
      body: JSON.stringify(body),
    });
    const start = await fetch(
      `${url}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      remotePost({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    );
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ status: 'waiting', commits: 1 });
    const requested = await fetch(
      `${url}/api/projects/${h.project}/execute/session-recovery/intent`,
      remotePost({ requestId: randomUUID(), functionId: h.f.root.id }),
    );
    expect(requested.status).toBe(200);
    const intent = await requested.json();
    expect(intent.processId).toBe(child.pid);
    const blocked = await h.app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(blocked.status).toBe(503);
    expect((await blocked.json()).error).toContain('PID ' + child.pid);
    expect(
      (await (await fetch(url + '/api/auth/session', { headers: { origin: url, cookie } })).json())
        .user.id,
    ).toBe('alice');
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    next = new RuntimeSessions(h.store);
    const restarted = createApp(h.store, [origin], { runtimeSessions: next });
    const loginAfter = await restarted.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(loginAfter.status).toBe(200);
    const cookieAfter = loginAfter.headers.get('set-cookie')!.split(';')[0]!;
    const lifetimeAfter = (await loginAfter.json()).runtimeLifetime;
    const check = await restarted.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/check`,
      post({ attemptId: intent.attemptId }, cookieAfter, lifetimeAfter),
    );
    expect((await check.json()).status).toBe('ended');
    const marker = await restarted.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
      post({}, cookieAfter, lifetimeAfter),
    );
    expect((await marker.json()).marker).toBeNull();
    const list = h.store.applicationList(
      h.project,
      h.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
      {},
    );
    expect(list.records.map((row) => Number(row.key.ID))).toEqual([1]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill('SIGKILL');
      await done;
    }
    next?.closeRecovery();
    await close(h);
  }
}, 45000);

test('a same-inode stopped record proves succession and permits damaged-registry quarantine', async () => {
  const h = await fixture();
  const broken = Buffer.from('half-created registry');
  const path = join(h.root, '.xtea-runtime-intents.sqlite3');
  const next = new RuntimeSessions(h.store);
  try {
    await h.runtimeSessions.prepareRecoveryAtStartup();
    h.runtimeSessions.closeRecovery();
    writeFileSync(path, broken);
    await next.prepareRecoveryAtStartup();
    const backups = readdirSync(h.root).filter((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(h.root, backups[0]!))).toEqual(broken);
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    const marker = await app.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
      post({}, cookie, lifetime),
    );
    expect(await marker.json()).toEqual({ marker: null, acknowledged: false });
    expect(
      (
        await app.request(
          `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
          post(
            { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            cookie,
            lifetime,
          ),
        )
      ).status,
    ).toBe(200);
  } finally {
    await h.store.closeExecutions();
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('startup detects malformed registry rows and preserves the original database before resetting', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  try {
    const user = await h.login('alice');
    const intent = await (await h.request(user, 'intent', { requestId: randomUUID() })).json();
    const path = join(h.root, '.xtea-runtime-intents.sqlite3');
    const db = new DatabaseSync(path);
    db.prepare("UPDATE detached_intents SET intent = 'damaged'").run();
    db.close();
    h.runtimeSessions.closeRecovery(); // No dispatch was made.
    await next.prepareRecoveryAtStartup();
    const backup = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    );
    expect(backup).toBeTruthy();
    const preserved = new DatabaseSync(join(h.root, backup!), { readOnly: true });
    try {
      expect(preserved.prepare('SELECT intent FROM detached_intents').get()?.intent).toBe(
        'damaged',
      );
    } finally {
      preserved.close();
    }
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    expect(
      (
        await (
          await app.request(
            `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
            post({}, cookie, lifetime),
          )
        ).json()
      ).marker,
    ).toBeNull();
    expect(intent.attemptId).toBeTruthy(); // The old attempt was not replayed.
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('startup preserves damaged SQLite sidecars rather than attaching them to a fresh registry', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  const file = '.xtea-runtime-intents.sqlite3';
  try {
    await h.runtimeSessions.prepareRecoveryAtStartup();
    h.runtimeSessions.closeRecovery();
    for (const part of ['', '-journal', '-wal', '-shm'])
      writeFileSync(join(h.root, file + part), 'broken' + part);
    await next.prepareRecoveryAtStartup();
    const backups = readdirSync(h.root).filter((name) => name.includes('.damaged-'));
    expect(backups).toHaveLength(4);
    for (const part of ['', '-journal', '-wal', '-shm']) {
      const saved = backups.find((name) => name.startsWith(file + part + '.damaged-'));
      expect(saved).toBeTruthy();
      expect(readFileSync(join(h.root, saved!), 'utf8')).toBe('broken' + part);
    }
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

(process.platform === 'win32' ? test : test.skip)(
  'registry damage that cannot be moved stays owner-attestable until its ACL is repaired',
  async () => {
    const h = await fixture();
    const next = new RuntimeSessions(h.store);
    const registryPath = join(h.root, '.xtea-runtime-intents.sqlite3');
    const bytes = Buffer.from('corrupt registry retained');
    let account = '';
    let denied = false;
    try {
      await h.runtimeSessions.prepareRecoveryAtStartup();
      h.runtimeSessions.closeRecovery();
      writeFileSync(registryPath, bytes);
      const original = lstatSync(registryPath, { bigint: true });
      const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
      expect(identity.status).toBe(0);
      account = identity.stdout.trim();
      const acl = spawnSync('icacls.exe', [registryPath, '/deny', `${account}:(D)`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(acl.status, acl.stderr).toBe(0);
      denied = true;
      writeFileSync(join(h.root, 'writable-probe'), 'root is writable');
      const app = createApp(h.store, [origin], { runtimeSessions: next });
      const owner = await loginOwner(app, 'owner', 'owner secret', origin);
      const blocked = await (
        await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
      ).json();
      expect(blocked.state).toBe('blocked');
      const held = lstatSync(registryPath, { bigint: true });
      expect([held.dev, held.ino, held.size]).toEqual([original.dev, original.ino, original.size]);
      expect(
        readdirSync(h.root).some((name) =>
          name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
        ),
      ).toBe(false);
      expect(
        (
          await app.request(
            origin + '/api/owner/runtime-host/attest',
            post({ revision: blocked.revision, confirm: true }, owner.cookie),
          )
        ).status,
      ).toBe(409);
      const restored = spawnSync('icacls.exe', [registryPath, '/remove:d', account], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(restored.status, restored.stderr).toBe(0);
      denied = false;
      expect(readFileSync(registryPath)).toEqual(bytes);
      const retry = await (
        await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
      ).json();
      expect(retry.state).toBe('blocked');
      expect(
        (
          await app.request(
            origin + '/api/owner/runtime-host/attest',
            post({ revision: retry.revision, confirm: true }, owner.cookie),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            origin + '/api/auth/runtime/login',
            post({ project: h.project, id: 'alice', password }),
          )
        ).status,
      ).toBe(200);
      const saved = readdirSync(h.root).find((name) =>
        name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
      )!;
      expect(readFileSync(join(h.root, saved))).toEqual(bytes);
    } finally {
      if (denied) {
        const restored = spawnSync('icacls.exe', [registryPath, '/remove:d', account], {
          encoding: 'utf8',
          windowsHide: true,
        });
        expect(restored.status, restored.stderr).toBe(0);
      }
      next.closeRecovery();
      await close(h);
    }
  },
  30000,
);

test('a busy host-evidence registry stays owner-attestable and is never quarantined as damage', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  const registryPath = join(h.root, '.xtea-runtime-intents.sqlite3');
  let busy: DatabaseSync | undefined;
  try {
    await h.runtimeSessions.prepareRecoveryAtStartup();
    h.runtimeSessions.closeRecovery();
    const original = readFileSync(registryPath);
    busy = new DatabaseSync(registryPath);
    busy.exec('BEGIN EXCLUSIVE');
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const owner = await loginOwner(app, 'owner', 'owner secret', origin);
    const status = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(409);
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
    busy.exec('ROLLBACK');
    busy.close();
    busy = undefined;
    expect(readFileSync(registryPath)).toEqual(original);
    const retry = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(retry.state).toBe('blocked');
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: retry.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
  } finally {
    if (busy?.isTransaction) busy.exec('ROLLBACK');
    busy?.close();
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('a valid shared registry is preserved when another live server starts', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  try {
    const old = await h.login('alice');
    const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
    const before = readFileSync(join(h.root, '.xtea-runtime-intents.sqlite3'));
    await next.prepareRecoveryAtStartup();
    expect(readFileSync(join(h.root, '.xtea-runtime-intents.sqlite3'))).toEqual(before);
    expect(
      readdirSync(h.root).filter((name) =>
        name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
      ),
    ).toHaveLength(0);
    expect((await (await h.request(old, 'marker', {})).json()).marker.attemptId).toBe(
      intent.attemptId,
    );
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('startup cannot rotate a damaged registry while a foreign lock is held', async () => {
  const h = await fixture();
  const foreign = await RuntimeHostLock.acquire(h.root);
  foreign.writeRecord({
    generation: randomUUID(),
    processId: process.pid,
    startedAt: Date.now(),
    state: 'admitting',
  });
  foreign.writeHolder(Date.now());
  let foreignOpen = true;
  const blocked = new RuntimeSessions(h.store);
  const later = new RuntimeSessions(h.store);
  const path = join(h.root, '.xtea-runtime-intents.sqlite3');
  const broken = Buffer.from('damaged registry with foreign owner');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    writeFileSync(path, broken);
    await blocked.prepareRecoveryAtStartup();
    expect(log.mock.calls.some(([message]) => String(message).includes('PID ' + process.pid))).toBe(
      true,
    );
    expect(readFileSync(path)).toEqual(broken);
    expect(
      readdirSync(h.root).filter((name) =>
        name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
      ),
    ).toHaveLength(0);
    const app = createApp(h.store, [origin], { runtimeSessions: blocked });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(login.status).toBe(503);
    foreign.close();
    foreignOpen = false;
    // Still blocked in this process; an administrator must restart it.
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    blocked.closeRecovery();
    await later.prepareRecoveryAtStartup();
    const backups = readdirSync(h.root).filter((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(h.root, backups[0]!))).toEqual(broken);
  } finally {
    if (foreignOpen) foreign.close();
    blocked.closeRecovery();
    later.closeRecovery();
    log.mockRestore();
    await close(h);
  }
}, 30000);

test('runtime users and development bypass cannot inspect or attest host succession', async () => {
  const h = await fixture();
  try {
    const alice = await h.login('alice');
    expect(
      (
        await h.app.request(origin + '/api/owner/runtime-host', {
          headers: headers(alice.cookie, alice.lifetime),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: randomUUID(), confirm: true }, alice.cookie, alice.lifetime),
        )
      ).status,
    ).toBe(403);
    const dev = createApp(h.store, [origin], {
      devSkipLogin: true,
      runtimeSessions: h.runtimeSessions,
    });
    expect(
      (await dev.request(origin + '/api/owner/runtime-host', { headers: { origin } })).status,
    ).toBe(403);
    expect(
      (
        await dev.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: randomUUID(), confirm: true }),
        )
      ).status,
    ).toBe(403);
  } finally {
    await close(h);
  }
}, 30000);

test('owner attestation is required before moving an unusable lock and quarantining a damaged registry', async () => {
  const h = await fixture();
  const lockPath = join(h.root, '.xtea-runtime-host.lock');
  const registry = join(h.root, '.xtea-runtime-intents.sqlite3');
  try {
    mkdirSync(lockPath);
    writeFileSync(join(lockPath, 'retained'), 'lock bytes');
    writeFileSync(registry, 'damaged registry');
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const statusPath = origin + '/api/owner/runtime-host';
    const attestPath = statusPath + '/attest';
    const status = await h.app.request(statusPath, { headers: owner.headers });
    expect(status.status).toBe(200);
    const blocked = await status.json();
    expect(blocked.state).toBe('blocked');
    expect(blocked.message).toContain('保存結果が重複');
    expect(readFileSync(join(lockPath, 'retained'), 'utf8')).toBe('lock bytes');
    expect(readFileSync(registry, 'utf8')).toBe('damaged registry');
    expect(
      (await h.app.request(attestPath, post({ revision: blocked.revision, confirm: true }))).status,
    ).toBe(401);
    expect(
      (
        await h.app.request(
          attestPath,
          post({ revision: randomUUID(), confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await h.app.request(
          attestPath,
          post({ revision: blocked.revision, confirm: false }, owner.cookie),
        )
      ).status,
    ).toBe(422);
    const crossOrigin = await h.app.request(attestPath, {
      ...post({ revision: blocked.revision, confirm: true }, owner.cookie),
      headers: { ...headers(owner.cookie), origin: 'https://other.example' },
    });
    expect(crossOrigin.status).toBe(403);
    expect(readFileSync(join(lockPath, 'retained'), 'utf8')).toBe('lock bytes');
    const before = Date.now();
    expect(
      (
        await h.app.request(
          attestPath,
          post({ revision: blocked.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const files = readdirSync(h.root);
    const savedLock = files.find((name) => name.startsWith('.xtea-runtime-host.lock.damaged-'))!;
    expect(readFileSync(join(h.root, savedLock, 'retained'), 'utf8')).toBe('lock bytes');
    const savedRegistry = files.find((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    )!;
    expect(readFileSync(join(h.root, savedRegistry), 'utf8')).toBe('damaged registry');
    const db = new DatabaseSync(registry, { readOnly: true });
    try {
      const audit = db
        .prepare('SELECT attested_by,attested_at FROM runtime_hosts ORDER BY sequence DESC LIMIT 1')
        .get();
      expect(audit?.attested_by).toBe('owner');
      expect(Number(audit?.attested_at)).toBeGreaterThanOrEqual(before);
    } finally {
      db.close();
    }
    expect((await (await h.app.request(statusPath, { headers: owner.headers })).json()).state).toBe(
      'ready',
    );
    const alice = await h.login('alice');
    expect((await (await h.request(alice, 'marker', {})).json()).marker).toBeNull();
    expect(
      (
        await h.app.request(
          attestPath,
          post({ revision: blocked.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(409);
  } finally {
    await close(h);
  }
}, 30000);

(process.platform !== 'win32' && process.getuid?.() === 0 ? test.skip : test)(
  'an unreadable evidence inventory remains owner-attestable when the root is writable',
  async () => {
    const h = await fixture();
    let account = '';
    let denied = false;
    try {
      if (process.platform !== 'win32') {
        // Owner sessions bind to the root's mode, so set it before obtaining a cookie.
        chmodSync(h.root, 0o300);
        denied = true;
      }
      const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
      if (process.platform === 'win32') {
        const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
        expect(identity.status).toBe(0);
        account = identity.stdout.trim();
        const acl = spawnSync('icacls.exe', [h.root, '/deny', `${account}:(RD)`], {
          encoding: 'utf8',
          windowsHide: true,
        });
        expect(acl.status, acl.stderr).toBe(0);
        denied = true;
      }
      expect(() => readdirSync(h.root)).toThrow();
      writeFileSync(join(h.root, 'writable-probe'), 'root remains writable');
      const response = await h.app.request(origin + '/api/owner/runtime-host', {
        headers: owner.headers,
      });
      expect(response.status).toBe(200);
      const status = await response.json();
      expect(status.state).toBe('blocked');
      expect(
        (
          await h.app.request(
            origin + '/api/auth/runtime/login',
            post({ project: h.project, id: 'alice', password }),
          )
        ).status,
      ).toBe(503);
      expect(
        (
          await h.app.request(
            origin + '/api/owner/runtime-host/attest',
            post({ revision: status.revision, confirm: true }, owner.cookie),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await h.app.request(
            origin + '/api/auth/runtime/login',
            post({ project: h.project, id: 'alice', password }),
          )
        ).status,
      ).toBe(200);
    } finally {
      if (denied) {
        if (process.platform === 'win32') {
          const restored = spawnSync('icacls.exe', [h.root, '/remove:d', account], {
            encoding: 'utf8',
            windowsHide: true,
          });
          expect(restored.status, restored.stderr).toBe(0);
        } else chmodSync(h.root, 0o700);
      }
      await close(h);
    }
  },
  30000,
);

test('a lock acquisition I/O error after the path is found remains owner-attestable', async () => {
  const h = await fixture();
  const path = join(h.root, '.xtea-runtime-host.lock');
  try {
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE retained(value TEXT)');
    db.close();
    const bytes = readFileSync(path);
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const exec = DatabaseSync.prototype.exec;
    const fail = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      if (sql === 'PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
        throw Object.assign(Error('simulated SQLite I/O failure'), { errcode: 10 });
      return exec.call(this, sql);
    });
    const status = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    fail.mockRestore();
    expect(status.state).toBe('blocked');
    expect(readFileSync(path)).toEqual(bytes);
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-host.lock.damaged-')),
    ).toBe(false);
    expect(
      (
        await h.app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const saved = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-host.lock.damaged-'),
    )!;
    expect(readFileSync(join(h.root, saved))).toEqual(bytes);
    expect(
      (
        await h.app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
  } finally {
    await close(h);
  }
}, 30000);

(process.platform === 'win32' ? test : test.skip)(
  'an unreadable lock file on a writable root remains owner-attestable',
  async () => {
    const h = await fixture();
    const path = join(h.root, '.xtea-runtime-host.lock');
    const bytes = Buffer.from('unreadable lock evidence');
    let account = '';
    let denied = false;
    try {
      writeFileSync(path, bytes);
      const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
      const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
      expect(identity.status).toBe(0);
      account = identity.stdout.trim();
      const acl = spawnSync('icacls.exe', [path, '/deny', `${account}:(R)`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(acl.status, acl.stderr).toBe(0);
      denied = true;
      expect(() => readFileSync(path)).toThrow();
      writeFileSync(join(h.root, 'writable-probe'), 'root is writable');
      const status = await (
        await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
      ).json();
      expect(status.state).toBe('blocked');
      expect(
        readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-host.lock.damaged-')),
      ).toBe(false);
      const restored = spawnSync('icacls.exe', [path, '/remove:d', account], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(restored.status, restored.stderr).toBe(0);
      denied = false;
      expect(readFileSync(path)).toEqual(bytes);
      expect(
        (
          await h.app.request(
            origin + '/api/owner/runtime-host/attest',
            post({ revision: status.revision, confirm: true }, owner.cookie),
          )
        ).status,
      ).toBe(200);
      const saved = readdirSync(h.root).find((name) =>
        name.startsWith('.xtea-runtime-host.lock.damaged-'),
      )!;
      expect(readFileSync(join(h.root, saved))).toEqual(bytes);
      expect(
        (
          await h.app.request(
            origin + '/api/auth/runtime/login',
            post({ project: h.project, id: 'alice', password }),
          )
        ).status,
      ).toBe(200);
    } finally {
      if (denied) {
        const restored = spawnSync('icacls.exe', [path, '/remove:d', account], {
          encoding: 'utf8',
          windowsHide: true,
        });
        expect(restored.status, restored.stderr).toBe(0);
      }
      await close(h);
    }
  },
  30000,
);

test('a native registry host-schema read error cannot supply P2 and requires owner attestation', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  const registryPath = join(h.root, '.xtea-runtime-intents.sqlite3');
  const lockPath = join(h.root, '.xtea-runtime-host.lock');
  try {
    await h.runtimeSessions.prepareRecoveryAtStartup();
    h.runtimeSessions.closeRecovery();
    const bytes = readFileSync(registryPath);
    const at = bytes.indexOf(Buffer.from('CREATE TABLE runtime_hosts'));
    expect(at).toBeGreaterThanOrEqual(0);
    bytes[at + 'CREATE TABL'.length] = 'X'.charCodeAt(0);
    writeFileSync(registryPath, bytes);
    const probe = new DatabaseSync(registryPath, { readOnly: true });
    try {
      expect(() => probe.prepare('SELECT * FROM sqlite_schema').all()).toThrow(
        /malformed database schema/i,
      );
    } finally {
      probe.close();
    }
    rmSync(lockPath); // Simulate an absent predecessor inode, not a manual repair.
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const owner = await loginOwner(app, 'owner', 'owner secret', origin);
    const status = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(readFileSync(registryPath)).toEqual(bytes);
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const saved = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    )!;
    expect(readFileSync(join(h.root, saved))).toEqual(bytes);
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('an invalid holder sidecar cannot establish a first run, but owner attestation can recover', async () => {
  const h = await fixture();
  const info = join(h.root, '.xtea-runtime-host.json');
  try {
    writeFileSync(info, '{bad sidecar');
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const status = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(readFileSync(info, 'utf8')).toBe('{bad sidecar');
    expect(
      (
        await h.app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await h.app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
  } finally {
    await close(h);
  }
}, 30000);

test('a native SQLite lock-schema read error remains blocked across restart until owner attestation', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  const lockPath = join(h.root, '.xtea-runtime-host.lock');
  try {
    const db = new DatabaseSync(lockPath);
    db.exec('CREATE TABLE host_record(singleton INTEGER PRIMARY KEY, payload TEXT)');
    db.close();
    // Corrupt the actual schema b-tree SQL, retaining a valid SQLite header so
    // BEGIN EXCLUSIVE succeeds but the native sqlite_schema read fails.
    const bytes = readFileSync(lockPath);
    const at = bytes.indexOf(Buffer.from('CREATE TABLE host_record'));
    expect(at).toBeGreaterThanOrEqual(0);
    bytes[at + 'CREATE TABL'.length] = 'X'.charCodeAt(0);
    writeFileSync(lockPath, bytes);
    const probe = new DatabaseSync(lockPath);
    try {
      probe.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
      expect(() => probe.prepare('SELECT * FROM sqlite_schema').all()).toThrow(
        /malformed database schema/i,
      );
      probe.exec('ROLLBACK');
    } finally {
      probe.close();
    }
    const firstOwner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const first = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: firstOwner.headers })
    ).json();
    expect(first.state).toBe('blocked');
    expect(readFileSync(lockPath)).toEqual(bytes);
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-host.lock.damaged-')),
    ).toBe(false);
    h.runtimeSessions.closeRecovery();
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const owner = await loginOwner(app, 'owner', 'owner secret', origin);
    const blocked = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(blocked.state).toBe('blocked');
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(503);
    expect(readFileSync(lockPath)).toEqual(bytes);
    const when = Date.now();
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: blocked.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const saved = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-host.lock.damaged-'),
    )!;
    expect(readFileSync(join(h.root, saved))).toEqual(bytes);
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id: 'alice', password }),
        )
      ).status,
    ).toBe(200);
    const registry = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), {
      readOnly: true,
    });
    try {
      const audit = registry
        .prepare('SELECT attested_by,attested_at FROM runtime_hosts ORDER BY sequence DESC LIMIT 1')
        .get()!;
      expect(audit.attested_by).toBe('owner');
      expect(audit.attested_at).toBeGreaterThanOrEqual(when);
    } finally {
      registry.close();
    }
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('owner attestation preserves a held SQLite file with an unknown lock schema', async () => {
  const h = await fixture();
  const lockPath = join(h.root, '.xtea-runtime-host.lock');
  try {
    const original = new DatabaseSync(lockPath);
    original.exec(
      "CREATE TABLE foreign_content(value TEXT); INSERT INTO foreign_content VALUES ('keep me')",
    );
    original.close();
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const status = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(
      (
        await h.app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const saved = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-host.lock.damaged-'),
    )!;
    const restored = new DatabaseSync(join(h.root, saved), { readOnly: true });
    expect(restored.prepare('SELECT value FROM foreign_content').get()?.value).toBe('keep me');
    restored.close();
    expect((await h.login('alice')).cookie).toBeTruthy();
  } finally {
    await close(h);
  }
}, 30000);

(process.platform === 'win32' ? test : test.skip)(
  'Windows refuses an attested rename when another handle races to hold the old inode',
  async () => {
    const h = await fixture();
    const lockPath = join(h.root, '.xtea-runtime-host.lock');
    let competing: DatabaseSync | undefined;
    let spy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const original = new DatabaseSync(lockPath);
      original.exec('CREATE TABLE foreign_content(value TEXT)');
      original.close();
      const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
      const status = await (
        await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
      ).json();
      const close = RuntimeHostLock.prototype.close;
      spy = vi.spyOn(RuntimeHostLock.prototype, 'close').mockImplementation(function (
        this: RuntimeHostLock,
      ) {
        close.call(this);
        competing = new DatabaseSync(lockPath, { timeout: 0 });
        competing.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
      });
      const response = await h.app.request(
        origin + '/api/owner/runtime-host/attest',
        post({ revision: status.revision, confirm: true }, owner.cookie),
      );
      spy.mockRestore();
      spy = undefined;
      expect(response.status).toBe(409);
      expect(
        readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-host.lock.damaged-')),
      ).toBe(false);
      expect(
        (
          await (
            await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
          ).json()
        ).state,
      ).toBe('blocked');
    } finally {
      spy?.mockRestore();
      if (competing?.isTransaction) competing.exec('ROLLBACK');
      competing?.close();
      await close(h);
    }
  },
  30000,
);

test('owner revocation while attestation acquires a replacement lock cannot authorize quarantine', async () => {
  const h = await fixture();
  const lockPath = join(h.root, '.xtea-runtime-host.lock');
  const registry = join(h.root, '.xtea-runtime-intents.sqlite3');
  let release!: () => void, begun!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (begun = resolve));
  try {
    mkdirSync(lockPath);
    writeFileSync(registry, 'damaged registry');
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    const status = await (
      await h.app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    const acquire = RuntimeHostLock.acquire.bind(RuntimeHostLock);
    const spy = vi.spyOn(RuntimeHostLock, 'acquire').mockImplementation(async (...args) => {
      begun();
      await held;
      return acquire(...args);
    });
    const pending = h.app.request(
      origin + '/api/owner/runtime-host/attest',
      post({ revision: status.revision, confirm: true }, owner.cookie),
    );
    await started;
    expect((await testLogout(h.app.request.bind(h.app), origin, owner.cookie)).status).toBe(200);
    release();
    expect((await pending).status).toBe(409);
    spy.mockRestore();
    expect(readFileSync(registry, 'utf8')).toBe('damaged registry');
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
    const secondOwner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    expect(
      (
        await (
          await h.app.request(origin + '/api/owner/runtime-host', { headers: secondOwner.headers })
        ).json()
      ).state,
    ).toBe('blocked');
  } finally {
    release?.();
    await close(h);
  }
}, 30000);

test('owner attestation releases a replaced-lock block and records the decision even without P2', async () => {
  const h = await fixture();
  const nextStore = new ProjectStore(h.root);
  const next = new RuntimeSessions(nextStore);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let release!: () => void, begun!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (begun = resolve));
  let pathSpy: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const alice = await h.login('alice');
    const start = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        alice.cookie,
        alice.lifetime,
      ),
    );
    expect((await start.json()).status).toBe('waiting');
    const intent = await (await h.request(alice, 'intent', { requestId: randomUUID() })).json();
    const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      begun();
      await held;
      return revoke(key);
    });
    pathSpy = vi
      .spyOn(runtimeHostStorage, 'lockPath')
      .mockReturnValue(join(h.root, '.xtea-runtime-host-replacement.lock'));
    const app = createApp(nextStore, [origin], { runtimeSessions: next });
    const denied = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(denied.status).toBe(503);
    expect((await denied.json()).error).toContain('所有者画面');
    await started;
    // The administrator actually stops/drains the previous host, but its fence
    // publication is deliberately stalled to exercise P3 independently.
    await h.store.closeExecutions();
    h.runtimeSessions.closeRecovery();
    const owner = await loginOwner(app, 'owner', 'owner secret', origin);
    const status = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(status.message).toContain('PID ' + process.pid);
    expect(status.message).toContain('保存結果が重複');
    const before = Date.now();
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(login.status).toBe(200);
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { readOnly: true });
    try {
      const audit = db
        .prepare('SELECT attested_by,attested_at FROM runtime_hosts ORDER BY sequence DESC LIMIT 1')
        .get();
      expect(audit?.attested_by).toBe('owner');
      expect(Number(audit?.attested_at)).toBeGreaterThanOrEqual(before);
    } finally {
      db.close();
    }
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime;
    const check = await app.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/check`,
      post({ attemptId: intent.attemptId }, cookie, lifetime),
    );
    expect((await check.json()).status).toBe('ended');
  } finally {
    release?.();
    await h.runtimeSessions.waitForRevocations();
    await nextStore.closeExecutions();
    next.closeRecovery();
    pathSpy?.mockRestore();
    log.mockRestore();
    await close(h);
  }
}, 30000);

test('a failed lock-loss drain never publishes fenced proof', async () => {
  const h = await fixture();
  const nextStore = new ProjectStore(h.root);
  const next = new RuntimeSessions(nextStore);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let pathSpy: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const alice = await h.login('alice');
    const intent = await (await h.request(alice, 'intent', { requestId: randomUUID() })).json();
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockRejectedValue(Error('drain failed'));
    pathSpy = vi
      .spyOn(runtimeHostStorage, 'lockPath')
      .mockReturnValue(join(h.root, '.xtea-runtime-host-replacement.lock'));
    const app = createApp(nextStore, [origin], { runtimeSessions: next });
    const login = () =>
      app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    expect((await login()).status).toBe(503);
    await vi.waitFor(() =>
      expect(h.runtimeSessions.resolve(alice.cookie.slice('xtea-auth='.length))).toBeUndefined(),
    );
    await expect(h.runtimeSessions.waitForRevocations()).rejects.toThrow('cleanup failed');
    await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
    expect((await login()).status).toBe(503);
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { readOnly: true });
    expect(
      db.prepare('SELECT state FROM runtime_hosts WHERE generation=?').get(intent.instance)?.state,
    ).toBe('admitting');
    db.close();
  } finally {
    await nextStore.closeExecutions();
    next.closeRecovery();
    pathSpy?.mockRestore();
    log.mockRestore();
    await close(h);
  }
}, 30000);

test('a replaced lock and damaged registry cannot establish P2 and require owner attestation', async () => {
  const h = await fixture();
  const nextStore = new ProjectStore(h.root);
  const next = new RuntimeSessions(nextStore);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let pathSpy: ReturnType<typeof vi.spyOn> | undefined;
  const registry = join(h.root, '.xtea-runtime-intents.sqlite3');
  try {
    const alice = await h.login('alice');
    expect((await h.request(alice, 'intent', { requestId: randomUUID() })).status).toBe(200);
    writeFileSync(registry, 'damaged while the old host is running');
    pathSpy = vi
      .spyOn(runtimeHostStorage, 'lockPath')
      .mockReturnValue(join(h.root, '.xtea-runtime-host-replacement.lock'));
    const app = createApp(nextStore, [origin], { runtimeSessions: next });
    const login = () =>
      app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    expect((await login()).status).toBe(503);
    await vi.waitFor(() =>
      expect(h.runtimeSessions.resolve(alice.cookie.slice('xtea-auth='.length))).toBeUndefined(),
    );
    await h.runtimeSessions.waitForRevocations();
    await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
    expect((await login()).status).toBe(503);
    expect(readFileSync(registry, 'utf8')).toBe('damaged while the old host is running');
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
    h.runtimeSessions.closeRecovery(); // The previous host was stopped before attestation.
    const owner = await loginOwner(app, 'owner', 'owner secret', origin);
    const status = await (
      await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(status.state).toBe('blocked');
    expect(
      (
        await app.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: status.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(200);
    expect((await login()).status).toBe(200);
    const saved = readdirSync(h.root).find((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    )!;
    expect(readFileSync(join(h.root, saved), 'utf8')).toBe('damaged while the old host is running');
  } finally {
    await nextStore.closeExecutions();
    next.closeRecovery();
    pathSpy?.mockRestore();
    log.mockRestore();
    await close(h);
  }
}, 30000);

test('a replaced host stays blocked past the old cooldown until the predecessor actually drains and fences', async () => {
  const h = await fixture();
  const nextStore = new ProjectStore(h.root);
  const next = new RuntimeSessions(nextStore);
  const inheritedStore = new ProjectStore(h.root);
  const inherited = new RuntimeSessions(inheritedStore);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let registryBusy: DatabaseSync | undefined;
  let release!: () => void, begun!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (begun = resolve));
  let pathSpy: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const alice = await h.login('alice');
    const start = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        alice.cookie,
        alice.lifetime,
      ),
    );
    expect((await start.json()).status).toBe('waiting');
    const intent = await (await h.request(alice, 'intent', { requestId: randomUUID() })).json();
    const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      begun();
      await held;
      return revoke(key);
    });
    // Two distinct lock paths emulate POSIX unlink/replacement on Windows while
    // the original lock and its live child remain held.
    pathSpy = vi
      .spyOn(runtimeHostStorage, 'lockPath')
      .mockReturnValue(join(h.root, '.xtea-runtime-host-replacement.lock'));
    const app = createApp(nextStore, [origin], { runtimeSessions: next });
    const login = () =>
      app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    expect((await login()).status).toBe(503);
    await started;
    await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
    expect((await login()).status).toBe(503);
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { readOnly: true });
    expect(
      db.prepare('SELECT state FROM runtime_hosts WHERE generation=?').get(intent.instance)?.state,
    ).toBe('admitting');
    db.close();
    // Restart the blocked successor on the same inode: it must inherit A's
    // block, not treat B's released OS lock as proof that A stopped.
    next.closeRecovery();
    const inheritedApp = createApp(inheritedStore, [origin], { runtimeSessions: inherited });
    const inheritedLogin = () =>
      inheritedApp.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    expect((await inheritedLogin()).status).toBe(503);
    const owner = await loginOwner(inheritedApp, 'owner', 'owner secret', origin);
    const stale = await (
      await inheritedApp.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
    ).json();
    expect(stale.state).toBe('blocked');
    registryBusy = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'));
    registryBusy.exec('BEGIN IMMEDIATE');
    release();
    await h.runtimeSessions.waitForRevocations();
    await new Promise<void>((resolve) => setTimeout(resolve, 1_200));
    expect((await inheritedLogin()).status).toBe(503);
    registryBusy.exec('ROLLBACK');
    registryBusy.close();
    registryBusy = undefined;
    let accepted!: Response;
    await vi.waitFor(
      async () => {
        accepted = await inheritedLogin();
        expect(accepted.status).toBe(200);
      },
      { timeout: 5_000, interval: 100 },
    );
    expect(
      (
        await inheritedApp.request(
          origin + '/api/owner/runtime-host/attest',
          post({ revision: stale.revision, confirm: true }, owner.cookie),
        )
      ).status,
    ).toBe(409);
    const cookie = accepted.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await accepted.json()).runtimeLifetime;
    const check = await inheritedApp.request(
      `${origin}/api/projects/${h.project}/execute/session-recovery/check`,
      post({ attemptId: intent.attemptId }, cookie, lifetime),
    );
    expect((await check.json()).status).toBe('ended');
  } finally {
    release?.();
    if (registryBusy?.isTransaction) registryBusy.exec('ROLLBACK');
    registryBusy?.close();
    await inheritedStore.closeExecutions();
    inherited.closeRecovery();
    await nextStore.closeExecutions();
    next.closeRecovery();
    pathSpy?.mockRestore();
    log.mockRestore();
    await close(h);
  }
}, 30000);

async function w7Fixture(
  authorizeRetry?: Parameters<ProjectStore['enableSessionWorkspaceRoots']>[0],
  f = workspaceDiscardFixture(),
) {
  const h = await fixture(f, authorizeRetry);
  const make = async (name = 'alice', secret = password) => {
    const auth = await h.login(name, h.project, secret);
    const principal = h.runtimeSessions.resolve(auth.cookie.slice('xtea-auth='.length))!;
    const client = executionClient(
      `${origin}/api/projects/${h.project}/execute`,
      auth,
      (url, init) => h.app.request(url, init),
    );
    return {
      ...auth,
      ...client,
      principal,
      owner: () => sessionFor(h.store, h.project, principal.sessionKey),
      seed: async (base: number, durable = false) => {
        const state = await client.start(f.root.id, {
          BASE: base,
          MODE: durable ? 'seed' : 'pending',
        });
        expect(state, JSON.stringify(state)).toMatchObject({ status: 'completed' });
        expect(state.commits).toBe(durable ? 1 : 0);
      },
    };
  };
  return { ...h, f, make, durable: () => durableWorkspaceImage(h.root, h.project, f) };
}

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

const idleTick = 30 * 60_000;
const revisedPassword = 'replacement runtime password';

test.each(['idle-status', 'expired-login', 'edit-status', 'reset-login'] as const)(
  'W7 runtime %s discards the isolated pending image without another settlement',
  async (mode) => {
    const h = await w7Fixture();
    try {
      const old = await h.make();
      await old.seed(10, true);
      const owner = old.owner();
      const committed = h.durable();
      expect(committed.rows).toEqual([
        { ID: 11, NOTE: 'P' },
        { ID: 12, NOTE: 'S' },
      ]);
      expect(committed.audit).toHaveLength(2);
      expect(committed.versions).toHaveLength(2);
      expect(committed.receipts).toHaveLength(2);
      const privateImage = pendingWorkspaceImage(owner, h.f);
      expect(privateImage.rows.slice(-2)).toEqual([
        { ID: 13, NOTE: 'A' },
        { ID: 14, NOTE: 'B' },
      ]);
      // This pending pager was based at P; S used the independent lane after rebase.
      expect(privateImage.audit).toHaveLength(3);
      expect(privateImage.versions).toHaveLength(3);
      const waiting = await old.start(h.f.list.id);
      expect(waiting.status).toBe('waiting');
      const status = () =>
        h.app.request(origin + '/api/auth/session', { headers: headers(old.cookie) });
      if (mode.startsWith('idle') || mode.startsWith('expired')) h.advance(idleTick);
      else {
        const admin = await loginOwner(h.app, 'owner', 'owner secret', origin);
        const profile = h.users.list(h.project).find(({ id }) => id === 'alice')!;
        const edit = mode === 'edit-status';
        const response = await h.app.request(
          `${origin}/api/projects/${h.project}/users${edit ? '' : '/reset'}`,
          {
            method: edit ? 'PUT' : 'POST',
            headers: { ...admin.headers, 'content-type': 'application/json' },
            body: JSON.stringify(
              edit
                ? { ...profile, enabled: false }
                : {
                    id: profile.id,
                    revision: profile.revision,
                    password: revisedPassword,
                    confirmation: revisedPassword,
                  },
            ),
          },
        );
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({ user: { id: 'alice', enabled: !edit } });
        // S13 proactively revokes the affected lifetime; neither status nor a
        // replacement login should be needed to drain its pending image.
        await h.runtimeSessions.waitForRequestRevocations(old.principal.sessionKey);
        expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
      }
      if (mode.endsWith('login')) {
        const replacement = await h.make(
          'alice',
          mode === 'reset-login' ? revisedPassword : password,
        );
        expect(replacement.lifetime).not.toBe(old.lifetime);
        expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
      } else expect(await (await status()).json()).toMatchObject({ authenticated: false });
      expect((await old.reply(waiting)).status).toBe(404);
      expect(owner.coordinator.borrow(randomUUID())).toMatchObject({ kind: 'refused' });
      expect(owner.login?.lifecycle.lifecycle).toBe('discarded');
      expect(owner.login?.lifecycle.status).toBe('ERR');
      expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
      expect(h.durable()).toEqual(committed);
    } finally {
      await close(h);
    }
  },
  30000,
);

test.each(['check', 'end'] as const)(
  'W7 old-host D/%s completes while an unrelated lifetime drains on the successor',
  async (op) => {
    const h = await w7Fixture();
    const successor = new ProjectStore(h.root);
    successor.enableSessionWorkspaceRoots();
    const sessions = new RuntimeSessions(successor);
    const hold = barrier();
    const entered = barrier();
    try {
      const old = await h.make();
      await old.seed(10, true);
      const requested = await h.request(old, 'intent', { requestId: randomUUID() });
      expect(requested.status).toBe(200);
      const intent = await requested.json();
      const committed = h.durable();
      await h.store.closeExecutions();
      h.runtimeSessions.closeRecovery();

      const app = createApp(successor, [origin], { runtimeSessions: sessions });
      const login = async (id: string) => {
        const r = await app.request(
          origin + '/api/auth/runtime/login',
          post({ project: h.project, id, password }),
        );
        expect(r.status).toBe(200);
        return {
          cookie: r.headers.get('set-cookie')!.split(';')[0]!,
          lifetime: (await r.json()).runtimeLifetime as string,
        };
      };
      const alice = await login('alice');
      expect(alice.lifetime).not.toBe(old.lifetime);
      const bob = await login('bob');
      const bobToken = bob.cookie.slice('xtea-auth='.length);
      const bobKey = sessions.resolve(bobToken)!.sessionKey;
      const base = `${origin}/api/projects/${h.project}/execute`;
      const peer = executionClient(base, bob, (url, init) => app.request(url, init));
      expect(await peer.start(h.f.root.id, { BASE: 20 })).toMatchObject({
        status: 'completed',
        commits: 0,
      });
      const workspace = sessionFor(successor, h.project, bobKey);
      expect(pendingWorkspaceImage(workspace, h.f).rows.slice(-2)).toEqual([
        { ID: 23, NOTE: 'A' },
        { ID: 24, NOTE: 'B' },
      ]);
      const revoke = successor.revokeAuthenticatedSession.bind(successor);
      let draining = true;
      const revocations = vi
        .spyOn(successor, 'revokeAuthenticatedSession')
        .mockImplementation(async (key) => {
          const work = revoke(key);
          entered.resolve();
          await hold.promise;
          await work;
          draining = false;
        });
      sessions.logout(bobToken);
      await entered.promise;
      const recovery = async (route: string, input: unknown) =>
        app.request(`${base}/session-recovery/${route}`, post(input, alice.cookie, alice.lifetime));
      let response: Response | undefined;
      const request = recovery(op, { attemptId: intent.attemptId }).then((r) => {
        response = r;
      });
      try {
        await vi.waitFor(() => expect(response?.status).toBe(200), { timeout: 3000 });
        expect(await response!.json()).toEqual({ status: 'ended', attemptId: intent.attemptId });
        expect(draining).toBe(true);
        expect(revocations.mock.calls).toEqual([[bobKey]]);
        expect(await (await recovery('marker', {})).json()).toEqual({
          marker: null,
          acknowledged: false,
        });
        expect(h.durable()).toEqual(committed);
      } finally {
        hold.resolve();
        await request;
      }
      await sessions.waitForRevocations();
      expect(workspace.login?.lifecycle.lifecycle).toBe('discarded');
    } finally {
      hold.resolve();
      await successor.closeExecutions();
      sessions.closeRecovery();
      await close(h);
    }
  },
  30000,
);

test.each(['check', 'end'] as const)(
  'W7 same-host D/%s drains only the previous lifetime; the current wait resumes on its own image',
  async (op) => {
    const h = await w7Fixture();
    const hold = barrier();
    const entered = barrier();
    try {
      const old = await h.make();
      await old.seed(10, true);
      const stale = old.owner();
      const oldImage = pendingWorkspaceImage(stale, h.f);
      expect(oldImage.rows.slice(-2)).toEqual([
        { ID: 13, NOTE: 'A' },
        { ID: 14, NOTE: 'B' },
      ]);
      expect(oldImage.audit).toHaveLength(3);
      expect(oldImage.versions).toHaveLength(3);
      const oldWait = await old.start(h.f.list.id);
      expect(oldWait.status, JSON.stringify(oldWait)).toBe('waiting');
      const now = await h.make();
      await now.seed(20);
      const current = now.owner();
      const attributes = structuredClone(current.session.attributes);
      const privateImage = pendingWorkspaceImage(current, h.f);
      const currentWait = await now.start(h.f.list.id);
      expect(currentWait.status).toBe('waiting');
      const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
      if (op === 'check') h.advance(idleTick / 2);
      expect(await (await h.request(now, 'check', intent)).json()).toMatchObject({
        status: 'alive',
      });
      if (op === 'check') h.advance(idleTick / 2);
      // Do not revalidate the old cookie here: D/check must discover its expiry itself.
      expect(h.store.sessionWorkspaces.lookup(stale.session.id)).toBeDefined();
      const durable = h.durable();
      const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
      vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
        const actual = revoke(key);
        expect(key).toBe(old.principal.sessionKey);
        entered.resolve();
        await actual;
        await hold.promise;
      });
      const parkedSession = now.owner().session;
      let delivered = false;
      const end = h.request(now, op, intent).then((response) => {
        delivered = true;
        return response;
      });
      await Promise.race([entered.promise, end]);
      expect(delivered).toBe(false);
      expect(now.owner().session).toBe(parkedSession);
      expect(stale.coordinator.borrow(randomUUID())).toMatchObject({
        kind: 'refused',
        reason: 'stale',
      });
      // The drain is still held; an independently authenticated Session can
      // complete an admitted request and consume its original pending step.
      const reply = await now.reply(currentWait);
      expect(reply.status, await reply.clone().text()).toBe(200);
      expect(await reply.json()).toMatchObject({ status: 'completed', result: { W7_BASE: '20' } });
      const resumedSession = now.owner().session;
      expect(delivered).toBe(false);
      hold.resolve();
      expect(await (await end).json()).toEqual({ status: 'ended', attemptId: intent.attemptId });
      expect((await old.reply(oldWait)).status).toBe(404);
      expect(stale.login?.lifecycle.lifecycle).toBe('discarded');
      expect(h.store.sessionWorkspaces.lookup(stale.session.id)).toBeUndefined();
      expect(h.runtimeSessions.resolve(now.cookie.slice('xtea-auth='.length))).toEqual(
        now.principal,
      );
      expect(now.owner().session).toBe(resumedSession);
      expect(resumedSession.id).toBe(current.session.id);
      expect(now.owner().login).toBe(current.login);
      expect(resumedSession.attributes).toEqual(attributes);
      expect(pendingWorkspaceImage(current, h.f)).toEqual(privateImage);
      expect(h.durable()).toEqual(durable);
      const explicit = await now.call('/session', 'DELETE');
      expect(await explicit.json()).toEqual({ ended: true });
      const after = h.durable();
      expect(after.rows).toEqual([
        ...durable.rows,
        { ID: 23, NOTE: 'A' },
        { ID: 24, NOTE: 'B' },
        { ID: 100, NOTE: `END:empty:${current.session.id}` },
      ]);
      expect(after.audit).toHaveLength(5);
      expect(after.versions).toHaveLength(5);
      expect(after.receipts).toHaveLength(4);
    } finally {
      hold.resolve();
      await close(h);
    }
  },
  30000,
);

test('W7 D/confirm reattaches the same existing detached child with workspace roots enabled', async () => {
  const f = workspaceDiscardFixture();
  const addition = rowAdditionFixture('W7Confirm');
  f.document.functions.push(...addition.document.functions);
  f.document.tables.push(...addition.document.tables);
  f.document.menus[0]!.functions.push(addition.edit.id);
  addition.child.scripts[0]!.text = `
    var write=instance.createTableOperator('Insert','${f.table.id}');
    write.setValueOf('ID',50);write.setValueOf('COUNT',1);write.setValueOf('NOTE','child once');
    if(write.execute()!==1) throw Error('child already ran');
    instance.commit();
    var input=session.getInputDialog();input.request('existing child');
    instance.returnMap.put('RETURN_CODE','01');
  `;
  const h = await w7Fixture(undefined, f);
  try {
    h.store.writeApplicationRecord(h.project, addition.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...addition.key, TITLE: 'parent' },
    });
    const alice = await h.make();
    const browserId = randomUUID();
    const client = executionClient(
      `${origin}/api/projects/${h.project}/execute`,
      {
        cookie: `${alice.cookie}; xtea-runtime=${browserId}`,
        lifetime: alice.lifetime,
      },
      (url, init) => h.app.request(url, init),
    );
    expect(await client.start(f.root.id, { BASE: 10, MODE: 'seed' })).toMatchObject({
      status: 'completed',
      commits: 1,
    });
    const workspace = alice.owner();
    const privateImage = pendingWorkspaceImage(workspace, f);
    // Seed a real retained child without depending on the /add transport
    // being implemented in W1d. Confirmation and reattachment are HTTP.
    const runtimeClient = `xtea-auth:${alice.principal.sessionKey}:${browserId}`;
    const frame = h.store.applicationAggregate(
      h.project,
      addition.edit.id,
      addition.key,
      runtimeClient,
    );
    const requested = await h.request(alice, 'intent', {
      requestId: randomUUID(),
      functionId: addition.edit.id,
    });
    expect(requested.status).toBe(200);
    const intent = await requested.json();
    const dispatch = vi.spyOn(h.store, 'aggregateAddition');
    expect(h.runtimeSessions.claimDetachedRecovery(alice.principal, intent)).toBe(true);
    const { child } = await h.store.aggregateAddition(
      h.project,
      addition.edit.id,
      {
        action: 'call',
        button: 0,
        key: addition.key,
        revision: frame.revision,
        draft: { header: { ...addition.key, TITLE: 'parent' }, rows: [] },
      },
      runtimeClient,
    );
    if (!child) throw Error('Detached child was not retained');
    expect(child).toMatchObject({
      status: 'waiting',
      commits: 1,
      pending: { dialog: { kind: 'input', title: 'existing child' } },
    });
    expect(h.runtimeSessions.recordDetachedChild(alice.principal, intent, child.id, false)).toBe(
      true,
    );
    const committed = h.durable();
    expect(committed.rows).toEqual([
      { ID: 11, NOTE: 'P' },
      { ID: 12, NOTE: 'S' },
      { ID: 50, NOTE: 'child once' },
    ]);
    expect(await (await h.request(alice, 'marker', {})).json()).toEqual({
      marker: intent,
      acknowledged: false,
    });
    const confirm = () =>
      client.call('/session-recovery/confirm', 'POST', {
        attemptId: intent.attemptId,
        runId: child.id,
      });
    const confirmed = await confirm();
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    expect(await confirmed.json()).toEqual({
      confirmed: true,
      attemptId: intent.attemptId,
      runId: child.id,
    });
    expect((await confirm()).status).toBe(404);
    expect(await (await h.request(alice, 'marker', {})).json()).toEqual({
      marker: null,
      acknowledged: false,
    });
    const attached = await client.call('/runs/' + child.id);
    expect(attached.status).toBe(200);
    expect(await attached.json()).toMatchObject({
      id: child.id,
      status: 'waiting',
      pending: child.pending,
      commits: 1,
    });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(h.durable()).toEqual(committed);
    expect(pendingWorkspaceImage(workspace, f)).toEqual(privateImage);
  } finally {
    await close(h);
  }
}, 30000);

test('W7 revocation wins inside authority for a conflicted explicit-end retry', async () => {
  let revokeDuringRetry = () => {};
  const authority = vi.fn(() => {
    revokeDuringRetry();
    return true;
  });
  const h = await w7Fixture(authority);
  const held = barrier();
  const entered = barrier();
  try {
    const selected = await h.make();
    const peer = await h.make('bob');
    await selected.seed(10, true);
    const owner = selected.owner();
    // A second writer commits a key the old pending pager inserted.
    await peer.seed(12, true);
    const committed = h.durable();
    const logout = (body: unknown = {}) =>
      h.app.request(origin + '/api/auth/logout', post(body, selected.cookie, selected.lifetime));
    const first = await logout();
    expect(first.status, await first.clone().text()).toBe(409);
    expect(await first.json()).toMatchObject({ logout: { sessions: [{ status: 'conflict' }] } });
    expect(h.durable()).toEqual(committed);
    const commit = vi.spyOn(owner.port, 'commit');
    const actualRevoke = h.store.revokeAuthenticatedSession.bind(h.store);
    vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
      await actualRevoke(key);
      await held.promise;
    });
    revokeDuringRetry = () => {
      h.runtimeSessions.logout(selected.cookie.slice('xtea-auth='.length));
      entered.resolve();
    };
    const retry = logout({ retryId: randomUUID() });
    await Promise.race([entered.promise, retry]);
    expect(authority).toHaveBeenCalledOnce();
    expect(
      h.runtimeSessions.authorizationBySessionKey(selected.principal.sessionKey),
    ).toBeUndefined();
    expect(owner.coordinator.beginEnd(randomUUID())).toMatchObject({ kind: 'refused' });
    expect(commit).not.toHaveBeenCalled();
    await peer.seed(30);
    expect(h.durable()).toEqual(committed);
    held.resolve();
    expect((await retry).status).toBe(401);
    expect(owner.login?.lifecycle.lifecycle).toBe('discarded');
    expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
  } finally {
    held.resolve();
    await close(h);
  }
}, 30000);

test('W7 the merge fence stops an authorized explicit end when preparation detects expiry', async () => {
  const h = await w7Fixture();
  try {
    const alice = await h.make();
    await alice.seed(10, true);
    const owner = alice.owner();
    const committed = h.durable();
    const { coordinator, port } = owner;
    const prepare = vi.fn(() => {
      // An explicit-end checkpoint is already inside host preparation. The
      // callback succeeds normally; only the fence before port.commit stops it.
      h.advance(idleTick);
      expect(
        h.runtimeSessions.authorizationBySessionKey(alice.principal.sessionKey),
      ).toBeUndefined();
    });
    const discard = vi.fn();
    const borrow = coordinator.borrow(randomUUID());
    if (borrow.kind !== 'owned') throw Error('no pending effect borrow');
    expect(coordinator.stage(borrow.owner, { prepare, discard })).toEqual({ kind: 'staged' });
    expect(coordinator.retire(borrow.owner)).toEqual({ kind: 'returned' });
    const checkpoint = vi.spyOn(coordinator, 'checkpoint');
    const commit = vi.spyOn(port, 'commit');
    const closeScript = vi.spyOn(owner.login!.lifecycle, 'completeEnd');
    const ended = await alice.call('/session', 'DELETE');
    expect(ended.status, await ended.clone().text()).toBe(401);
    expect(checkpoint).toHaveBeenCalledExactlyOnceWith(expect.any(Object), expect.any(String), {
      kind: 'explicit-end',
    });
    expect(checkpoint.mock.results).toEqual([
      { type: 'return', value: { kind: 'refused', reason: 'stale' } },
    ]);
    expect(prepare).toHaveBeenCalledOnce();
    expect(discard).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(closeScript).not.toHaveBeenCalled();
    expect(owner.login?.lifecycle.lifecycle).toBe('discarded');
    expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
    expect(h.durable()).toEqual(committed);
  } finally {
    await close(h);
  }
}, 30000);

test.each(['intent', 'marker', 'acknowledge', 'confirm', 'failed-drain'] as const)(
  'W7 D/%s: admitted registry request detects lock loss and waits for discard',
  async (mode) => {
    const h = await w7Fixture();
    const hold = barrier();
    const entered = barrier();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const old = await h.make();
      const peer = await h.make('bob');
      await old.seed(10, true);
      await peer.seed(20);
      const owners = [old.owner(), peer.owner()];
      const wait = await old.start(h.f.list.id);
      expect(wait.status, JSON.stringify(wait)).toBe('waiting');
      const committed = h.durable();
      const op = mode === 'failed-drain' ? 'marker' : mode;
      const body =
        op === 'intent'
          ? { requestId: randomUUID() }
          : {
              ...(await (await h.request(old, 'intent', { requestId: randomUUID() })).json()),
              runId: wait.id,
            };
      const lock = Reflect.get(h.runtimeSessions, 'host') as RuntimeHostLock;
      const intact = vi.spyOn(lock, 'intact');
      // The named routes all read the registry in their handler before any
      // write. Trigger the OS identity result at that requireHost(), not in
      // admission, lifetime validation, the body recheck, or the monitor.
      const record = h.runtimeSessions.detachedRecoveryRecord.bind(h.runtimeSessions);
      vi.spyOn(h.runtimeSessions, 'detachedRecoveryRecord').mockImplementationOnce((principal) => {
        expect(principal).toEqual(old.principal);
        expect(lock.intact()).toBe(true);
        intact.mockReturnValueOnce(false);
        return record(principal);
      });
      const revoke = h.store.revokeAuthenticatedSession.bind(h.store);
      const seen: string[] = [];
      vi.spyOn(h.store, 'revokeAuthenticatedSession').mockImplementation(async (key) => {
        seen.push(key);
        const actual = revoke(key);
        if (key === old.principal.sessionKey) await hold.promise;
        await actual;
        if (key === old.principal.sessionKey && mode === 'failed-drain')
          throw Error('drain failed');
      });
      const waitForDrain = h.runtimeSessions.waitForRevocations.bind(h.runtimeSessions);
      vi.spyOn(h.runtimeSessions, 'waitForRevocations').mockImplementation(async () => {
        if (seen.length === 2) entered.resolve();
        await waitForDrain();
      });
      // Confirmation uses the already-issued runtime cookie; never seed another
      // client while observing this request.
      let delivered = false;
      const request = (
        op === 'confirm'
          ? old.call('/session-recovery/confirm', 'POST', {
              attemptId: body.attemptId,
              runId: wait.id,
            })
          : h.request(old, op, op === 'marker' ? {} : body)
      ).then((r) => {
        delivered = true;
        return r;
      });
      await Promise.race([entered.promise, request]);
      expect(seen).toEqual([old.principal.sessionKey, peer.principal.sessionKey]);
      for (const owner of owners)
        expect(owner.coordinator.borrow(randomUUID())).toMatchObject({ kind: 'refused' });
      expect(h.runtimeSessions.authorizationBySessionKey(old.principal.sessionKey)).toBeUndefined();
      expect(
        h.runtimeSessions.authorizationBySessionKey(peer.principal.sessionKey),
      ).toBeUndefined();
      expect(delivered).toBe(false);
      const registryState = () => {
        using db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), {
          readOnly: true,
        });
        return db.prepare('SELECT state FROM runtime_hosts').get()?.state;
      };
      expect(registryState()).toBe('admitting');
      hold.resolve();
      const result = await request;
      expect(result.status, await result.clone().text()).toBe(mode === 'failed-drain' ? 503 : 401);
      expect(result.headers.get('set-cookie')).toBeNull();
      expect(Object.keys(await result.json())).toEqual(['error']);
      if (mode === 'failed-drain') {
        await expect(waitForDrain()).rejects.toThrow('cleanup failed');
        expect(registryState()).toBe('admitting');
      } else await vi.waitFor(() => expect(registryState()).toBe('fenced'));
      for (const owner of owners) {
        expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
        expect(owner.login?.lifecycle.lifecycle).toBe('discarded');
      }
      expect(h.durable()).toEqual(committed);
    } finally {
      hold.resolve();
      await close(h);
    }
  },
  30000,
);

test('periodic host-lock loss revokes every runtime session and drains a live execution', async () => {
  const h = await fixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const alice = await h.login('alice');
    const bob = await h.login('bob');
    const start = await h.app.request(
      `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
      post(
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        alice.cookie,
        alice.lifetime,
      ),
    );
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ status: 'waiting', commits: 1 });
    const revocations = vi.spyOn(h.store, 'revokeAuthenticatedSession');
    const intact = vi.spyOn(RuntimeHostLock.prototype, 'intact').mockReturnValue(false);
    // No request performs the check: the monitor must independently fence both sessions.
    await vi.waitFor(() => expect(revocations).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
      interval: 50,
    });
    await h.runtimeSessions.waitForRevocations();
    for (const client of [alice, bob])
      expect(
        (
          await (
            await h.app.request(origin + '/api/auth/session', { headers: headers(client.cookie) })
          ).json()
        ).authenticated,
      ).toBe(false);
    const login = await h.app.request(
      origin + '/api/auth/runtime/login',
      post({ project: h.project, id: 'alice', password }),
    );
    expect(login.status).toBe(503);
    expect((await login.json()).error).toContain('管理者がサーバーを再起動');
    expect((await h.request(alice, 'intent', { requestId: randomUUID() })).status).toBe(401);
    const owner = await loginOwner(h.app, 'owner', 'owner secret', origin);
    expect((await h.app.request(origin + '/api/projects', { headers: owner.headers })).status).toBe(
      200,
    );
    const list = h.store.applicationList(
      h.project,
      h.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
      {},
    );
    expect(list.records.map((row) => Number(row.key.ID))).toEqual([1]);
    intact.mockRestore();
  } finally {
    log.mockRestore();
    await close(h);
  }
}, 30000);

test('an intent detects host loss before issuance without waiting for the monitor', async () => {
  const h = await fixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const alice = await h.login('alice');
    const token = alice.cookie.slice('xtea-auth='.length);
    const principal = h.runtimeSessions.resolve(token)!;
    const intact = vi.spyOn(RuntimeHostLock.prototype, 'intact').mockReturnValue(false);
    expect(
      h.runtimeSessions.detachedRecoveryIntent(principal, randomUUID(), h.f.root.id),
    ).toBeUndefined();
    await h.runtimeSessions.waitForRevocations();
    const db = new DatabaseSync(join(h.root, '.xtea-runtime-intents.sqlite3'), { readOnly: true });
    try {
      expect(db.prepare('SELECT count(*) AS n FROM detached_intents').get()?.n).toBe(0);
    } finally {
      db.close();
    }
    expect(h.runtimeSessions.resolve(token)).toBeUndefined();
    intact.mockRestore();
  } finally {
    log.mockRestore();
    await close(h);
  }
}, 30000);

(process.platform === 'win32' ? test.skip : test)(
  'an unlinked live POSIX host and damaged registry stay blocked until owner attestation',
  async () => {
    const h = await fixture();
    const nextStore = new ProjectStore(h.root);
    const next = new RuntimeSessions(nextStore);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const old = await h.login('alice');
      const start = await h.app.request(
        `${origin}/api/projects/${h.project}/execute/${h.f.root.id}/start`,
        post(
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          old.cookie,
          old.lifetime,
        ),
      );
      expect((await start.json()).status).toBe('waiting');
      expect((await h.request(old, 'intent', { requestId: randomUUID() })).status).toBe(200);
      writeFileSync(join(h.root, '.xtea-runtime-intents.sqlite3'), 'damaged');
      rmSync(join(h.root, '.xtea-runtime-host.lock')); // POSIX unlinks the still-held inode.
      const preparing = next.prepareRecoveryAtStartup();
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      expect(
        readdirSync(h.root).some((name) =>
          name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
        ),
      ).toBe(false);
      await vi.waitFor(
        () =>
          expect(h.runtimeSessions.resolve(old.cookie.slice('xtea-auth='.length))).toBeUndefined(),
        { timeout: 2_000, interval: 50 },
      );
      await h.runtimeSessions.waitForRevocations();
      await preparing;
      const app = createApp(nextStore, [origin], { runtimeSessions: next });
      expect(
        (
          await app.request(
            origin + '/api/auth/runtime/login',
            post({ project: h.project, id: 'alice', password }),
          )
        ).status,
      ).toBe(503);
      expect(readFileSync(join(h.root, '.xtea-runtime-intents.sqlite3'), 'utf8')).toBe('damaged');
      const owner = await loginOwner(app, 'owner', 'owner secret', origin);
      const status = await (
        await app.request(origin + '/api/owner/runtime-host', { headers: owner.headers })
      ).json();
      expect(status.state).toBe('blocked');
      expect(
        (
          await app.request(
            origin + '/api/owner/runtime-host/attest',
            post({ revision: status.revision, confirm: true }, owner.cookie),
          )
        ).status,
      ).toBe(200);
      const login = await app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const lifetime = (await login.json()).runtimeLifetime;
      const marker = await app.request(
        `${origin}/api/projects/${h.project}/execute/session-recovery/marker`,
        post({}, cookie, lifetime),
      );
      expect((await marker.json()).marker).toBeNull();
      const list = nextStore.applicationList(
        h.project,
        h.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
        {},
      );
      expect(list.records.map((row) => Number(row.key.ID))).toEqual([1]);
    } finally {
      await nextStore.closeExecutions();
      next.closeRecovery();
      log.mockRestore();
      await close(h);
    }
  },
  30000,
);

test('a damaged registry without matching lock proof stays blocked, even after arbitrary time', async () => {
  const h = await fixture();
  const next = new RuntimeSessions(h.store);
  const path = join(h.root, '.xtea-runtime-intents.sqlite3');
  try {
    writeFileSync(path, 'damaged-before-start');
    const app = createApp(h.store, [origin], { runtimeSessions: next });
    const login = () =>
      app.request(
        origin + '/api/auth/runtime/login',
        post({ project: h.project, id: 'alice', password }),
      );
    expect((await login()).status).toBe(503);
    await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
    expect((await login()).status).toBe(503);
    expect(readFileSync(path, 'utf8')).toBe('damaged-before-start');
    expect(
      readdirSync(h.root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
  } finally {
    next.closeRecovery();
    await close(h);
  }
}, 30000);

test('a half-created registry is damaged and never overwritten while the server runs', async () => {
  const h = await fixture();
  try {
    const old = await h.login('alice');
    const path = join(h.root, '.xtea-runtime-intents.sqlite3');
    writeFileSync(path, Buffer.from('partial'));
    expect((await h.request(old, 'marker', {})).status).toBe(503);
    expect((await h.request(old, 'intent', { requestId: randomUUID() })).status).toBe(503);
    expect(
      (await h.app.request(origin + '/api/auth/session', { headers: headers(old.cookie) })).status,
    ).toBe(200);
  } finally {
    await close(h);
  }
}, 30000);

test.each(['disable', 'reset'] as const)(
  'already revoked %s session resolves after re-login without ending the new session',
  async (mode) => {
    const h = await fixture();
    try {
      const old = await h.login('alice');
      const intent = await (await h.request(old, 'intent', { requestId: randomUUID() })).json();
      const current = h.users.list(h.project).find((user) => user.id === 'alice')!;
      if (mode === 'disable') {
        const { revision, ...profile } = current;
        const disabled = h.users.edit(h.project, { ...profile, enabled: false }, revision);
        const { revision: disabledRevision, ...disabledProfile } = disabled;
        h.users.edit(h.project, { ...disabledProfile, enabled: true }, disabledRevision);
      } else
        h.users.reset(h.project, 'alice', current.revision, await createStrongCredential(password));
      const next = await h.login('alice');
      const checked = await h.request(next, 'check', intent);
      expect(checked.status).toBe(200);
      expect((await checked.json()).status).toBe('ended');
      expect(
        (
          await (
            await h.app.request(origin + '/api/auth/session', { headers: headers(next.cookie) })
          ).json()
        ).user.id,
      ).toBe('alice');
    } finally {
      await close(h);
    }
  },
  30000,
);
