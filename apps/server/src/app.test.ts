import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { sessionFixture } from '../../../tests/fixtures/session';

function fixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-api-test-')));
  return { store, app: createApp(store, ['http://localhost']) };
}
const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('runtime cookies isolate clients, persist across routes, and end only the selected project session', async () => {
  const { store, app } = fixture();
  const id = store.create({ name: 'APIセッション' }).id;
  store.saveApplication(id, 0, sessionFixture());
  store.applyApplication(id, 1, 'AGENDA');
  store.writeApplicationRecord(id, 'AGENDA_EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: '1', DAY: '2028-03-01' },
  });
  const base = '/api/projects/' + id + '/execute';
  const response = await app.request(base);
  expect(response.status).toBe(200);
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  const headers = { cookie: cookie.split(';')[0]! };
  const first = (await response.json()).session;
  const read = await app.request(base + '/AGENDA_LIST/records', { headers });
  expect(read.status).toBe(200);
  expect((await read.json()).filterDefaults).toEqual({ '0': '2028-02-29' });
  expect((await (await app.request(base, { headers })).json()).session).toMatchObject({
    id: first.id,
    attributes: { Reads: '1' },
  });
  const other = (await (await app.request(base)).json()).session;
  expect(other.id).not.toBe(first.id);
  expect(other.attributes.Reads).toBe('0');
  expect(
    (
      await app.request(base + '/session', {
        ...json({}, 'DELETE'),
        headers: { ...headers, 'content-type': 'application/json' },
      })
    ).status,
  ).toBe(200);
  expect((await (await app.request(base, { headers })).json()).session.id).not.toBe(first.id);
  expect(
    (await app.request(base, { headers: { cookie: 'xtea-runtime=not-a-uuid' } })).headers.get(
      'set-cookie',
    ),
  ).toContain('HttpOnly');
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
