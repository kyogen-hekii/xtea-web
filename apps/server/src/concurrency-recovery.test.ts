import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '@xtea/storage';
import { newFunction } from '@xtea/model';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';

/** Obtain a genuinely different principal, deliberately with the same ID as the
 * fixture owner and the same runtime cookie/tab. Only server authentication differs. */
async function runtimePeer(
  app: ReturnType<typeof createApp>,
  project: string,
  cookie: string,
  tab: string,
) {
  const send = (path: string, data: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  const created = await send('/api/projects/' + project + '/users', {
    id: 'test-owner',
    name: 'Runtime peer',
    employeeNumber: '',
    email: '',
    enabled: true,
    validFrom: '2020-01-01T00:00:00.000Z',
    validUntil: null,
    menuGrant: 'ALL',
    password: 'peer password',
    confirmation: 'peer password',
  });
  expect(created.status).toBe(201);
  const login = await send('/api/auth/runtime/login', {
    project,
    id: 'test-owner',
    password: 'peer password',
  });
  expect(login.status).toBe(200);
  const session = await login.json();
  expect(session.user).toMatchObject({ role: 'runtime', id: 'test-owner', project });
  return {
    cookie: login.headers.get('set-cookie')!.split(';')[0]! + '; xtea-runtime=' + cookie,
    'X-Xtea-Tab': tab,
    'X-Xtea-Runtime-Lifetime': session.runtimeLifetime as string,
    origin,
    'content-type': 'application/json',
  };
}

test('same-cookie tabs and real distinct principals cannot discover/reply/query/cancel/download another owner; scripts receive authenticated identity', async () => {
  const cookieId = randomUUID();
  const identities: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'xtea-tab-http-'));
  const store = new ProjectStore(root, (_project, client) => {
    identities.push(client);
    return { ID: 'host-resolver-must-not-override-authentication' };
  });
  try {
    const f = concurrencyRecoveryFixture('HttpTabs');
    const list = newFunction('HttpTabs_Query', f.log, 'XF100');
    f.document.functions.push(list);
    f.controller.scripts[0]!.text += `\ninstance.callFunction('${list.id}');`;
    f.controller.scripts[0]!.text = f.controller.scripts[0]!.text.replace(
      "'Recovery wait'",
      "'Recovery wait: '+session.getUserID()",
    );
    const id = store.create({ name: 'Tab isolation' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const otherProject = store.create({ name: 'Other' }).id;
    const app = createApp(store, [origin]);
    const base = '/api/projects/' + id + '/execute';
    const one = randomUUID(),
      two = randomUUID();
    const peer = await runtimePeer(app, id, cookieId, one);
    const request = (
      path: string,
      tab: string = one,
      method = 'GET',
      body?: unknown,
      principal?: typeof peer,
    ) =>
      app.request(path, {
        method,
        headers: principal ?? {
          cookie: 'xtea-runtime=' + cookieId,
          'X-Xtea-Tab': tab,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
    const state = await (
      await request(base + '/' + f.controller.id + '/start', one, 'POST', input)
    ).json();
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending.dialog.title).toBe('Recovery wait: test-owner');
    const run = base + '/runs/' + state.id;
    expect((await request(base, two)).status).toBe(store.sessionWorkspaceRootsEnabled ? 200 : 409);
    expect((await request(run, two)).status).toBe(404);
    expect((await request(run.replace(id, otherProject))).status).toBe(404);
    expect((await request(run, two, 'DELETE', {})).status).toBe(404);
    expect(
      (
        await request(run + '/reply', two, 'POST', {
          stepId: state.pending.stepId,
          values: {},
          cancel: false,
        })
      ).status,
    ).toBe(404);
    expect(
      (await request(run + '/query', two, 'POST', { stepId: state.pending.stepId, query: {} }))
        .status,
    ).toBe(404);
    expect(
      (await request(run + '/output/excel', two, 'POST', { stepId: state.pending.stepId })).status,
    ).not.toBe(200);
    expect((await request(run + '/outputs/' + randomUUID(), two)).status).toBe(404);
    expect((await request(run, 'not-a-tab')).status).toBe(422);
    expect(
      (await (await request(base + '/' + f.controller.id + '/start', one, 'POST', input)).json())
        .id,
    ).toBe(state.id);
    expect(
      (
        await request(run + '/reply', one, 'POST', {
          stepId: randomUUID(),
          values: {},
          cancel: false,
        })
      ).status,
    ).toBe(409);
    // The old mutable host-resolver simulation is not authentication. Replace it
    // with a real login while holding both client selectors exactly constant.
    expect((await request(run, one, 'GET', undefined, peer)).status).toBe(404);
    expect((await request(run, one, 'DELETE', {}, peer)).status).toBe(404);
    expect(
      (
        await request(
          run + '/reply',
          one,
          'POST',
          { stepId: state.pending.stepId, values: {}, cancel: false },
          peer,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          run + '/query',
          one,
          'POST',
          { stepId: state.pending.stepId, query: {} },
          peer,
        )
      ).status,
    ).toBe(404);
    expect(
      (await request(run + '/output/excel', one, 'POST', { stepId: state.pending.stepId }, peer))
        .status,
    ).toBe(404);
    expect(
      (await request(run + '/outputs/' + randomUUID(), one, 'GET', undefined, peer)).status,
    ).toBe(404);
    expect(
      (await request(run + '/presentation/outputs/' + randomUUID(), one, 'GET', undefined, peer))
        .status,
    ).toBe(404);
    expect(await (await request(run)).json()).toEqual(state);
    // Non-vacuous: authenticated scripts used the real owner despite this adapter.
    expect(identities).toEqual([]);
    const replied = await request(run + '/reply', one, 'POST', {
      stepId: state.pending.stepId,
      values: { '0': 'owned' },
      cancel: false,
    });
    expect(replied.status, await replied.clone().text()).toBe(200);
    const selection = await replied.json();
    expect(selection.status).toBe('waiting');
    expect(selection.pending.dialog.kind).toBe('selection');
    const query = { stepId: selection.pending.stepId, query: { refresh: randomUUID() } };
    expect((await request(run + '/query', one, 'POST', query, peer)).status).toBe(404);
    const page = await request(run + '/query', one, 'POST', query);
    expect(page.status, await page.clone().text()).toBe(200);
    expect(
      (await page.json()).records.map((row: { key: { ID: string } }) => row.key.ID).sort(),
    ).toEqual(['committed', 'pending']);
    const cancelled = await request(run, one, 'DELETE', {});
    expect(cancelled.status).toBe(200);
    expect((await cancelled.json()).status).toBe('cancelled');
    const restarted = createApp(new ProjectStore(root), [origin]);
    expect(
      (
        await restarted.request(run, {
          headers: { cookie: 'xtea-runtime=' + cookieId, 'X-Xtea-Tab': one },
        })
      ).status,
    ).toBe(404);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('unlabelled trusted hosts still pass the cookie identity to their resolver and reject a changed principal on the same tab', async () => {
  const cookie = randomUUID(),
    tab = randomUUID();
  const client = 'xtea-tab:' + tab + ':' + cookie;
  let user = 'one';
  const identities: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'xtea-tab-local-'));
  const store = new ProjectStore(root, (_project, identity) => {
    identities.push(identity);
    return { ID: user };
  });
  try {
    const f = concurrencyRecoveryFixture('LocalTabs');
    f.controller.scripts[0]!.text = f.controller.scripts[0]!.text.replace(
      "'Recovery wait'",
      "'Recovery wait: '+session.getUserID()",
    );
    const id = store.create({ name: 'Local trusted host' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.controller.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      client,
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog).toMatchObject({ title: 'Recovery wait: one' });
    user = 'different-user';
    expect(() => store.executionState(id, state.id, client)).toThrow('見つかりません');
    user = 'one';
    expect(store.executionState(id, state.id, client)).toEqual(state);
    expect(identities.length).toBeGreaterThan(0);
    expect(identities.every((identity) => identity === cookie)).toBe(true);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('real completed PDF bytes belong to their tab, project and authenticated principal, not merely equal user IDs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-tab-pdf-'));
  const store = new ProjectStore(root);
  try {
    const f = reportFixture('TabPdf');
    const id = store.create({ name: 'PDF tabs' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const otherProject = store.create({ name: 'Other PDF project' }).id;
    const app = createApp(store, [origin]);
    const base = '/api/projects/' + id + '/execute';
    const cookieId = randomUUID(),
      tab = randomUUID();
    const cookie = 'xtea-runtime=' + cookieId;
    const headers = { cookie, 'X-Xtea-Tab': tab, 'content-type': 'application/json' };
    const peer = await runtimePeer(app, id, cookieId, tab);
    const state = await (
      await app.request(base + '/' + f.root.id + '/start', {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
      })
    ).json();
    expect(state.status, state.error).toBe('completed');
    const url = base + '/runs/' + state.id + '/outputs/' + state.outputs[0].id;
    const output = await app.request(url, { headers });
    expect(output.status).toBe(200);
    expect(
      Buffer.from(await output.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    expect(
      (await app.request(url, { headers: { ...headers, 'X-Xtea-Tab': randomUUID() } })).status,
    ).toBe(404);
    expect((await app.request(url, { headers: { cookie } })).status).toBe(404);
    expect(
      (await app.request(url, { headers: { ...headers, cookie: 'xtea-runtime=' + randomUUID() } }))
        .status,
    ).toBe(404);
    expect((await app.request(url.replace(id, otherProject), { headers })).status).toBe(404);
    expect((await app.request(url, { headers: peer })).status).toBe(404);
    // The runtime-safe output route is allowlisted, so this denial also tests
    // retained ownership rather than relying only on the raw-owner route ban.
    expect(
      (await app.request(url.replace('/outputs/', '/presentation/outputs/'), { headers: peer }))
        .status,
    ).toBe(404);
    expect((await app.request(url, { headers })).status).toBe(200);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
