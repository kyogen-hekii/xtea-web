import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import { executionFixture } from '../../../tests/fixtures/execution';
import { createApp } from './app';
import { RuntimeSessions } from './runtime-auth';

const origins = ['http://localhost'];

test('public host selects the complete graph; a mounted legacy fixture cannot be switched in place', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-mode-'));
  const publicHost = new ProjectStore(join(root, 'public'));
  const legacyHost = new ProjectStore(join(root, 'legacy'));
  try {
    const legacy = createLegacyApp(legacyHost, origins);
    const app = createApp(publicHost, origins);
    expect(publicHost.sessionWorkspaceRootsEnabled).toBe(true);
    expect(legacyHost.sessionWorkspaceRootsEnabled).toBe(false);
    const mount = (routes: typeof app.routes) =>
      routes.some(({ method, path }) => method === 'POST' && path.endsWith('/aggregate/close'));
    expect(mount(app.routes)).toBe(true);
    expect(mount(legacy.routes)).toBe(false);
    expect(() => createApp(legacyHost, origins)).toThrow('before serving runtime requests');
    expect(() => createLegacyApp(publicHost, origins)).toThrow('unswitched fixture host');
    expect(() => publicHost.enableSessionWorkspaceRoots(() => true)).toThrow(
      'before serving runtime requests',
    );
  } finally {
    await Promise.all([publicHost.closeExecutions(), legacyHost.closeExecutions()]);
    rmSync(root, { recursive: true, force: true });
  }
});

test('cutover retires pre-deploy selectors without losing business rows or treating read-more as a fresh query', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-generation-'));
  const previous = new ProjectStore(root);
  const prevRuntime = new RuntimeSessions(previous);
  let next: ProjectStore | undefined;
  let nextRuntime: RuntimeSessions | undefined;
  try {
    const f = executionFixture('Cutover');
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    list.attributes.InitialReadCount = '0';
    f.root.scripts[0]!.text = "instance.returnMap.put('MARKER','run');";
    const { id } = previous.create({ name: 'Cutover' });
    previous.saveApplication(id, 0, f.definition);
    previous.applyApplication(id, 1, f.document.id);
    for (let key = 1; key <= 51; key++)
      previous.writeApplicationRecord(
        id,
        f.document.functions.find((fn) => fn.type === 'XF200')!.id,
        'create',
        {
          definitionRevision: 1,
          values: { ID: String(key), COUNT: '0' },
        },
      );
    const oldApp = createLegacyApp(previous, origins, {
      devSkipLogin: true,
      runtimeSessions: prevRuntime,
    });
    const client = 'same-client';
    const request = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
    const oldRun = await previous.startExecution(id, f.root.id, request, client);
    expect(oldRun).toMatchObject({ status: 'completed', result: { MARKER: 'run' } });
    expect(previous.executionState(id, oldRun.id, client)).toEqual(oldRun);
    const base = `/api/projects/${id}/execute/${list.id}/records?refresh=`;
    const search = base + randomUUID();
    const headers = {
      origin: origins[0]!,
      cookie: `xtea-runtime=${randomUUID()}`,
      'X-Xtea-Tab': randomUUID(),
    };
    const page = await oldApp.request(search, { headers });
    expect(page.status, await page.clone().text()).toBe(200);
    expect(await page.json()).toMatchObject({ hasMore: true, readCount: 50 });
    const more = search + '&more=true&offset=50';
    const oldContinuation = await oldApp.request(more, { headers });
    expect(oldContinuation.status).toBe(200);
    expect(await oldContinuation.json()).toMatchObject({ records: [{ key: { ID: '51' } }] });

    await previous.closeExecutions();
    prevRuntime.closeRecovery();
    const current = (next = new ProjectStore(root));
    nextRuntime = new RuntimeSessions(current);
    const app = createApp(current, origins, { devSkipLogin: true, runtimeSessions: nextRuntime });
    expect(current.sessionWorkspaceRootsEnabled).toBe(true);
    expect(() => current.executionState(id, oldRun.id, client)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    const stale = await app.request(more, { headers });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: '続きの読取位置が変わりました。再検索してください。',
    });
    const newPage = await app.request(base + randomUUID(), { headers });
    expect(newPage.status, await newPage.clone().text()).toBe(200);
    expect(await newPage.json()).toMatchObject({ hasMore: true, readCount: 50 });
    expect(() => current.startExecution(id, f.root.id, request, client)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    const newRun = await current.startExecution(
      id,
      f.root.id,
      { ...request, requestId: randomUUID() },
      client,
    );
    expect(newRun).toMatchObject({ status: 'completed', result: { MARKER: 'run' } });
    expect(newRun.id).not.toBe(oldRun.id);
  } finally {
    await next?.closeExecutions();
    nextRuntime?.closeRecovery();
    await previous.closeExecutions();
    prevRuntime.closeRecovery();
    rmSync(root, { recursive: true, force: true });
  }
});
