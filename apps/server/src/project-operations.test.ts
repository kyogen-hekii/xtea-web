import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from '@xtea/storage';
import { newField } from '@xtea/model';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';

const rmSync = runtimeRootRemover();

test('only the authenticated owner can read or change operational settings and missing projects do not allocate logs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-ops-http-'));
  const store = new ProjectStore(root);
  try {
    const app = ownerApp(store);
    const id = store.create({ name: 'Owner operations' }).id;
    const path = `http://localhost/api/projects/${id}/operation-history`;
    const policy = { logDays: 7, segmentKiB: 32, outputSeconds: 120 };
    const put = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
      body: JSON.stringify(policy),
    };
    expect((await app.rawRequest(path)).status).toBe(401);
    expect((await app.rawRequest(path + '/legacy/managed/download')).status).toBe(401);
    expect((await app.rawRequest(path + '/retention', put)).status).toBe(401);
    const initial = await app.request(path);
    expect(initial.status).toBe(200);
    expect(initial.headers.get('cache-control')).toBe('no-store');
    expect(await initial.json()).toMatchObject({ entries: [], policy: { logDays: 30 } });
    expect((await app.request(path + '/retention', put)).status).toBe(200);
    expect(
      (
        await app.request(path + '/retention', {
          ...put,
          body: JSON.stringify({ ...policy, outputSeconds: -1 }),
        })
      ).status,
    ).toBe(422);
    expect(await (await app.request(path)).json()).toMatchObject({ policy });
    const f = executionFixture('RestrictedHistory');
    f.document.attributes.SessionTable = f.table.id;
    f.table.fields.push(newField('NRSESSION', 'Legacy number'));
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    expect((await app.request(path + '/legacy/managed/download')).status).toBe(404);
    const first = await (await app.request(path + '/legacy')).json();
    expect(first.cursor).toEqual(expect.any(String));
    expect((await app.request(path + '/legacy?offset=100')).status).toBe(409);
    expect((await app.request(path + `/legacy?offset=100&cursor=${first.cursor}`)).status).toBe(
      200,
    );
    expect(
      (await app.request(path + '/legacy/managed', { ...put, method: 'POST', body: '{}' })).status,
    ).toBe(200);
    const archive = await app.request(path + '/legacy/managed/download');
    expect(archive.headers.get('content-disposition')).toContain('xtea-control-history.json');
    expect(await archive.json()).toMatchObject({
      format: 'xtea-control-history',
      version: 1,
      revision: 1,
      tables: [{ table: f.table.id, rows: [] }],
    });
    await new ProjectUsers(root).create(
      id,
      {
        id: 'operator',
        name: 'Operator',
        employeeNumber: '',
        email: '',
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        enabled: true,
        menuGrant: 'ALL',
      },
      await createStrongCredential('test operator password'),
    );
    const login = await app.rawRequest('http://localhost/api/auth/runtime/login', {
      method: 'POST',
      headers: put.headers,
      body: JSON.stringify({ project: id, id: 'operator', password: 'test operator password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    expect((await app.rawRequest(path, { headers: { cookie } })).status).toBe(403);
    const requests = `/api/projects/${id}/execute`;
    const requestId = randomUUID();
    const executionHeaders = {
      ...put.headers,
      'x-xtea-runtime-lifetime': (await login.json()).runtimeLifetime as string,
      cookie: `${cookie}; xtea-runtime=${randomUUID()}`,
    };
    const start = await app.rawRequest(`http://localhost${requests}/${f.root.id}/start`, {
      method: 'POST',
      headers: executionHeaders,
      body: JSON.stringify({ requestId, definitionRevision: 1, parameters: {} }),
    });
    expect(start.status, await start.clone().text()).toBe(200);
    const state = await start.json();
    const progress = `${requests}/progress/request/${requestId}`;
    expect(await (await app.rawRequest(progress, { headers: executionHeaders })).json()).toEqual({
      progress: [],
    });
    expect(
      (
        await app.rawRequest(`${requests}/progress/run/${state.id}`, {
          headers: { ...executionHeaders, cookie: `${cookie}; xtea-runtime=${randomUUID()}` },
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.rawRequest(path + '/retention', { ...put, headers: { ...put.headers, cookie } }))
        .status,
    ).toBe(403);
    expect(
      (await app.request(path.replace(id, '00000000-0000-4000-8000-000000000000'))).status,
    ).toBe(404);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('owner can recover a settled PDF from a fresh login after reopening the store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-pdf-restart-'));
  const store = new ProjectStore(root);
  let reopened: ProjectStore | undefined;
  try {
    const f = reportFixture('Retained');
    f.document.attributes.OutputFolder = 'xtea://project/auto';
    const id = store.create({ name: 'Retained PDF' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const app = ownerApp(store);
    const path = `/api/projects/${id}`;
    const start = await app.request(`${path}/execute/${f.root.id}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(start.status, await start.clone().text()).toBe(200);
    const run = await start.json();
    expect(run.status, run.error).toBe('completed');
    await store.closeExecutions();
    reopened = new ProjectStore(root);
    const fresh = ownerApp(reopened);
    const log = await (await fresh.request(`${path}/operation-history`)).json();
    expect(log.downloads).toMatchObject([{ run: run.id, output: run.outputs[0].id }]);
    const download = `${path}/operation-history/downloads/${run.id}/${run.outputs[0].id}`;
    expect((await fresh.rawRequest(download)).status).toBe(401);
    expect(() =>
      reopened!.retainedDownload(id, 'another-owner', run.id, run.outputs[0].id),
    ).toThrow();
    const pdf = await fresh.request(download);
    expect(pdf.status).toBe(200);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const autoPath = `auto/${run.id}/${run.outputs[0].id}/${log.downloads[0].name}`;
    const automatic = await fresh.request(
      `${path}/workspace/download?path=${encodeURIComponent(autoPath)}`,
    );
    expect(automatic.status).toBe(200);
    expect(Buffer.from(await automatic.arrayBuffer())).toEqual(bytes);
    const archive = (destination: string, target?: 'workspace') => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ destination, target }),
    });
    expect(
      (await fresh.rawRequest(download + '/archive', archive('reports/result.pdf'))).status,
    ).toBe(401);
    expect((await fresh.request(download + '/archive', archive('../result.pdf'))).status).toBe(422);
    expect((await fresh.request(download + '/archive', archive('reports/result.pdf'))).status).toBe(
      201,
    );
    expect((await fresh.request(download + '/archive', archive('reports/result.pdf'))).status).toBe(
      409,
    );
    expect(
      (await fresh.rawRequest(download + '/archive', archive('delivery/result.pdf', 'workspace')))
        .status,
    ).toBe(401);
    expect(
      (await fresh.request(download + '/archive', archive('delivery/result.pdf', 'workspace')))
        .status,
    ).toBe(201);
    expect(
      (await fresh.request(download + '/archive', archive('delivery/RESULT.pdf', 'workspace')))
        .status,
    ).toBe(409);
    expect(
      (await fresh.request(download + '/archive', archive('../out.pdf', 'workspace'))).status,
    ).toBe(422);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(log.downloads[0].expiresAt + 1);
    try {
      expect((await fresh.request(download)).status).toBe(404);
      const asset = await fresh.request(`${path}/assets/download?path=reports%2Fresult.pdf`);
      expect(Buffer.from(await asset.arrayBuffer())).toEqual(bytes);
      const workspace = await fresh.request(
        `${path}/workspace/download?path=delivery%2Fresult.pdf`,
      );
      expect(workspace.status).toBe(200);
      expect(Buffer.from(await workspace.arrayBuffer())).toEqual(bytes);
    } finally {
      clock.mockRestore();
    }
  } finally {
    await store.closeExecutions();
    await reopened?.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([false, true])('progress publishes a cooperative host turn (meter=%s)', async (meter) => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-progress-yield-'));
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('ProgressYield');
    f.root.scripts[0]!.text = `
      var total=0;
      for (var i=0; i<10000; i++) total+=i;
      ${meter ? "session.startProgress('Compute', 100);" : 'session.yieldProgress();'}
      for (var i=0; i<10000; i++) total-=i;
      ${meter ? 'session.endProgress();' : ''}
      instance.returnMap.put('Total',total);`;
    const id = store.create({ name: 'Compute progress' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const client = 'local-progress';
    const requestId = randomUUID();
    let observedRunning = false;
    let live: ReturnType<ProjectStore['executionProgress']> = [];
    const observe = new Promise<void>((resolve) => {
      const look = () => {
        const run = store.executionRunForRequest(id, requestId, client);
        if (run) {
          const running = store.executionState(id, run, client).status === 'running';
          live = store.executionProgress(id, run, client);
          if (!running || !meter || live.length) {
            observedRunning = running;
            return resolve();
          }
        }
        setImmediate(look);
      };
      setImmediate(look);
    });
    const result = await store.startExecution(
      id,
      f.root.id,
      { requestId, definitionRevision: 1, parameters: {} },
      client,
    );
    await observe;
    expect(result.status, result.error).toBe('completed');
    expect(observedRunning).toBe(true);
    expect(live).toMatchObject(meter ? [{ text: 'Compute', value: 0 }] : []);
    expect(result.result).toMatchObject({ RETURN_CODE: '00', Total: 0 });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('owner progress selector isolates tabs and does not consume a parked step', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-progress-read-'));
  const store = new ProjectStore(root);
  try {
    const f = executionFixture('ProgressRead');
    f.root.scripts[0]!.text = `session.startProgress('Working', 5); session.incrementProgress(); var d=session.getOptionDialog(); d.addOption('Continue'); d.request('Parked');`;
    const id = store.create({ name: 'Progress read' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const app = ownerApp(store);
    const requestId = randomUUID();
    const cookie = `xtea-runtime=${randomUUID()}`;
    const headers = { cookie, 'X-Xtea-Tab': randomUUID(), 'Content-Type': 'application/json' };
    const path = `/api/projects/${id}/execute`;
    const start = await app.request(`${path}/${f.root.id}/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId, definitionRevision: 1, parameters: {} }),
    });
    const waiting = await start.json();
    expect(waiting.status, waiting.error).toBe('waiting');
    const progress = `${path}/progress/request/${requestId}`;
    expect(await (await app.request(progress, { headers })).json()).toMatchObject({
      progress: [{ text: 'Working', value: 1, max: 5 }],
    });
    expect(
      await (
        await app.request(progress, { headers: { ...headers, 'X-Xtea-Tab': randomUUID() } })
      ).json(),
    ).toEqual({ progress: [] });
    const ended = await app.request(`${path}/runs/${waiting.id}/reply`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        stepId: waiting.pending.stepId,
        cancel: false,
        choice: 0,
        values: {},
      }),
    });
    expect((await ended.json()).status).toBe('completed');
    expect(await (await app.request(progress, { headers })).json()).toEqual({ progress: [] });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
