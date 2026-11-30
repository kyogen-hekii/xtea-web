import { expect, test } from './support/owner-test';
import { legacyAuthFixture } from '../fixtures/legacy-auth';
import { legacyReferenceFixture } from '../fixtures/legacy-auth-compat';
import { seedLegacyAuth, seedLegacyReferenceWork } from './support/legacy-auth';
import { committedRows } from './support/business-snapshot';
import { reloadSettled, settled } from './support/settle';

for (const imported of [false, true]) {
  test(`RV-S12-CP3-1102B-01 business reference shows only account name (${imported ? 'imported' : 'Web-created'})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = legacyReferenceFixture(imported);
    const created = await page.request.post(imported ? '/api/imports' : '/api/projects', {
      data: imported
        ? {
            name: 'Imported account reference',
            files: [{ name: 'assigned-work.xeaf', base64: Buffer.from(f.xml!).toString('base64') }],
          }
        : { name: 'Authored account reference' },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).project.id as string,
      base = '/api/projects/' + id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    seedLegacyReferenceWork(id, f);
    expect(
      (await page.request.put(base + '/users/legacy', { data: { charset: 'UTF-8' } })).status(),
    ).toBe(200);
    const before = committedRows(id, f.document.id, [f.users.id, f.table.id]);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const runtime = await context.newPage();
      await runtime.goto('/');
      await runtime.getByRole('button', { name: '利用者としてログイン' }).click();
      await runtime.getByLabel('プロジェクトID').fill(id);
      await runtime.getByLabel('利用者ID').fill('alice');
      await runtime.getByLabel('パスワード', { exact: true }).fill('password');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      await runtime.getByRole('button', { name: new RegExp(f.fn.name) }).click();
      const list = runtime.getByRole('dialog', { name: f.fn.name });
      await expect(list.getByRole('cell', { name: 'Alice', exact: true })).toBeVisible();
      await expect(list.getByText('TXPASSWORD', { exact: true })).toHaveCount(0);
      await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(list).toHaveCount(0);
      await settled(runtime);
      expect(committedRows(id, f.document.id, [f.users.id, f.table.id])).toEqual(before);
    } finally {
      await context.close();
    }
  });

  test(`S12 CP3 legacy verified upgrade, owner reset and preserved source (${imported ? 'imported' : 'Web-created'})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = legacyAuthFixture(imported);
    const created = await page.request.post(imported ? '/api/imports' : '/api/projects', {
      data: imported
        ? {
            name: 'Legacy credentials',
            files: [{ name: 'accounts.xeaf', base64: Buffer.from(f.xml).toString('base64') }],
          }
        : { name: 'Legacy accounts' },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).project.id as string;
    const base = '/api/projects/' + id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    seedLegacyAuth(id, f);
    const originalPath = imported
      ? base +
        '/legacy/' +
        (await (await page.request.get(base + '/legacy')).json()).bundle.documents[0].id +
        '/original'
      : undefined;
    if (originalPath)
      expect(await (await page.request.get(originalPath)).body()).toEqual(Buffer.from(f.xml));
    const before = committedRows(id, f.document.id, [f.users.id, f.categories.id, f.variants.id]);
    await page.goto('/#/projects/' + id);
    const users = page.getByRole('region', { name: 'プロジェクト利用者' });
    await users.getByRole('button', { name: '利用者を管理', exact: true }).click();
    await users.getByText('旧利用者のパスワード移行', { exact: true }).click();
    await expect(users.getByRole('list', { name: '未移行の旧利用者' })).toContainText('alice');
    await users.getByLabel('確認済みの旧パスワード文字コード').selectOption('UTF-8');
    await users.getByRole('button', { name: '旧文字コードを保存', exact: true }).click();
    await expect(users.getByRole('status')).toHaveText('旧文字コードを保存しました。');
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const runtime = await context.newPage();
      await runtime.goto('/');
      await runtime.getByRole('button', { name: '利用者としてログイン' }).click();
      await runtime.getByLabel('プロジェクトID').fill(id);
      await runtime.getByLabel('利用者ID').fill('alice');
      await runtime.getByLabel('パスワード', { exact: true }).fill('wrong');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('alert')).toContainText('IDまたはパスワード');
      await runtime.getByLabel('パスワード', { exact: true }).fill('password');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      await expect(runtime.getByRole('combobox', { name: '実行メニュー' })).toBeVisible();
      await runtime.getByRole('button', { name: new RegExp(f.root.name) }).click();
      const choice = runtime.getByRole('dialog', { name: '処理の選択' });
      await expect(choice).toBeVisible();
      await choice.getByRole('button', { name: 'キャンセル', exact: true }).click();
      // XF000.java:571-577,616-628: cancelWithMessage only marks errorHasOccured, so the run continues into the child prompt; cancelling it ends the run with the shared rollback.
      const mutation = runtime.getByRole('dialog', { name: '更新内容', exact: true });
      await expect(mutation).toBeVisible();
      await mutation.getByRole('button', { name: '閉じる' }).click();
      await settled(runtime);
      expect(
        committedRows(id, f.document.id, [f.users.id, f.categories.id, f.variants.id]),
      ).toEqual(before);
      await runtime.getByText('アカウント設定', { exact: true }).click();
      const password = runtime.getByRole('form', { name: 'パスワード変更' });
      await password.getByLabel('現在のパスワード').fill('password');
      await password.getByLabel('新しいパスワード', { exact: true }).fill('new password');
      await password.getByLabel('新しいパスワード（確認）').fill('new password');
      await password.getByRole('button', { name: 'パスワードを変更', exact: true }).click();
      await expect(runtime.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
      await runtime.getByLabel('プロジェクトID').fill(id);
      await runtime.getByLabel('利用者ID').fill('alice');
      await runtime.getByLabel('パスワード', { exact: true }).fill('password');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('alert')).toContainText('IDまたはパスワード');
      await runtime.getByLabel('パスワード', { exact: true }).fill('new password');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      if (originalPath) {
        expect((await context.request.get(originalPath)).status()).toBe(403);
        expect(await (await page.request.get(originalPath)).body()).toEqual(Buffer.from(f.xml));
      }
      for (const path of [
        '/users',
        '/users/legacy',
        '/application',
        '/backup',
        '/legacy-data/original',
      ])
        expect((await context.request.get(base + path)).status(), path).toBe(403);
      await reloadSettled(page);
      await users.getByRole('button', { name: '利用者を管理', exact: true }).click();
      const userList = users.getByRole('list', { name: '利用者一覧' });
      await expect(userList).toContainText('alice');
      await userList.getByRole('button', { name: '編集: alice', exact: true }).click();
      const reset = users.getByRole('form', { name: 'パスワード再設定' });
      await reset.getByLabel('新しいパスワード', { exact: true }).fill('owner reset');
      await reset.getByLabel('新しいパスワード（確認）').fill('owner reset');
      await reset.getByRole('button', { name: 'パスワードを再設定', exact: true }).click();
      await expect(users.getByRole('status')).toHaveText('パスワードを再設定しました。');
      await reloadSettled(runtime);
      await expect(runtime.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
      await users.getByText('旧利用者のパスワード移行', { exact: true }).click();
      await users.getByRole('button', { name: '旧パスワードを再設定: bobby', exact: true }).click();
      const legacyReset = users.getByRole('form', { name: 'パスワード再設定' });
      await legacyReset.getByLabel('新しいパスワード', { exact: true }).fill('reset-bobby');
      await legacyReset.getByLabel('新しいパスワード（確認）').fill('reset-bobby');
      await legacyReset.getByRole('button', { name: 'パスワードを再設定', exact: true }).click();
      await expect(users.getByRole('status')).toHaveText('パスワードを再設定しました。');
      await runtime.getByRole('button', { name: '利用者としてログイン' }).click();
      await runtime.getByLabel('プロジェクトID').fill(id);
      await runtime.getByLabel('利用者ID').fill('bobby');
      await runtime.getByLabel('パスワード', { exact: true }).fill('reset-bobby');
      await runtime.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(runtime.getByRole('heading', { name: '利用者: bobby' })).toBeVisible();
      await expect(runtime.getByRole('combobox', { name: '実行メニュー' })).toHaveText(
        '利用可能なメニューはありません',
      );
      await expect(runtime.getByRole('button', { name: new RegExp(f.root.name) })).toHaveCount(0);
      expect(
        committedRows(id, f.document.id, [f.users.id, f.categories.id, f.variants.id]),
      ).toEqual(before);
    } finally {
      await context.close();
    }
  });
}
