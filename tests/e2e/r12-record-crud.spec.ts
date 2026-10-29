import { test, expect } from './support/runtime-test';
import { r12CrudFixture } from '../fixtures/r12-record-crud';
import { reloadSettled } from './support/settle';
import { readRecords } from './support/read-records';

test('R12 retained browser CRUD: add/cancel, correct rule and scale errors, query/edit, check, delete no/reload/yes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = r12CrudFixture('BrowserCrud');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R12 CRUD' } })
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.seed.id + '/records', {
        data: { definitionRevision: 1, values: { A: 'R', B: 'S', NAME: 'found' } },
      })
    ).ok(),
  ).toBe(true);
  const rows = async () =>
    (await readRecords(page, base + '/execute/' + f.form.id + '/records', { settle: true }))
      .records;
  const held = async () =>
    expect((await page.request.get(base + '/execute/' + f.form.id + '/records')).status()).toBe(
      409,
    );
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: /^CRUD単票/ }) });
  await dialog.getByLabel('番号', { exact: true }).fill('cancel');
  await dialog.getByLabel('名称', { exact: true }).fill('discarded');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(await rows()).toEqual([]);

  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  await dialog.getByLabel('番号', { exact: true }).fill('A');
  await dialog.getByLabel('名称', { exact: true }).fill('reject');
  await dialog.getByLabel('参照番号', { exact: true }).fill('R');
  await dialog.getByLabel('参照区分', { exact: true }).fill('S');
  await dialog.getByLabel('金額', { exact: true }).fill('1.234');
  await dialog.getByLabel('更新禁止値', { exact: true }).fill('server');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toContainText('名称を修正してください');
  await held();
  await reloadSettled(page);
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('名称', { exact: true }).fill('created');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toContainText('型・桁数');
  await expect(dialog.getByLabel('金額', { exact: true })).toHaveValue('1.234');
  await held();
  await dialog.getByLabel('金額', { exact: true }).fill('999999999999999999.99');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog).toContainText('まだ保存していません');
  await held();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // Reload restores the retained execution, not the former list component; once finished the list can reopen.
  await reloadSettled(page);
  await expect(page.getByRole('cell', { name: 'created', exact: true })).toBeVisible();
  expect((await rows())[0].values[f.table.id + '.EXACT']).toBe('999999999999999999.99');

  await page
    .getByRole('row')
    .filter({ hasText: 'created' })
    .getByRole('button', { name: '照会', exact: true })
    .click();
  await expect(dialog.getByLabel('名称', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('参照名称', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('参照名称', { exact: true }).locator('option:checked')).toHaveText(
    'found',
  );
  await dialog.getByRole('button', { name: '編集する', exact: true }).click();
  await expect(dialog.getByLabel('番号', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('更新禁止値', { exact: true })).toBeDisabled();
  await dialog.getByLabel('名称', { exact: true }).fill('not saved');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect((await rows())[0].values[f.table.id + '.LABEL']).toBe('created');
  await page
    .getByRole('row')
    .filter({ hasText: 'created' })
    .getByRole('button', { name: '編集', exact: true })
    .click();
  await dialog.getByLabel('名称', { exact: true }).fill('updated');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'updated', exact: true })).toBeVisible();

  await page
    .getByRole('row')
    .filter({ hasText: 'updated' })
    .getByRole('button', { name: '照会', exact: true })
    .click();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '削除の確認', exact: true });
  await expect(confirmation).toBeVisible();
  await held();
  await reloadSettled(page);
  await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
  await expect(dialog).toContainText('削除を取り消しました');
  await held();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'updated', exact: true })).toHaveCount(0);
  expect(await rows()).toEqual([]);
  expect(errors).toEqual([]);
});
