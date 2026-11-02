import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { newFunction, type ProjectAsset } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';
const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-cp2c1-'));
}
const clientOf = (key: string) => `xtea-auth:${key}:xtea-tab:${randomUUID()}:${randomUUID()}`;
const profile = (id: string, menuGrant: string) => ({
  id,
  name: id,
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant,
});
function image(path: string): ProjectAsset {
  return {
    path,
    name: path.split('/').at(-1)!,
    kind: 'image',
    mime: 'image/png',
    metadata: { private: 'inventory-secret' },
    base64: assetImageFixture.toString('base64'),
  };
}
function help(path: string): ProjectAsset {
  return {
    path,
    name: path.split('/').at(-1)!,
    kind: 'attachment',
    mime: 'text/html',
    metadata: { private: 'inventory-secret' },
    base64: Buffer.from('<h1>Allowed help</h1>').toString('base64'),
  };
}

async function serviceFixture() {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = executionFixture('Scoped');
  f.document.attributes.ImageFileFolder = 'images';
  f.document.attributes.DatabasePassword = 'configured-password-secret';
  const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
  const report = newFunction('Scoped_Report', f.table, 'XF290');
  report.phrases = [
    { id: 'body', attributes: { Block: 'PARAGRAPH', Value: '&Image(root.png;0;0;10;10)' } },
  ];
  const privateReport = newFunction('Scoped_PrivateReport', f.table, 'XF290');
  privateReport.phrases = [
    { id: 'body', attributes: { Block: 'PARAGRAPH', Value: '&Image(ungranted.png;0;0;10;10)' } },
  ];
  f.document.functions.push(report, privateReport);
  f.document.menus = [
    {
      id: 'FIRST',
      name: 'First',
      functions: [f.root.id, report.id],
      helpUrl: 'docs/help.html',
      attributes: { FunctionsToBeLoaded: `${f.root.id};${f.child.id}` },
    },
    {
      id: 'SECOND',
      name: 'Second',
      functions: [list.id, privateReport.id],
      helpUrl: 'docs/private.html',
    },
  ];
  const id = store.create({ name: 'Scoped' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const asset of [
    image('images/root.png'),
    image('images/child.png'),
    image('images/ungranted.png'),
    image('images/unused.png'),
    help('docs/help.html'),
    help('docs/private.html'),
  ])
    store.putAsset(id, store.assets(id).revision, asset);
  const users = new ProjectUsers(root);
  users.create(id, profile('alice', 'FIRST'), await createStrongCredential('password alice'));
  users.create(id, profile('bob', 'SECOND'), await createStrongCredential('password bob'));
  const sessions = new RuntimeSessions(store);
  const detachIdentity = store.registerAuthenticatedIdentity((key) => {
    const runtime = sessions.identityBySessionKey(key);
    return runtime && { role: 'runtime', ...runtime };
  });
  const aliceToken = (await sessions.login(id, 'alice', 'password alice'))!;
  const bobToken = (await sessions.login(id, 'bob', 'password bob'))!;
  const alice = sessions.resolve(aliceToken)!;
  const bob = sessions.resolve(bobToken)!;
  const aliceClient = clientOf(alice.sessionKey);
  const bobClient = clientOf(bob.sessionKey);
  const authority = new FunctionAuthority({
    identity: (key) => sessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
    run: (project, run, client) => store.authorizationRun(project, run, client),
  });
  const service = new RuntimePresentationService(store, authority);
  return {
    root,
    store,
    f,
    report,
    privateReport,
    id,
    users,
    sessions,
    detachIdentity,
    aliceToken,
    bobToken,
    alice,
    bob,
    aliceClient,
    bobClient,
    authority,
    service,
  };
}

test('real runtime sessions scope menus, preparation, assets and live child presentation without adopting another user or tab', async () => {
  const h = await serviceFixture();
  try {
    const view = h.service.view(h.alice, h.id, h.aliceClient);
    expect(view.menus.map((menu) => menu.id)).toEqual(['FIRST']);
    expect(view.functions.map((fn) => fn.id)).toEqual([h.f.root.id, h.report.id]);
    expect(view.preload.requested).toEqual([h.f.root.id, h.f.child.id]);
    expect(JSON.stringify(view)).not.toContain('sessionKey');
    expect(JSON.stringify(view)).not.toContain('inventory-secret');
    expect(() => h.service.images(h.alice, h.id, h.aliceClient, randomUUID())).toThrow();
    expect(h.service.help(h.alice, h.id, h.aliceClient, 'FIRST')).toEqual({ status: 'available' });
    expect(h.service.helpFile(h.alice, h.id, h.aliceClient, 'FIRST').path).toBe('docs/help.html');
    expect(() => h.service.helpFile(h.alice, h.id, h.aliceClient, 'SECOND')).toThrow();
    expect(() =>
      h.service.imageFile(h.alice, h.id, h.aliceClient, randomUUID(), 'images/unused.png'),
    ).toThrow();
    expect(() => h.service.view(h.alice, randomUUID(), h.aliceClient)).toThrow();
    expect(() => h.service.view(h.alice, h.id, h.bobClient)).toThrow();
    expect(h.service.view(h.bob, h.id, h.bobClient).menus.map((menu) => menu.id)).toEqual([
      'SECOND',
    ]);
    const started = await h.store.startExecution(
      h.id,
      h.f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      h.aliceClient,
    );
    expect(started.status, started.error).toBe('waiting');
    const first = h.service.view(h.alice, h.id, h.aliceClient);
    // Real option wait on the snapshot path must retain the complete wire shape.
    expect(JSON.parse(JSON.stringify(first.execution))).toEqual(
      JSON.parse(JSON.stringify(started)),
    );
    expect(first.execution?.id).toBe(started.id);
    expect(
      (await h.service.retained(h.alice, h.id, h.aliceClient, started.id)).execution.pending
        ?.stepId,
    ).toBe(started.pending?.stepId);
    await expect(h.service.retained(h.bob, h.id, h.bobClient, started.id)).rejects.toThrow();
    await expect(
      h.service.retained(h.alice, h.id, clientOf(h.alice.sessionKey), started.id),
    ).rejects.toThrow();
    expect(first.functions.map((fn) => fn.id)).toEqual([h.f.root.id, h.report.id]);
    // A static report reference and an uninvoked granted function do not create a screen frame.
    expect(() => h.service.images(h.alice, h.id, h.aliceClient, started.id)).toThrow();
    expect(h.authority.presentationFrames(h.bob, h.id, h.bobClient, started.id)).toBeUndefined();
    expect(
      h.authority.presentationFrames(h.alice, h.id, clientOf(h.alice.sessionKey), started.id),
    ).toBeUndefined();
    const nested = await h.store.replyExecution(
      h.id,
      started.id,
      { stepId: started.pending!.stepId, choice: 0, cancel: false, values: {} },
      h.aliceClient,
    );
    expect(nested.status, nested.error).toBe('waiting');
    // The child is a real typed InputDialog, not just a synthetic schema fixture.
    const childView = h.service.view(h.alice, h.id, h.aliceClient);
    expect(JSON.parse(JSON.stringify(childView.execution))).toEqual(
      JSON.parse(JSON.stringify(nested)),
    );
    expect(
      JSON.parse(
        JSON.stringify(
          (await h.service.retained(h.alice, h.id, h.aliceClient, nested.id)).execution,
        ),
      ),
    ).toEqual(JSON.parse(JSON.stringify(nested)));
    expect(childView.functions.map((fn) => [fn.id, fn.access])).toEqual([
      [h.f.root.id, 'direct'],
      [h.f.child.id, 'child'],
      [h.report.id, 'direct'],
    ]);
    expect(() => h.service.images(h.alice, h.id, h.aliceClient, started.id)).toThrow();
    expect(h.authority.authorize(h.alice, h.id, h.f.child.id, h.aliceClient)).toBe(false);
    const complete = await h.store.replyExecution(
      h.id,
      nested.id,
      {
        stepId: nested.pending!.stepId,
        cancel: false,
        values: { '0': '7', '1': 'done' },
      },
      h.aliceClient,
    );
    expect(complete.status, complete.error).toBe('completed');
    expect(
      h.authority.presentationFrames(h.alice, h.id, h.aliceClient, started.id),
    ).toBeUndefined();
    const retained = await h.service.retained(h.alice, h.id, h.aliceClient, started.id);
    expect(retained.execution.result).toMatchObject({ UPDATED: 1, PARENT: '親の状態' });
    expect(h.service.view(h.alice, h.id, h.aliceClient).functions.map((fn) => fn.id)).toEqual([
      h.f.root.id,
      h.report.id,
    ]);
    h.sessions.logout(h.aliceToken);
    expect(() => h.service.view(h.alice, h.id, h.aliceClient)).toThrow();
    await expect(h.service.retained(h.alice, h.id, h.aliceClient, started.id)).rejects.toThrow();
    expect(() =>
      h.service.imageFile(h.alice, h.id, h.aliceClient, started.id, 'A'.repeat(43)),
    ).toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('linked help repeating a configured password is withheld from safe delivery', async () => {
  const h = await serviceFixture();
  try {
    const get = h.store.projectAsset.bind(h.store);
    const spy = vi.spyOn(h.store, 'projectAsset').mockImplementation((project, path) => {
      const asset = get(project, path);
      return { ...asset, base64: Buffer.from('configured-password-secret').toString('base64') };
    });
    try {
      expect(h.service.help(h.alice, h.id, h.aliceClient, 'FIRST')).toEqual({ status: 'blocked' });
      expect(() => h.service.helpFile(h.alice, h.id, h.aliceClient, 'FIRST')).toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(h.service.help(h.alice, h.id, h.aliceClient, 'FIRST')).toEqual({ status: 'available' });
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('grant revocation blocks a waiting run, its reply projection and scoped help or images', async () => {
  const h = await serviceFixture();
  try {
    const state = await h.store.startExecution(
      h.id,
      h.f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      h.aliceClient,
    );
    expect(state.status).toBe('waiting');
    expect((await h.service.retained(h.alice, h.id, h.aliceClient, state.id)).execution.id).toBe(
      state.id,
    );
    h.users.edit(h.id, profile('alice', 'SECOND'), 1);
    expect(() => h.service.view(h.alice, h.id, h.aliceClient)).toThrow();
    expect(() => h.service.help(h.alice, h.id, h.aliceClient, 'FIRST')).toThrow();
    expect(() =>
      h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, 'A'.repeat(43)),
    ).toThrow();
    await expect(h.service.retained(h.alice, h.id, h.aliceClient, state.id)).rejects.toThrow();
    const next = (await h.sessions.login(h.id, 'alice', 'password alice'))!;
    const reauthenticated = h.sessions.resolve(next)!;
    await expect(
      h.service.retained(reauthenticated, h.id, clientOf(reauthenticated.sessionKey), state.id),
    ).rejects.toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('grant changes during help resolution cannot return asset data', async () => {
  const h = await serviceFixture();
  try {
    const resolveAsset = h.store.resolveProjectAsset.bind(h.store);
    const spy = vi.spyOn(h.store, 'resolveProjectAsset').mockImplementation((...args) => {
      const result = resolveAsset(...args);
      h.users.edit(h.id, profile('alice', 'SECOND'), 1);
      return result;
    });
    try {
      expect(() => h.service.helpFile(h.alice, h.id, h.aliceClient, 'FIRST')).toThrow();
    } finally {
      spy.mockRestore();
    }
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('scope rechecks grant changes during preparation before opening any runtime', async () => {
  const h = await serviceFixture();
  try {
    const prepare = h.store.authorizationPreparation.bind(h.store);
    const active = vi.spyOn(h.store, 'activeApplication');
    const race = vi.spyOn(h.store, 'authorizationPreparation').mockImplementation((...args) => {
      const result = prepare(...args);
      h.users.edit(h.id, profile('alice', 'SECOND'), 1);
      return result;
    });
    try {
      expect(() => h.service.view(h.alice, h.id, h.aliceClient)).toThrow();
      expect(active).not.toHaveBeenCalled();
      expect(h.sessions.resolve(h.aliceToken)).toBeUndefined();
    } finally {
      race.mockRestore();
      active.mockRestore();
    }
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('malformed legacy UserTable metadata cannot become a runtime presentation or retained authority', async () => {
  const h = await serviceFixture();
  try {
    const state = await h.store.startExecution(
      h.id,
      h.f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      h.aliceClient,
    );
    expect(state.status).toBe('waiting');
    const active = h.store.activeApplication(h.id, h.aliceClient);
    const scope = h.authority.presentationScope(h.alice, h.id, h.aliceClient)!;
    const document = structuredClone(scope.document);
    document.attributes.UserTable = 'LegacyUserControl';
    const { createHash } = await import('node:crypto');
    const definitionTag = createHash('sha256').update(JSON.stringify(document)).digest('hex');
    const scopeSpy = vi
      .spyOn(h.authority, 'presentationScope')
      .mockReturnValue({ ...scope, document, definitionTag });
    const activeSpy = vi
      .spyOn(h.store, 'activeApplication')
      .mockReturnValue({ ...active, document });
    try {
      expect(() => h.service.view(h.alice, h.id, h.aliceClient)).toThrow();
      expect(activeSpy).toHaveBeenCalled();
      await expect(h.service.retained(h.alice, h.id, h.aliceClient, state.id)).rejects.toThrow();
    } finally {
      scopeSpy.mockRestore();
      activeSpy.mockRestore();
      await h.store.cancelExecution(h.id, state.id, h.aliceClient);
    }
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('runtime safe routes require their authenticated lifetime while owners retain separate presentation behavior', async () => {
  const h = await serviceFixture();
  try {
    await setupOwner(h.root, 'owner', 'owner password');
    h.detachIdentity(); // The app supplies the same host's trusted identity adapter.
    const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
    const { cookie: owner } = await loginOwner(app, 'owner', 'owner password');
    const login = await app.request(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project: h.id, id: 'alice', password: 'password alice' }),
    });
    expect(login.status).toBe(200);
    const runtime = login.headers.get('set-cookie')!.split(';')[0]!;
    const lifetime = (await login.json()).runtimeLifetime as string;
    const base = `/api/projects/${h.id}/execute/presentation`;
    const run = `/api/projects/${h.id}/execute/runs/${randomUUID()}/presentation`;
    const paths = [
      base,
      base + '/images',
      base + '/images/resolve?run=' + randomUUID() + '&reference=images%2Froot.png',
      base + '/images/download?path=images%2Froot.png',
      base + '/help?menu=FIRST',
      base + '/help/download?menu=FIRST',
      base + '/help/document?menu=FIRST',
      run,
      run + '/outputs/' + randomUUID(),
    ];
    for (const path of paths) {
      const retained = path.startsWith(`/api/projects/${h.id}/execute/runs/`);
      const denied = await app.request(origin + path, { headers: { origin, cookie: runtime } });
      expect(denied.status, path).toBe(retained ? 404 : 401);
      expect(denied.headers.get('set-cookie'), path).toBeNull();
      expect((await app.request(origin + path, { headers: { origin } })).status).toBe(
        retained ? 404 : 401,
      );
    }
    const scoped = await app.request(origin + base, {
      headers: { origin, cookie: runtime, 'x-xtea-runtime-lifetime': lifetime },
    });
    expect(scoped.status, await scoped.clone().text()).toBe(200);
    expect((await scoped.json()).developerLaunch).toBe(false);
    const projected = await app.request(origin + base, { headers: { origin, cookie: owner } });
    expect(projected.status).toBe(200);
    const json = await projected.json();
    expect(json.developerLaunch).toBe(true);
    expect(json.document).toEqual({ id: h.f.document.id, name: h.f.document.name });
    expect(json).not.toHaveProperty('sourceTree');
    expect(
      (await app.request(origin + base + '/images', { headers: { origin, cookie: owner } })).status,
    ).toBe(404);
    const ownerInventory = await (
      await app.request(origin + `/api/projects/${h.id}/assets`, {
        headers: { origin, cookie: owner },
      })
    ).json();
    expect(ownerInventory.assets.map((item: { path: string }) => item.path)).toContain(
      'images/unused.png',
    );
    const imageResponse = await app.request(
      origin + `/api/projects/${h.id}/assets/download?path=images%2Froot.png`,
      { headers: { origin, cookie: owner } },
    );
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get('content-type')).toBe('application/octet-stream');
    expect(imageResponse.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await imageResponse.arrayBuffer())).toEqual(assetImageFixture);
    const download = await app.request(origin + base + '/help/download?menu=FIRST', {
      headers: { origin, cookie: owner },
    });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-security-policy')).toContain('sandbox');
    expect(await download.text()).toBe('<h1>Allowed help</h1>');
    const forbidden = await app.request(
      origin + base + '/images/download?path=images%2Funused.png',
      { headers: { origin, cookie: owner } },
    );
    expect(forbidden.status).toBe(404);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

// R31: the source cursor is not authority to leave the granted menu's help tree.
test('R31 help navigation rechecks menu, document namespace, identity, secrets and current host policy', async () => {
  const h = await serviceFixture();
  try {
    for (const asset of [help('docs/chapter/next.html'), help('outside.html')])
      h.store.putAsset(h.id, h.store.assets(h.id).revision, asset);
    const read = (token = '', link = '', menu = 'FIRST', client = h.aliceClient) =>
      h.service.helpDocument(h.alice, h.id, client, menu, '/ignored-owner-path', token, link);
    const first = read();
    expect(first.kind).toBe('document');
    if (first.kind !== 'document') throw Error('document expected');
    expect(Buffer.from(first.base64, 'base64').toString()).toContain('Allowed help');
    const second = read(first.token, 'chapter/next.html');
    expect(second.kind).toBe('document');
    if (second.kind !== 'document') throw Error('document expected');
    expect(read(second.token, '../help.html').kind).toBe('document');
    expect(read(first.token, '#section')).toMatchObject({
      kind: 'document',
      name: 'help.html',
      fragment: 'section',
    });
    expect(() => read(first.token, '%ZZ')).toThrow(/URI/);
    for (const link of [
      '../outside.html',
      '%2e%2e/outside.html',
      '/outside.html',
      'javascript:alert(1)',
      'data:text/html,evil',
      'file:///private',
      '//outside.test/private',
      'missing.html',
    ])
      expect(() => read(first.token, link), link).toThrow();
    expect(() => read(first.token, '', 'SECOND')).toThrow();
    expect(() => read(first.token, '', 'FIRST', clientOf(h.alice.sessionKey))).toThrow();
    expect(() =>
      h.service.helpDocument(h.bob, h.id, h.bobClient, 'SECOND', '', first.token, 'private.html'),
    ).toThrow();
    expect(() => read(first.token, 'https://example.test/manual')).toThrow(/allowlisted/);
    h.store.hostAccess.write(
      h.id,
      0,
      { folders: [], programs: [], destinations: ['https://example.test'] },
      'owner',
    );
    expect(read(first.token, 'https://example.test/manual')).toEqual({
      kind: 'external',
      url: 'https://example.test/manual',
    });
    h.store.hostAccess.write(h.id, 1, { folders: [], programs: [], destinations: [] }, 'owner');
    expect(() => read(first.token, 'https://example.test/manual')).toThrow(/allowlisted/);
    const secret = help('docs/secret.html');
    secret.base64 = Buffer.from('configured-password-secret').toString('base64');
    h.store.putAsset(h.id, h.store.assets(h.id).revision, secret);
    expect(() => read(first.token, 'secret.html')).toThrow();
    h.users.edit(h.id, profile('alice', 'SECOND'), 1);
    expect(() => read(first.token, 'help.html')).toThrow();
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('R31 absolute/file help shares S26 canonical allowlists, audit and revocation without exposing host paths', async () => {
  const h = await serviceFixture();
  try {
    const folder = join(h.root, 'help');
    mkdirSync(folder);
    writeFileSync(join(folder, 'guide.html'), '<h1>Host guide</h1>');
    writeFileSync(join(folder, 'next.html'), '<h1>Host next</h1>');
    const reference = pathToFileURL(join(folder, 'guide.html')).href;
    const owner = {
      role: 'owner' as const,
      id: 'owner',
      sessionKey: 'owner-session',
      generation: 1,
    };
    const read = (token = '', link = '') =>
      h.service.helpDocument(owner, h.id, 'owner-client', '', reference, token, link);
    expect(() => read()).toThrow(/allowed folders/);
    h.store.hostAccess.write(
      h.id,
      0,
      { folders: [folder], programs: [], destinations: [] },
      'owner',
    );
    const first = read();
    if (first.kind !== 'document') throw Error('document expected');
    expect(first.name).toBe('guide.html');
    expect(read(first.token, '#section')).toMatchObject({
      kind: 'document',
      name: 'guide.html',
      fragment: 'section',
    });
    expect(JSON.stringify(first)).not.toContain(folder);
    expect(read(first.token, 'next.html')).toMatchObject({ kind: 'document', name: 'next.html' });
    expect(() => read(first.token, '../outside.html')).toThrow(/allowed folders/);
    h.store.hostAccess.write(h.id, 1, { folders: [], programs: [], destinations: [] }, 'owner');
    expect(() => read(first.token, 'next.html')).toThrow(/allowed folders/);
    expect(
      h.store.hostAccess
        .history(h.id)
        .filter((item) => item.operation === 'help')
        .map((item) => item.allowed),
    ).toEqual([0, 0, 1, 1, 1, 0]);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);
