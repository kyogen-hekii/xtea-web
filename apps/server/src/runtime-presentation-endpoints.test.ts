import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { newFunction, type ProjectAsset } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { recordImagesFixture } from '../../../tests/fixtures/r14-record-images';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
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
test('owned completed PDF and reply are retained, and copied tabs, users, projects and revoked sessions cannot get them', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = reportFixture('SafePdf');
  f.document.attributes.DatabasePassword = 'output-password-secret';
  const id = store.create({ name: 'Report' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const users = new ProjectUsers(root);
    users.create(id, profile('alice', 'MAIN'), await createStrongCredential('password alice'));
    users.create(id, profile('bob', 'MAIN'), await createStrongCredential('password bob'));
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const runtime = sessions.identityBySessionKey(key);
      return runtime && { role: 'runtime', ...runtime };
    });
    const aliceToken = (await sessions.login(id, 'alice', 'password alice'))!;
    const bobToken = (await sessions.login(id, 'bob', 'password bob'))!;
    const alice = sessions.resolve(aliceToken)!,
      bob = sessions.resolve(bobToken)!;
    const client = clientOf(alice.sessionKey),
      other = clientOf(bob.sessionKey);
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, owner) => store.authorizationRun(project, run, owner),
    });
    const service = new RuntimePresentationService(store, authority);
    const state = await service.start(alice, id, client, f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(state.status, state.error).toBe('completed');
    const outputId = state.outputs![0]!.id;
    expect(service.library(alice, id, client)).toMatchObject([{ run: state.id, output: outputId }]);
    expect((await service.retained(alice, id, client, state.id)).execution.outputs).toEqual(
      state.outputs,
    );
    expect(
      Buffer.from(
        service.output(alice, id, client, state.id, outputId).bytes.subarray(0, 4),
      ).toString(),
    ).toBe('%PDF');
    const original = store.executionOutput.bind(store);
    const spy = vi.spyOn(store, 'executionOutput').mockImplementation((...args) => ({
      ...original(...args),
      bytes: Buffer.from('%PDF output-password-secret'),
    }));
    try {
      expect(() => service.output(alice, id, client, state.id, outputId)).toThrow();
    } finally {
      spy.mockRestore();
    }
    const reopened = new ProjectStore(root);
    expect(
      reopened.runtimeOutputLibrary(id, JSON.stringify([alice.id, alice.revision])),
    ).toMatchObject([{ run: state.id, output: outputId }]);
    expect(service.library(bob, id, other)).toEqual([]);
    const freshToken = (await sessions.login(id, 'alice', 'password alice'))!;
    const fresh = sessions.resolve(freshToken)!;
    expect(
      Buffer.from(
        service.libraryOutput(fresh, id, clientOf(fresh.sessionKey), state.id, outputId).bytes,
      )
        .subarray(0, 4)
        .toString(),
    ).toBe('%PDF');
    expect(() => service.output(bob, id, other, state.id, outputId)).toThrow();
    expect(() =>
      service.output(alice, id, clientOf(alice.sessionKey), state.id, outputId),
    ).toThrow();
    expect(() => service.output(alice, randomUUID(), client, state.id, outputId)).toThrow();
    expect(() => service.output(alice, id, client, state.id, randomUUID())).toThrow();
    store.endApplicationSession(id, client);
    expect(() => service.output(alice, id, client, state.id, outputId)).toThrow();
    await expect(service.retained(alice, id, client, state.id)).rejects.toThrow();
    sessions.logout(aliceToken);
    expect(() => service.output(alice, id, client, state.id, outputId)).toThrow();
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('an owned child IMAGE frame can select previously unreferenced images without owner inventory metadata', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = recordImagesFixture('DynamicImages');
  f.root.scripts[0]!.text +=
    "var later=session.getOptionDialog();later.addOption('Finish');later.request('Parent remains');";
  const seed = newFunction('SeedDynamicImages', f.table, 'XF200');
  f.document.functions.push(seed);
  f.document.menus = [{ id: 'SHOW', name: 'Show', functions: [f.root.id] }];
  const id = store.create({ name: 'Dynamic images' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.catalogEdit.id, 'create', {
      definitionRevision: 1,
      values: { GROUP: 'A', CODE: '1', LABEL: 'same' },
    });
    store.writeApplicationRecord(id, seed.id, 'create', {
      definitionRevision: 1,
      values: {
        ID: 'A',
        TITLE: 'before',
        EXACT: '999999999999999999.99',
        TIME: '930',
        GROUP: 'A',
        STATE: 'new',
        PHOTO: 'root.png',
        HIDDENPHOTO: 'hidden.png',
      },
    });
    for (const asset of [
      image('images/root.png'),
      image('images/hidden.png'),
      image('images/unused.png'),
    ])
      store.putAsset(id, store.assets(id).revision, asset);
    const users = new ProjectUsers(root);
    users.create(id, profile('alice', 'SHOW'), await createStrongCredential('password alice'));
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const runtime = sessions.identityBySessionKey(key);
      return runtime && { role: 'runtime', ...runtime };
    });
    const token = (await sessions.login(id, 'alice', 'password alice'))!;
    const principal = sessions.resolve(token)!;
    const client = clientOf(principal.sessionKey);
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, owner) => store.authorizationRun(project, run, owner),
    });
    const service = new RuntimePresentationService(store, authority);
    expect(() => service.images(principal, id, client, randomUUID())).toThrow();
    expect(service.view(principal, id, client).functions.map((fn) => fn.id)).toEqual([f.root.id]);
    expect(authority.authorize(principal, id, f.form.id, client)).toBe(false);
    let state = await store.startExecution(
      id,
      f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT', PHOTO: 'unused.png' },
      },
      client,
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('record');
    const child = service.view(principal, id, client);
    expect(child.functions.map((fn) => [fn.id, fn.access])).toEqual([
      [f.root.id, 'direct'],
      [f.form.id, 'child'],
    ]);
    expect(
      child.functions
        .find((fn) => fn.id === f.form.id)
        ?.fields.some((field) => field.source === f.table.id + '.PHOTO'),
    ).toBe(true);
    expect(
      child.tables
        .find((table) => table.id === f.table.id)
        ?.fields.find((field) => field.id === 'PHOTO')?.attributes.TypeOptions,
    ).toBe('IMAGE');
    const gallery = service.images(principal, id, client, state.id).images;
    expect(gallery.map((item) => item.name)).toEqual(['hidden.png', 'root.png', 'unused.png']);
    expect(gallery.every((item) => Object.keys(item).sort().join(',') === 'name,preview')).toBe(
      true,
    );
    expect(JSON.stringify(gallery)).not.toContain('inventory-secret');
    const previewToken = new URL(
      gallery.find((item) => item.name === 'unused.png')!.preview,
      origin,
    ).searchParams.get('token')!;
    expect(
      Buffer.from(
        service.imageFile(principal, id, client, state.id, previewToken).base64,
        'base64',
      ),
    ).toEqual(assetImageFixture);
    expect(() => service.images(principal, id, clientOf(principal.sessionKey), state.id)).toThrow();
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'recordTab',
        source: 'extra',
        values: { [f.table.id + '.PHOTO']: 'unused.png' },
      },
      client,
    );
    expect(state.status, state.error).toBe('waiting');
    expect(service.images(principal, id, client, state.id).images.map((item) => item.name)).toEqual(
      ['hidden.png', 'root.png', 'unused.png'],
    );
    expect(() => service.imageFile(principal, id, client, state.id, 'images/unused.png')).toThrow();
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: true,
        values: {},
      },
      client,
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.title).toBe('Parent remains');
    expect(authority.presentationFrames(principal, id, client, state.id)).toEqual([f.root.id]);
    expect(() => service.imageFile(principal, id, client, state.id, previewToken)).toThrow();
    expect(() => service.images(principal, id, client, state.id)).toThrow();
    await store.cancelExecution(id, state.id, client);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('owner HTTP retained presentation and PDF output require the original authenticated tab', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = reportFixture('OwnerPresentation');
  const id = store.create({ name: 'Owner report' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    await setupOwner(root, 'owner', 'owner password');
    const app = createApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'owner password');
    const second = await loginOwner(app, 'owner', 'owner password');
    const runtimeCookie = 'xtea-runtime=' + randomUUID();
    const tab = randomUUID();
    const headers = {
      origin,
      cookie: first.cookie + '; ' + runtimeCookie,
      'x-xtea-tab': tab,
      'content-type': 'application/json',
    };
    const base = `/api/projects/${id}/execute`;
    const response = await app.request(origin + base + '/' + f.root.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(response.status).toBe(200);
    const state = await response.json();
    expect(state.status, state.error).toBe('completed');
    const url = base + '/runs/' + state.id + '/presentation';
    const projected = await app.request(origin + url, { headers });
    expect(projected.status).toBe(200);
    expect((await projected.json()).execution.outputs).toEqual(state.outputs);
    const original = store.awaitExecutionState.bind(store);
    const invalid = vi.spyOn(store, 'awaitExecutionState').mockImplementation(async (...args) => ({
      ...(await original(...args)),
      pending: {
        stepId: 'opaque',
        dialog: { kind: 'future', privateRuntime: 'must-not-leak' } as never,
      },
    }));
    try {
      const refused = await app.request(origin + url, { headers });
      expect(refused.status).toBe(409);
      const body = await refused.text();
      expect(body).toContain('実行状態を安全に表示できません');
      expect(body).not.toContain('must-not-leak');
    } finally {
      invalid.mockRestore();
    }
    const output = url + '/outputs/' + state.outputs[0].id;
    const pdf = await app.request(origin + output, { headers });
    expect(pdf.status).toBe(200);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 4)
        .toString(),
    ).toBe('%PDF');
    expect(pdf.headers.get('content-disposition')).toContain('attachment');
    for (const foreign of [
      { ...headers, 'x-xtea-tab': randomUUID() },
      { ...headers, cookie: second.cookie + '; ' + runtimeCookie },
    ]) {
      expect((await app.request(origin + url, { headers: foreign })).status).toBe(404);
      expect((await app.request(origin + output, { headers: foreign })).status).toBe(404);
    }
    expect((await app.request(origin + base + '/runs/' + state.id, { headers })).status).toBe(200);
    expect(
      (
        await app.request(origin + base + '/runs/' + state.id + '/outputs/' + state.outputs[0].id, {
          headers,
        })
      ).status,
    ).toBe(200);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
