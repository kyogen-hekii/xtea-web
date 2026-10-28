import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { type ProjectAsset } from '@xtea/model';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('asset API validates types/bytes, isolates project namespaces, enforces stale tokens and downloads inertly', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-asset-api-')));
  const first = store.create({ name: 'A' }).id,
    second = store.create({ name: 'B' }).id;
  const app = createApp(store, ['http://localhost']);
  const url = (id = first) => `/api/projects/${id}/assets`;
  const json = (method: string, input: unknown) => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const asset: ProjectAsset = {
    path: 'files/readme.html',
    name: '説明.html',
    kind: 'attachment',
    mime: 'text/html',
    metadata: { unknown: [1, '二'] },
    base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
  };
  expect((await app.request(url(), json('PUT', { revision: 0, asset }))).status).toBe(200);
  const download = await app.request(`${url()}/download?path=${asset.path}`);
  expect(download.headers.get('content-type')).toBe('application/octet-stream');
  expect(download.headers.get('content-disposition')).toContain('attachment;');
  expect(download.headers.get('content-disposition')).toContain(encodeURIComponent('説明.html'));
  expect(download.headers.get('content-security-policy')).toContain('sandbox');
  expect(await download.text()).toBe('<script>alert(1)</script>');
  expect((await app.request(`${url(second)}/download?path=${asset.path}`)).status).toBe(404);
  expect((await app.request(url(), json('PUT', { revision: 0, asset }))).status).toBe(409);
  expect((await app.request(url(), json('DELETE', { revision: 0, path: asset.path }))).status).toBe(
    409,
  );
  const state = await (await app.request(url())).json();
  expect(state.assets[0]).toMatchObject({ path: asset.path, size: 25, metadata: asset.metadata });
  expect(state.assets[0]).not.toHaveProperty('base64');
  expect(
    (
      await app.request(
        url(),
        json('PATCH', { revision: 1, path: asset.path, metadata: { unknown: true } }),
      )
    ).status,
  ).toBe(200);
  expect(
    (await app.request(url(), json('PATCH', { revision: 1, path: asset.path, metadata: {} })))
      .status,
  ).toBe(409);
  for (const path of [
    '../secret',
    'a/../secret',
    'C:\\secret',
    '\\\\host\\file',
    '/etc/passwd',
    'https://host/secret',
    '%2e%2e/x',
  ]) {
    expect(
      (await app.request(url(), json('PUT', { revision: 2, asset: { ...asset, path } }))).status,
      path,
    ).toBe(422);
    expect(
      (await app.request(`${url()}/download?path=${encodeURIComponent(path)}`)).status,
      path,
    ).toBe(422);
    expect(
      (await (await app.request(`${url()}/resolve?reference=${encodeURIComponent(path)}`)).json())
        .status,
      path,
    ).toBe('blocked');
  }
  expect(
    (
      await app.request(
        url(),
        json('PUT', { revision: 2, asset: { ...asset, kind: 'image', mime: 'image/svg+xml' } }),
      )
    ).status,
  ).toBe(422);
  expect(
    (await app.request(url(), json('PUT', { revision: 2, asset: { ...asset, base64: '' } })))
      .status,
  ).toBe(422);
  expect(
    (await app.request(url(), json('PUT', { revision: 2, asset: { ...asset, mime: 'x\r\ny' } })))
      .status,
  ).toBe(422);
  expect(
    (
      await app.request(url(), {
        ...json('PUT', { revision: 2, asset }),
        headers: { 'content-type': 'application/json', origin: 'https://evil.test' },
      })
    ).status,
  ).toBe(403);
  expect((await app.request(url(), { method: 'PUT', body: 'x' })).status).toBe(415);
  expect(
    (
      await app.request(url(), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'content-length': String(49 * 1024 * 1024) },
        body: '{}',
      })
    ).status,
  ).toBe(413);
  expect((await app.request(url(), json('DELETE', { revision: 2, path: asset.path }))).status).toBe(
    200,
  );
  expect((await app.request(`${url()}/download?path=${asset.path}`)).status).toBe(404);
});

test('portable API copies exact asset payload and definition metadata and rejects stale bundle atomically', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-portable-api-')));
  const first = store.create({ name: 'A' }).id,
    second = store.create({ name: 'B' }).id;
  const app = createApp(store, ['http://localhost']);
  const asset: ProjectAsset = {
    path: 'fonts/old.pfb',
    name: 'old.pfb',
    kind: 'attachment',
    mime: 'application/octet-stream',
    metadata: { PDFEncoding: 'Legacy', native: { future: true } },
    base64: Buffer.from([0, 1, 255, 128]).toString('base64'),
  };
  store.putAsset(first, 0, asset);
  const bundle = await (await app.request(`/api/projects/${first}/assets/portable`)).json();
  const put = (revision: number, definitionRevision: number) =>
    app.request(`/api/projects/${second}/assets/portable`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision, definitionRevision, bundle }),
    });
  expect((await put(0, 0)).status).toBe(200);
  expect(await (await app.request(`/api/projects/${second}/assets/portable`)).json()).toEqual(
    bundle,
  );
  expect((await put(0, 1)).status).toBe(409);
  expect(store.application(second).revision).toBe(1);
  expect(store.projectAsset(second, asset.path)).toEqual(asset);
});
