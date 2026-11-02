import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { standaloneHostFixture } from './support/host-feedback';
import { reloadSettled, settled } from './support/settle';

for (const imported of [false, true]) {
  test(`S26 standalone ${imported ? 'imported' : 'authored'} LoginScript and stateless rules deliver without a common execution for owner and runtime`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = await standaloneHostFixture(page, imported);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      let starts = 0;
      page.on('request', (request) => {
        if (/\/execute\/[^/]+\/start$/.test(new URL(request.url()).pathname)) starts++;
      });
      await page.goto('/#/projects/' + f.id + '/run');
      const panel = page.getByRole('region', { name: '外部処理の通知とファイル' });
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('status')).toHaveCount(2);
      await expect(panel).toContainText(
        "Sending mail with subject 'standalone mail failure' failed.",
      );
      await expect(panel.getByRole('link')).toHaveAttribute('href', 'https://example.test/login');
      const download = page.waitForEvent('download');
      await panel.getByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' }).click();
      const received = await download;
      expect(received.suggestedFilename()).toBe('通知.txt');
      expect(readFileSync((await received.path())!, 'utf8')).toBe('standalone browser bytes');
      await expect(panel.getByRole('listitem')).toHaveCount(4);
      await panel
        .getByRole('listitem')
        .filter({ hasText: 'https://example.test/login' })
        .getByRole('button', { name: 'この通知を確認済みにする' })
        .click();
      await expect(panel.getByRole('listitem')).toHaveCount(3);
      await reloadSettled(page);
      await expect(panel.getByRole('listitem')).toHaveCount(3);
      expect(starts).toBe(0);
      // Use the real stateless endpoint with the primary tab's authenticated API
      // client. The following reload observes its retained feedback, not a replay.
      const records = await page.request.get(f.base + '/execute/StandaloneBrowser_List/records');
      expect(records.ok()).toBe(true);
      await reloadSettled(page);
      await expect(panel).toContainText(
        "Sending mail with subject 'stateless rule failure' failed.",
      );
      await expect(panel.getByRole('link', { name: 'https://example.test/rule' })).toBeVisible();
      expect(starts).toBe(0);
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );

      const user = await context.newPage();
      user.on('request', (request) => {
        if (/\/execute\/[^/]+\/start$/.test(new URL(request.url()).pathname)) starts++;
      });
      await user.goto('/');
      await user.getByRole('button', { name: '利用者としてログイン' }).click();
      await user.getByLabel('プロジェクトID').fill(f.id);
      await user.getByLabel('利用者ID').fill('alice');
      await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
      await user.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      const runtimePanel = user.getByRole('region', { name: '外部処理の通知とファイル' });
      await expect(runtimePanel.getByRole('listitem')).toHaveCount(4);
      await expect(runtimePanel).toContainText('Host access denied:');
      const runtimeDownload = user.waitForEvent('download');
      await runtimePanel
        .getByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' })
        .click();
      expect(readFileSync((await (await runtimeDownload).path())!, 'utf8')).toBe(
        'standalone browser bytes',
      );
      const tab = await user.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
      const auth = await (
        await context.request.get('/api/auth/session', {
          headers: { Origin: new URL(baseURL!).origin },
        })
      ).json();
      const response = await context.request.get(
        f.base + '/execute/StandaloneBrowser_List/records',
        {
          headers: {
            Origin: new URL(baseURL!).origin,
            'X-Xtea-Tab': tab!,
            'X-Xtea-Runtime-Lifetime': auth.runtimeLifetime,
          },
        },
      );
      expect(response.ok()).toBe(true);
      await reloadSettled(user);
      await expect(runtimePanel).toContainText(
        "Sending mail with subject 'stateless rule failure' failed.",
      );
      expect(starts).toBe(0);
      await user.getByRole('button', { name: 'セッションを終了', exact: true }).click();
      await expect(runtimePanel).toHaveCount(0);
      await settled(user);
      expect(starts).toBe(0);
    } finally {
      await context.close();
      f.cleanup();
    }
  });
}

for (const role of ['owner', 'runtime'] as const) {
  test(`S26 C5 ${role}: confirmed session end and reopen retire a held file body but permit new-session delivery`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = await standaloneHostFixture(page, false);
    const context =
      role === 'runtime'
        ? await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
        : undefined;
    const user = context ? await context.newPage() : page;
    try {
      if (role === 'owner') await user.goto('/#/projects/' + f.id + '/run');
      else {
        await user.goto('/');
        await user.getByRole('button', { name: '利用者としてログイン' }).click();
        await user.getByLabel('プロジェクトID').fill(f.id);
        await user.getByLabel('利用者ID').fill('alice');
        await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
        await user.getByRole('button', { name: 'ログイン', exact: true }).click();
        await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      }
      const panel = user.getByRole('region', { name: '外部処理の通知とファイル' });
      const file = panel.getByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' });
      await expect(file).toBeEnabled();
      await settled(user);
      // Hold the actual response body, not the request/headers. The synthetic
      // stream deliberately ignores abort so the final delivery fence is tested.
      const hold = await user.evaluateHandle(() => {
        const native = window.fetch;
        let release!: () => void;
        const state = { reading: false, aborted: false, objects: 0, release: () => release() };
        let held = false;
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          state.objects++;
          return create(blob);
        };
        window.fetch = async (input, init) => {
          const response = await native(input, init);
          if (
            held ||
            !String(input).includes('/host-feedback/') ||
            !String(input).endsWith('/download')
          )
            return response;
          held = true;
          const bytes = await response.arrayBuffer();
          const signal = init?.signal;
          signal?.addEventListener(
            'abort',
            () => {
              state.aborted = true;
            },
            { once: true },
          );
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              release = () => {
                controller.enqueue(new Uint8Array(bytes));
                controller.close();
              };
            },
          });
          const pending = new Response(body, {
            status: response.status,
            headers: response.headers,
          });
          const blob = pending.blob.bind(pending);
          pending.blob = () => {
            state.reading = true;
            return blob();
          };
          return pending;
        };
        return state;
      });
      let downloads = 0,
        ends = 0;
      user.on('request', (request) => {
        if (
          request.method() === 'DELETE' &&
          new URL(request.url()).pathname === f.base + '/execute/session'
        )
          ends++;
      });
      user.on('download', () => {
        downloads++;
      });
      await file.click();
      await expect.poll(() => hold.evaluate((state) => state.reading)).toBe(true);
      // The held body keeps activity pending. Pointer controls intentionally end
      // and reopen the session before it is released; no settle/key helper here.
      // Activate twice in the same browser turn: reservation cannot depend on
      // a later disabled-button render. Both roles must send exactly one DELETE.
      await user
        .getByRole('button', { name: 'セッションを終了', exact: true })
        .evaluate((button: HTMLButtonElement) => {
          button.click();
          button.click();
        });
      await expect(
        user.getByRole('heading', { name: 'セッションを終了しました', exact: true }),
      ).toBeVisible();
      await expect.poll(() => hold.evaluate((state) => state.aborted)).toBe(true);
      await user.getByRole('button', { name: 'アプリを開く', exact: true }).click();
      await expect(
        user.getByRole('button', { name: 'セッションを終了', exact: true }),
      ).toBeVisible();
      await hold.evaluate((state) => state.release());
      await settled(user);
      expect(downloads).toBe(0);
      expect(await hold.evaluate((state) => state.objects)).toBe(0);
      // The replacement logical session's LoginScript produces fresh entries;
      // retirement must not poison the authentication lifetime or new files.
      await expect(file).toBeEnabled();
      const fresh = user.waitForEvent('download');
      await file.click();
      expect(readFileSync((await (await fresh).path())!, 'utf8')).toBe('standalone browser bytes');
      await settled(user);
      expect(downloads).toBe(1);
      expect(ends).toBe(1);
      await hold.dispose();
    } finally {
      if (context) {
        const headers = { Origin: new URL(baseURL!).origin };
        const auth = await (await context.request.get('/api/auth/session', { headers })).json();
        if (auth.authenticated)
          expect(
            (
              await context.request.post('/api/auth/logout', {
                headers: { ...headers, 'X-Xtea-Runtime-Lifetime': auth.runtimeLifetime },
                data: {},
              })
            ).ok(),
          ).toBe(true);
        await context.close();
      }
      f.cleanup();
    }
  });
}

test('S26 failed standalone bootstrap still shows its queued external failure notices and files', async ({
  page,
}) => {
  const f = await standaloneHostFixture(page, false, true);
  try {
    await page.goto('/#/projects/' + f.id + '/run');
    const panel = page.getByRole('region', { name: '外部処理の通知とファイル' });
    await expect(panel).toContainText(
      "Sending mail with subject 'standalone mail failure' failed.",
    );
    await expect(
      page.getByRole('alert').filter({ hasText: 'bootstrap deliberately failed' }),
    ).toBeVisible();
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: '外部ファイルをダウンロード: 通知.txt' }).click();
    expect(readFileSync((await (await download).path())!, 'utf8')).toBe('standalone browser bytes');
  } finally {
    f.cleanup();
  }
});
