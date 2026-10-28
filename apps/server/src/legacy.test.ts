import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

const bytes = readFileSync(new URL('../../../tests/fixtures/legacy/mini.xeaf', import.meta.url));
const json = (value: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(value),
});
const input = { name: '旧定義', files: [{ name: 'mini.xeaf', base64: bytes.toString('base64') }] };

test('imports atomically, reopens normalized definitions and downloads the exact original with a safe filename', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-import-api-'));
  const store = new ProjectStore(root);
  const app = createApp(store, ['http://localhost']);
  const created = await app.request('/api/imports', json(input));
  expect(created.status).toBe(201);
  const { project } = await created.json();
  expect(project.template).toBe('legacy');
  const reopened = new ProjectStore(root);
  const bundle = reopened.legacy(project.id);
  const source = bundle.documents[0]!;
  expect(source.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  expect(reopened.definition(project.id).tables).toEqual([]);
  const base = '/api/projects/' + project.id + '/legacy';
  expect((await app.request(base)).status).toBe(200);
  const original = await app.request(base + '/' + source.id + '/original');
  expect(Buffer.from(await original.arrayBuffer()).equals(bytes)).toBe(true);
  expect(original.headers.get('content-disposition')).toContain('attachment');
  const raw = await app.request(base + '/' + source.id + '/nodes/' + source.tables[0]!.nodeId);
  expect((await raw.json()).node.children[0].attributes.CustomHint).toBe('残す値');
  expect((await app.request('/api/projects/' + project.id + '/departments')).status).toBe(404);
  expect((await app.request(base + '/unknown/original')).status).toBe(404);
  const another = reopened.create({ name: '別プロジェクト' });
  expect(
    (await app.request('/api/projects/' + another.id + '/legacy/' + source.id + '/original'))
      .status,
  ).toBe(404);
});

test('invalid imports and cross-site requests do not publish partial projects', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-failure-')));
  const app = createApp(store, ['http://localhost']);
  const bad = {
    name: '失敗',
    files: [
      ...input.files,
      { name: 'bad.xead', base64: Buffer.from('<System>').toString('base64') },
    ],
  };
  expect((await app.request('/api/imports', json(bad))).status).toBe(422);
  expect(store.list().projects).toEqual([]);
  expect(
    (
      await app.request(
        '/api/imports',
        json({ ...input, files: [{ ...input.files[0], name: '../outside.xeaf' }] }),
      )
    ).status,
  ).toBe(422);
  expect(
    (
      await app.request('/api/imports', {
        ...json(input),
        headers: { 'content-type': 'application/json', origin: 'https://example.com' },
      })
    ).status,
  ).toBe(403);
  expect(store.list().projects).toEqual([]);
});

test('supports files larger than the ordinary API body limit without widening other routes', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-limit-')));
  const app = createApp(store, ['http://localhost']);
  const large = '<System><Unknown>' + 'x'.repeat(90_000) + '</Unknown></System>';
  const payload = {
    name: '大きいファイル',
    files: [{ name: 'large.xeaf', base64: Buffer.from(large).toString('base64') }],
  };
  expect((await app.request('/api/imports', json(payload))).status).toBe(201);
  expect((await app.request('/api/projects', json(payload))).status).toBe(413);
});
