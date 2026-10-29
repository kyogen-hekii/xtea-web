import { test, expect } from './support/runtime-test';
import { returnRoutingFixture } from '../fixtures/return-routing';
import { executionFixture } from '../fixtures/execution';
import { reloadSettled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

for (const target of ['menu', 'root'] as const) {
  test(
    'nested selection returns to ' + target + ' after reload; NULL is a distinct action',
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: '上位画面への復帰 ' + target } })
      ).json();
      const base = '/api/projects/' + project.id;
      const f = returnRoutingFixture('BrowserReturn' + target, target);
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
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      let dialog = page.getByRole('dialog', { name: '複数の行を選択' });
      await expect(dialog).toBeVisible();
      await reloadSettled(page);
      dialog = page.getByRole('dialog', { name: '複数の行を選択' });
      await dialog.getByRole('checkbox', { name: '行を選択 2', exact: true }).check();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth))
        .toBe(true);
      await page.screenshot({
        path: '.scratch/return-routing-' + target + '-mobile.png',
        fullPage: true,
      });
      await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('選択した行: 2');
      if (target === 'menu') {
        await expect(page.getByRole('heading', { name: '機能を選択してください' })).toBeVisible();
        await expect(page.getByRole('button', { name: '処理を開始', exact: true })).toHaveCount(0);
        await page
          .getByRole('button')
          .filter({ has: page.locator('strong', { hasText: f.root.name }) })
          .click();
      }
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      await dialog.getByRole('button', { name: '指定を解除して戻る', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('指定を解除して戻りました');
      if (target === 'menu')
        await expect(page.getByRole('heading', { name: '機能を選択してください' })).toBeVisible();
      const rows = await readRecords(page, base + '/execute/' + f.selection.id + '/records', {
        settle: true,
      });
      expect(rows.total).toBe(3);
      expect(errors).toEqual([]);
    },
  );
}

test('a form launched from the ordinary list returns to MENU only after it closes', async ({
  page,
}) => {
  const f = executionFixture('OrdinaryMenu');
  const form = f.document.functions.find((fn) => fn.type === 'XF200')!;
  form.scripts = [
    {
      id: 'menu',
      name: 'menu',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: "instance.returnMap.put('RETURN_TO','MENU');instance.returnMap.put('RETURN_MESSAGE','入力を取り消して戻りました。');",
    },
  ];
  f.document.functions = [form];
  f.document.menus[0]!.functions = [form.id];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '通常単票のメニュー復帰' } })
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
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('説明', { exact: true }).fill('未保存の入力');
  await expect(page.getByRole('heading', { name: '機能を選択してください' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(page.getByRole('heading', { name: '機能を選択してください' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('入力を取り消して戻りました');
  await page
    .getByRole('button')
    .filter({ has: page.locator('strong', { hasText: form.name }) })
    .click();
  await expect(page.getByRole('button', { name: '新規登録', exact: true })).toBeVisible();
  const rows = await readRecords(page, base + '/execute/' + form.id + '/records', { settle: true });
  expect(rows.total).toBe(0);
});
