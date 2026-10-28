import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
test('imports data through bounded JSON API, reads pages, reimports idempotently and downloads exact source', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-api-')));
  const app = createApp(store, ['http://localhost']);
  const project = store.importLegacy(definitionInput);
  const base = '/api/projects/' + project.id + '/legacy-data';
  expect(await (await app.request(base)).json()).toEqual({ report: null });
  const data = dataFixture();
  // Exceed the ordinary 64 KB body limit without using unrealistically long fields.
  data.tables[0]!.rows = Array.from({ length: 350 }, (_, i) => [
    String(i).padStart(5, '0'),
    '部門'.padEnd(30),
    '00001',
    '0',
    'メモ'.repeat(100),
  ]);
  const created = await app.request(base, json(encodeData(data)));
  expect(created.status).toBe(201);
  expect((await created.json()).report.tables[0].rowCount).toBe(350);
  expect((await app.request(base, json(encodeData(data)))).status).toBe(200);
  const page = await (await app.request(base + '/tables/AT010?search=00001')).json();
  expect(page.total).toBe(350);
  expect(page.rows).toHaveLength(50);
  expect((await app.request(base + '/tables/AT010?offset=-1')).status).toBe(422);
  expect((await app.request(base + '/tables/AT010?offset=1e2')).status).toBe(422);
  expect((await app.request(base + '/tables/AT010?offset=999999999')).status).toBe(422);
  const source = await app.request(base + '/original');
  expect(await source.text()).toBe(JSON.stringify(data));
  expect(source.headers.get('content-disposition')).toContain('attachment');
  data.tables[0]!.rows.pop();
  expect((await app.request(base, json(encodeData(data)))).status).toBe(409);
  const another = store.importLegacy(definitionInput);
  expect((await app.request('/api/projects/' + another.id + '/legacy-data/original')).status).toBe(
    404,
  );
  expect(
    (
      await app.request(base, {
        ...json(encodeData(data)),
        headers: { 'content-type': 'application/json', origin: 'https://outside.invalid' },
      })
    ).status,
  ).toBe(403);
  expect((await app.request('/api/projects', json(encodeData(data)))).status).toBe(413);
});
test('rejects invalid files and projects without runtime definitions with a recoverable message', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-api-bad-')));
  const app = createApp(store, ['http://localhost']);
  const project = store.importLegacy(definitionInput);
  const base = '/api/projects/' + project.id + '/legacy-data';
  expect(
    (await app.request(base, json({ base64: Buffer.from('{').toString('base64') }))).status,
  ).toBe(422);
  const design = store.importLegacy({
    name: '設計のみ',
    files: [{ name: 'empty.xead', base64: Buffer.from('<System/>').toString('base64') }],
  });
  const result = await app.request(
    '/api/projects/' + design.id + '/legacy-data',
    json(encodeData(dataFixture())),
  );
  expect(result.status).toBe(422);
  expect((await result.json()).error).toContain('実行仕様');
  expect(store.legacyDataReport(project.id)).toBeNull();
});
