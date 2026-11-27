import { expect, test } from './support/owner-test';
import { startTlsBrowserServer } from './support/tls-server';

test('S12 CP4 two independent TLS browsers log in concurrently with Secure cookies and separate logout', async ({
  browser,
}) => {
  const server = await startTlsBrowserServer();
  const contexts = await Promise.all(
    [1, 2].map(() =>
      browser.newContext({
        baseURL: server.origin,
        extraHTTPHeaders: { Origin: server.origin },
        ignoreHTTPSErrors: true,
        storageState: { cookies: [], origins: [] },
      }),
    ),
  );
  try {
    const pages = await Promise.all(contexts.map((context) => context.newPage()));
    await Promise.all(
      pages.map(async (page) => {
        await page.goto(server.origin);
        await expect(page.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
        await page.getByLabel('所有者ID').fill('tls-owner');
        await page.getByLabel('パスワード', { exact: true }).fill(server.password);
      }),
    );
    await Promise.all(
      pages.map((page) => page.getByRole('button', { name: 'ログイン', exact: true }).click()),
    );
    for (const page of pages)
      await expect(page.getByText('所有者: tls-owner', { exact: true })).toBeVisible();
    const cookies = await Promise.all(
      contexts.map(async (context) =>
        (await context.cookies()).find((cookie) => cookie.name === 'xtea-auth')!,
      ),
    );
    expect(cookies[0]!.value).not.toBe(cookies[1]!.value);
    for (const cookie of cookies) {
      expect(cookie.secure).toBe(true);
      expect(cookie.httpOnly).toBe(true);
      expect(cookie.sameSite).toBe('Strict');
    }
    const rejected = await contexts[0]!.request.get(server.origin + '/api/projects', {
      headers: { origin: 'https://evil.test' },
    });
    expect(rejected.status()).toBe(403);
    for (const route of ['/api/auth/setup', '/api/auth/recover'])
      expect(
        (
          await contexts[0]!.request.post(server.origin + route, {
            headers: { origin: server.origin },
            data: {},
          })
        ).status(),
      ).toBe(404);
    await pages[0]!.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(pages[0]!.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    expect(
      (
        await (
          await contexts[1]!.request.get(server.origin + '/api/auth/session', {
            headers: { origin: server.origin },
          })
        ).json()
      ).authenticated,
    ).toBe(true);
  } finally {
    for (const context of contexts) await context.close();
    await server.close();
  }
});
