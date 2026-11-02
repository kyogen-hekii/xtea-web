import { expect, test } from './support/runtime-test';
import { mkdirSync, realpathSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executionFixture } from '../fixtures/execution';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled } from './support/settle';

test('S26 owner policy default-deny, durable edit, audit and browser-only external file delivery', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Host access boundary' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const folder = join(e2eDataRoot(), '.s26-fixture-' + project.id);
  mkdirSync(folder);
  try {
    writeFileSync(join(folder, 'browse.txt'), 'host file delivered to browser');
    const executable = realpathSync.native(process.execPath),
      fixture = resolve('tests/fixtures/host-program.mjs');
    const f = executionFixture('HostBrowser');
    f.root.name = '外部処理';
    f.root.scripts[0]!.text = `var output=session.executeProgram(${JSON.stringify(`${executable} ${fixture} browser`)});session.browseFile('https://example.test/manual');session.editFile(${JSON.stringify(join(folder, 'browse.txt'))});instance.returnMap.put('RETURN_MESSAGE',output || '外部処理は拒否されました。');`;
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
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect(page.getByRole('region', { name: '外部処理の通知とファイル' })).toContainText(
      'Host access denied:',
    );
    await expect(
      page.getByRole('status').filter({ hasText: '外部処理は拒否されました。' }),
    ).toBeVisible();
    const panel = page.locator('.host-access-panel');
    await panel.getByText('外部アクセス許可（所有者のみ）', { exact: true }).click();
    await expect(panel.getByLabel('起動プログラム（絶対パス・1行1件）')).toBeEnabled();
    await panel.getByLabel('起動プログラム（絶対パス・1行1件）').fill(executable);
    await panel
      .getByLabel('接続先（HTTP(S) origin / smtp://host:port・1行1件）')
      .fill('https://example.test');
    await panel.getByLabel('外部ファイルの許可フォルダ（絶対パス・1行1件）').fill(folder);
    await panel.getByRole('button', { name: '外部アクセス許可を保存', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('保存しました');
    await reloadSettled(page);
    await panel.getByText('外部アクセス許可（所有者のみ）', { exact: true }).click();
    await expect(panel.getByLabel('起動プログラム（絶対パス・1行1件）')).toHaveValue(executable);
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'first' })).toContainText('browser');
    await expect(
      page.getByRole('region', { name: '外部処理の通知とファイル' }).getByRole('link'),
    ).toHaveAttribute('href', 'https://example.test/manual');
    const download = page.waitForEvent('download');
    await page
      .getByRole('button', { name: '外部ファイルをダウンロード: browse.txt', exact: true })
      .click();
    expect(readFileSync((await (await download).path())!, 'utf8')).toBe(
      'host file delivered to browser',
    );
    await panel.getByRole('button', { name: '外部アクセス許可を再読込', exact: true }).click();
    await expect(panel.getByLabel('外部アクセス監査（最新100件）')).toContainText(
      'browser download',
    );
    await expect(panel.getByLabel('外部アクセス監査（最新100件）')).toContainText('"allowed": 0');
    await page.setViewportSize({ width: 390, height: 844 });
    await settled(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('S26 admitted runtime gets denial messages and inert downloads but cannot view or widen owner policy', async ({
  page,
  browser,
  baseURL,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Runtime host access' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const folder = join(e2eDataRoot(), '.s26-runtime-' + project.id);
  mkdirSync(folder);
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    writeFileSync(join(folder, '閲覧.txt'), 'runtime browser file');
    const f = executionFixture('RuntimeHost');
    f.root.name = '外部ファイルを閲覧';
    f.root.scripts[0]!.text = `session.executeProgram('ungranted-program');session.browseFile('https://example.test/runtime');session.editFile(${JSON.stringify(join(folder, '閲覧.txt'))});session.sendMail('from@example.test','to@example.test','','runtime denied','body');instance.returnMap.put('RETURN_MESSAGE','閲覧準備が完了しました。');`;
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
        await page.request.post(base + '/users', {
          data: {
            id: 'alice',
            name: 'Alice',
            employeeNumber: '',
            email: '',
            validFrom: '2020-01-01T00:00:00.000Z',
            validUntil: null,
            enabled: true,
            menuGrant: 'ALL',
            password: 'runtime password',
            confirmation: 'runtime password',
          },
        })
      ).status(),
    ).toBe(201);
    const user = await context.newPage();
    await user.goto('/');
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    expect((await context.request.get(base + '/host-access')).status()).toBe(403);
    expect(
      (
        await context.request.put(base + '/host-access', {
          headers: { Origin: new URL(baseURL!).origin },
          data: {
            revision: 0,
            policy: { programs: [], destinations: ['https://example.test'], folders: [folder] },
          },
        })
      ).status(),
    ).toBe(403);
    await expect(user.getByText('外部アクセス許可（所有者のみ）', { exact: true })).toHaveCount(0);
    await user.getByRole('button', { name: f.root.name }).click();
    const feedback = user.getByRole('region', { name: '外部処理の通知とファイル' });
    await expect(feedback).toContainText('Host access denied:');
    await expect(feedback).toContainText("Sending mail with subject 'runtime denied' failed.");
    await expect(user.getByRole('button', { name: /外部ファイルをダウンロード/ })).toHaveCount(0);
    expect(
      (
        await page.request.put(base + '/host-access', {
          data: {
            revision: 0,
            policy: { programs: [], destinations: ['https://example.test'], folders: [folder] },
          },
        })
      ).status(),
    ).toBe(200);
    await user.getByRole('button', { name: f.root.name }).click();
    const link = user.getByRole('button', {
      name: '外部ファイルをダウンロード: 閲覧.txt',
      exact: true,
    });
    await expect(link).toBeVisible();
    await expect(feedback.getByRole('link')).toHaveAttribute(
      'href',
      'https://example.test/runtime',
    );
    const download = user.waitForEvent('download');
    await link.click();
    const downloaded = await download;
    expect(downloaded.suggestedFilename()).toBe('閲覧.txt');
    expect(readFileSync((await downloaded.path())!, 'utf8')).toBe('runtime browser file');
  } finally {
    await context.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
