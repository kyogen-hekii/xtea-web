import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { executionFixture } from '../../../tests/fixtures/execution';

const origin = 'http://localhost';
test('requires owner authentication and an applied-revision allowlist; commits only a valid RESULT', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xf000-service-'));
  const store = new ProjectStore(directory);
  try {
    const { definition, document, table, root, child } = executionFixture('Service');
    document.functions.push({
      ...child,
      id: 'Service_Timer',
      attributes: { TimerOption: '09:00' },
    });
    const insert = `var row = instance.createTableOperator('Insert', '${table.id}'); row.setValueOf('ID', Number(instance.parmMap.get('ID'))); row.setValueOf('COUNT', 2); row.execute();`;
    root.scripts[0]!.text = `${insert} instance.returnMap.put('RESULT', instance.parmMap.get('TEXT'));`;
    child.scripts[0]!.text = `${insert}
      const mode = instance.parmMap.get('MODE');
      if (mode === 'dialog') { try { session.getInputDialog().request('No'); } catch(e) {} }
      else if (mode === 'commit') { try { session.commit(); } catch(e) {} }
      else if (mode === 'number') { try { session.getNextNumber('X'); } catch(e) {} }
      else if (mode === 'file') { try {
        var file = session.createTextFileOperator('Write', 'service.txt', ',', 'UTF-8');
        file.addValue('uncommitted'); file.addRow(); file.execute();
      } catch(e) {} }
      else if (mode === 'child') { try { instance.callFunction('Service_List'); } catch(e) {} }
      else if (mode === 'error') { throw new Error('failed'); }
      else if (mode !== 'missing') { instance.cancelWithMessage('Cancelled'); }
      if (mode !== 'missing') instance.returnMap.put('RESULT', 'must not succeed');`;
    const id = store.create({ name: 'Service' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const path = `/api/projects/${id}/xf000-service`;
    const app = ownerApp(store);
    const req = (method: string, body: unknown) => ({
      method,
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const call = (FUNCTION: string, args: Record<string, string>) =>
      app.request(path, req('POST', { FUNCTION, arguments: args }));
    const put = (revision: number, functions: string[]) =>
      app.request(path, req('PUT', { revision, appliedRevision: 1, functions }));
    expect((await app.rawRequest(path, req('POST', { FUNCTION: root.id }))).status).toBe(401);
    expect((await call(root.id, { ID: '1', TEXT: 'no' })).status).toBe(404);
    expect((await put(0, ['Service_Timer'])).status).toBe(422);
    expect((await put(0, ['Service_List'])).status).toBe(422);
    expect((await put(0, [root.id, child.id])).status).toBe(200);
    expect((await put(0, [])).status).toBe(409);
    expect((await call(root.id, { ID: '1', RESULT: 'forged' })).status).toBe(400);
    const success = await call(root.id, { ID: '1', TEXT: '商品A' });
    expect(success.status, await success.clone().text()).toBe(200);
    expect(await success.json()).toEqual({ RESULT: '商品A' });
    for (const MODE of [
      'dialog',
      'commit',
      'number',
      'file',
      'child',
      'error',
      'missing',
      'cancel',
    ]) {
      const failure = await call(child.id, { ID: '2', MODE });
      expect(failure.status, `${MODE}: ${await failure.clone().text()}`).toBe(422);
      expect(await failure.json()).not.toHaveProperty('RESULT');
    }
    expect(
      store
        .applicationList(id, 'Service_List', {
          offset: 0,
          sort: '',
          direction: 'asc',
          search: '',
          filters: '{}',
        })
        .records.map((row) => row.key.ID),
    ).toEqual(['1']);
    expect(store.workspaceFiles(id).files).toEqual([]);
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, document.id);
    expect((await call(root.id, { ID: '3', TEXT: 'stale' })).status).toBe(409);
    expect((await (await app.request(path)).json()).functions).toEqual([]);
    const restarted = ownerApp(new ProjectStore(directory));
    expect((await restarted.request(path, req('POST', { FUNCTION: root.id }))).status).toBe(404);
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);
