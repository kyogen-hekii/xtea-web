import { expect, test } from './support/owner-test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { reloadSettled } from './support/settle';

async function freePort() {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, '127.0.0.1', done));
  const address = socket.address();
  if (!address || typeof address === 'string') throw Error('No test port');
  await new Promise<void>((done) => socket.close(() => done()));
  return address.port;
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill();
  await exited;
}

test('explicit local dev mode skips login visibly, while the normal server stays protected', async ({
  browser,
  baseURL,
}) => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-dev-browser-'));
  const origin = `http://127.0.0.1:${await freePort()}`;
  const child = spawn(process.execPath, [resolve('dist/server/index.mjs'), '--dev-skip-login'], {
    env: {
      ...process.env,
      XTEA_DATA_DIR: root,
      XTEA_PORT: new URL(origin).port,
      XTEA_DEV_SKIP_LOGIN: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const empty = { cookies: [], origins: [] };
  const dev = await browser.newContext({
    baseURL: origin,
    storageState: empty,
    extraHTTPHeaders: {},
  });
  const normal = await browser.newContext({ baseURL, storageState: empty, extraHTTPHeaders: {} });
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await dev.request.get(origin + '/api/health')).status();
          } catch {
            return 0;
          }
        },
        { timeout: 15000 },
      )
      .toBe(200);
    expect(output).toContain('ログインを省略');
    const status = await (
      await dev.request.get(origin + '/api/auth/session', { headers: { Origin: origin } })
    ).json();
    expect(status).toMatchObject({
      authenticated: true,
      user: { id: 'dev-owner', role: 'owner' },
      devSkipLogin: true,
    });
    const page = await dev.newPage();
    await page.goto(origin);
    const banner = page
      .getByRole('status')
      .filter({ hasText: '開発モード: ログインを省略しています' });
    const heading = page.getByRole('heading', { name: '仕事のしくみを、ここから。' });
    await expect(banner).toBeVisible();
    await expect(heading).toBeVisible();
    await expect(page.getByRole('heading', { name: 'プロジェクト', level: 2 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'ログアウト' })).toHaveCount(0);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      const bannerBox = (await banner.boundingBox())!;
      const topbarBox = (await page.locator('.topbar').boundingBox())!;
      const headingBox = (await heading.boundingBox())!;
      expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(topbarBox.y + 1);
      expect(topbarBox.y + topbarBox.height).toBeLessThanOrEqual(headingBox.y + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '新規プロジェクト' });
    await dialog.getByLabel('プロジェクト名').fill('開発確認');
    await dialog.getByRole('button', { name: '作成する' }).click();
    await expect(page).toHaveURL(/#\/projects\//);
    await expect(banner).toBeVisible();
    await page.getByRole('link', { name: 'プロジェクト', exact: true }).click();
    await expect(page.getByText('開発確認', { exact: true })).toBeVisible();
    await reloadSettled(page);
    await expect(banner).toBeVisible();
    expect(existsSync(join(root, '.xtea-auth.sqlite3'))).toBe(false);
    const shared = await normal.newPage();
    await shared.goto(baseURL!);
    await expect(shared.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    await expect(shared.getByText('開発モード: ログインを省略しています')).toHaveCount(0);
    expect(
      (
        await normal.request.get(baseURL + '/api/projects', { headers: { Origin: baseURL! } })
      ).status(),
    ).toBe(401);
  } finally {
    await dev.close();
    await normal.close();
    await stop(child);
    rmSync(root, { recursive: true, force: true });
  }
});
