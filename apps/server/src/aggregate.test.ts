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
import { loginServerOwner, ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { createApp as createHostApp } from './app';
import { syncAggregateFixture } from '../../../tests/fixtures/sync-aggregate-owner';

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
  const checked = await app.request(base + '/API_BATCH/aggregate/check', json(request, cookie));
  expect(checked.status).toBe(200);
  expect(await checked.json()).toEqual({ checked: true });
  const unchanged = await (
    await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
  ).json();
  expect(unchanged.revision).toBe(snapshot.revision);
  expect(unchanged.header.values['API_PROJECT.TITLE']).toBe('before');
  const updated = await app.request(base + '/API_BATCH/aggregate', json(request, cookie, 'PUT'));
  expect(updated.status).toBe(200);
  expect(await updated.json()).toEqual({ key, updated: true });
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

for (const imported of [false, true]) {
  test.each([
    ['check', 'map-only', 'checked', null, [1, 2, 3]],
    ['check', 'close', 'closed', '21', [1]],
    ['save', 'open', 'updated', null, [1, 2, 3, 4]],
    ['save', 'close', 'closed', '20', [1]],
    ['save', 'throw', 'closed', '99', [1]],
    ['save', 'count', 'closed', '99', [1]],
    ['save', 'invalid', 'invalid', null, [1, 2, 3]],
  ] as const)(
    '10c %s %s native direct HTTP, imported=' + imported,
    async (action, title, kind, code, marks) => {
      const f = syncAggregateFixture(imported);
      try {
        const P = f.durable();
        const A = f.pending();
        const owner = f.open();
        const input = f.draft(owner, title);
        if (title === 'count') f.rejectHeaderWrite();
        let client: string | undefined;
        const app = createHostApp(f.store, ['http://localhost'], {
          directAggregate: (project, requester, fn) => {
            if (project !== f.project || fn !== f.fn.id) return;
            client ??= requester;
            return requester === client ? { owner, document: f.document, fn: f.fn } : undefined;
          },
        });
        const request = (url: string, init: RequestInit) => Promise.resolve(app.request(url, init));
        const auth = await loginServerOwner(f.store.root, 'http://localhost', request);
        const cookie = auth.cookie + '; xtea-runtime=' + randomUUID();
        const other = await loginServerOwner(f.store.root, 'http://localhost', request);
        const base =
          'http://localhost/api/projects/' + f.project + '/execute/' + f.fn.id + '/aggregate';
        const post = (body: AggregateWrite, attempt: string, auth = cookie) => {
          const init = json(body, auth, action === 'check' ? 'POST' : 'PUT');
          return app.request(base + (action === 'check' ? '/check' : ''), {
            ...init,
            headers: {
              ...init.headers,
              origin: 'http://localhost',
              'x-xtea-aggregate-attempt': attempt,
            },
          });
        };
        const opened = await app.request(base, {
          ...json(f.key, cookie),
          headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
        });
        expect(opened.status, await opened.clone().text()).toBe(200);
        expect(await opened.json()).toMatchObject({ directWrite: true });
        const attempt = randomUUID();
        expect((await post(input, attempt, other.cookie)).status).toBe(409);
        expect((await post({ ...input, definitionRevision: 2 }, attempt)).status).toBe(409);
        expect((await post({ ...input, offerRevision: '0'.repeat(64) }, attempt)).status).toBe(409);
        expect(f.pending()).toEqual(A);
        expect(f.durable()).toEqual(P);
        const response = await post(input, attempt);
        const body = await response.json();
        expect(response.status, JSON.stringify(body)).toBe(kind === 'invalid' ? 422 : 200);
        if (kind === 'closed') {
          expect(body).toMatchObject({
            kind,
            result: {
              RETURN_CODE: code,
              BEFORE: 'ran',
              ...(action === 'save' && title !== 'count' ? { AFTER: 'ran' } : {}),
            },
          });
          expect(body).not.toHaveProperty('checked');
          expect(body).not.toHaveProperty('updated');
          expect(body.result.AFTER).toBe(
            action === 'save' && title !== 'count' ? 'ran' : undefined,
          );
        } else if (kind === 'invalid') expect(body.error).toBe('ordinary validation');
        else expect(body).toEqual(kind === 'checked' ? { kind } : { kind, key: f.key });
        const durable = f.durable();
        expect(durable.marks.map(({ ID }) => ID)).toEqual(marks);
        expect(f.pending()).toEqual(durable);
        if (kind === 'closed') expect(durable).toEqual(P);
        else {
          expect(durable.audit.slice(0, P.audit.length)).toEqual(P.audit);
          const versions = durable.versions.filter(({ table_id }) => table_id === 'ACTION_MARK');
          expect(versions).toEqual(
            marks.slice(2).map((id) => ({
              table_id: 'ACTION_MARK',
              record_key: `["${id}"]`,
              token: expect.any(String),
            })),
          );
          expect(durable.audit.slice(P.audit.length).map(({ operation }) => operation)).toEqual(
            kind === 'updated'
              ? ['operator-insert', 'update', 'update', 'operator-insert']
              : ['operator-insert'],
          );
          expect(durable.audit.at(-1)?.after_json).toContain(
            kind === 'updated' ? '"ID":"4"' : '"ID":"3"',
          );
          if (kind === 'updated') {
            expect(durable.header[0]!.TITLE).toBe(title);
            expect(durable.detail[0]!.LABEL).toBe('edited');
            expect(
              durable.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK'),
            ).not.toEqual(P.versions);
          } else {
            expect(durable.header).toEqual(P.header);
            expect(durable.detail).toEqual(P.detail);
            expect(durable.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK')).toEqual(
              P.versions,
            );
          }
        }
        expect(f.workspace.receipts).toHaveLength(kind === 'closed' ? 0 : 1);
        const calls = [...f.workspace.calls];
        const replay = await post(input, attempt);
        expect(replay.status).toBe(response.status);
        expect(await replay.json()).toEqual(body);
        expect(
          (await post({ ...input, header: { TITLE: 'changed replay' } }, attempt)).status,
        ).toBe(409);
        f.authority.allowed = false;
        expect((await post(input, attempt)).status).toBe(401);
        expect(f.workspace.calls).toEqual(calls);
        expect(f.durable()).toEqual(durable);
      } finally {
        await f.dispose();
      }
    },
  );
}

test('10c a direct SAVE conflict replays only the settled checkpoint, never BU or AU', async () => {
  const f = syncAggregateFixture();
  try {
    const P = f.durable();
    const owner = f.open();
    const input = f.draft(owner, 'open');
    const id = randomUUID();
    f.workspace.conflicts.remaining = 1;
    const conflict = owner.run('save', id, input);
    expect(conflict.kind).toBe('checkpoint-conflict');
    expect(f.durable()).toEqual(P);
    expect(f.workspace.receipts).toHaveLength(0);
    const pending = f.pending();
    expect(pending.marks.map(({ ID }) => ID)).toEqual([1, 2, 3, 4]);
    expect(owner.run('save', id, input)).toBe(conflict);
    expect(() => owner.run('save', randomUUID(), input)).toThrow();
    f.authority.allowed = false;
    expect(() => owner.retry(id)).toThrow('authorization revoked');
    f.authority.allowed = true;
    const settled = owner.retry(id);
    expect(settled).toMatchObject({ kind: 'action', value: { kind: 'updated' } });
    expect(owner.run('save', id, input)).toBe(settled);
    expect(f.workspace.commits.map(({ checkpointId }) => checkpointId)).toEqual([
      f.workspace.commits[0]!.checkpointId,
      f.workspace.commits[0]!.checkpointId,
    ]);
    expect(f.workspace.receipts).toHaveLength(1);
    expect(f.durable()).toEqual(pending);
  } finally {
    await f.dispose();
  }
});
