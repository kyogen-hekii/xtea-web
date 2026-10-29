import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const profile = {
  id: 'alice',
  name: 'Alice',
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant: 'MAIN',
};
async function fixture() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-admitted-race-'));
  const store = new ProjectStore(root);
  await setupOwner(root, 'owner', 'owner password');
  const f = executionFixture('AdmittedRace');
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  f.root.scripts[0]!.text = `
    var saved=instance.createTableOperator('Insert','${f.table.id}');
    saved.setValueOf('ID',1);saved.setValueOf('COUNT',1);saved.execute();instance.commit();
    var tail=instance.createTableOperator('Insert','${f.table.id}');
    tail.setValueOf('ID',2);tail.setValueOf('COUNT',2);tail.execute();
    var input=session.getInputDialog();input.request('Wait');
    var after=instance.createTableOperator('Insert','${f.table.id}');
    after.setValueOf('ID',3);after.setValueOf('COUNT',3);after.execute();instance.commit();
  `;
  const id = store.create({ name: 'Runtime admitted race' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const users = new ProjectUsers(root);
  users.create(id, profile, await createStrongCredential('correct password'));
  const app = createApp(store, [origin]);
  const login = await app.request(origin + '/api/auth/runtime/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ project: id, id: 'alice', password: 'correct password' }),
  });
  expect(login.status).toBe(200);
  const auth = login.headers.get('set-cookie')!.split(';')[0]!;
  const lifetime = (await login.json()).runtimeLifetime as string;
  const tab = randomUUID();
  const start = await app.request(origin + `/api/projects/${id}/execute/${f.root.id}/start`, {
    method: 'POST',
    headers: {
      origin,
      cookie: auth,
      'content-type': 'application/json',
      'x-xtea-tab': tab,
      'x-xtea-runtime-lifetime': lifetime,
    },
    body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
  });
  expect(start.status, await start.clone().text()).toBe(200);
  const state = await start.json();
  expect(state.status).toBe('waiting');
  expect(state.commits).toBe(1);
  const cookie = auth + '; ' + start.headers.get('set-cookie')!.split(';')[0]!;
  const path = `/api/projects/${id}/execute/runs/${state.id}/reply`;
  const headers = {
    origin,
    cookie,
    'content-type': 'application/json',
    'x-xtea-tab': tab,
    'x-xtea-runtime-lifetime': lifetime,
  };
  const payload = JSON.stringify({ stepId: state.pending.stepId, cancel: false, values: {} });
  const rows = () =>
    store
      .applicationList(id, f.document.functions.find((fn) => fn.type === 'XF100')!.id, {})
      .records.map((row) => row.key.ID);
  return { root, store, users, app, path, headers, payload, rows };
}

for (const mode of ['grant', 'disable'] as const) {
  test(`admitted ${mode} change while a retained reply body is held prevents dispatch`, async () => {
    const h = await fixture();
    let release = () => {};
    const originalText = Request.prototype.text;
    let entered!: () => void;
    const seen = new Promise<void>((resolve) => (entered = resolve));
    const text = vi.spyOn(Request.prototype, 'text').mockImplementation(function (this: Request) {
      if (new URL(this.url).pathname === h.path) entered();
      return Reflect.apply(originalText, this, []);
    });
    const reply = vi.spyOn(h.store, 'replyExecution');
    try {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let sent = false;
          release = () => {
            if (sent) return;
            sent = true;
            controller.enqueue(new TextEncoder().encode(h.payload));
            controller.close();
          };
        },
      });
      const request = new Request(origin + h.path, {
        method: 'POST',
        headers: { ...h.headers, 'content-length': String(Buffer.byteLength(h.payload)) },
        body: stream,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' });
      const pending = h.app.request(request);
      await seen;
      h.users.edit(
        h.path.split('/')[3]!,
        { ...profile, ...(mode === 'grant' ? { menuGrant: '' } : { enabled: false }) },
        1,
      );
      release();
      expect((await pending).status).toBe(404);
      expect(reply).not.toHaveBeenCalled();
      expect(h.rows()).toEqual(['1']);
    } finally {
      release();
      text.mockRestore();
      reply.mockRestore();
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  }, 30000);

  test(`admitted ${mode} change after reply acceptance prevents resumed commit`, async () => {
    const h = await fixture();
    const original = h.store.replyExecution.bind(h.store);
    const reply = vi.spyOn(h.store, 'replyExecution').mockImplementation((...args) => {
      const result = original(...args); // Real continuation is accepted, VM resumes on a later microtask.
      h.users.edit(
        h.path.split('/')[3]!,
        { ...profile, ...(mode === 'grant' ? { menuGrant: '' } : { enabled: false }) },
        1,
      );
      return result;
    });
    try {
      const response = await h.app.request(origin + h.path, {
        method: 'POST',
        headers: h.headers,
        body: h.payload,
      });
      expect(reply).toHaveBeenCalledOnce();
      expect(response.status).toBe(404);
      expect(h.rows()).toEqual(['1']);
    } finally {
      reply.mockRestore();
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  }, 30000);
}
