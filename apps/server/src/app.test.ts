import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';

function fixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-api-test-')));
  return { store, app: createApp(store, ['http://localhost']) };
}
const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('creates, opens, validates and updates projects through HTTP with durable data', async () => {
  const { app } = fixture();
  const created = await app.request(
    '/api/projects',
    json({ name: 'APIプロジェクト', template: 'department' }),
  );
  expect(created.status).toBe(201);
  const { project } = await created.json();
  const base = '/api/projects/' + project.id;
  expect((await (await app.request(base)).json()).definition.tables).toHaveLength(1);
  const invalid = await app.request(base + '/departments', json({ code: 'OPS', name: '' }));
  expect(invalid.status).toBe(422);
  expect((await invalid.json()).fields.name).toBeTruthy();
  const added = await app.request(
    base + '/departments',
    json({ code: 'OPS', name: '業務', parentCode: 'HQ' }),
  );
  expect(added.status).toBe(201);
  const update = await app.request(
    base + '/departments/OPS',
    json({ name: '運用', parentCode: 'HQ', notes: '', revision: 1 }, 'PUT'),
  );
  expect(update.status).toBe(200);
  const stale = await app.request(base + '/departments/OPS', json({ revision: 1 }, 'DELETE'));
  expect(stale.status).toBe(409);
  expect(
    (await (await app.request(base + '/departments')).json()).departments.find(
      (row: { code: string }) => row.code === 'OPS',
    ).name,
  ).toBe('運用');
  expect(
    (await app.request(base + '/departments/OPS', json({ revision: 2 }, 'DELETE'))).status,
  ).toBe(200);
});

test('rejects cross-site writes, unexpected hosts, non-JSON requests and oversized input', async () => {
  const { app, store } = fixture();
  expect(
    (
      await app.request('/api/projects', {
        ...json({ name: '侵入' }),
        headers: { 'content-type': 'application/json', origin: 'https://example.com' },
      })
    ).status,
  ).toBe(403);
  expect((await app.request('http://unexpected.test/api/projects')).status).toBe(403);
  expect(
    (
      await app.request('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      })
    ).status,
  ).toBe(415);
  expect((await app.request('/api/projects', json({ name: 'x'.repeat(70_000) }))).status).toBe(413);
  expect(store.list().projects).toHaveLength(0);
});

test('invalid JSON and missing routes produce JSON errors rather than the application shell', async () => {
  const { app } = fixture();
  expect(
    (
      await app.request('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{broken',
      })
    ).status,
  ).toBe(400);
  const missing = await app.request('/api/not-a-route');
  expect(missing.status).toBe(404);
  expect(missing.headers.get('content-type')).toContain('application/json');
  expect((await app.request('/api/projects/not-a-uuid')).status).toBe(404);
});
