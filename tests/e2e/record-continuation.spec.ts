import { test, expect } from '@playwright/test';
import { recordContinuationFixture } from '../fixtures/record-continuation';

for (const afterInsert of [false, true]) {
  test(
    afterInsert
      ? 'insertion opens the configured child after commit, then returns to the list'
      : 'continuous registration survives reload and preserves the saved row when the next input is cancelled',
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const f = recordContinuationFixture(afterInsert ? 'After' : 'Continue');
      f.form.attributes = {};
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: '連続登録の検証' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/editor');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByLabel('登録後に続けて入力する', { exact: true }).check();
      await page
        .getByLabel('入力時の案内', { exact: true })
        .fill('登録する名称を入力してください。');
      if (afterInsert)
        await page.getByLabel('登録後に開く機能', { exact: true }).selectOption(f.child.id);
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
        .toBe(2);
      await page.reload();
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await expect(page.getByLabel('登録後に続けて入力する', { exact: true })).toBeChecked();
      await expect(page.getByLabel('入力時の案内', { exact: true })).toHaveValue(
        '登録する名称を入力してください。',
      );
      await expect(page.getByLabel('登録後に開く機能', { exact: true })).toHaveValue(
        afterInsert ? f.child.id : '',
      );
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await expect(page.getByRole('button', { name: new RegExp(f.form.id) })).toBeVisible();
      expect(
        (
          await page.request.post(base + '/execute/' + f.seed.id + '/records', {
            data: {
              definitionRevision: 2,
              values: {
                IDNUMBER: 'PLAIN',
                NRCURRENT: '9',
                NRNUMDIGIT: '1',
                TXPREFIX: 'N',
                FGWITHCD: 'F',
              },
            },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('名称', { exact: true }).fill('保存する記録');
      await dialog.getByRole('button', { name: '保存する', exact: true }).click();
      if (afterInsert) {
        dialog = page.getByRole('dialog', { name: f.child.name, exact: true });
        await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('保存する記録');
        await dialog.getByText('閉じる', { exact: true }).click();
        await expect(
          page.getByRole('cell', { name: '保存する記録', exact: true }).first(),
        ).toBeVisible();
      } else {
        const choice = page.getByRole('dialog', { name: '続けて登録', exact: true });
        await expect(choice).toContainText('登録しました。');
        await page.reload();
        await choice.getByRole('button', { name: '続けて登録', exact: true }).click();
        dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
        await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('保存する記録');
        await expect(dialog.getByLabel('番号', { exact: true })).toHaveValue('');
        await expect(dialog.getByLabel('検査回数', { exact: true })).toHaveValue('2');
        await dialog.getByLabel('名称', { exact: true }).fill('reject');
        await dialog.getByRole('button', { name: '保存する', exact: true }).click();
        await expect(dialog).toContainText('この名称は登録できません');
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({ path: '.scratch/record-continuation-mobile.png', fullPage: true });
        await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
        await expect(page.getByRole('status')).toContainText('処理が完了');
      }
      const data = await (
        await page.request.get(base + '/execute/' + f.form.id + '/records')
      ).json();
      expect(data.records).toHaveLength(1);
      expect(data.records[0].values[f.table.id + '.LABEL']).toBe('保存する記録');
      expect(errors).toEqual([]);
    },
  );
}
