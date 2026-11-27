import { expect, test } from './support/owner-test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { businessSnapshot, committedRows } from './support/business-snapshot';
import { e2eDataRoot } from './support/data-root';
import { readRecords } from './support/read-records';
import { timerServer } from './support/timer-server';
import { workspaceRecordBrowser } from './support/workspace-record';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { join } from 'node:path';

for (const mode of ['owner', 'runtime', 'runtime-conflict'] as const)
  test(`${mode === 'owner' ? 'W1e' : 'W1h'} ${mode} direct record: BR prefix and private AR suffix`, async ({
    page,
  }) => {
    const server = await timerServer({ workspaceRoots: true, authorizeRetry: () => true });
    try {
      const { id, f, base, record, headers } = await workspaceRecordBrowser(
        page,
        server,
        true,
        mode !== 'owner',
      );
      using observer = new DatabaseSync(join(server.root, id, 'data.sqlite3'));
      const physical = quoteIdentifier(physicalTable(observer, f.document.id, f.table.id));
      const rows = () => observer.prepare(`SELECT ID,NOTE FROM ${physical} ORDER BY ID`).all();
      const receipts = () =>
        observer.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
      const before = receipts();
      const attempt = { ...headers, 'x-xtea-record-attempt': randomUUID() };
      const send = (extra = {}, ID = '1') =>
        page.request.post(base + '/execute/' + record.id + '/record', {
          headers: { ...attempt, ...extra },
          data: { ID },
        });
      const start = () =>
        page.request.post(base + '/execute/' + f.root.id + '/start', {
          headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        });
      let retry: Record<string, string> = {};
      if (mode === 'runtime-conflict') {
        expect(await (await start()).json()).toMatchObject({ status: 'completed' });
        observer.prepare(`UPDATE ${physical} SET NOTE=? WHERE ID=2`).run('peer');
        const response = await send();
        expect(response.status(), await response.text()).toBe(409);
        const conflict = await response.json();
        expect(conflict).toMatchObject({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
        });
        expect(await (await send()).json()).toEqual(conflict);
        expect(receipts()).toEqual(before);
        expect(rows()[1]?.NOTE).toBe('peer');
        observer.prepare(`UPDATE ${physical} SET NOTE=? WHERE ID=2`).run('seed 2');
        retry = {
          'x-xtea-record-checkpoint': conflict.checkpointId,
          'x-xtea-record-retry': randomUUID(),
        };
      }
      const response = await send(retry);
      expect(response.status(), await response.text()).toBe(200);
      const returned = await response.json();
      expect(returned).toMatchObject({ key: { ID: '1' } });
      expect(rows()).toEqual([
        { ID: 1, NOTE: 'seed 1' },
        { ID: 2, NOTE: 'prefix' },
        { ID: 3, NOTE: 'seed 3' },
      ]);
      expect(receipts()).toHaveLength(before.length + 1);
      expect(await (await send(retry)).json()).toEqual(returned);
      expect(receipts()).toHaveLength(before.length + 1);
      const probe = await start();
      expect(await probe.json()).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { NOTE: 'private suffix' },
      });
      if (mode === 'runtime') {
        const closed = await send({ 'x-xtea-record-attempt': randomUUID() }, '3');
        expect(await closed.json()).toMatchObject({ kind: 'closed', returnCode: '99' });
        expect(receipts()).toHaveLength(before.length + 1);
        expect(rows()[2]?.NOTE).toBe('seed 3');
      }
    } finally {
      await page.context().close();
      await server.close();
    }
  });

test('records reads support API-only contexts and report the response text on failure', async ({
  request,
}) => {
  expect(await readRecords(request, '/api/health')).toEqual({ status: 'ok' });
  const path = '/api/projects/does-not-exist/execute/Missing/records';
  const response = await request.get(path);
  expect(response.ok()).toBe(false);
  const text = await response.text();
  expect(text).not.toBe('');
  await expect(readRecords(request, path)).rejects.toThrow(
    `GET ${path} (${response.status()}): ${text}`,
  );
});

test('settled records reads wait for published page activity and preserve headers', async ({
  page,
}) => {
  const server = createServer(async (request, response) => {
    const pending = await page.evaluate(() => document.documentElement.dataset.xteaPending);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ pending, header: request.headers['x-test-records'] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing test server address');
    await page.setContent('<html data-xtea-pending="1"><body></body></html>');
    await page.evaluate(() => {
      setTimeout(() => {
        document.documentElement.dataset.xteaPending = '0';
      }, 200);
    });
    const url = `http://127.0.0.1:${address.port}/records?offset=0`;
    expect(
      await readRecords(page, url, { settle: true, headers: { 'X-Test-Records': 'tab' } }),
    ).toEqual({ pending: '0', header: 'tab' });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('committed rows resolve named tables in rowid order without audit, versions or pending writes', () => {
  const id = 'tf1-rows-' + randomUUID();
  const directory = resolve(e2eDataRoot(), id);
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(resolve(directory, 'data.sqlite3'));
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE xtea_table_bindings(document TEXT, table_id TEXT, physical TEXT, definition TEXT);
      CREATE TABLE "physical""first" (NAME TEXT);
      CREATE TABLE "physical second" (NAME TEXT);
      CREATE TABLE xtea_app_history(NOTE TEXT);
      CREATE TABLE xtea_app_versions(NOTE TEXT);
      INSERT INTO "physical""first" VALUES ('z'), ('a');
      INSERT INTO "physical second" VALUES ('other');
    `);
    const bind = db.prepare('INSERT INTO xtea_table_bindings VALUES (?, ?, ?, ?)');
    bind.run('DOC', 'First', 'physical"first', '{"attributes":{}}');
    bind.run('DOC', 'Second', 'physical second', '{"attributes":{}}');
    const tables = ['First', 'Second'];
    const before = committedRows(id, 'DOC', tables);
    expect(committedRows(id, 'DOC', tables, e2eDataRoot())).toEqual(before);
    expect(before.map((entry) => entry.table)).toEqual(tables);
    expect(before[0]!.rows.map((row) => row.NAME)).toEqual(['z', 'a']);
    expect(before[1]!.rows.map((row) => row.NAME)).toEqual(['other']);
    const full = businessSnapshot(id, 'DOC', tables);
    expect(full.map((entry) => entry[0])).toEqual([
      'physical"first',
      'physical second',
      'xtea_app_history',
      'xtea_app_versions',
    ]);
    db.exec(
      "INSERT INTO xtea_app_history VALUES ('audit'); INSERT INTO xtea_app_versions VALUES ('version')",
    );
    expect(committedRows(id, 'DOC', tables)).toEqual(before);
    expect(businessSnapshot(id, 'DOC', tables)).not.toEqual(full);
    db.exec(`BEGIN IMMEDIATE; INSERT INTO "physical""first" VALUES ('pending')`);
    expect(committedRows(id, 'DOC', tables)).toEqual(before);
    db.exec('COMMIT');
    expect(committedRows(id, 'DOC', tables)[0]!.rows.map((row) => row.NAME)).toEqual([
      'z',
      'a',
      'pending',
    ]);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
