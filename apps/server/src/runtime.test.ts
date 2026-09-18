import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';

test('runtime API validates input, detects conflicts and persists CRUD independently of legacy import routes', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-runtime-api-')));
  const app = createApp(store, ['http://localhost']);
  const id = store.importLegacy(definitionInput).id;
  store.importLegacyData(id, encodeData(dataFixture()));
  const path = '/api/projects/' + id + '/runtime';
  const send = (method: string, body: unknown) => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const values = { CDBUMON: 'WEB', TXBUMON: 'Web部門', NRKANRISYA: '00001', TXTEKIYO: '' };
  const created = await app.request(path + '/departments', send('POST', { values }));
  expect(created.status).toBe(201);
  const { record } = await created.json();
  expect((await app.request(path + '/departments?sort=invalid')).status).toBe(422);
  expect((await app.request(path + '/departments?offset=-1')).status).toBe(422);
  expect((await app.request(path + '/departments/WEB', send('PUT', { values }))).status).toBe(422);
  expect(
    (
      await app.request(
        path + '/departments/WEB',
        send('PUT', { values: { ...values, TXBUMON: '変更後' }, revision: record.revision }),
      )
    ).status,
  ).toBe(200);
  expect(
    (await app.request(path + '/departments/WEB', send('DELETE', { revision: record.revision })))
      .status,
  ).toBe(409);
  const detail = await (await app.request(path + '/departments/WEB')).json();
  expect(detail.record.counter).toBe('1');
  expect(
    (
      await app.request(
        path + '/departments/WEB',
        send('DELETE', { revision: detail.record.revision }),
      )
    ).status,
  ).toBe(200);
  expect((await app.request(path + '/departments/WEB')).status).toBe(404);
  const outside = await app.request(path + '/departments', {
    ...send('POST', { values }),
    headers: { 'content-type': 'application/json', origin: 'https://outside.invalid' },
  });
  expect(outside.status).toBe(403);
});
