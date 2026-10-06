import { test, expect } from '@playwright/test';
import { recordRuleCallFixture } from '../fixtures/record-rule-call';

test('dynamic script bindings and field identity survive input, child, reload and parent cancel', async ({
  page,
}) => {
  const f = recordRuleCallFixture('InstanceState');
  const binding = f.table.id + '_LABEL';
  f.form.scripts[0]!.text = f.form.scripts[0]!.text.replace(
    'if(runs===1) {',
    `if(runs===1) {
      instance.executeScript("var retainedDynamic=17; ${binding}.setColor('red')");
      if(instance.getFieldObjectByID('${f.table.id}','LABEL')!==instance.getVariant('field')) throw Error('dynamic lookup');
    `,
  )
    .replace(
      "instance.setVariant('childCode',instance.returnMap.get('RETURN_CODE'));",
      `
      instance.setVariant('childCode',instance.returnMap.get('RETURN_CODE'));
      if(retainedDynamic!==17 || instance.getVariant('field')!==${binding} || ${binding}.getColor()!=='red') throw Error('dynamic state lost');`,
    )
    .replace(
      "if(${f.table.id}_LABEL.oldValue!=='保存前')",
      `if(instance.getVariant('unknown')!=='') throw Error('missing variant');
    if(${f.table.id}_LABEL.oldValue!=='保存前')`,
    );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'instance state' } })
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
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        data: { definitionRevision: 1, values: { ID: 'A', LABEL: '保存前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '編集', exact: true }).click();
  const input = page.getByRole('dialog', { name: '親ルールからの入力' });
  await input.getByLabel('確認用の名前').fill('dynamic');
  await input.getByRole('button', { name: '確定' }).click();
  const child = page.getByRole('dialog', { name: '子の処理記録' });
  await expect(child).toBeVisible();
  await page.reload();
  await expect(child.getByLabel('番号')).toBeEnabled();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const parent = page.getByRole('dialog', { name: '親のメモ' });
  await expect(parent.getByLabel('呼出の状態')).toHaveValue('dynamic / 11 / 1');
  await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const records = await (
    await page.request.get(base + '/execute/' + f.form.id + '/records')
  ).json();
  expect(records.records[0].values[f.table.id + '.LABEL']).toBe('保存前');
});
