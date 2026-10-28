import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { PortableAssetTransfers } from './portable-asset-transfers';
import { transaction } from '../../../packages/storage/src/sqlite';

const roots: string[] = [];
function fixtureRoot(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const request = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('RV-I07-01: 102 legacy files can be migrated, restored, edited and progressively deleted through the API', async () => {
  const root = fixtureRoot('xtea-legacy-quota-'),
    store = new ProjectStore(root);
  const source = store.create({ name: 'Legacy over quota' }).id,
    target = store.create({ name: 'Restored' }).id;
  const db = new DatabaseSync(join(root, source, 'data.sqlite3'));
  db.exec(
    'CREATE TABLE xtea_content (path TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT',
  );
  transaction(db, () => {
    for (let i = 0; i < 102; i++)
      db.prepare('INSERT INTO xtea_content VALUES(?,?,?)').run(
        `file${i}.html`,
        'text/html',
        Buffer.from(`<b>${i}</b>`),
      );
  });
  db.close();
  const app = createApp(store, ['http://localhost']),
    url = `/api/projects/${source}/assets`;
  const bundle = await (await app.request(url + '/portable')).json();
  const restored = await app.request(
    `/api/projects/${target}/assets/portable`,
    request('PUT', { revision: 0, definitionRevision: 0, bundle }),
  );
  expect(restored.status).toBe(200);
  expect(store.exportAssets(target)).toEqual(bundle);
  expect(
    (await app.request(url, request('DELETE', { revision: 0, path: 'file0.html' }))).status,
  ).toBe(200);
  expect(store.assets(source).assets.length).toBe(101);
  expect(
    (
      await app.request(
        url,
        request('PATCH', { revision: 1, path: 'file1.html', metadata: { keep: true } }),
      )
    ).status,
  ).toBe(200);
  const asset = {
    path: 'extra.html',
    name: 'extra.html',
    kind: 'attachment',
    mime: 'text/html',
    base64: 'eA==',
    metadata: {},
  };
  expect((await app.request(url, request('PUT', { revision: 2, asset }))).status).toBe(422);
  expect(
    (await app.request(url, request('DELETE', { revision: 2, path: 'file1.html' }))).status,
  ).toBe(200);
  expect(
    (await app.request(url, request('DELETE', { revision: 3, path: 'file2.html' }))).status,
  ).toBe(200);
  expect((await app.request(url, request('PUT', { revision: 4, asset }))).status).toBe(200);
  expect(store.projectAsset(target, 'file0.html').base64).toBe(
    Buffer.from('<b>0</b>').toString('base64'),
  );
});

test('RV-I07-05: legacy legal identities remain manageable and portable without renaming references', async () => {
  const root = fixtureRoot('xtea-legacy-identities-');
  let store = new ProjectStore(root);
  const source = store.create({ name: 'Legacy identities' }).id,
    target = store.create({ name: 'Portable identities' }).id;
  const paths = [
    'con.html',
    'aux/files/prn.txt',
    'files/trailing ',
    'files/<old>.html',
    'n'.repeat(260) + '.html',
  ];
  const db = new DatabaseSync(join(root, source, 'data.sqlite3'));
  db.exec(
    'CREATE TABLE xtea_content (path TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT',
  );
  transaction(db, () => {
    for (const path of paths)
      db.prepare('INSERT INTO xtea_content VALUES(?,?,?)').run(
        path,
        'text/html',
        Buffer.from(`<b>${path}</b>`),
      );
  });
  db.close();
  const definition = store.application(source).definition;
  definition.documents[0]!.attributes.Attachment = 'con.html';
  store.saveApplication(source, 0, definition);
  store = new ProjectStore(root);
  const app = createApp(store, ['http://localhost']),
    url = `/api/projects/${source}/assets`;
  expect(
    store
      .assets(source)
      .assets.map((asset) => asset.path)
      .sort(),
  ).toEqual([...paths].sort());
  for (const path of paths) {
    const response = await app.request(`${url}/download?path=${encodeURIComponent(path)}`);
    expect(response.status, path).toBe(200);
    expect(await response.text()).toBe(`<b>${path}</b>`);
  }
  const extra = {
    path: 'other.txt',
    name: 'other.txt',
    kind: 'attachment',
    mime: 'text/plain',
    metadata: {},
    base64: 'eA==',
  };
  expect((await app.request(url, request('PUT', { revision: 0, asset: extra }))).status).toBe(200);
  expect(
    (await app.request(url, request('PUT', { revision: 1, asset: { ...extra, base64: 'eQ==' } })))
      .status,
  ).toBe(200);
  expect(
    (
      await app.request(
        url,
        request('PATCH', {
          revision: 2,
          path: 'con.html',
          metadata: { Native: { unknown: ['保持'] } },
        }),
      )
    ).status,
  ).toBe(200);
  const legacy = store.projectAsset(source, 'con.html');
  expect(
    (await app.request(url, request('PUT', { revision: 3, asset: { ...legacy, base64: 'eA==' } })))
      .status,
  ).toBe(200);
  expect(
    (await app.request(url, request('DELETE', { revision: 3, path: 'con.html' }))).status,
  ).toBe(409);
  const bundle = await (await app.request(url + '/portable')).json();
  expect(bundle.definition.documents[0].attributes.Attachment).toBe('con.html');
  expect(
    (
      await app.request(
        `/api/projects/${target}/assets/portable`,
        request('PUT', { revision: 0, definitionRevision: 0, bundle }),
      )
    ).status,
  ).toBe(200);
  expect(new ProjectStore(root).exportAssets(target)).toEqual(bundle);
  expect(store.assets(target).diagnostics).toContainEqual(
    expect.objectContaining({ reference: 'con.html', status: 'resolved' }),
  );
  expect(store.getContent(target, 'con.html').base64).toBe('eA==');
  for (const path of paths) {
    expect(store.projectAsset(target, path)).toEqual(store.projectAsset(source, path));
    expect(
      (await app.request(url, request('DELETE', { revision: store.assets(source).revision, path })))
        .status,
      path,
    ).toBe(200);
  }
  expect(store.assets(source).assets.map((asset) => asset.path)).toEqual(['other.txt']);
  const original = new DatabaseSync(join(root, source, 'data.sqlite3'));
  expect(original.prepare('SELECT count(*) AS count FROM xtea_content').get()!.count).toBe(
    paths.length,
  );
  expect(
    Buffer.from(
      original.prepare("SELECT bytes FROM xtea_content WHERE path='con.html'").get()!
        .bytes as Uint8Array,
    ).toString(),
  ).toBe('<b>con.html</b>');
  original.close();
});

test('RV-I07-05: recovery accepts inert legacy names, never unsafe paths, duplicate aliases or invalid uploads', async () => {
  const root = fixtureRoot('xtea-legacy-identity-guards-'),
    store = new ProjectStore(root);
  const project = store.create({ name: 'Identity guards' }).id,
    other = store.create({ name: 'Isolated' }).id;
  const app = createApp(store, ['http://localhost']),
    url = `/api/projects/${project}/assets`;
  const asset = {
    path: 'con.html',
    name: 'con.html',
    kind: 'attachment' as const,
    mime: 'text/html',
    metadata: { migration: 'xtea_content-v1' },
    base64: 'eA==',
  };
  for (const path of ['con.html', 'aux/files/prn.txt', 'files/trailing ', 'files/<old>.html'])
    expect(
      (await app.request(url, request('PUT', { revision: 0, asset: { ...asset, path } }))).status,
      path,
    ).toBe(422);
  expect(
    (
      await app.request(
        url,
        request('PUT', {
          revision: 0,
          asset: { ...asset, path: 'safe.txt', name: 'n'.repeat(256) },
        }),
      )
    ).status,
  ).toBe(422);
  const bundle = { ...store.exportAssets(project), assets: [asset] };
  expect(
    (
      await app.request(
        url + '/portable',
        request('PUT', { revision: 0, definitionRevision: 0, bundle }),
      )
    ).status,
  ).toBe(200);
  expect(
    (await app.request(`/api/projects/${other}/assets/download?path=con.html`)).status,
  ).not.toBe(200);
  const original = store.exportAssets(project);
  for (const patch of [
    { base64: 'bad' },
    { kind: 'image', mime: 'image/png' },
    { name: '../escape' },
    { name: 'n'.repeat(256) },
    { metadata: { large: 'x'.repeat(65537) } },
  ])
    expect(
      (await app.request(url, request('PUT', { revision: 1, asset: { ...asset, ...patch } })))
        .status,
    ).toBe(422);
  expect(
    (await app.request(url, request('PUT', { revision: 1, asset: { ...asset, path: 'CON.html' } })))
      .status,
  ).toBe(422);
  for (const path of [
    '../con.html',
    'a/../con.html',
    '/con.html',
    'C:\\con.html',
    '\\\\host\\con.html',
    'https://host/con.html',
    '%2e%2e/con.html',
    '<CURRENT>/../con.html',
  ]) {
    expect(
      (
        await app.request(
          url + '/portable',
          request('PUT', {
            revision: 1,
            definitionRevision: 1,
            bundle: { ...original, assets: [{ ...asset, path }] },
          }),
        )
      ).status,
      path,
    ).toBe(422);
    expect((await app.request(url, request('DELETE', { revision: 1, path }))).status, path).toBe(
      422,
    );
  }
  expect(
    (
      await app.request(
        url + '/portable',
        request('PUT', {
          revision: 1,
          definitionRevision: 1,
          bundle: { ...original, assets: [asset, { ...asset, path: 'CON.html' }] },
        }),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await app.request(
        url + '/portable',
        request('PUT', { revision: 0, definitionRevision: 1, bundle: original }),
      )
    ).status,
  ).toBe(409);
  expect(store.exportAssets(project)).toEqual(original);
  expect(store.application(project).revision).toBe(1);
  expect(
    (await app.request(url, request('DELETE', { revision: 1, path: 'con.html' }))).status,
  ).toBe(200);
  // A deleted legacy identity cannot be recreated with an ordinary upload.
  expect((await app.request(url, request('PUT', { revision: 2, asset }))).status).toBe(422);
});

test('RV-I07-02: saved 32MiB bytes plus 6M definition characters round-trip over the bounded transfer API', async () => {
  const root = fixtureRoot('xtea-large-portable-'),
    store = new ProjectStore(root);
  const source = store.create({ name: 'Large source' }).id,
    target = store.create({ name: 'Large target' }).id;
  const app = createApp(store, ['http://localhost']);
  const definition = store.application(source).definition;
  definition.documents[0]!.attributes = {
    A: 'a'.repeat(2_000_000),
    B: 'b'.repeat(2_000_000),
    C: 'c'.repeat(2_000_000),
    Unicode: '保持',
  };
  expect(
    (
      await app.request(
        `/api/projects/${source}/application`,
        request('PUT', { revision: 0, definition }),
      )
    ).status,
  ).toBe(200);
  const bytes = Buffer.alloc(8 * 1024 * 1024, 0x7f),
    base64 = bytes.toString('base64');
  for (let i = 0; i < 4; i++)
    expect(
      (
        await app.request(
          `/api/projects/${source}/assets`,
          request('PUT', {
            revision: i,
            asset: {
              path: `file${i}.bin`,
              name: `file${i}.bin`,
              kind: 'attachment',
              mime: 'application/octet-stream',
              metadata: {},
              base64,
            },
          }),
        )
      ).status,
    ).toBe(200);
  const exported = await (await app.request(`/api/projects/${source}/assets/portable`)).text();
  const data = Buffer.from(exported);
  expect(data.length).toBeGreaterThan(48 * 1024 * 1024);
  // The old single-request transport remains bounded; the UI uses chunks.
  expect(
    (
      await app.request(
        `/api/projects/${target}/assets/portable`,
        request('PUT', {
          revision: 0,
          definitionRevision: 0,
          bundle: JSON.parse(exported),
        }),
      )
    ).status,
  ).toBe(413);
  const url = `/api/projects/${target}/assets/portable/transfers`;
  const start = await app.request(
    url,
    request('POST', { revision: 0, definitionRevision: 0, size: data.length }),
  );
  expect(start.status).toBe(201);
  const transfer = await start.json();
  const unicodeSplit = data.indexOf(Buffer.from('保持')) + 1;
  expect(unicodeSplit).toBeGreaterThan(1);
  for (let offset = 0; offset < data.length;) {
    // Force a split inside a multibyte filename/definition character, not just ASCII.
    const end = Math.min(
      data.length,
      offset + transfer.chunkBytes,
      offset < unicodeSplit ? unicodeSplit : Infinity,
    );
    const part = data.subarray(offset, end);
    const response = await app.request(
      `${url}/${transfer.id}`,
      request('PUT', { offset, base64: part.toString('base64') }),
    );
    expect(response.status).toBe(200);
    offset = end;
  }
  expect((await app.request(`${url}/${transfer.id}/finish`, request('POST', {}))).status).toBe(200);
  expect(await (await app.request(`/api/projects/${target}/assets/portable`)).text()).toBe(
    exported,
  );
  expect(store.projectAsset(target, 'file3.bin').base64).toBe(base64);
}, 120_000);

test('RV-I07-01: migrated byte overage remains portable and may shrink without first satisfying the new quota', async () => {
  const root = fixtureRoot('xtea-byte-quota-'),
    store = new ProjectStore(root);
  const source = store.create({ name: 'Legacy bytes' }).id,
    target = store.create({ name: 'Copy' }).id;
  const db = new DatabaseSync(join(root, source, 'data.sqlite3'));
  db.exec(
    'CREATE TABLE xtea_content (path TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT',
  );
  const bytes = Buffer.alloc(1024 * 1024, 65);
  transaction(db, () => {
    for (let i = 0; i < 34; i++)
      db.prepare('INSERT INTO xtea_content VALUES(?,?,?)').run(`file${i}.html`, 'text/html', bytes);
  });
  db.close();
  const app = createApp(store, ['http://localhost']),
    url = `/api/projects/${source}/assets`;
  expect(store.assets(source).overQuota).toBe(true);
  const bundle = await (await app.request(url + '/portable')).json();
  expect(
    (
      await app.request(
        `/api/projects/${target}/assets/portable`,
        request('PUT', { revision: 0, definitionRevision: 0, bundle }),
      )
    ).status,
  ).toBe(200);
  expect(store.exportAssets(target)).toEqual(bundle);
  expect(
    (await app.request(url, request('DELETE', { revision: 0, path: 'file0.html' }))).status,
  ).toBe(200);
  expect(store.assets(source).overQuota).toBe(true);
  const asset = store.projectAsset(source, 'file1.html');
  expect(
    (
      await app.request(
        url,
        request('PUT', { revision: 1, asset: { ...asset, metadata: { updated: true } } }),
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request(
        url,
        request('PUT', {
          revision: 2,
          asset: { ...asset, base64: Buffer.alloc(2 * 1024 * 1024, 65).toString('base64') },
        }),
      )
    ).status,
  ).toBe(422);
  expect(
    (await app.request(url, request('DELETE', { revision: 2, path: 'file1.html' }))).status,
  ).toBe(200);
  expect(store.assets(source).overQuota).toBe(false);
  expect(store.projectAsset(target, 'file0.html').base64).toBe(bytes.toString('base64'));
}, 120_000);

test('bounded portable transfers reject cross-project, out-of-order, incomplete, stale and invalid operations without publishing', async () => {
  const root = fixtureRoot('xtea-transfer-guards-'),
    store = new ProjectStore(root);
  const project = store.create({ name: 'A' }).id,
    other = store.create({ name: 'B' }).id;
  const app = createApp(store, ['http://localhost']),
    url = `/api/projects/${project}/assets/portable/transfers`;
  const original = store.exportAssets(project),
    data = Buffer.from(JSON.stringify(original));
  const start = () =>
    app.request(
      url,
      request('POST', {
        revision: store.assets(project).revision,
        definitionRevision: 0,
        size: data.length,
      }),
    );
  const transfer = await (await start()).json();
  const endpoint = `${url}/${transfer.id}`;
  expect((await start()).status).toBe(409);
  expect((await app.request(endpoint, request('PUT', { offset: 1, base64: 'eA==' }))).status).toBe(
    409,
  );
  expect(
    (await app.request(endpoint, request('PUT', { offset: 0, base64: 'invalid' }))).status,
  ).toBe(422);
  expect(
    (
      await app.request(
        `/api/projects/${other}/assets/portable/transfers/${transfer.id}`,
        request('PUT', { offset: 0, base64: 'eA==' }),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await app.request(endpoint, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'content-length': String(3 * 1024 * 1024) },
        body: '{}',
      })
    ).status,
  ).toBe(413);
  expect(
    (
      await app.request(
        endpoint,
        request('PUT', { offset: 0, base64: data.subarray(0, 1).toString('base64') }),
      )
    ).status,
  ).toBe(200);
  expect((await app.request(endpoint + '/finish', request('POST', {}))).status).toBe(409);
  expect(store.exportAssets(project)).toEqual(original);
  store.putAsset(project, 0, {
    path: 'new.txt',
    name: 'new.txt',
    kind: 'attachment',
    mime: 'text/plain',
    metadata: {},
    base64: 'eA==',
  });
  expect(
    (
      await app.request(
        endpoint,
        request('PUT', { offset: 1, base64: data.subarray(1).toString('base64') }),
      )
    ).status,
  ).toBe(200);
  expect((await app.request(endpoint + '/finish', request('POST', {}))).status).toBe(409);
  expect(store.application(project).revision).toBe(0);
  expect(store.projectAsset(project, 'new.txt').base64).toBe('eA==');
  expect(readdirSync(join(root, '.asset-imports'))).toEqual([]);
  const invalid = await (
    await app.request(url, request('POST', { revision: 1, definitionRevision: 0, size: 2 }))
  ).json();
  expect(
    (
      await app.request(
        `${url}/${invalid.id}`,
        request('PUT', { offset: 0, base64: Buffer.from('{}').toString('base64') }),
      )
    ).status,
  ).toBe(200);
  expect((await app.request(`${url}/${invalid.id}/finish`, request('POST', {}))).status).toBe(422);
  expect(readdirSync(join(root, '.asset-imports'))).toEqual([]);
  const cancelled = await (await start()).json();
  expect((await app.request(`${url}/${cancelled.id}`, request('DELETE', {}))).status).toBe(200);
  expect((await app.request(`${url}/${cancelled.id}/finish`, request('POST', {}))).status).toBe(
    404,
  );
  expect(readdirSync(join(root, '.asset-imports'))).toEqual([]);
});

test('portable transfer idle expiry and restarted-server cleanup discard only staging, not live data', () => {
  const root = fixtureRoot('xtea-transfer-expiry-'),
    store = new ProjectStore(root);
  const project = store.create({ name: 'A' }).id;
  let time = Date.now();
  const transfers = new PortableAssetTransfers(store, () => time);
  const transfer = transfers.start(project, { size: 2, revision: 0, definitionRevision: 0 });
  time += transfer.idleMilliseconds + 1000;
  expect(() => transfers.append(project, transfer.id, { offset: 0, base64: 'eA==' })).toThrow(
    /期限切れ/,
  );
  expect(readdirSync(join(root, '.asset-imports'))).toEqual([]);
  transfers.start(project, { size: 2, revision: 0, definitionRevision: 0 });
  time += transfer.idleMilliseconds + 1000;
  new PortableAssetTransfers(store, () => time);
  expect(readdirSync(join(root, '.asset-imports'))).toEqual([]);
  expect(store.application(project).revision).toBe(0);
});
