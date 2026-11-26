import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './support/runtime-test';
import { liveHostFixture } from './support/host-live-feedback';
import { pressKey, settled } from './support/settle';

for (const role of ['owner', 'runtime'] as const)
  for (const path of ['record', 'add', 'console'] as const) {
    test(`S26 RV01 ${role}: ${path} diagnostics and URLs use the shared presentation and survive close`, async ({
      page,
      browser,
      baseURL,
    }) => {
      const f = await liveHostFixture(page);
      async function exercise(user: Page) {
        if (role === 'owner') await user.goto('/#/projects/' + f.project.id + '/run');
        else {
          await user.goto('/');
          await user.getByRole('button', { name: '利用者としてログイン' }).click();
          await user.getByLabel('プロジェクトID').fill(f.project.id);
          await user.getByLabel('利用者ID').fill('alice');
          await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
          await user.getByRole('button', { name: 'ログイン', exact: true }).click();
          await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
        }
        const panel = user.getByRole('region', { name: '外部処理の通知とファイル' });
        if (path === 'record') {
          await user.getByRole('button', { name: new RegExp(f.record.name) }).click();
          await user.getByRole('button', { name: '新規登録', exact: true }).click();
          const record = user
            .getByRole('dialog')
            .filter({ has: user.getByRole('heading', { name: new RegExp('^' + f.record.name) }) });
          await expect(
            record.getByRole('region', { name: '外部処理の通知とファイル' }),
          ).toBeVisible();
          await expect(panel).toContainText("Sending mail with subject 'record failure' failed.");
          await expect(
            panel.getByRole('link', { name: 'https://example.test/record' }),
          ).toBeVisible();
          // The panel is a real React descendant of this Modal: F1 must reach
          // the same help control from both acknowledgement buttons and URLs.
          for (const control of [
            panel.getByRole('button', { name: 'この通知を確認済みにする' }).first(),
            panel.getByRole('link', { name: 'https://example.test/record' }),
          ]) {
            await pressKey(control, 'F1');
            await expect(record.locator('[data-runtime-help]')).toBeFocused();
          }
          await record.getByRole('button', { name: 'キャンセル', exact: true }).click();
          await expect(record).toHaveCount(0);
          await expect(panel).toContainText('record failure');
        } else if (path === 'add') {
          await user.getByRole('button', { name: new RegExp(f.edit.name) }).click();
          if (role === 'owner') {
            await user.getByLabel('見出しキー YEAR').fill('2026');
            await user.getByLabel('見出しキー ACCOUNT').fill('A');
            await user.getByRole('button', { name: '見出しを開く', exact: true }).click();
          } else {
            const keys = user.getByRole('dialog', {
              name: f.edit.name + '・見出しキー',
              exact: true,
            });
            await keys.getByLabel('年度', { exact: true }).fill('2026');
            await keys.getByLabel('所属', { exact: true }).fill('A');
            await keys.getByRole('button', { name: '確定', exact: true }).click();
          }
          await expect(user.getByLabel('見出し名', { exact: true })).toHaveValue('before');
          await user.getByRole('button', { name: '外部から行を追加', exact: true }).click();
          const child = user.getByRole('dialog', { name: '外部追加の確認', exact: true });
          await expect(
            child.getByRole('region', { name: '外部処理の通知とファイル' }),
          ).toBeVisible();
          await expect(panel).toContainText("Sending mail with subject 'add failure' failed.");
          await expect(panel.getByRole('link', { name: 'https://example.test/add' })).toBeVisible();
          await child.getByRole('button', { name: '子を閉じる', exact: true }).click();
          await expect(child).toHaveCount(0);
          await expect(panel).toContainText('add failure');
          await expect(panel.getByRole('link', { name: 'https://example.test/add' })).toBeVisible();
        } else {
          await user.getByRole('button', { name: new RegExp(f.console.name) }).click();
          const console = user.getByRole('region', { name: 'タイマー・コンソール', exact: true });
          await console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
          await expect(panel).toContainText("Sending mail with subject 'console failure' failed.");
          await expect(
            panel.getByRole('link', { name: 'https://example.test/console' }),
          ).toBeVisible();
          await console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
          await expect(panel).toContainText('console failure');
        }
        await settled(user);
        await expect(panel.getByRole('listitem')).toHaveCount(2);
      }
      if (role === 'owner') await exercise(page);
      else {
        const context = await browser.newContext({
          baseURL,
          storageState: { cookies: [], origins: [] },
        });
        try {
          await exercise(await context.newPage());
        } finally {
          const headers = { Origin: new URL(baseURL!).origin };
          const auth = await (await context.request.get('/api/auth/session', { headers })).json();
          if (auth.authenticated) {
            const logoutHeaders = { ...headers, 'X-Xtea-Runtime-Lifetime': auth.runtimeLifetime };
            const logout = (data: object = {}) =>
              context.request.post('/api/auth/logout', { headers: logoutHeaders, data });
            let ended = await logout();
            if (path === 'add' && auth.workspaceLogout) {
              // Closing the child leaves a real retained XF310 parent. Verify
              // the busy settlement and release it explicitly, without merging.
              expect(ended.status(), await ended.text()).toBe(409);
              expect(await ended.json()).toMatchObject({
                authenticated: true,
                logout: { sessions: [{ project: f.project.id, status: 'busy' }] },
              });
              const released = await logout({ releaseBusy: true });
              expect(released.status(), await released.text()).toBe(409);
              expect(await released.json()).toMatchObject({ authenticated: true, released: 1 });
              ended = await logout({ retryId: randomUUID() });
            }
            expect(ended.status(), await ended.text()).toBe(200);
          }
          await context.close();
        }
      }
    });
  }
