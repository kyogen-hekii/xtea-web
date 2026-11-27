import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/owner-test';
import { concurrencyRecoveryFixture } from '../fixtures/concurrency-recovery';
import { executionFixture } from '../fixtures/execution';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { committedRows } from './support/business-snapshot';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { localOwner, loginOwner } from './support/owner-auth';
import { readRecords } from './support/read-records';

async function setup(page: Page, prefix: string) {
  const f = concurrencyRecoveryFixture(prefix);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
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
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: 'one', LABEL: 'initial' } },
      })
    ).ok(),
  ).toBe(true);
  const url = '/#/projects/' + project.id + '/run';
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Recovery owner' })).toBeVisible();
  return { f, base, url, id: project.id };
}
async function tabRequest(page: Page, url: string, method = 'GET', body?: unknown, headers = {}) {
  return page.evaluate(
    async ({ url, method, body, headers }) => {
      const response = await fetch(url, {
        method,
        headers: {
          ...headers,
          'content-type': 'application/json',
          'X-Xtea-Tab': sessionStorage.getItem('xtea-runtime-tab')!,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, data: await response.json() };
    },
    { url, method, body, headers },
  );
}

test('same-cookie and copied tabs cannot adopt another live owner; reload recovers without replaying commits', async ({
  page,
  context,
}) => {
  const { base, url, f } = await setup(page, 'BrowserOwners');
  await page.getByRole('button', { name: 'Recovery owner' }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const wait = page.getByRole('dialog', { name: 'Recovery wait', exact: true });
  await expect(wait).toBeVisible();
  const owner = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  const live = (await tabRequest(page, base + '/execute')).data.execution;
  await reloadSettled(page);
  await expect(wait).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'))).toBe(owner);
  expect((await tabRequest(page, base + '/execute')).data.execution.id).toBe(live.id);
  // window.open copies sessionStorage, unlike context.newPage: Web Locks must reject its copy.
  const popupEvent = page.waitForEvent('popup');
  await page.evaluate((url) => {
    window.open(url, '_blank');
  }, url);
  const copied = await popupEvent;
  await expect(copied.getByRole('button', { name: 'Recovery owner' })).toBeVisible();
  expect(await copied.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'))).not.toBe(owner);
  await expect(copied.getByRole('dialog', { name: 'Recovery wait', exact: true })).toHaveCount(0);
  expect((await tabRequest(copied, base + '/execute/runs/' + live.id)).status).toBe(404);
  expect((await tabRequest(copied, base + '/execute/runs/' + live.id, 'DELETE', {})).status).toBe(
    404,
  );
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByRole('button', { name: 'Recovery owner' })).toBeVisible();
  await expect(other.getByRole('dialog', { name: 'Recovery wait', exact: true })).toHaveCount(0);
  expect(
    (
      await tabRequest(other, base + '/execute/runs/' + live.id + '/reply', 'POST', {
        stepId: live.pending.stepId,
        values: {},
        cancel: false,
      })
    ).status,
  ).toBe(404);
  // Explicit expiry while this document is disconnected: no automatic new execution on reload.
  const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  expect(
    (
      await page.request.delete(base + '/execute/runs/' + live.id, {
        headers: { 'X-Xtea-Tab': tab! },
        data: {},
      })
    ).ok(),
  ).toBe(true);
  await reloadSettled(page);
  await expect(page.getByText(/前の処理は終了または期限切れです/)).toBeVisible();
  await expect(wait).toHaveCount(0);
  const rows = await readRecords(page, base + '/execute/' + f.child.id + '/records', {
    settle: true,
    headers: {
      'X-Xtea-Tab': (await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab')))!,
    },
  });
  expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['committed']);
  await copied.close();
  await other.close();
});

test('RV-O05-01: an Editor reload reserves its original tab before a copied tab opens the live execution', async ({
  page,
}) => {
  const { base, url } = await setup(page, 'EditorTabOwner');
  await page.getByRole('button', { name: 'Recovery owner' }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(page.getByRole('dialog', { name: 'Recovery wait', exact: true })).toBeVisible();
  const live = (await tabRequest(page, base + '/execute')).data.execution;
  const owner = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  await page
    .getByRole('dialog', { name: 'Recovery wait', exact: true })
    .getByRole('button', { name: '入力を保持して編集へ', exact: true })
    .click();
  await reloadSettled(page);
  await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeVisible();
  const popup = page.waitForEvent('popup');
  await page.evaluate((url) => {
    window.open(url, '_blank');
  }, url);
  const copied = await popup;
  try {
    await expect(copied.getByRole('button', { name: 'Recovery owner' })).toBeVisible();
    await expect(copied.getByRole('dialog', { name: 'Recovery wait', exact: true })).toHaveCount(0);
    expect(await copied.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'))).not.toBe(owner);
    expect((await tabRequest(copied, base + '/execute/runs/' + live.id)).status).toBe(404);
    expect((await tabRequest(copied, base + '/execute/runs/' + live.id, 'DELETE', {})).status).toBe(
      404,
    );
    expect(
      (
        await tabRequest(copied, base + '/execute/runs/' + live.id + '/reply', 'POST', {
          stepId: live.pending.stepId,
          values: {},
          cancel: false,
        })
      ).status,
    ).toBe(404);
    await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
    await settled(page);
    await expect(page.getByRole('dialog', { name: 'Recovery wait', exact: true })).toBeVisible();
    expect((await tabRequest(page, base + '/execute')).data.execution.id).toBe(live.id);
    await tabRequest(page, base + '/execute/runs/' + live.id, 'DELETE', {});
  } finally {
    await copied.close();
  }
});

for (const loseResponse of [false, true])
  test(`RV-O05-02: configured start survives restart and repeated reload without duplicate effects (lost response=${loseResponse})`, async ({
    browser,
  }) => {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    const port = address.port;
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    mkdirSync(resolve('.scratch'), { recursive: true });
    // The packaged owner CLI requires an isolated direct scratch child, never
    // the ER1 run root or a directory nested inside it.
    const root = mkdtempSync(join(resolve('.scratch'), 'xtea-start-recovery-'));
    expect(resolve(root)).not.toBe(resolve(e2eDataRoot()));
    const origin = 'http://127.0.0.1:' + port;
    const ownerId = 'restart-owner';
    const password = randomBytes(32).toString('base64url');
    const context = await browser.newContext({
      baseURL: origin,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: origin },
    });
    const page = await context.newPage();
    const launch = () =>
      spawn(process.execPath, [resolve('dist/server/index.mjs')], {
        env: { ...process.env, XTEA_PORT: String(port), XTEA_DATA_DIR: root },
        stdio: 'ignore',
      });
    let server = launch();
    const stop = async () => {
      if (server.exitCode !== null || server.signalCode !== null) return;
      const stopped = new Promise<void>((resolve) => server.once('exit', () => resolve()));
      server.kill('SIGKILL');
      await stopped;
    };
    const ready = async () => {
      await expect
        .poll(async () => {
          try {
            return (await page.request.get(origin + '/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    };
    try {
      await ready();
      await localOwner(root, 'setup', ownerId, password);
      await loginOwner(page.request, origin, ownerId, password);
      expect(
        (await (await page.request.get(origin + '/api/auth/session')).json()).authenticated,
      ).toBe(true);
      const f = executionFixture('UncertainStartup');
      f.document.attributes.WebStartFunction = f.root.id;
      f.root.scripts[0]!.text = `
        var read=instance.createTableOperator('Select','${f.table.id}'); read.addKeyValue('ID',1); read.next();
        var update=instance.createTableOperator('Update','${f.table.id}'); update.addKeyValue('ID',1);
        update.setValueOf('COUNT',Number(read.getValueOf('COUNT'))+1); update.execute(); instance.commit();
        var input=session.getInputDialog(); input.request('Uncertain startup wait');
      `;
      const { project } = await (
        await page.request.post(origin + '/api/projects', { data: { name: 'Startup recovery' } })
      ).json();
      const base = origin + '/api/projects/' + project.id;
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
          await page.request.post(base + '/execute/' + f.document.id + '_Edit/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { ID: '1', COUNT: '0' } },
          })
        ).ok(),
      ).toBe(true);
      const count = () =>
        committedRows(project.id, f.document.id, [f.table.id], root)[0]!.rows[0]!.COUNT;
      let starts = 0;
      page.on('request', (request) => {
        if (request.url().endsWith('/start')) starts++;
      });
      let lost!: () => void;
      const responseLost = new Promise<void>((resolve) => {
        lost = resolve;
      });
      if (loseResponse)
        await page.route(
          '**/execute/*/start',
          async (route) => {
            await route.fetch();
            await route.abort('failed');
            lost();
          },
          { times: 1 },
        );
      await page.goto(origin + '/#/projects/' + project.id + '/run');
      if (loseResponse) await responseLost;
      else
        await expect(
          page.getByRole('dialog', { name: 'Uncertain startup wait', exact: true }),
        ).toBeVisible();
      expect(count()).toBe(1);
      await stop();
      server = launch();
      await ready();
      expect(
        (await (await page.request.get(origin + '/api/auth/session')).json()).authenticated,
      ).toBe(false);
      await loginOwner(page.request, origin, ownerId, password);
      for (let reload = 0; reload < 3; reload++) {
        await reloadSettled(page);
        await expect(
          page
            .getByText(/前の処理は終了または期限切れです/)
            .or(page.getByRole('dialog', { name: 'Uncertain startup wait', exact: true })),
        ).toBeVisible();
        expect(count()).toBe(1);
        expect(starts).toBe(1);
        await expect(page.getByText(/前の処理は終了または期限切れです/)).toBeVisible();
        await expect(page.getByRole('button', { name: '処理を開始', exact: true })).toBeEnabled();
        await expect(
          page.getByRole('button', { name: '保存状況を確認して新規実行を許可', exact: true }),
        ).toHaveCount(0);
      }
      // As on main, only this explicit start may create a new request and effect.
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      await expect(
        page.getByRole('dialog', { name: 'Uncertain startup wait', exact: true }),
      ).toBeVisible();
      expect(count()).toBe(2);
      expect(starts).toBe(2);
    } finally {
      await context.close();
      await stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('two browser editors see optimistic update/delete conflicts and reload the committed winner', async ({
  page,
  context,
}) => {
  const { base, url, f } = await setup(page, 'BrowserConflicts');
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.getByRole('button', { name: 'Recovery owner' })).toBeVisible();
  const path = base + '/execute/' + f.form.id;
  const a = (await tabRequest(page, path + '/record', 'POST', { ID: 'one' })).data;
  const b = (await tabRequest(other, path + '/record', 'POST', { ID: 'one' })).data;
  const write = {
    definitionRevision: 1,
    key: { ID: 'one' },
    revision: a.revision,
    values: { LABEL: 'committed winner' },
  };
  expect(
    (await tabRequest(page, path + '/records', 'PUT', write, recordSeedHeaders())).status,
  ).toBe(200);
  for (const method of ['PUT', 'DELETE']) {
    const headers = recordSeedHeaders();
    const input = { ...write, revision: b.revision, values: { LABEL: 'stale loser' } };
    const request = () => tabRequest(other, path + '/records', method, input, headers);
    const stale = await request();
    expect(stale.status).toBe(409);
    expect(stale.data.error).toMatch(/変更|更新/);
    const { checkpointId } = stale.data;
    expect(stale.data.kind).toBe('checkpoint-conflict');
    expect(checkpointId).toEqual(expect.any(String));
    const cancel = { attemptId: headers['X-Xtea-Record-Attempt'], checkpointId };
    expect((await tabRequest(page, path + '/record/cancel', 'POST', cancel)).status).toBe(404);
    expect(
      (
        await tabRequest(other, path + '/record/cancel', 'POST', {
          ...cancel,
          checkpointId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(404);
    expect(await request()).toEqual(stale);
    expect(await tabRequest(other, path + '/record/cancel', 'POST', cancel)).toEqual({
      status: 200,
      data: { cancelled: true },
    });
    expect(await request()).toEqual(stale);
  }
  await reloadSettled(other);
  await expect(other.getByText('committed winner', { exact: true })).toBeVisible();
  await expect(other.getByText('stale loser', { exact: true })).toHaveCount(0);
  // A lost reply can be retried using the same step, never with altered content.
  await page.getByRole('button', { name: 'Recovery owner' }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(page.getByRole('dialog', { name: 'Recovery wait', exact: true })).toBeVisible();
  const state = (await tabRequest(page, base + '/execute')).data.execution;
  const reply = { stepId: state.pending.stepId, values: { '0': 'answer' }, cancel: false };
  const first = await tabRequest(
    page,
    base + '/execute/runs/' + state.id + '/reply',
    'POST',
    reply,
  );
  expect(first.data.status, first.data.error).toBe('completed');
  expect(
    await tabRequest(page, base + '/execute/runs/' + state.id + '/reply', 'POST', reply),
  ).toEqual(first);
  expect(
    (
      await tabRequest(page, base + '/execute/runs/' + state.id + '/reply', 'POST', {
        ...reply,
        values: { '0': 'different' },
      })
    ).status,
  ).toBe(409);
  await other.close();
});
