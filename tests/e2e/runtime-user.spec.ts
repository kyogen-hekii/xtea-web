import { expect, test } from './support/owner-test';
import { executionFixture } from '../fixtures/execution';
import { pressKey, reloadSettled, settled } from './support/settle';

test('project user can authenticate, run granted menus and change password without owner access', async ({
  page,
  browser,
  baseURL,
}) => {
  const fixture = executionFixture('RuntimeLoginBrowser');
  const created = await page.request.post('/api/projects', { data: { name: 'Runtime login' } });
  expect(created.status()).toBe(201);
  const project = (await created.json()).project.id as string;
  const base = '/api/projects/' + project;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: fixture.definition },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: fixture.document.id },
      })
    ).status(),
  ).toBe(200);
  await page.goto('/#/projects/' + project);
  const users = page.getByRole('region', { name: 'プロジェクト利用者' });
  await users.getByRole('button', { name: '利用者を管理' }).click();
  const provisioning = users.getByRole('form', { name: '利用者の設定' });
  await provisioning.getByLabel('利用者ID').fill('alice');
  await provisioning.getByLabel('氏名').fill('Alice');
  await provisioning.getByLabel('社員番号').fill('007');
  await provisioning.getByLabel('メールアドレス').fill('alice@example.test');
  await provisioning.getByLabel('有効開始（UTC）').fill('2020-01-01T00:00');
  await provisioning.getByLabel('メニュー権限（ALL またはIDをカンマ区切り）').fill('ALL');
  await provisioning.getByLabel('パスワード', { exact: true }).fill('first password');
  await provisioning.getByLabel('パスワード（確認）').fill('first password');
  await provisioning.getByRole('button', { name: '利用者を追加' }).click();
  await expect(users.getByRole('status')).toHaveText('利用者を保存しました。');
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const user = await context.newPage();
    await user.setViewportSize({ width: 390, height: 820 });
    await user.goto('/');
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeFocused();
    await user.getByLabel('プロジェクトID').fill(project);
    await user.getByLabel('利用者ID').fill('alice');
    const loginPassword = user.getByLabel('パスワード', { exact: true });
    await loginPassword.fill('wrong');
    await pressKey(loginPassword, 'Enter');
    await expect(user.getByRole('alert')).toContainText('IDまたはパスワード');
    await expect(loginPassword).toBeFocused();
    await expect(loginPassword).toHaveAccessibleDescription(/IDまたはパスワード/);
    await expect(user.getByLabel('利用者ID')).toHaveValue('alice');
    await user.getByLabel('パスワード', { exact: true }).fill('first password');
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    await expect(user.getByRole('combobox', { name: '実行メニュー' })).toBeVisible();
    await user.getByRole('button', { name: new RegExp(fixture.root.name) }).click();
    const choice = user.getByRole('dialog', { name: '処理の選択' });
    await expect(choice).toBeVisible();
    await choice.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(choice).toHaveCount(0);
    // XF000.java:571-577,616-628: cancelWithMessage only marks errorHasOccured, so the run continues into the child prompt; cancelling it ends the run with the shared rollback.
    const mutation = user.getByRole('dialog', { name: '更新内容', exact: true });
    await expect(mutation).toBeVisible();
    await mutation.getByRole('button', { name: '閉じる' }).click();
    await settled(user);
    await expect(user.getByRole('button', { name: '新規プロジェクト', exact: true })).toHaveCount(
      0,
    );
    for (const path of ['/api/projects', base, base + '/users', base + '/execute'])
      expect((await context.request.get(path)).status(), path).toBe(403);
    expect(
      (
        await context.request.get(base + '/execute/runs/00000000-0000-4000-8000-000000000000')
      ).status(),
    ).toBe(404);
    await reloadSettled(user);
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    await user.getByText('アカウント設定').click();
    const settings = user.locator('.runtime-account-settings');
    const form = settings.getByRole('form', { name: 'パスワード変更' });
    await form.getByLabel('現在のパスワード').fill('wrong');
    await form.getByLabel('新しいパスワード', { exact: true }).fill('second password');
    await form.getByLabel('新しいパスワード（確認）').fill('second password');
    await form.getByRole('button', { name: 'パスワードを変更' }).click();
    await expect(settings.getByRole('alert')).toContainText('IDまたはパスワード');
    await expect(form.getByLabel('現在のパスワード')).toBeFocused();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    await form.getByLabel('現在のパスワード').fill('first password');
    await form.getByLabel('新しいパスワード', { exact: true }).fill('1234');
    await form.getByLabel('新しいパスワード（確認）').fill('1234');
    await form.getByRole('button', { name: 'パスワードを変更' }).click();
    await expect(settings.getByRole('alert')).toContainText('5文字以上');
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    expect((await (await page.request.get(base + '/users')).json()).users[0].revision).toBe(1);
    await form.getByLabel('現在のパスワード').fill('first password');
    await form.getByLabel('新しいパスワード', { exact: true }).fill('12345');
    await form.getByLabel('新しいパスワード（確認）').fill('12345');
    await form.getByRole('button', { name: 'パスワードを変更' }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
    await user.getByLabel('プロジェクトID').fill(project);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill('12345');
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    const list = await (await page.request.get(base + '/users')).json();
    expect(
      (
        await page.request.put(base + '/users', { data: { ...list.users[0], enabled: false } })
      ).status(),
    ).toBe(200);
    expect((await (await context.request.get('/api/auth/session')).json()).authenticated).toBe(
      false,
    );
    await reloadSettled(user);
    await expect(user.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
  } finally {
    await context.close();
  }
});
