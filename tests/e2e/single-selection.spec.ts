import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { newFunction } from '@xtea/model';
import { executionFixture } from '../fixtures/execution';
import { promptFixture } from '../fixtures/prompt';
import { startAndSettle } from './support/settle';

test('direct XF100 list calls detail and returns to its retained filtered page', async ({
  page,
}) => {
  const f = executionFixture('BrowserDetail');
  f.root.scripts[0]!.text = `for(var id=1;id<=2;id++) {
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',id); op.setValueOf('COUNT',id); op.execute();
  } instance.commit();`;
  const list = newFunction('BrowserDetail_Choices', f.table, 'XF100');
  list.name = '候補一覧';
  const child = newFunction('BrowserDetail_Action', f.table, 'XF000');
  child.table = '';
  child.name = '詳細処理';
  child.scripts = [
    {
      id: 'action',
      name: 'action',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "instance.returnMap.put('RETURN_MESSAGE','詳細から戻りました');",
    },
  ];
  list.attributes.DetailFunction = child.id;
  list.buttons.push({ action: 'RETURN_ROWS', caption: '選択行を返信' });
  list.attributes.InitialReadCount = '0';
  f.document.functions.push(list, child);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一覧明細' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  // The fixture definition and document share a reference; persist the updated functions.
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  const seeded = await (
    await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seeded.status).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(list.id) }));
  const dialog = page.getByRole('dialog', { name: list.name });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: /行を選択/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '選択行を返信' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await dialog.getByRole('button', { name: 'この行を選択' }).first().click();
  await expect(dialog.getByText('詳細から戻りました')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await dialog.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(dialog).toHaveCount(0);
});

test('XF200 prompt single selection resumes the parent with filtered caller values', async ({
  page,
}) => {
  const definition = promptFixture('SingleBrowser');
  const doc = definition.documents[0]!;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '候補から単一選択' } })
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
  expect(
    (
      await page.request.post(base + '/execute/SingleBrowser_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'A計画' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /SingleBrowser_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const parent = page.getByRole('dialog', { name: '作業編集を登録', exact: true });
  await parent.getByLabel('所属年度', { exact: true }).fill('2026');
  await parent.getByLabel('作業番号', { exact: true }).fill('1');
  await parent.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt.getByRole('button', { name: 'この行を選択' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(parent.getByLabel('所属コード', { exact: true })).toHaveValue('A');
});
