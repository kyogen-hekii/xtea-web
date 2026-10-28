import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

const json = (method: string, data: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
test('workspace API isolates projects, guards concurrent writes and deletes, rejects host paths and serves arbitrary bytes inertly', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-files-api-'))),
    id = store.create({ name: 'Files' }).id,
    other = store.create({ name: 'Other' }).id;
  const app = createApp(store, ['http://localhost']),
    url = '/api/projects/' + id + '/workspace';
  const bytes = Buffer.alloc(128 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  const writes = await Promise.all(
    ['a.bin', 'b.bin'].map((path) =>
      app.request(url, json('PUT', { revision: 0, path, base64: bytes.toString('base64') })),
    ),
  );
  expect(writes.map((response) => response.status).sort()).toEqual([200, 409]);
  const inventory = await (await app.request(url)).json();
  expect(inventory.files).toHaveLength(1);
  const path = inventory.files[0].path,
    download = await app.request(url + '/download?path=' + path);
  expect(download.status).toBe(200);
  expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
  expect(download.headers.get('content-type')).toBe('application/octet-stream');
  expect(download.headers.get('content-disposition')).toContain('attachment;');
  expect(download.headers.get('content-security-policy')).toContain('sandbox');
  expect(download.headers.get('x-content-type-options')).toBe('nosniff');
  expect(
    (await app.request('/api/projects/' + other + '/workspace/download?path=' + path)).status,
  ).toBe(404);
  for (const path of [
    '../escape',
    'a/../escape',
    'C:\\secret',
    '\\\\server\\file',
    '/etc/passwd',
    'xtea://other/file',
    'https://host/file',
    '%2e%2e/escape',
  ]) {
    expect(
      (await app.request(url, json('PUT', { revision: 1, path, base64: '' }))).status,
      path,
    ).toBe(422);
    expect(
      (await app.request(url + '/download?path=' + encodeURIComponent(path))).status,
      path,
    ).toBe(422);
    expect((await app.request(url, json('DELETE', { revision: 1, path }))).status, path).toBe(422);
  }
  expect(
    (await app.request(url, json('PUT', { revision: 1, path: 'empty.bin', base64: '' }))).status,
  ).toBe(200);
  expect((await app.request(url + '/download?path=empty.bin')).status).toBe(200);
  expect((await app.request(url, json('DELETE', { revision: 1, path: 'empty.bin' }))).status).toBe(
    409,
  );
  expect((await app.request(url, json('DELETE', { revision: 2, path: 'empty.bin' }))).status).toBe(
    200,
  );
  expect(
    (await app.request(url, json('PUT', { revision: 3, path: 'bad.bin', base64: 'bad' }))).status,
  ).toBe(422);
  expect(
    (
      await app.request(url, {
        ...json('PUT', { revision: 3, path: 'bad.bin', base64: '' }),
        headers: { 'content-type': 'application/json', origin: 'https://foreign' },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await app.request(
        url,
        json('PUT', { revision: 3, path: 'bad.bin', base64: '', foreign: true }),
      )
    ).status,
  ).toBe(422);
  expect((await app.request('/api/projects/not-a-project/workspace')).status).toBe(404);
});
