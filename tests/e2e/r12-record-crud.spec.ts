import { test, expect } from './support/runtime-test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from '@xtea/storage';
import { createApp } from '../../apps/server/src/app';
import { syncRecordFixture } from '../fixtures/sync-record-owner';
import { r12CrudFixture } from '../fixtures/r12-record-crud';
import { reloadSettled } from './support/settle';
import { readRecords } from './support/read-records';
import { timerServer } from './support/timer-server';
import { workspaceRecordBrowser } from './support/workspace-record';
import { recordSeedHeaders } from './support/record-seed';
import { browserJson } from './support/browser-json';
import { withoutForcedWorkspaceHost } from './support/without-forced-workspace-host';
import { DatabaseSync } from 'node:sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';

for (const runtime of [false, true])
  for (const method of ['POST', 'PUT', 'DELETE'] as const) {
    test(`${runtime ? 'W1h runtime' : 'W1e owner'} direct XF200 ${method} on the real workspace fences conflict and retries once`, async ({
      page,
    }) => {
      const server = await timerServer({ workspaceRoots: true, authorizeRetry: () => true });
      try {
        const { id, f, base, records, headers, revisions } = await workspaceRecordBrowser(
          page,
          server,
          false,
          runtime,
        );
        const probe = await page.request.post(base + '/execute/' + f.root.id + '/start', {
          headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        });
        expect(await probe.json()).toMatchObject({ status: 'completed' });
        using db = new DatabaseSync(join(server.root, id, 'data.sqlite3'));
        const physical = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
        const rows = () => db.prepare(`SELECT ID,NOTE FROM ${physical} ORDER BY ID`).all();
        const receipts = () =>
          db.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
        const before = receipts();
        const input = {
          definitionRevision: 1,
          ...(method === 'POST' ? {} : { key: { ID: '1' }, revision: revisions.get('1') }),
          values:
            method === 'POST'
              ? { ID: '4', COUNT: '1', NOTE: 'created' }
              : method === 'PUT'
                ? { NOTE: 'changed' }
                : {},
        };
        const attempt = { ...headers, 'x-xtea-record-attempt': randomUUID() };
        const send = (extra = {}) =>
          page.request.fetch(records, { method, headers: { ...attempt, ...extra }, data: input });
        db.exec(`UPDATE ${physical} SET NOTE='peer' WHERE ID=3`);
        const committed = rows();
        await page.goto(server.origin + '/api/health');
        const first = await browserJson(page, records, method, attempt, input);
        const wire = await first.request().allHeaders();
        expect(wire['x-xtea-record-attempt']).toBe(attempt['x-xtea-record-attempt']);
        expect(wire['x-xtea-record-attempt']).toMatch(/^[\da-f-]{36}$/i);
        expect(wire['x-xtea-record-retry']).toBeUndefined();
        expect(first.status(), await first.text()).toBe(409);
        const conflict = await first.json();
        expect(conflict).toMatchObject({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
        });
        expect(await (await send()).json()).toEqual(conflict);
        expect(rows()).toEqual(committed);
        expect(receipts()).toEqual(before);
        db.exec(`UPDATE ${physical} SET NOTE='seed 3' WHERE ID=3`);
        const retry = {
          'x-xtea-record-checkpoint': conflict.checkpointId,
          'x-xtea-record-retry': randomUUID(),
        };
        const done = await send(retry);
        expect(done.status(), await done.text()).toBe(method === 'POST' ? 201 : 200);
        expect(await (await send(retry)).json()).toEqual(await done.json());
        expect(receipts()).toHaveLength(before.length + 1);
        const selected = rows().find(({ ID }) => ID === (method === 'POST' ? 4 : 1));
        expect(selected?.NOTE).toBe(
          method === 'POST' ? 'created' : method === 'PUT' ? 'changed' : undefined,
        );
      } finally {
        await page.context().close();
        await server.close();
      }
    });
  }

for (const [method, mode] of [
  ['POST', 'normal'],
  ['PATCH', 'close'],
  ['DELETE', 'normal'],
] as const) {
  test(`5b direct ${method}: browser receives success only after settlement`, async ({
    page,
    baseURL,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'xtea-direct-record-browser-'));
    const store = new ProjectStore(dir);
    const f = syncRecordFixture(store, method !== 'POST', mode);
    const origin = new URL(baseURL!).origin;
    const app = withoutForcedWorkspaceHost(() =>
      createApp(store, [origin], {
        devSkipLogin: true,
        directRecord: (project, client, fn, authorize) =>
          project === f.project && fn === f.fn ? f.resolve(client, authorize) : undefined,
      }),
    );
    expect(store.sessionWorkspaceRootsEnabled).toBe(false);
    const path = `/api/projects/${f.project}/execute/${f.fn}/records`;
    const attempt = randomUUID();
    const uid = randomUUID();
    await page.route('**' + path, async (route) => {
      const incoming = route.request();
      const headers = new Headers(await incoming.allHeaders());
      headers.set('cookie', 'xtea-runtime=' + uid);
      const response = await app.request(incoming.url(), {
        method: incoming.method(),
        body: incoming.postData(),
        headers,
      });
      await route.fulfill({
        status: response.status,
        contentType: 'application/json',
        body: await response.text(),
      });
    });
    try {
      await page.goto('/api/health');
      const input = {
        definitionRevision: 1,
        ...(method === 'POST' ? {} : { key: f.existing.key, revision: f.existing.revision }),
        values:
          method === 'POST'
            ? { ID: '7', COUNT: '2', NOTE: 'created' }
            : method === 'PATCH'
              ? { NOTE: 'changed' }
              : {},
      };
      const send = (retry = false) =>
        page.evaluate(
          async ({ path, method, input, attempt, retry }) => {
            const response = await fetch(path, {
              method: method === 'POST' ? 'POST' : method === 'PATCH' ? 'PATCH' : 'DELETE',
              body: JSON.stringify(input),
              headers: {
                'Content-Type': 'application/json',
                'x-xtea-record-attempt': attempt,
                ...(retry ? { 'x-xtea-record-retry': '1' } : {}),
              },
            });
            return { saved: response.ok, status: response.status, body: await response.json() };
          },
          { path, method, input, attempt, retry },
        );
      const before = f.durable();
      f.workspace.conflicts.remaining = Number(mode === 'normal');
      const first = await send();
      expect(first).toEqual({
        saved: false,
        status: 409,
        body:
          mode === 'close'
            ? { kind: 'closed', error: expect.any(String), returnCode: '99' }
            : { kind: 'checkpoint-conflict', error: expect.any(String) },
      });
      expect(await send()).toEqual(first);
      expect(f.durable()).toEqual(before);
      if (mode === 'close') {
        expect(f.pending()).toEqual(before);
        expect(f.workspace.receipts).toEqual([]);
      } else {
        expect(f.pending()).not.toEqual(before);
        f.permitRetry();
        const done = await send(true);
        expect(done).toEqual({
          saved: true,
          status: method === 'POST' ? 201 : 200,
          body:
            method === 'POST'
              ? { record: expect.objectContaining({ key: { ID: '7' } }) }
              : { deleted: true },
        });
        expect(f.durable()).toEqual(f.pending());
        expect(f.workspace.receipts).toHaveLength(1);
      }
    } finally {
      f.close();
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('R12 retained browser CRUD: add/cancel, correct rule and scale errors, query/edit, check, delete no/reload/yes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = r12CrudFixture('BrowserCrud');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R12 CRUD' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + f.seed.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { A: 'R', B: 'S', NAME: 'found' } },
      })
    ).ok(),
  ).toBe(true);
  const rows = async () =>
    (await readRecords(page, base + '/execute/' + f.form.id + '/records', { settle: true }))
      .records;
  const held = async () =>
    expect((await page.request.get(base + '/execute/' + f.form.id + '/records')).status()).toBe(
      409,
    );
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: /^CRUD単票/ }) });
  await dialog.getByLabel('番号', { exact: true }).fill('cancel');
  await dialog.getByLabel('名称', { exact: true }).fill('discarded');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(await rows()).toEqual([]);

  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  await dialog.getByLabel('番号', { exact: true }).fill('A');
  await dialog.getByLabel('名称', { exact: true }).fill('reject');
  await dialog.getByLabel('参照番号', { exact: true }).fill('R');
  await dialog.getByLabel('参照区分', { exact: true }).fill('S');
  await dialog.getByLabel('金額', { exact: true }).fill('1.234');
  await dialog.getByLabel('更新禁止値', { exact: true }).fill('server');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toContainText('名称を修正してください');
  await held();
  await reloadSettled(page);
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('名称', { exact: true }).fill('created');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toContainText('型・桁数');
  await expect(dialog.getByLabel('金額', { exact: true })).toHaveValue('1.234');
  await held();
  await dialog.getByLabel('金額', { exact: true }).fill('999999999999999999.99');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog).toContainText('まだ保存していません');
  await held();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // Reload restores the retained execution, not the former list component; once finished the list can reopen.
  await reloadSettled(page);
  await expect(page.getByRole('cell', { name: 'created', exact: true })).toBeVisible();
  expect((await rows())[0].values[f.table.id + '.EXACT']).toBe('999999999999999999.99');

  await page
    .getByRole('row')
    .filter({ hasText: 'created' })
    .getByRole('button', { name: '照会', exact: true })
    .click();
  await expect(dialog.getByLabel('名称', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('参照名称', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('参照名称', { exact: true }).locator('option:checked')).toHaveText(
    'found',
  );
  await dialog.getByRole('button', { name: '編集する', exact: true }).click();
  await expect(dialog.getByLabel('番号', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('更新禁止値', { exact: true })).toBeDisabled();
  await dialog.getByLabel('名称', { exact: true }).fill('not saved');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect((await rows())[0].values[f.table.id + '.LABEL']).toBe('created');
  await page
    .getByRole('row')
    .filter({ hasText: 'created' })
    .getByRole('button', { name: '編集', exact: true })
    .click();
  await dialog.getByLabel('名称', { exact: true }).fill('updated');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'updated', exact: true })).toBeVisible();

  await page
    .getByRole('row')
    .filter({ hasText: 'updated' })
    .getByRole('button', { name: '照会', exact: true })
    .click();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '削除の確認', exact: true });
  await expect(confirmation).toBeVisible();
  await held();
  await reloadSettled(page);
  await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
  await expect(dialog).toContainText('削除を取り消しました');
  await held();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'updated', exact: true })).toHaveCount(0);
  expect(await rows()).toEqual([]);
  expect(errors).toEqual([]);
});
