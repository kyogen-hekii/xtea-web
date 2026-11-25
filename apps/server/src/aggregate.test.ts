import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { ProjectStore } from '@xtea/storage';
import {
  ownedAggregateWriteResponseSchema,
  type AggregateWrite,
  type AppAggregate,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import {
  loginServerOwner,
  ownerApp as createApp,
  testHttpClient,
} from '../../../tests/fixtures/owner-auth';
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
  const deletion = {
    ...request,
    revision: saved.revision,
    offerRevision: saved.offerRevision,
    rows: saved.rows.map(({ key, revision }) => ({
      key,
      revision,
      operation: 'delete',
      values: {},
    })),
  };
  const publicCheck = await app.request(
    base + '/API_BATCH/aggregate/check',
    json(deletion, cookie),
  );
  expect(publicCheck.status).toBe(200);
  expect(await publicCheck.json()).toEqual({ checked: true });
  expect(
    (
      await app.request(
        base + '/API_BATCH/aggregate/check/approval',
        json(
          {
            stepId: randomUUID(),
            approvalId: randomUUID(),
            revision: '0'.repeat(64),
            approve: true,
          },
          cookie,
        ),
      )
    ).status,
  ).toBe(404);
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
    ['save', 'counter', 'closed', '99', [1]],
    ['save', 'invalid', 'invalid', null, [1, 2, 3]],
  ] as const)(
    '10c %s %s native direct HTTP, imported=' + imported,
    async (action, title, kind, code, marks) => {
      const f = syncAggregateFixture(imported, title === 'counter' ? 'counter' : undefined);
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
              ...(action === 'save' && title !== 'count' && title !== 'counter'
                ? { AFTER: 'ran' }
                : {}),
            },
          });
          expect(body).not.toHaveProperty('checked');
          expect(body).not.toHaveProperty('updated');
          expect(body.result.AFTER).toBe(
            action === 'save' && title !== 'count' && title !== 'counter' ? 'ran' : undefined,
          );
          if (title === 'counter') {
            expect(body.diagnostics).toEqual(
              expect.arrayContaining([expect.stringContaining('更新カウンター')]),
            );
            expect(f.rewound()?.header[0]!.TITLE).toBe('counter');
            expect(f.rewound()?.detail.map(({ LABEL }) => LABEL)).toEqual(['edited', 'later']);
            expect(f.rewound()?.audit).not.toEqual(A.audit);
            expect(f.rewound()?.versions).not.toEqual(A.versions);
          }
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

for (const imported of [false, true]) {
  // Native XML cannot represent a different detail-to-header mapping; the
  // alternate lookup uses the canonical authored definition.
  for (const mode of imported ? (['numeric'] as const) : (['alternate', 'numeric'] as const))
    test(`10c registered launch and primary keys (${mode}, imported=${imported})`, async () => {
      const f = syncAggregateFixture(imported, mode === 'alternate' ? mode : undefined);
      try {
        const entered = mode === 'alternate' ? f.launch : { ...f.key, TENANT: '02026' };
        const owner = f.open(entered);
        const app = createHostApp(f.store, ['http://localhost'], {
          directAggregate: () => ({ owner, document: f.document, fn: f.fn }),
        });
        const auth = await loginServerOwner(f.store.root, 'http://localhost', (url, init) =>
          Promise.resolve(app.request(url, init)),
        );
        const path = `/api/projects/${f.project}/execute/${f.fn.id}/aggregate`;
        const send = (suffix: string, body: unknown, method = 'POST', attempt?: string) =>
          app.request(path + suffix, {
            ...json(body, auth.cookie, method),
            headers: {
              ...json(body, auth.cookie).headers,
              origin: 'http://localhost',
              ...(attempt && { 'x-xtea-aggregate-attempt': attempt }),
            },
          });
        expect(await (await send('', f.launch)).json()).toMatchObject({
          directWrite: true,
          header: { key: f.key },
        });
        const check = f.draft(owner, 'before');
        expect(
          (await send('/check', { ...check, key: { ...f.key, CODE: 'B' } }, 'POST', randomUUID()))
            .status,
        ).toBe(409);
        expect(await (await send('/check', check, 'POST', randomUUID())).json()).toEqual({
          kind: 'checked',
        });
        expect(await (await send('', f.draft(owner, 'open'), 'PUT', randomUUID())).json()).toEqual({
          kind: 'updated',
          key: f.key,
        });
        expect(f.durable().header[0]).toMatchObject({ TITLE: 'open' });
      } finally {
        await f.dispose();
      }
    });

  test(`10c HTTP pending audit, conflict replay, row expiry and public boundary (imported=${imported})`, async () => {
    const f = syncAggregateFixture(imported, 'evidence');
    const http = testHttpClient();
    let enabled = true;
    const owner = f.open();
    let app: ReturnType<typeof createHostApp>;
    const server = serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => app.fetch(request),
    });
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing test listener');
      const origin = `http://127.0.0.1:${address.port}`;
      app = createHostApp(f.store, [origin], {
        directAggregate: () => (enabled ? { owner, document: f.document, fn: f.fn } : undefined),
      });
      const auth = await loginServerOwner(f.store.root, origin, http.request);
      const cookie = auth.cookie + '; xtea-runtime=' + randomUUID();
      const path = origin + `/api/projects/${f.project}/execute/${f.fn.id}/aggregate`;
      const send = (suffix: string, body: unknown, extra: Record<string, string> = {}) =>
        http.request(path + suffix, {
          ...json(body, cookie),
          headers: { ...json(body, cookie).headers, origin, ...extra },
        });
      const original = f.durable();
      const pending = f.pending();
      expect(original.marks[1]).toMatchObject({ NOTE: 'before' });
      expect(pending.marks[1]).toMatchObject({ NOTE: 'pending' });
      expect(pending.audit.slice(original.audit.length)).toEqual([
        expect.objectContaining({
          operation: 'operator-update',
          before_json: expect.stringContaining('before'),
          after_json: expect.stringContaining('pending'),
        }),
      ]);
      expect(pending.versions).toContainEqual({
        table_id: 'ACTION_MARK',
        record_key: '["2"]',
        token: expect.any(String),
      });
      const input = f.draft(owner, 'open');
      const attempt = randomUUID();
      const headers = { 'x-xtea-aggregate-attempt': attempt };
      f.workspace.conflicts.remaining = 1;
      const conflict = await send('/check', input, headers);
      expect(conflict.status).toBe(409);
      const conflictBody = await conflict.json();
      expect(conflictBody).toMatchObject({ kind: 'checkpoint-conflict' });
      const stopped = f.pending();
      expect(stopped.marks[2]).toMatchObject({ NOTE: 'checked' });
      expect(stopped.audit).toHaveLength(pending.audit.length + 1);
      expect(f.durable()).toEqual(original);
      const replay = await send('/check', input, headers);
      expect(replay.status).toBe(409);
      expect(await replay.json()).toEqual(conflictBody);
      expect(f.workspace.commits).toHaveLength(1);
      expect(f.pending()).toEqual(stopped);
      owner.retry(attempt);
      expect(await (await send('/check', input, headers)).json()).toEqual({ kind: 'checked' });
      expect(f.durable()).toEqual(stopped);
      const stale = f.draft(owner, 'open');
      f.expireRow();
      const external = f.durable();
      expect(external.detail[0]).toMatchObject({ LABEL: 'changed independently' });
      expect(external.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK')).not.toEqual(
        stopped.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK'),
      );
      expect(
        (await send('/check', stale, { 'x-xtea-aggregate-attempt': randomUUID() })).status,
      ).toBe(409);
      expect(f.pending()).toEqual(external);
      expect(f.workspace.receipts).toHaveLength(1);
      const rowRequest = {
        key: f.key,
        revision: input.revision,
        rowId: randomUUID(),
        version: 1,
        values: {},
      };
      expect((await send('/row', rowRequest)).status).toBe(422);
      f.releaseForPublic();
      enabled = false;
      const publicOffer = (await (await send('', f.key)).json()) as AppAggregate;
      expect(publicOffer).not.toHaveProperty('directWrite');
      const sameDraft = {
        ...input,
        revision: publicOffer.revision,
        offerRevision: publicOffer.offerRevision,
        rows: input.rows.map((row, i) => ({ ...row, revision: publicOffer.rows[i]!.revision })),
      };
      expect((await send('/check', sameDraft, headers)).status).toBe(409);
      expect((await send('', f.key, { 'x-xtea-aggregate-owner': '1' })).status).toBe(409);
      expect((await send('/row', rowRequest, { 'x-xtea-aggregate-owner': '1' })).status).toBe(409);
      expect(f.durable()).toEqual(external);
      expect(await (await send('/check', sameDraft)).json()).toEqual({ checked: true });
    } finally {
      http.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await f.dispose();
    }
  });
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

for (const imported of [false, true])
  test(`11c per-row conflict, approved-only re-CHECK and SAVE (imported=${imported})`, () => {
    const f = syncAggregateFixture(imported, 'removal-data');
    return (async () => {
      try {
        const owner = f.open();
        const P = f.durable();
        const input = f.draft(owner, 'open');
        input.rows.forEach((row) => {
          row.operation = 'delete';
        });
        const attempt = randomUUID();
        const approval = (result: ReturnType<typeof owner.run>) => {
          if (result.kind !== 'action' || result.value.kind !== 'removal-approval')
            throw Error('Expected approval: ' + JSON.stringify(result));
          const { stepId, approvalId, revision, rowNumber } = result.value;
          return { stepId, approvalId, revision, rowNumber };
        };
        const { rowNumber: first, ...token } = approval(owner.run('check', attempt, input));
        expect(first).toBe(1);
        const A = f.pending();
        expect(A.marks[0]).toMatchObject({ ID: 1, NOTE: 'BD update' });
        expect(A.marks[1]).toMatchObject({ ID: 2, NOTE: 'before' });
        expect(A.audit.slice(P.audit.length)).toEqual([
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"11"'),
          }),
          expect.objectContaining({
            operation: 'operator-update',
            before_json: expect.stringContaining('before'),
            after_json: expect.stringContaining('BD update'),
          }),
        ]);
        expect(f.durable()).toEqual(P);
        f.workspace.conflicts.remaining = 1;
        const conflict = owner.resume({ ...token, approve: true });
        expect(conflict.kind).toBe('checkpoint-conflict');
        const B = f.pending();
        expect(B.marks.map(({ ID }) => ID)).toEqual([1, 11, 21]);
        expect(B.audit).toEqual([
          ...A.audit,
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"21"'),
          }),
          expect.objectContaining({
            operation: 'operator-delete',
            before_json: expect.stringContaining('"ID":"2"'),
          }),
        ]);
        const markerTokens = (view: typeof P) =>
          view.versions.filter(({ table_id }) => table_id === 'ACTION_MARK');
        expect(markerTokens(B)).toEqual(
          ['1', '11', '2', '21'].map((id) => ({
            table_id: 'ACTION_MARK',
            record_key: `["${id}"]`,
            token: expect.any(String),
          })),
        );
        expect(markerTokens(B)).toEqual(expect.arrayContaining(markerTokens(A)));
        expect(B.detail).toEqual(P.detail);
        expect(f.durable()).toEqual(P);
        expect(f.workspace.receipts).toHaveLength(0);
        expect(owner.run('check', attempt, input)).toBe(conflict);
        expect(() => owner.resume({ ...token, approve: true })).toThrow();
        expect(f.pending()).toEqual(B);
        const { rowNumber: second, ...secondToken } = approval(owner.retry(attempt));
        expect(second).toBe(2);
        expect(f.workspace.commits.map(({ checkpointId }) => checkpointId)).toEqual([
          f.workspace.commits[0]!.checkpointId,
          f.workspace.commits[0]!.checkpointId,
        ]);
        expect(f.durable()).toEqual(B);
        const next = f.pending();
        expect(next.audit).toEqual([
          ...B.audit,
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"12"'),
          }),
        ]);
        const reviewed = owner.resume({ ...secondToken, approve: false });
        if (reviewed.kind !== 'action' || reviewed.value.kind !== 'removal-reviewed')
          throw Error('Expected reviewed draft');
        expect(f.pending()).toEqual(next);
        expect(reviewed.value.input.rows.map(({ operation }) => operation)).toEqual([
          'delete',
          'update',
        ]);
        const revised = { ...reviewed.value.input, header: { TITLE: 'edited after approval' } };
        expect(owner.run('check', randomUUID(), revised)).toMatchObject({
          kind: 'action',
          value: { kind: 'checked' },
        });
        const newOffer = owner.offer().offerRevision;
        expect(newOffer).not.toBe(revised.offerRevision);
        const beforeSave = f.durable();
        expect(beforeSave.detail).toEqual(P.detail);
        expect(beforeSave.audit.slice(next.audit.length)).toEqual([
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"22"'),
          }),
        ]);
        const save = owner.run('save', randomUUID(), { ...revised, offerRevision: newOffer });
        expect(save).toMatchObject({ kind: 'action', value: { kind: 'updated' } });
        const saved = f.durable();
        expect(saved.detail).toEqual([expect.objectContaining({ SEQ: 2, LABEL: 'edited' })]);
        expect(
          saved.audit.slice(beforeSave.audit.length).map(({ operation }) => operation),
        ).toEqual(['operator-insert', 'update', 'delete', 'update']);
        expect(
          saved.audit.findLast(({ operation }) => operation === 'delete')?.before_json,
        ).toContain('"SEQ":"1"');
        const keyTokens = (view: typeof P) =>
          view.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK');
        expect(keyTokens(saved).map(({ record_key }) => record_key)).toEqual(
          keyTokens(P).map(({ record_key }) => record_key),
        );
        expect(
          keyTokens(saved).every(({ token }, index) => token !== keyTokens(P)[index]!.token),
        ).toBe(true);
        expect(f.pending()).toEqual(saved);
      } finally {
        await f.dispose();
      }
    })();
  });

for (const imported of [false, true])
  for (const approve of [true, false])
    test(`11c direct approval commits the first row and ${approve ? 'rewinds closing CHECK' : 'skips CHECK on No'} (imported=${imported})`, async () => {
      const f = syncAggregateFixture(imported, 'removal');
      const other = syncAggregateFixture(imported, 'removal', f.store);
      try {
        const owner = f.open();
        const otherOwner = other.open();
        const registrationKey = (...parts: string[]) => JSON.stringify(parts);
        const registrations = new Map<
          string,
          { owner: typeof owner; document: typeof f.document; fn: typeof f.fn }
        >();
        const app = createHostApp(f.store, ['http://localhost'], {
          directAggregate: (...parts) => registrations.get(registrationKey(...parts)),
        });
        const request = (url: string, init: RequestInit) => Promise.resolve(app.request(url, init));
        const auth = await loginServerOwner(f.store.root, 'http://localhost', request);
        const runtime = randomUUID();
        const foreign = await loginServerOwner(f.store.root, 'http://localhost', request);
        const client = (authCookie: string) =>
          `xtea-auth:${createHash('sha256').update(authCookie.split('=')[1]!, 'ascii').digest('hex')}:${runtime}`;
        registrations.set(registrationKey(f.project, client(auth.cookie), f.fn.id), {
          owner,
          document: f.document,
          fn: f.fn,
        });
        registrations.set(registrationKey(other.project, client(foreign.cookie), other.fn.id), {
          owner: otherOwner,
          document: other.document,
          fn: other.fn,
        });
        const post = (
          suffix: string,
          data: unknown,
          attempt?: string,
          target = f,
          authCookie = auth.cookie,
        ) => {
          const cookie = authCookie + '; xtea-runtime=' + runtime;
          const path = `/api/projects/${target.project}/execute/${target.fn.id}/aggregate`;
          return app.request(path + suffix, {
            ...json(data, cookie),
            headers: {
              ...json(data, cookie).headers,
              origin: 'http://localhost',
              ...(attempt && { 'x-xtea-aggregate-attempt': attempt }),
            },
          });
        };
        const draft = f.draft(owner, 'fatal');
        draft.rows.forEach((row) => {
          row.operation = 'delete';
        });
        const start = randomUUID();
        const P = f.durable();
        const response = await post('/check', draft, start);
        expect(response.status, await response.clone().text()).toBe(200);
        const first = ownedAggregateWriteResponseSchema.parse(await response.json());
        if (first.kind !== 'removal-approval') throw Error('Expected typed approval');
        expect(first.rowNumber).toBe(1);
        const choice = ({ stepId, approvalId, revision }: typeof first, approve: boolean) => ({
          stepId,
          approvalId,
          revision,
          approve,
        });
        const A = f.pending();
        expect(A.marks.map(({ ID }) => ID)).toEqual([1, 2, 11]);
        expect(f.durable()).toEqual(P);
        expect(f.workspace.receipts).toHaveLength(0);
        const pathReply = '/check/approval';
        expect(
          (await post(pathReply, choice(first, true), undefined, f, foreign.cookie)).status,
        ).toBe(404);
        const otherDraft = other.draft(otherOwner, 'open');
        otherDraft.rows[0]!.operation = 'delete';
        const otherResponse = await post('/check', otherDraft, randomUUID(), other, foreign.cookie);
        expect(otherResponse.status).toBe(200);
        const otherApproval = ownedAggregateWriteResponseSchema.parse(await otherResponse.json());
        if (otherApproval.kind !== 'removal-approval')
          throw Error('Expected foreign owner to be waiting');
        const otherPending = other.pending();
        const otherDurable = other.durable();
        expect(
          (await post(pathReply, choice(first, true), undefined, other, foreign.cookie)).status,
        ).toBe(409);
        expect((await post(pathReply, choice(otherApproval, true))).status).toBe(409);
        expect(other.pending()).toEqual(otherPending);
        expect(other.durable()).toEqual(otherDurable);
        other.workspace.expireWait();
        expect(
          (await post(pathReply, choice(otherApproval, true), undefined, other, foreign.cookie))
            .status,
        ).toBe(409);
        expect(other.pending()).toEqual(otherPending);
        expect(other.durable()).toEqual(otherDurable);
        expect(other.workspace.receipts).toHaveLength(0);
        f.authority.approval = false;
        expect((await post(pathReply, choice(first, true))).status).toBe(401);
        f.authority.approval = true;
        expect(
          (await post(pathReply, { ...choice(first, true), revision: '0'.repeat(64) })).status,
        ).toBe(409);
        expect((await post(pathReply, { ...choice(first, true), draft })).status).toBe(422);
        expect(() =>
          owner.run(
            'check',
            randomUUID(),
            new Proxy(draft, {
              get() {
                throw Error('input inspected');
              },
            }),
          ),
        ).toThrow('操作を続行できません');
        expect(f.pending()).toEqual(A);
        expect(await (await post('/check', draft, start)).json()).toEqual(first);
        const next = await post(pathReply, choice(first, true));
        expect(next.status, await next.clone().text()).toBe(200);
        const second = ownedAggregateWriteResponseSchema.parse(await next.json());
        if (second.kind !== 'removal-approval')
          throw Error('Expected a second approval: ' + JSON.stringify(second));
        expect(second.approvalId).not.toBe(first.approvalId);
        expect(second.rowNumber).toBe(2);
        const published = f.durable();
        const B = f.pending();
        expect(published.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 21]);
        expect(B.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 12, 21]);
        expect(published.detail).toEqual(P.detail);
        for (const [view, ids] of [
          [published, [11, 21]],
          [B, [11, 21, 12]],
        ] as const) {
          expect(view.audit).toEqual([
            ...P.audit,
            ...ids.map((id) =>
              expect.objectContaining({
                operation: 'operator-insert',
                after_json: expect.stringContaining(`"ID":"${id}"`),
              }),
            ),
          ]);
          expect(view.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK')).toEqual(
            P.versions,
          );
          expect(view.versions.filter(({ table_id }) => table_id === 'ACTION_MARK')).toEqual(
            [...ids].sort().map((id) => ({
              table_id: 'ACTION_MARK',
              record_key: `["${id}"]`,
              token: expect.any(String),
            })),
          );
        }
        expect((await post(pathReply, choice(first, false))).status).toBe(409);
        expect((await post('/check', draft, randomUUID())).status).toBe(409);
        expect(f.pending()).toEqual(B);
        const completion = await post(pathReply, choice(second, approve));
        expect(completion.status, await completion.clone().text()).toBe(200);
        expect(await completion.json()).toMatchObject({
          kind: 'closed',
          result: { RETURN_CODE: '99', BD1: 'ran', BD2: 'ran', CHECKS: approve ? 2 : 1 },
        });
        expect(f.durable()).toEqual(published);
        expect(f.pending()).toEqual(approve ? published : B);
        if (approve) expect(f.rewound()?.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 12, 21, 22]);
        else expect(f.rewound()).toBeUndefined();
        expect(f.workspace.receipts.map(({ auditRows }) => auditRows)).toEqual([2]);
        expect((await post(pathReply, choice(second, approve))).status).toBe(409);
        expect((await post('/check', draft, randomUUID())).status).toBe(409);
      } finally {
        await other.dispose();
        await f.dispose();
      }
    });
