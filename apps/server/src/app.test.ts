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

test('creates projects and validates generic definitions over HTTP', async () => {
  const { app } = fixture();
  const response = await app.request('/api/projects', json({ name: 'APIプロジェクト' }));
  expect(response.status).toBe(201);
  const { project } = await response.json();
  const base = '/api/projects/' + project.id;
  const state = await (await app.request(base + '/application')).json();
  expect(state.definition.documents).toHaveLength(1);
  const saved = await app.request(
    base + '/application',
    json({ revision: 0, definition: state.definition }, 'PUT'),
  );
  expect(saved.status).toBe(200);
  expect(
    (
      await app.request(
        base + '/application',
        json({ revision: 0, definition: state.definition }, 'PUT'),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await app.request(
        base + '/application',
        json({ revision: 1, definition: { ...state.definition, invalid: true } }, 'PUT'),
      )
    ).status,
  ).toBe(422);
  expect(
    (await app.request(base + '/application/apply', json({ revision: 1, documentId: project.id })))
      .status,
  ).toBe(200);
  expect((await (await app.request(base + '/execute')).json()).revision).toBe(1);
  expect((await app.request(base + '/execute/missing/records')).status).toBe(404);
  expect((await app.request(base + '/departments')).status).toBe(404);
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
