import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from '@xtea/storage';
import type { AggregateWrite, AppAggregate } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

const json = (body: unknown, cookie: string, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});

test('XF310 HTTP CHECK is invariant, owns its offer, reports field errors, retries and invalidates on definition apply', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-api-')));
  const app = createApp(store, ['http://localhost']);
  const id = store.create({ name: 'aggregate API' }).id;
  const definition = headerDetailFixture('API');
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, 'API');
  store.writeApplicationRecord(id, 'API_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  store.writeApplicationRecord(id, 'API_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
  });
  const base = '/api/projects/' + id + '/execute';
  const initial = await app.request(base);
  const cookie = initial.headers.get('set-cookie')!.split(';')[0]!;
  const other = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
  const key = { TENANT: '2026', CODE: 'A' };
  const snapshot: AppAggregate = await (
    await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
  ).json();
  const request: AggregateWrite = {
    key,
    definitionRevision: 1,
    revision: snapshot.revision,
    header: { TITLE: 'after' },
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'after' },
    })),
  };
  expect(
    (await app.request(base + '/API_BATCH/aggregate/check', json(request, other))).status,
  ).toBe(409);
  const invalid = structuredClone(request);
  invalid.rows[0]!.values = { COST: 'not-a-number' };
  const rejected = await app.request(base + '/API_BATCH/aggregate/check', json(invalid, cookie));
  expect(rejected.status).toBe(422);
  expect((await rejected.json()).fields).toHaveProperty('COST');
  expect(
    (await app.request(base + '/API_BATCH/aggregate/check', json(request, cookie))).status,
  ).toBe(200);
  const unchanged = await (
    await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
  ).json();
  expect(unchanged.revision).toBe(snapshot.revision);
  expect(unchanged.header.values['API_PROJECT.TITLE']).toBe('before');
  expect(
    (await app.request(base + '/API_BATCH/aggregate', json(request, cookie, 'PUT'))).status,
  ).toBe(200);
  const saved: AppAggregate = await (
    await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
  ).json();
  expect(saved.header.values['API_PROJECT.TITLE']).toBe('after');
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'API');
  const stale = { ...request, revision: saved.revision };
  expect(
    (await app.request(base + '/API_BATCH/aggregate', json(stale, cookie, 'PUT'))).status,
  ).toBe(409);

  const started = await app.request(
    base + '/API_BATCH/start',
    json({ requestId: randomUUID(), definitionRevision: 2, parameters: key }, cookie),
  );
  expect(started.status).toBe(200);
  const state = await started.json();
  expect(state.pending.dialog.kind).toBe('aggregate');
  expect(
    (await app.request(base + '/runs/' + state.id, { headers: { cookie: other } })).status,
  ).toBe(404);
  expect((await app.request(base + '/runs/' + state.id, json({}, cookie, 'DELETE'))).status).toBe(
    200,
  );
});
