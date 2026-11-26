import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { inputChooserFixture } from '../../../tests/fixtures/input-chooser';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { createApp } from './app';
const remove = runtimeRootRemover();
const origin = 'http://localhost';
function request(method: string, cookie: string, body?: unknown, lifetime?: string) {
  return {
    method,
    headers: {
      origin,
      cookie,
      ...(lifetime ? { 'x-xtea-runtime-lifetime': lifetime } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}
test.each([false, true])(
  'owner and admitted runtime chooser use retained authority, imported=%s',
  async (imported) => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's23-chooser-'));
    const folder = join(root, 'allowed');
    mkdirSync(folder);
    writeFileSync(join(folder, 'a.txt'), 'data');
    const store = new ProjectStore(root);
    try {
      await setupOwner(root, 'owner', 'owner password');
      const f = inputChooserFixture(folder, imported ? 'ImportedChooser' : 'WebChooser');
      let id: string;
      if (imported) {
        id = store.importLegacy({
          name: 'Imported chooser',
          files: [{ name: 'chooser.xeaf', base64: Buffer.from(f.xml).toString('base64') }],
        }).id;
        const state = store.application(id);
        const document = state.definition.documents[0]!;
        document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
        store.saveApplication(id, state.revision, state.definition);
        store.applyApplication(id, state.revision + 1, document.id);
      } else {
        id = store.create({ name: 'Web chooser' }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
      }
      await new ProjectUsers(root).create(
        id,
        {
          id: 'alice',
          name: 'Alice',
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
      const login = await app.request(
        origin + '/api/auth/runtime/login',
        request('POST', '', { project: id, id: 'alice', password: 'runtime password' }),
      );
      expect(login.status).toBe(200);
      const runtimeCookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const runtime = await login.json();
      const base = `${origin}/api/projects/${id}/execute`;
      for (const [cookie, lifetime] of [
        [owner.cookie, undefined],
        [runtimeCookie, runtime.runtimeLifetime],
      ] as const) {
        const client = cookie + '; xtea-runtime=' + randomUUID();
        const started = await app.request(
          `${base}/${f.root.id}/start`,
          request(
            'POST',
            client,
            {
              requestId: randomUUID(),
              definitionRevision: store.application(id).activeRevision!,
              parameters: {},
            },
            lifetime,
          ),
        );
        expect(started.status, await started.clone().text()).toBe(200);
        const state = await started.json();
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending.dialog.fields[0].chooser).toMatchObject({
          kind: 'file',
          title: 'Choose file',
        });
        const route = `${base}/runs/${state.id}/host-chooser`;
        const body = { stepId: state.pending.stepId, field: '0', path: '' };
        const roots = await app.request(route, request('POST', client, body, lifetime));
        expect(roots.status).toBe(200);
        expect((await roots.json()).entries).toEqual([]);
        const current = store.hostAccess.read(id);
        store.hostAccess.write(
          id,
          current.revision,
          { programs: [], destinations: [], folders: [folder] },
          'owner',
        );
        for (const field of ['2', '3', 'forged'])
          expect(
            (await app.request(route, request('POST', client, { ...body, field }, lifetime)))
              .status,
          ).toBe(422);
        expect(
          (
            await app.request(
              route,
              request('POST', cookie + '; xtea-runtime=' + randomUUID(), body, lifetime),
            )
          ).status,
        ).toBe(404);
        expect(
          (await app.request(route, request('POST', client, { ...body, stepId: 'old' }, lifetime)))
            .status,
        ).toBe(409);
        const listed = await app.request(
          route,
          request('POST', client, { ...body, path: folder, filter: 0 }, lifetime),
        );
        expect(listed.status, await listed.clone().text()).toBe(200);
        const listing = await listed.json();
        expect(listing.entries.map((entry: { name: string }) => entry.name)).toEqual(['a.txt']);
        const selected = await app.request(
          route,
          request(
            'POST',
            client,
            { stepId: body.stepId, field: '0', select: listing.entries[0].token },
            lifetime,
          ),
        );
        expect(selected.status).toBe(200);
        const chosen = realpathSync.native(join(folder, 'a.txt'));
        expect(await selected.json()).toEqual({ selected: chosen });
        const policy = store.hostAccess.read(id);
        store.hostAccess.write(
          id,
          policy.revision,
          { programs: [], destinations: [], folders: [] },
          'owner',
        );
        const denied = await app.request(
          `${base}/runs/${state.id}/reply`,
          request('POST', client, { stepId: body.stepId, values: { '0': chosen } }, lifetime),
        );
        expect(denied.status).toBe(422); // Fresh reply rechecks the grant without consuming the step.
        const reply = { stepId: body.stepId, cancel: true, values: {} };
        const done = await app.request(
          `${base}/runs/${state.id}/reply`,
          request('POST', client, reply, lifetime),
        );
        expect(done.status).toBe(200);
        const completed = await done.json();
        expect(completed).toMatchObject({
          status: 'completed',
          result: { FILE: 'unchanged', FOLDER: '', FIRST: -1 },
        });
        const repeated = await app.request(
          `${base}/runs/${state.id}/reply`,
          request('POST', client, reply, lifetime),
        );
        expect(await repeated.json()).toEqual(completed);
        expect(
          (await app.request(route, request('POST', client, body, lifetime))).status,
        ).toBeGreaterThanOrEqual(400);
      }
    } finally {
      await store.closeExecutions();
      remove(root, { recursive: true, force: true });
    }
  },
);
