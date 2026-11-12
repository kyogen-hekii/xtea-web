import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '@xtea/storage';
import {
  generateModelerSqliteDdl,
  modelerDdlSettings,
  newDocument,
  newTable,
  newField,
} from '@xtea/model';
import { ownerApp } from '../../../tests/fixtures/owner-auth';

test('owner-only disposable SQLite comparison validates exact artifact and never changes project DB/revision/files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-sqlite-preview-http-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'DDL comparison' }).id;
  const app = ownerApp(store);
  const document = newDocument('design', 'design', 'DDL');
  document.tables = [newTable('T', 'Table')];
  document.tables[0]!.fields = [newField('ID', 'ID')];
  // Imported provenance routinely exceeds the ordinary 64 KiB action-body limit.
  document.attributes.ImportedNote = 'retained'.repeat(10000);
  const state = store.application(id);
  const path = join(root, id, 'data.sqlite3');
  const bytes = readFileSync(path);
  const files = readdirSync(join(root, id));
  const input = {
    document,
    settings: modelerDdlSettings(document),
    selected: [0],
    sql: generateModelerSqliteDdl(document).sql,
  };
  const request = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const route = `/api/projects/${id}/modeler/sqlite-compare`;
  expect((await app.rawRequest(route, request(input))).status).toBe(401);
  const previewResponse = await app.request(
    `/api/projects/${id}/modeler/sqlite-preview`,
    request({ document, settings: input.settings, selected: input.selected }),
  );
  expect(previewResponse.status).toBe(200);
  expect((await previewResponse.json()).sql).toBe(input.sql);
  const response = await app.request(route, request(input));
  const result = await response.json();
  expect(result).toEqual({ matches: true, differences: [], tables: 1 });
  expect(response.status).toBe(200);
  expect(
    (await app.request(route, request({ ...input, sql: input.sql + 'DROP TABLE victim;' }))).status,
  ).toBe(422);
  expect((await app.request(route, request({ ...input, selected: [-1] }))).status).toBe(422);
  expect(
    (await app.request(route, request({ ...input, document: { ...document, kind: 'runtime' } })))
      .status,
  ).toBe(422);
  expect(store.application(id)).toEqual(state);
  expect(readFileSync(path)).toEqual(bytes);
  expect(readdirSync(join(root, id))).toEqual(files);
});
