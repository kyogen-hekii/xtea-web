import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('project-scoped asset import, replacement, traversal and cross-project isolation', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-content-')));
  const first = store.create({ name: 'A' }).id,
    second = store.create({ name: 'B' }).id;
  const app = createApp(store, ['http://localhost']);
  const endpoint = (id: string, path = 'nested/page.html') =>
    `/api/projects/${id}/content?path=${encodeURIComponent(path)}`;
  const put = (id: string, path: string, body: string, mime = 'text/html') =>
    app.request(`/api/projects/${id}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, mime, base64: Buffer.from(body).toString('base64') }),
    });
  expect((await app.request(endpoint(first))).status).toBe(404);
  expect((await put(first, 'nested/page.html', '<h1>One</h1>')).status).toBe(200);
  expect(
    Buffer.from((await (await app.request(endpoint(first))).json()).base64, 'base64').toString(),
  ).toBe('<h1>One</h1>');
  expect((await app.request(endpoint(second))).status).toBe(404);
  expect((await put(first, 'nested/page.html', '<h1>Two</h1>')).status).toBe(200);
  expect(
    Buffer.from((await (await app.request(endpoint(first))).json()).base64, 'base64').toString(),
  ).toBe('<h1>Two</h1>');
  for (const path of [
    '../secret.html',
    'nested/../../secret.html',
    'nested/%2e%2e/page.html',
    'nested/%252e%252e/page.html',
    'C:\\temp',
    '//server/share',
  ]) {
    expect((await put(first, path, 'x')).status).toBe(422);
    expect((await app.request(endpoint(first, path))).status).toBe(422);
  }
  expect((await put(first, 'nested/evil.svg', '<svg/>', 'image/svg+xml')).status).toBe(422);
  expect((await put(first, 'nested/evil.html', '', 'text/html')).status).toBe(422);
  expect(
    (await app.request(endpoint(first), { headers: { origin: 'https://evil.test' } })).status,
  ).toBe(403);
});
