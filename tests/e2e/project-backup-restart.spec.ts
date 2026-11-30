import { recordSeedHeaders } from './support/record-seed';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './support/runtime-test';
import { e2eDataRoot } from './support/data-root';
import { loginOwner } from './support/owner-auth';
import { restartServer } from './support/restart-server';
import { chooseFiles, reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';
import { reportFixture } from '../fixtures/report-pdf';
import { inspectPdf } from '../fixtures/pdf-inspection';

// Runs on Windows in acceptance; deliberately remains runnable on Mac, whose
// success must be recorded separately by the O06 operator, not inferred here.
test('G07.4 alternate-root restore survives a real server process restart, then browser design edit, data entry and PDF', async ({
  page: source,
  browser,
}) => {
  const f = reportFixture('RestoredProcess');
  f.root.scripts[0]!.text = `instance.parmMap.put('KEY','after');instance.callFunction('${f.report.id}');`;
  f.document.menus[0]!.functions = [f.edit.id, f.root.id];
  const created = await source.request.post('/api/projects', { data: { name: 'Restart source' } });
  expect(created.status()).toBe(201);
  const id = (await created.json()).project.id;
  const base = '/api/projects/' + id;
  expect(
    (
      await source.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await source.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await source.request.post(base + '/execute/' + f.edit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { KEY: 'before', TITLE: 'Before backup' } },
      })
    ).ok(),
  ).toBe(true);
  const before = await (await source.request.get(base + '/application')).json();
  const backup = await source.request.get(base + '/backup');
  expect(backup.ok()).toBe(true);
  const bytes = await backup.body();
  const owner = 'restore-owner',
    password = randomBytes(32).toString('base64url');
  const server = await restartServer(owner, password);
  expect(resolve(server.root)).not.toBe(resolve(e2eDataRoot()));
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({
      baseURL: server.origin,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: server.origin },
    });
    let page = await context.newPage();
    await server.ready(page.request);
    await loginOwner(page.request, server.origin, owner, password);
    await page.goto(server.origin + '/#/');
    await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
    await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
      name: 'restart.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await expect(page.getByRole('region', { name: '復元の検証結果' })).toBeVisible();
    await page.getByLabel('新しいプロジェクトに復元することを確認しました').check();
    await page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true }).click();
    await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
    const restored = page.url().split('/').at(-1)!;
    expect(restored).not.toBe(id);
    const target = '/api/projects/' + restored;
    expect(await (await page.request.get(target + '/application')).json()).toEqual(before);
    expect(existsSync(resolve(server.root, restored, 'data.sqlite3'))).toBe(true);
    // Stop and await the OS child's exit, then spawn a NEW PID on the restored
    // root. Not new ProjectStore/createApp, a page reload or a watch restart.
    const oldPid = server.pid();
    expect(oldPid).toBeGreaterThan(0);
    // Finish the restore landing page's reads before killing their server. Keep the
    // cookie jar to test the old login, but don't reuse the old SPA's project state.
    await settled(page);
    await page.close();
    await server.restart();
    expect(server.pid()).toBeGreaterThan(0);
    expect(server.pid()).not.toBe(oldPid);
    await server.ready(context.request);
    expect((await (await context.request.get('/api/auth/session')).json()).authenticated).toBe(
      false,
    );
    await loginOwner(context.request, server.origin, owner, password);
    page = await context.newPage();
    await page.goto(server.origin + '/#/projects/' + restored + '/editor');
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.root.id) })
      .click();
    await page.getByLabel('機能名', { exact: true }).fill('Design after real restart');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    await reloadSettled(page);
    await expect(page.getByLabel('機能名', { exact: true })).toHaveValue(
      'Design after real restart',
    );
    const design = await (await page.request.get(target + '/application')).json();
    expect(design.revision).toBe(2);
    expect(design.activeRevision).toBe(1);
    expect(
      design.definition.documents[0].functions.find((fn: { id: string }) => fn.id === f.root.id)
        .name,
    ).toBe('Design after real restart');
    await page.goto(server.origin + '/#/projects/' + restored + '/run');
    await page.getByRole('button', { name: new RegExp(f.edit.id) }).click();
    await expect(page.getByRole('cell', { name: 'Before backup', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '新規登録', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Key', { exact: true }).fill('after');
    await dialog.getByLabel('Title', { exact: true }).fill('Entered after restart');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole('cell', { name: 'Entered after restart', exact: true }),
    ).toBeVisible();
    await reloadSettled(page);
    // A finished run reload opens the default function, not the former picker.
    await page.getByRole('button', { name: new RegExp(f.edit.id) }).click();
    await expect(
      page.getByRole('cell', { name: 'Entered after restart', exact: true }),
    ).toBeVisible();
    const rows = await readRecords(page, target + '/execute/' + f.edit.id + '/records', {
      settle: true,
    });
    expect(
      rows.records
        .map((row: { values: Record<string, string> }) => row.values[f.table.id + '.TITLE'])
        .sort(),
    ).toEqual(['Before backup', 'Entered after restart']);
    await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloading = page.waitForEvent('download');
    await link.click();
    const pdf = await inspectPdf(readFileSync((await (await downloading).path())!));
    expect(pdf.text).toContain('Entered after restart');
    expect(pdf.sizes).toEqual([{ width: 595, height: 420 }]);
    await settled(page);
    // The source project/root stays independent, including design and data.
    expect(await (await source.request.get(base + '/application')).json()).toEqual(before);
    expect(
      (await readRecords(source, base + '/execute/' + f.edit.id + '/records')).records,
    ).toHaveLength(1);
  } finally {
    try {
      await context?.close();
    } finally {
      await server.close();
    }
  }
  expect(existsSync(server.root)).toBe(false);
});
