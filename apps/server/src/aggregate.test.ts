import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from '@xtea/storage';
import type { AggregateWrite, AppAggregate } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('public LoginScript, cached list and retained direct XF310 preview deliver SQL notices', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-statement-notice-'));
  const store = new ProjectStore(root);
  const app = createApp(store, ['http://localhost']);
  try {
    const id = store.create({ name: 'statement notice' }).id;
    const definition = headerDetailFixture('NOTICE');
    const doc = definition.documents[0]!;
    const header = doc.tables[0]!;
    const detail = doc.tables[1]!;
    const list = doc.functions.find((fn) => fn.id === 'NOTICE_LIST')!;
    const aggregate = doc.functions.find((fn) => fn.id === 'NOTICE_BATCH')!;
    const reject = (sql: string) =>
      `if(session.createTableOperator(${JSON.stringify(sql)}).execute()!==-1) throw Error('expected statement rejection');`;
    const rule = (id: string, event: string, phase: string, text: string) => ({
      id,
      name: id,
      event,
      phase,
      text,
      attributes: {},
    });
    doc.scripts.push(
      rule(
        'login',
        'LoginScript',
        '',
        reject(`SELECT ROW_NUMBER() OVER (ORDER BY TENANT) FROM ${header.id}`) +
          "session.setAttribute('continued','yes');",
      ),
    );
    list.scripts.push(
      rule(
        'list',
        'AR',
        'AR()',
        reject(`SELECT CAST(TENANT AS DECIMAL(8,0)) FROM ${header.id} ORDER BY 2`),
      ),
    );
    aggregate.details[0]!.scripts.push(
      rule(
        'preview',
        'BC',
        'BR()',
        reject(`SELECT ROW_NUMBER() OVER (ORDER BY SEQ) FROM ${detail.id}`) +
          `${detail.id}_LABEL.value='continued';`,
      ),
    );
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    try {
      const physical = String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(doc.id, header.id)!.physical,
      );
      db.exec(
        `INSERT INTO "${physical.replaceAll('"', '""')}" (TENANT,CODE,TITLE) VALUES(2026,'A       ','before')`,
      );
    } finally {
      db.close();
    }
    const base = '/api/projects/' + id + '/execute';
    const initial = await app.request(base);
    expect(initial.status, await initial.clone().text()).toBe(200);
    expect(initial.headers.get('x-xtea-host-feedback')).toBe('1');
    expect((await initial.json()).session.attributes).toMatchObject({ continued: 'yes' });
    const cookie = initial.headers.get('set-cookie')!.split(';')[0]!;
    const notices = async () =>
      (await (await app.request(base + '/host-feedback', { headers: { cookie } })).json()).entries;
    const entry = (reason: string) =>
      expect.objectContaining({
        id: expect.any(String),
        kind: 'message',
        message: expect.stringContaining(reason),
      });
    const login = await notices();
    expect(login).toEqual([entry('derby-window-form')]);
    const listUrl = base + '/' + list.id + '/records';
    const listing = await app.request(listUrl, { headers: { cookie } });
    expect(listing.status, await listing.clone().text()).toBe(200);
    expect((await listing.json()).records).toHaveLength(1);
    const listed = await notices();
    expect(listed).toEqual([...login, entry('order-column-position')]);
    expect((await app.request(listUrl, { headers: { cookie } })).status).toBe(200);
    expect(await notices()).toEqual(listed);
    const key = { TENANT: '2026', CODE: 'A' };
    const aggUrl = base + '/' + aggregate.id + '/aggregate';
    const loaded = await app.request(aggUrl, json(key, cookie));
    expect(loaded.status, await loaded.clone().text()).toBe(200);
    const snapshot = (await loaded.json()) as AppAggregate;
    expect(await notices()).toEqual(listed);
    const input = {
      key,
      revision: snapshot.revision,
      offerRevision: snapshot.offerRevision,
      rowId: randomUUID(),
      version: 1,
      values: { SEQ: '1', LABEL: 'draft' },
    };
    const preview = await app.request(aggUrl + '/row', json(input, cookie));
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect((await preview.json()).values[detail.id + '.LABEL']).toBe('continued');
    const previewed = await notices();
    expect(previewed).toEqual([...listed, entry('derby-window-form')]);
    expect(new Set(previewed.map(({ id }: { id: string }) => id)).size).toBe(3);
    expect((await app.request(aggUrl + '/row', json(input, cookie))).status).toBe(200);
    expect(await notices()).toEqual(previewed);
  } finally {
    await store.closeExecutions();
    runtimeRootRemover()(root, { recursive: true, force: true });
  }
});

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
