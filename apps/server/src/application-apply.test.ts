import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authoredApplyDefinition } from '../../../tests/fixtures/application-apply';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

const json = (data: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
test('HTTP apply uses only an issued inspection, retains save-response plans without retokenizing, and reinspection survives restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o02-http-'));
  let store = new ProjectStore(root);
  let app = createApp(store, ['http://localhost']);
  const id = store.create({ name: 'O02 HTTP' }).id;
  const base = '/api/projects/' + id + '/application';
  const definition = authoredApplyDefinition();
  // Trusted in-process bootstrap does not issue an HTTP inspection.
  store.saveApplication(id, 0, definition);
  expect(
    (await app.request(base + '/apply', json({ revision: 1, documentId: 'Journal' }))).status,
  ).toBe(409);
  const plan = await (await app.request(base + '/plan/Journal')).json();
  expect(
    (
      await app.request(
        base + '/apply',
        json({ revision: 1, documentId: 'Journal', planToken: plan.planToken }),
      )
    ).status,
  ).toBe(200);
  store.writeApplicationRecord(id, 'DAYS_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-01-01', TITLE: 'before' },
  });
  definition.documents[0]!.functions[0]!.name = '保存版だけ';
  const saved = await (await app.request(base, json({ revision: 1, definition }, 'PUT'))).json();
  expect(
    saved.plans[0].definitionChanges.some((change: { path: string }) =>
      change.path.includes('functions'),
    ),
  ).toBe(true);
  expect(store.activeApplication(id).document.functions[0]!.name).not.toBe('保存版だけ');
  store.writeApplicationRecord(id, 'DAYS_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-01-02', TITLE: 'concurrent' },
  });
  const fresh = await (await app.request(base + '/plan/Journal')).json();
  // A later GET from another tab cannot overwrite the implicit save-response plan.
  expect(
    (await app.request(base + '/apply', json({ revision: 2, documentId: 'Journal' }))).status,
  ).toBe(409);
  expect(store.application(id).activeRevision).toBe(1);
  store = new ProjectStore(root);
  app = createApp(store, ['http://localhost']);
  expect(
    (await app.request(base + '/apply', json({ revision: 2, documentId: 'Journal' }))).status,
  ).toBe(409);
  expect(
    (
      await app.request(
        base + '/apply',
        json({ revision: 2, documentId: 'Journal', planToken: fresh.planToken }),
      )
    ).status,
  ).toBe(200);
  expect(store.application(id).activeRevision).toBe(2);
  expect(store.applicationList(id, 'DAYS_LIST', {}).records.map((row) => row.values)).toEqual([
    { 'DAYS.DAY': '2028-01-01', 'DAYS.TITLE': 'before' },
    { 'DAYS.DAY': '2028-01-02', 'DAYS.TITLE': 'concurrent' },
  ]);
});
