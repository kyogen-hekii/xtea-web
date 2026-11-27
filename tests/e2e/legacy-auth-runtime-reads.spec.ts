import { expect, test } from './support/owner-test';
import { legacyRuntimeReadFixture } from '../fixtures/legacy-auth-runtime-reads';
import { seedLegacyRuntimeReads } from './support/legacy-auth';
import { committedRows } from './support/business-snapshot';
import { settled, startAndSettle } from './support/settle';

for (const imported of [false, true]) {
  test(`RV-S12-CP3-1102B-01 safe full-row rules, Evaluator and XF310 save (${imported ? 'imported' : 'Web-created'})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = legacyRuntimeReadFixture(imported);
    const created = await page.request.post(imported ? '/api/imports' : '/api/projects', {
      data: imported
        ? {
            name: 'Imported safe runtime reads',
            files: [{ name: 'runtime-reads.xeaf', base64: Buffer.from(f.xml!).toString('base64') }],
          }
        : { name: 'Authored safe runtime reads' },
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
    seedLegacyRuntimeReads(id, f);
    expect(
      (await page.request.put(base + '/users/legacy', { data: { charset: 'UTF-8' } })).status(),
    ).toBe(200);
    const accounts = committedRows(id, f.document.id, [f.users.id]);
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
      await expect(
        list.getByRole('cell', { name: 'alice@example.test', exact: true }),
      ).toBeVisible();
      await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(list).toHaveCount(0);
      await runtime.getByRole('button', { name: new RegExp(f.evaluator.name) }).click();
      await runtime.getByRole('button', { name: '処理を開始', exact: true }).click();
      await expect(
        runtime.getByRole('status').filter({ hasText: 'Evaluator: Alice' }),
      ).toBeVisible();
      const open = async () => {
        await runtime.getByRole('button', { name: new RegExp(f.open.name) }).click();
        await settled(runtime);
        const editor = runtime
          .getByRole('dialog')
          .filter({ has: runtime.getByRole('heading', { name: f.edit.name, exact: true }) });
        // A newly selected launcher may already auto-start; inspect only after
        // the app's request/render boundary, never race its old start button.
        if (!(await editor.count()))
          await startAndSettle(runtime.getByRole('button', { name: '処理を開始', exact: true }));
        await expect(editor).toBeVisible();
        return editor;
      };
      const editor = await open();
      const row = editor.getByRole('region', { name: '明細行 1', exact: true });
      await expect(row.getByLabel('Account name', { exact: true })).toHaveValue('Alice');
      await row.getByLabel('Note', { exact: true }).fill('saved safely');
      await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      await expect(editor).toHaveCount(0);
      const reloaded = await open();
      await expect(
        reloaded
          .getByRole('region', { name: '明細行 1', exact: true })
          .getByLabel('Note', { exact: true }),
      ).toHaveValue('saved safely');
      await expect(reloaded.getByLabel('Account name', { exact: true })).toHaveValue('Alice');
      await settled(runtime);
      expect(committedRows(id, f.document.id, [f.users.id])).toEqual(accounts);
    } finally {
      await context.close();
    }
  });
}
