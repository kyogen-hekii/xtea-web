import { mkdtempSync, readdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { BACKUP_CHUNK_BYTES, type BackupPreview, type ProjectBackup } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { mutateBackupSqlite } from '../../../tests/fixtures/project-backup-tamper';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { BackupUploads } from './project-backup';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-http-backup-'));
function client(store: ProjectStore) {
  const app = createApp(store, ['http://localhost']);
  return {
    app,
    call: (path: string, method = 'GET', data?: unknown) =>
      app.request('http://localhost' + path, {
        method,
        ...(method === 'GET'
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) }),
      }),
  };
}
async function upload(call: ReturnType<typeof client>['call'], bytes: Buffer) {
  const response = await call('/api/restores/uploads', 'POST', { size: bytes.length });
  expect(response.status).toBe(201);
  const { id } = await response.json();
  for (let offset = 0; offset < bytes.length; offset += BACKUP_CHUNK_BYTES)
    expect(
      (
        await call('/api/restores/uploads/' + id, 'PUT', {
          offset,
          base64: bytes.subarray(offset, offset + BACKUP_CHUNK_BYTES).toString('base64'),
        })
      ).status,
    ).toBe(200);
  return { id, response: await call('/api/restores/uploads/' + id + '/preview', 'POST') };
}
test('HTTP whole backup staged preview/cancel/confirm into a new root and reopened server preserves definitions, history, binary assets and active state', async () => {
  const source = new ProjectStore(root()),
    id = source.create({ name: 'HTTP whole' }).id,
    f = portableReportAssetsFixture();
  source.saveApplication(id, 0, f.definition);
  source.applyApplication(id, 1, f.document.id);
  for (const [revision, asset] of f.assets.entries()) source.putAsset(id, revision, asset);
  f.document.name = 'Draft';
  source.saveApplication(id, 1, f.definition);
  const download = await client(source).call('/api/projects/' + id + '/backup');
  expect(download.headers.get('content-disposition')).toContain('attachment');
  expect(download.headers.get('content-type')).toBe('application/octet-stream');
  const bytes = Buffer.from(await download.arrayBuffer()),
    target = new ProjectStore(root()),
    { call } = client(target);
  const unrelated = target.create({ name: 'Unrelated' });
  const first = await upload(call, bytes);
  expect(first.response.status).toBe(200);
  const preview = (await first.response.json()) as BackupPreview;
  expect(preview).toMatchObject({ assets: 3, revisions: 2 });
  expect(target.list().projects).toEqual([unrelated]);
  expect((await call('/api/restores/' + preview.id, 'DELETE')).status).toBe(200);
  expect((await call('/api/restores/' + preview.id + '/confirm', 'POST')).status).toBe(404);
  const next = await upload(call, bytes),
    ready = (await next.response.json()) as BackupPreview;
  const restored = await call('/api/restores/' + ready.id + '/confirm', 'POST');
  expect(restored.status).toBe(201);
  const project = (await restored.json()).project;
  expect(project.id).not.toBe(id);
  const reopened = client(new ProjectStore(target.root));
  expect(
    await (await reopened.call('/api/projects/' + project.id + '/application')).json(),
  ).toEqual(source.application(id));
  for (const asset of f.assets)
    expect(
      Buffer.from(
        await (
          await reopened.call(
            '/api/projects/' +
              project.id +
              '/assets/download?path=' +
              encodeURIComponent(asset.path),
          )
        ).arrayBuffer(),
      ),
    ).toEqual(Buffer.from(asset.base64, 'base64'));
  const bundle = (await (
    await reopened.call('/api/projects/' + project.id + '/backup')
  ).json()) as ProjectBackup;
  const original = JSON.parse(bytes.toString()) as ProjectBackup;
  expect(bundle.files.find((f) => f.path === 'data.sqlite3')).toEqual(
    original.files.find((f) => f.path === 'data.sqlite3'),
  );
  expect(source.list().projects).toHaveLength(1);
  expect(target.get(unrelated.id)).toEqual(unrelated);
  expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
});

test('bounded transport rejects invalid metadata/order/incomplete/oversized chunks and cancels or cleans failed staged SQLite validation', async () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Intact' }).id,
    { call, app } = client(store);
  expect((await call('/api/restores/uploads', 'POST', { size: -1 })).status).toBe(422);
  const { id: token } = await (await call('/api/restores/uploads', 'POST', { size: 4 })).json();
  expect((await call('/api/restores/uploads/' + token + '/preview', 'POST')).status).toBe(409);
  expect(
    (await call('/api/restores/uploads/' + token, 'PUT', { offset: 1, base64: 'YQ==' })).status,
  ).toBe(409);
  expect(
    (await call('/api/restores/uploads/' + token, 'PUT', { offset: 0, base64: '???' })).status,
  ).toBe(422);
  expect(
    (
      await call('/api/restores/uploads/' + token, 'PUT', {
        offset: 0,
        base64: Buffer.alloc(2 * 1024 * 1024).toString('base64'),
      })
    ).status,
  ).toBe(413);
  expect((await call('/api/restores/uploads/' + token, 'DELETE')).status).toBe(200);
  expect(
    (await call('/api/restores/uploads/' + token, 'PUT', { offset: 0, base64: 'YQ==' })).status,
  ).toBe(404);
  const bundle = store.exportBackup(id);
  bundle.assets.push({ path: 'missing', size: 1, sha256: '0'.repeat(64) });
  const failed = await upload(call, Buffer.from(JSON.stringify(bundle)));
  expect(failed.response.status).toBe(422);
  expect(readdirSync(join(store.root, '.backup-uploads'))).toEqual([]);
  expect(readdirSync(join(store.root, '.project-restores'))).toEqual([]);
  expect(store.list().projects.map((p) => p.id)).toEqual([id]);
  expect(
    (
      await app.request('http://localhost/api/restores/uploads', {
        method: 'POST',
        headers: { Origin: 'http://evil', 'Content-Type': 'application/json' },
        body: '{"size":1}',
      })
    ).status,
  ).toBe(403);
  expect((await app.request('http://evil/api/projects/' + id + '/backup')).status).toBe(403);
});

test('RV-O03-01 HTTP preview rejects hostile journal objects and incomplete non-numbered bindings with valid hashes; extraction and upload staging are cleaned', async () => {
  const source = new ProjectStore(root());
  for (const kind of ['journal trigger', 'quoted PRIMARY KEY', 'missing binding']) {
    const id = source.create({ name: kind }).id;
    const f =
      kind === 'missing binding' ? portableReportAssetsFixture() : numberingFixture('HttpReview');
    source.saveApplication(id, 0, f.definition);
    source.applyApplication(id, 1, f.document.id);
    const backup = source.exportBackup(id);
    const invalid =
      kind === 'journal trigger'
        ? mutateBackupSqlite(
            backup,
            'data.sqlite3.numbers',
            'CREATE TRIGGER ignore_reservation BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END',
          )
        : kind === 'quoted PRIMARY KEY'
          ? mutateBackupSqlite(
              backup,
              'data.sqlite3.numbers',
              `ALTER TABLE events RENAME TO saved;
            CREATE TABLE events (sequence INTEGER "PRIMARY" "KEY", id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, occurred_at TEXT NOT NULL);
            INSERT INTO events SELECT * FROM saved; DROP TABLE saved;`,
            )
          : mutateBackupSqlite(backup, 'data.sqlite3', 'DROP TABLE xtea_table_bindings');
    const target = new ProjectStore(root()),
      unrelated = target.create({ name: 'Preserved' }),
      { call } = client(target);
    const result = await upload(call, invalid);
    expect(result.response.status).toBe(422);
    expect((await result.response.json()).error).toContain('管理用SQLite');
    expect(target.list().projects).toEqual([unrelated]);
    expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
    expect(readdirSync(join(target.root, '.backup-uploads'))).toEqual([]);
    expect(source.application(id).revision).toBe(1);
  }
});

test('RV-O03-02 HTTP rejects corrupt import report/original with complete cleanup, and actual business import restores and reopens', async () => {
  const source = new ProjectStore(root()),
    id = source.importLegacy(definitionInput).id;
  const input = encodeData(dataFixture());
  const imported = await client(source).call('/api/projects/' + id + '/legacy-data', 'POST', input);
  expect(imported.status).toBe(201);
  const { report } = await imported.json();
  const backup = source.exportBackup(id),
    target = new ProjectStore(root()),
    { call } = client(target);
  const existing = target.create({ name: 'Preserved' });
  for (const sql of [
    "UPDATE legacy_data_import SET report='{'",
    "UPDATE legacy_data_import SET original=X'7b'",
  ]) {
    const failed = await upload(call, mutateBackupSqlite(backup, 'data.sqlite3', sql));
    expect(failed.response.status).toBe(422);
    expect((await failed.response.json()).error).toContain('管理用SQLite');
    expect(target.list().projects).toEqual([existing]);
    expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
    expect(readdirSync(join(target.root, '.backup-uploads'))).toEqual([]);
  }
  const ready = await upload(call, Buffer.from(JSON.stringify(backup)));
  expect(ready.response.status).toBe(200);
  const preview = await ready.response.json();
  const restored = await call('/api/restores/' + preview.id + '/confirm', 'POST');
  expect(restored.status).toBe(201);
  const project = (await restored.json()).project;
  const reopened = client(new ProjectStore(target.root));
  expect(
    (await (await reopened.call('/api/projects/' + project.id + '/legacy-data')).json()).report,
  ).toEqual(report);
  expect(target.legacyDataOriginal(project.id)).toEqual(source.legacyDataOriginal(id));
  const state = target.application(project.id);
  expect(
    (
      await reopened.call(
        '/api/projects/' + project.id + '/application/plan/' + state.definition.documents[0]!.id,
      )
    ).status,
  ).toBe(200);
  expect(
    (await reopened.call('/api/projects/' + project.id + '/legacy-data', 'POST', input)).status,
  ).toBe(200);
  expect(source.legacyDataReport(id)).toEqual(report);
});

test('uploads expire, reclaim restart orphans and never publish on cancellation or malformed completed input', () => {
  const store = new ProjectStore(root());
  let now = Date.now();
  const uploads = new BackupUploads(store, () => now),
    first = uploads.start(1);
  uploads.append(first.id, 0, 'YQ==');
  expect(() => uploads.finish(first.id)).toThrow('JSON');
  expect(readdirSync(join(store.root, '.backup-uploads'))).toEqual([]);
  const pending = uploads.start(10);
  now += 600_001;
  expect(() => uploads.append(pending.id, 0, 'YQ==')).toThrow('期限切れ');
  const orphan = join(store.root, '.backup-uploads', 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.json');
  writeFileSync(orphan, 'private');
  utimesSync(orphan, new Date(0), new Date(0));
  new BackupUploads(store);
  expect(readdirSync(join(store.root, '.backup-uploads'))).toEqual([]);
  expect(store.list().projects).toEqual([]);
});
