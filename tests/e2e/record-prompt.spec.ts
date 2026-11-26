import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { newField } from '@xtea/model';
import { promptFixture } from '../fixtures/prompt';
import { reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';

test('ordinary forms resume a prompt after reload, retain exact draft values and return to the filtered list', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const definition = promptFixture('Flow'),
    doc = definition.documents[0]!,
    table = doc.tables[1]!;
  const form = doc.functions.find((f) => f.id === 'Flow_TASK_EDIT')!;
  form.fields.find((f) => f.source === 'project.TITLE')!.options = form.fields.find(
    (f) => f.source === table.id + '.OWNER',
  )!.options;
  table.fields.push({ ...newField('TRACE', '検査回数'), virtual: true });
  form.fields.push({
    source: table.id + '.TRACE',
    caption: '検査回数',
    visible: true,
    options: '',
  });
  table.scripts.push({
    id: 'count',
    name: 'count',
    event: 'BC;BU',
    phase: 'BR()',
    attributes: {},
    text: `var n=(instance.getVariant('n')||0)+1;instance.setVariant('n',n);${table.id}_TRACE.value=String(n);`,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '通常単票とプロンプトの継続' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/Flow_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /Flow_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('所属年度', { exact: true }).fill('2026');
  await dialog.getByLabel('作業番号', { exact: true }).fill('1');
  await dialog.getByLabel('作業名', { exact: true }).fill('未保存');
  await dialog.getByLabel('費用', { exact: true }).fill('999999999999999999.99');
  await dialog.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  expect(
    (
      await page.request.post(base + '/execute/Flow_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { TENANT: '2026', CODE: 'other', TITLE: '他の更新' },
        },
      })
    ).status(),
  ).toBe(409);
  await reloadSettled(page);
  await expect(prompt.getByLabel('検索条件 対象年度')).toHaveValue('2026');
  await prompt
    .getByRole('row')
    .filter({ hasText: 'B計画' })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await settled(page);
  dialog = page.getByRole('dialog', { name: '作業編集', exact: true });
  await expect(dialog.getByLabel('作業名', { exact: true })).toHaveValue('B計画');
  await expect(dialog.getByLabel('費用', { exact: true })).toHaveValue('999999999999999999.99');
  await expect(dialog.getByLabel('検査回数', { exact: true })).toHaveValue('1');
  await expect(dialog.getByLabel('関連名', { exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '関連名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(dialog.getByLabel('検査回数', { exact: true })).toHaveValue('1');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog.getByLabel('検査回数', { exact: true })).toHaveValue('2');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/ordinary-record-prompt-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('データは正常に登録されました。');
  await reloadSettled(page);
  await page.getByRole('button', { name: /Flow_TASK_EDIT/ }).click();
  await page.getByLabel('レコードを検索', { exact: true }).fill('B計画');
  await page
    .getByRole('row')
    .filter({ hasText: 'B計画' })
    .getByRole('button', { name: '編集', exact: true })
    .click();
  dialog = page.getByRole('dialog', { name: '作業編集を編集', exact: true });
  await dialog.getByLabel('作業名', { exact: true }).fill('取消する入力');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(page.getByLabel('レコードを検索', { exact: true })).toHaveValue('B計画');
  await expect(page.getByRole('cell', { name: 'B計画', exact: true }).first()).toBeVisible();
  const saved = await readRecords(page, base + '/execute/Flow_TASK_EDIT/records', { settle: true });
  expect(saved.records[0].values['Flow_TASK.COST']).toBe('999999999999999999.99');
  expect(errors).toEqual([]);
});
