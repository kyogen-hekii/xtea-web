import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('PDF HTTP output is project/run/client/session scoped, replay-safe, non-cacheable and expires', () =>
  verifyReportDelivery(false));
test('S12b direct XF290 start retains the scoped PDF download and replay oracles', () =>
  verifyReportDelivery(true));
async function verifyReportDelivery(direct: boolean) {
  const f = reportFixture('HTTP');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-api-')));
  if (direct) store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'PDF delivery' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const app = createApp(store, ['http://localhost']);
  const base = '/api/projects/' + id + '/execute';
  const cookie = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
  const startRequest = (functionId: string, data: object) =>
    app.request(base + '/' + functionId + '/start', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  const data = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  if (direct) {
    // Seed through the same real nested caller, not a synthetic PDF or another port.
    const seed = await (await startRequest(f.root.id, data)).json();
    expect(seed.status, seed.error).toBe('completed');
  }
  const request = direct ? { ...data, requestId: randomUUID(), parameters: { KEY: 'one' } } : data;
  const start = () => startRequest(direct ? f.report.id : f.root.id, request);
  const state = await (await start()).json();
  expect(state.status, state.error).toBe('completed');
  const url = base + '/runs/' + state.id + '/outputs/' + state.outputs[0].id;
  const response = await app.request(url, { headers: { cookie } });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/pdf');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-disposition')).toContain('attachment; filename="report-');
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(Number(response.headers.get('content-length'))).toBe(bytes.length);
  expect((await (await start()).json()).id).toBe(state.id);
  expect(
    Buffer.from(await (await app.request(url, { headers: { cookie } })).arrayBuffer()),
  ).toEqual(bytes);
  expect((await app.request(url)).status).toBe(404);
  expect(
    (await app.request(url.replace(state.outputs[0].id, randomUUID()), { headers: { cookie } }))
      .status,
  ).toBe(404);
  expect(
    (await app.request(url, { headers: { cookie, origin: 'https://foreign.example' } })).status,
  ).toBe(403);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 600001);
  try {
    expect((await app.request(url, { headers: { cookie } })).status).toBe(404);
  } finally {
    clock.mockRestore();
    await store.closeExecutions();
  }
}
