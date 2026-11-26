import { mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { recordImagesFixture, addImageNumbering } from '../../../tests/fixtures/r14-record-images';
import { newFunction } from '@xtea/model';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../../packages/storage/src/application-store';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('RV-08 numbered IMAGE waits read inventory/resolve/download without replaying the journal or committing caller work', async () => {
  const f = recordImagesFixture('NumberedHttpImages');
  const numbers = addImageNumbering(f);
  const seed = newFunction('SeedImages', f.table, 'XF200');
  f.document.functions.push(seed);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-number-image-http-')));
  const id = store.create({ name: 'Numbered images' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, seed.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'before', PHOTO: 'photo.png' },
  });
  const asset = {
    path: 'images/photo.png',
    name: 'photo.png',
    kind: 'image' as const,
    mime: 'image/png',
    metadata: {},
    base64: assetImageFixture.toString('base64'),
  };
  store.putAsset(id, 0, asset);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const control = quote(physicalTable(db, f.document.id, numbers.id));
  db.prepare(
    'INSERT INTO ' +
      control +
      ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
  ).run('PLAIN'.padEnd(16), 9, 3, 'P', 'F');
  const log = quote(physicalTable(db, f.document.id, f.log.id));
  const rows = quote(physicalTable(db, f.document.id, f.table.id));
  const snapshot = () => ({
    rows: db.prepare('SELECT * FROM ' + rows).all(),
    logs: db.prepare('SELECT * FROM ' + log).all(),
    controls: db.prepare('SELECT * FROM ' + control).all(),
    audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    checkpoints: db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_numbering_checkpoint'")
      .get()
      ? db.prepare('SELECT * FROM xtea_numbering_checkpoint').all()
      : [],
  });
  const before = snapshot();
  const app = createApp(store, ['http://localhost'], 'legacy');
  const base = '/api/projects/' + id;
  const cookie = (await app.request(base + '/execute')).headers.get('set-cookie')!.split(';')[0]!;
  const state = await (
    await app.request(base + '/execute/' + f.root.id + '/start', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    })
  ).json();
  expect(state.status, state.error).toBe('waiting');
  try {
    // A normal business reader must still reject unreflected numbering events.
    expect(() => openDatabase(path, true)).toThrow('未反映');
    const journal = new DatabaseSync(path + '.numbers', { readOnly: true });
    try {
      expect(journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n).toBe(1);
    } finally {
      journal.close();
    }
    for (const suffix of [
      '/assets',
      '/assets/resolve?reference=photo.png&folder=images',
      '/assets/download?path=images%2Fphoto.png',
    ]) {
      const response = await app.request(base + suffix);
      expect(response.status, await response.clone().text()).toBe(200);
      if (suffix.includes('/download'))
        expect(Buffer.from(await response.arrayBuffer())).toEqual(assetImageFixture);
      expect(snapshot()).toEqual(before);
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const input =
        method === 'PUT'
          ? { revision: 1, asset }
          : { revision: 1, path: asset.path, ...(method === 'PATCH' ? { metadata: {} } : {}) };
      expect(
        (
          await app.request(base + '/assets', {
            method,
            headers: { cookie, 'content-type': 'application/json' },
            body: JSON.stringify(input),
          })
        ).status,
      ).toBe(409);
    }
    expect((await app.request(base + '/assets/portable')).status).toBe(409);
    expect(
      (
        await app.request(base + '/assets/portable', {
          method: 'PUT',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({
            revision: 1,
            definitionRevision: 1,
            bundle: {
              format: 'xtea-project-assets',
              version: 1,
              definition: f.definition,
              assets: [asset],
            },
          }),
        })
      ).status,
    ).toBe(409);
    expect(snapshot()).toEqual(before);
    expect(
      (
        await (
          await app.request(base + '/execute/runs/' + state.id, { headers: { cookie } })
        ).json()
      ).status,
    ).toBe('waiting');
  } finally {
    const closed = await app.request(base + '/execute/runs/' + state.id + '/reply', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ stepId: state.pending.stepId, cancel: true, values: {} }),
    });
    expect(closed.status).toBe(200);
    db.close();
  }
  const recovered = openDatabase(path, true);
  try {
    expect(recovered.prepare('SELECT NRCURRENT FROM ' + control).get()!.NRCURRENT).toBe(10);
    expect(recovered.prepare('SELECT * FROM ' + rows).all()).toEqual(before.rows);
    expect(recovered.prepare('SELECT * FROM ' + log).all()).toEqual(before.logs);
  } finally {
    recovered.close();
  }
  expect(store.assets(id).revision).toBe(1);
  expect(store.projectAsset(id, asset.path).base64).toBe(asset.base64);
  expect(() => store.putAsset(id, 1, { ...asset, path: 'aux/files/new.png' })).toThrow(
    '安全でない',
  );
  // The preview exception must not weaken idle/restart recovery and lineage checks.
  renameSync(path + '.numbers', path + '.numbers.saved');
  try {
    for (const read of [
      () => store.assets(id),
      () => store.resolveProjectAsset(id, 'photo.png', 'images'),
      () => store.projectAsset(id, asset.path),
    ])
      expect(read).toThrow('確定記録ファイルがありません');
  } finally {
    renameSync(path + '.numbers.saved', path + '.numbers');
  }
  expect(store.assets(id).revision).toBe(1);
}, 30000);

test('IMAGE asset HTTP reads work during retained waits, including empty inventories; writes stay locked and project/path isolation is unchanged', async () => {
  const f = recordImagesFixture('HttpImages');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-image-http-')));
  const id = store.create({ name: 'Images' }).id;
  const other = store.create({ name: 'Other project' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const app = createApp(store, ['http://localhost']);
  const base = '/api/projects/' + id;
  const cookie = (await app.request(base + '/execute')).headers.get('set-cookie')!.split(';')[0]!;
  const start = async () => {
    const response = await app.request(base + '/execute/' + f.form.id + '/start', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json();
  };
  const close = async (state: Awaited<ReturnType<typeof start>>) => {
    const response = await app.request(base + '/execute/runs/' + state.id + '/reply', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ stepId: state.pending.stepId, cancel: true, values: {} }),
    });
    expect(response.status).toBe(200);
  };
  const empty = await start();
  const inventory = await app.request(base + '/assets');
  expect(inventory.status).toBe(200);
  expect((await inventory.json()).assets).toEqual([]);
  await close(empty);
  const asset = {
    path: 'images/photo.png',
    name: 'photo.png',
    kind: 'image' as const,
    mime: 'image/png',
    metadata: {},
    base64: assetImageFixture.toString('base64'),
  };
  store.putAsset(id, 0, asset);
  const state = await start();
  expect((await app.request(base + '/assets')).status).toBe(200);
  expect(
    await (await app.request(base + '/assets/resolve?reference=photo.png&folder=images')).json(),
  ).toMatchObject({ status: 'resolved', path: asset.path });
  const downloaded = await app.request(base + '/assets/download?path=images%2Fphoto.png');
  expect(downloaded.status).toBe(200);
  expect(downloaded.headers.get('content-type')).toBe('application/octet-stream');
  expect(downloaded.headers.get('content-disposition')).toContain('attachment;');
  expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(assetImageFixture);
  expect(
    (await app.request('/api/projects/' + other + '/assets/download?path=images%2Fphoto.png'))
      .status,
  ).toBe(404);
  expect((await app.request(base + '/assets/download?path=..%2Fimages%2Fphoto.png')).status).toBe(
    422,
  );
  const write = await app.request(base + '/assets', {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ revision: 1, asset }),
  });
  expect(write.status).toBe(409);
  await close(state);
  expect(store.assets(id).revision).toBe(1);
  expect(store.projectAsset(id, asset.path).base64).toBe(asset.base64);
});
