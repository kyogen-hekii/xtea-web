import { expect, test } from '@playwright/test';
import { promptFixture } from '../fixtures/prompt';

test('definition-driven prompts exchange filter, form and aggregate values; cancel and protected keys preserve drafts', async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '機能呼び出しの確認' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = promptFixture('WEB');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'WEB' },
      })
    ).ok(),
  ).toBe(true);
  for (const [year, code] of [
    ['2026', 'A'],
    ['2026', 'B'],
    ['2027', 'C'],
    ['2026', 'EXCLUDE'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/WEB_PROJECT_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: { TENANT: year, CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await page.getByRole('button', { name: '選択コードを検索して選択', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await expect(prompt.getByLabel('検索条件 対象年度')).toHaveValue('2026');
  await expect(prompt.getByLabel('検索条件 対象年度')).toBeDisabled();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'B計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByLabel('検索条件 選択コード')).toHaveValue('B');
  await expect(page.locator('.function-runtime tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: '選択コードを検索して選択', exact: true }).click();
  await prompt.getByLabel('検索条件 候補名').fill('A');
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByLabel('検索条件 選択コード')).toHaveValue('B');

  await page.getByRole('button', { name: /作業編集.*WEB_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const form = page.getByRole('dialog', { name: '作業編集を登録', exact: true });
  await form.getByLabel('所属年度', { exact: true }).fill('2026');
  await form.getByLabel('作業番号', { exact: true }).fill('1');
  await form.getByLabel('作業名', { exact: true }).fill('未保存の名前');
  await form.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(form.getByLabel('作業名', { exact: true })).toHaveValue('未保存の名前');
  await form.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('A');
  await expect(form.getByLabel('作業名', { exact: true })).toHaveValue('A計画');
  await expect(form.getByLabel('関連名', { exact: true })).toHaveValue('A計画');
  await form.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'A計画', exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: /プロジェクトの詳細.*WEB_INQUIRY/ }).click();
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  await page.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(page.getByLabel('検索条件 作業名')).toHaveValue('A計画');
  await expect(page.locator('.function-runtime tbody tr')).toHaveCount(1);

  await page.getByRole('button', { name: /プロジェクトと作業を一括編集.*WEB_BATCH/ }).click();
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  const row = page.getByRole('region', { name: '明細行 1', exact: true });
  await row.getByLabel('作業名', { exact: true }).fill('未保存の編集');
  await row.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'B計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(prompt.getByRole('alert')).toContainText('変更できないキー項目');
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('未保存の編集');
  await row.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('A計画');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '見出しと明細をまとめて保存しました' }),
  ).toBeVisible();
  const result = await (await page.request.get(base + '/execute/WEB_TASK_EDIT/records')).json();
  expect(result.total).toBe(1);
  expect(result.records[0].key).toEqual({ YEAR: '2026', OWNER: 'A', SEQ: '1' });
  expect(errors).toEqual([]);
});
