import { expect, test } from '@playwright/test';
import { newFunction } from '@xtea/model';
import { inputPromptFixture, numericPromptFixture } from '../fixtures/prompt-exchange';
import { promptFixture } from '../fixtures/prompt';

async function prepare(
  page: import('@playwright/test').Page,
  definition: ReturnType<typeof inputPromptFixture>,
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Prompt exchange' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  return { base, id: project.id };
}

test('InputDialog nested prompters use one retained run, restore drafts on reload/cancel and exchange zero/empty/false/null', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = await prepare(page, inputPromptFixture('Browser'));
  expect(
    (
      await page.request.post(f.base + '/execute/Browser_EDIT/records', {
        data: { definitionRevision: 1, values: { ID: '1', TITLE: 'Selected choice' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + f.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent input', exact: true });
  await parent.getByLabel('Code', { exact: true }).fill('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  const child = page.getByRole('dialog', { name: 'Child input', exact: true });
  await child.getByLabel('Child value', { exact: true }).fill('nested draft');
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  const choices = page.getByRole('dialog', { name: 'Nested choices', exact: true });
  await expect(choices.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await page.reload();
  await expect(choices.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await choices.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(child.getByLabel('Child value', { exact: true })).toHaveValue('nested draft');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await page.reload();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  await choices.getByRole('button', { name: 'この行を選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Selected choice');
  await expect(parent.getByLabel('Number', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Empty', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('Note', { exact: true })).toHaveValue('keep null');
  await expect(parent.getByLabel('Flag', { exact: true })).not.toBeChecked();
  await page.reload();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Selected choice');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: {
      VALUES: {
        code: 'Selected choice',
        number: 0,
        empty: '',
        flag: false,
        note: 'keep null',
        request: 0,
      },
    },
  });
  expect(errors).toEqual([]);
});

for (const editable of [true, false]) {
  test(`numeric GET rounds before re-prompt and confirmation (editable=${editable})`, async ({
    page,
  }) => {
    const f = await prepare(page, numericPromptFixture(editable));
    await page.goto('/#/projects/' + f.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const parent = page.getByRole('dialog', { name: 'Numeric exchange', exact: true });
    const amount = parent.getByLabel('Amount', { exact: true });
    await expect(amount).toHaveValue('8.88');
    if (!editable) await expect(amount).toBeDisabled();
    const child = page.getByRole('dialog', { name: 'Numeric child', exact: true });
    for (const sent of [8.88, 1.23]) {
      await parent.getByRole('button', { name: 'Exchangeを検索して選択' }).click();
      await expect(child).toContainText('Received ' + Math.fround(sent));
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(amount).toHaveValue('1.23');
      await page.reload();
      await expect(amount).toHaveValue('1.23');
      if (!editable) await expect(amount).toBeDisabled();
    }
    const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await parent.getByRole('button', { name: '確定', exact: true }).click();
    expect(await (await final).json()).toMatchObject({
      status: 'completed',
      result: { VALUES: { value: Math.fround(1.23), request: 0 } },
    });
  });
}

test('record to script to InputDialog to list restores the same parent draft, and a prompt exception remains recoverable', async ({
  page,
}) => {
  const definition = promptFixture('Record'),
    doc = definition.documents[0]!;
  const form = doc.functions.find((fn) => fn.id === 'Record_TASK_EDIT')!;
  const child = newFunction('Record_DIALOG', doc.tables[0]!, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'prompt',
      name: 'prompt',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.get('DRAFT')==='explode')throw Error('recoverable prompt error');
    var input=session.getInputDialog();var label=input.addField('Chosen label','ALPHA',0,'label');label.setSize(80);label.setValue('child draft');
    var year=input.addField('Year','ALPHA',-1,'year');year.setValue(instance.parmMap.get('YEAR'));
    label.setPrompter('Record_SELECT','year','Record_PROJECT.TENANT','Record_PROJECT.TITLE','label');
    var result=input.request('Record child input');
    instance.returnMap.put('RETURN_CODE',result===-1?'99':'00');
    instance.returnMap.put('LABEL',label.getValue());
  `,
    },
  ];
  doc.functions.push(child);
  form.fields.find((field) => field.source === 'Record_TASK.OWNER')!.options =
    'PROMPT_CALL(Record_DIALOG),PROMPT_CALL_TO_PUT(Record_TASK.YEAR;Record_TASK.LABEL),PROMPT_CALL_TO_PUT_TO(YEAR;DRAFT),PROMPT_CALL_TO_GET(LABEL),PROMPT_CALL_TO_GET_TO(Record_TASK.LABEL)';
  const f = await prepare(page, definition);
  expect(
    (
      await page.request.post(f.base + '/execute/Record_PROJECT_EDIT/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'A title' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + f.id + '/run');
  await page.getByRole('button', { name: /Record_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  // Ordinary launch adds a mode suffix; retained recovery uses the definition caption.
  const parent = page.getByRole('dialog', { name: /^作業編集(?:を登録)?$/ });
  await parent.getByLabel('所属年度', { exact: true }).fill('2026');
  await parent.getByLabel('作業番号', { exact: true }).fill('1');
  await parent.getByLabel('費用', { exact: true }).fill('999999999999999999.99');
  await parent.getByLabel('作業名', { exact: true }).fill('explode');
  await parent.getByRole('button', { name: '所属コードを検索して選択' }).click();
  await expect(parent).toContainText('recoverable prompt error');
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('explode');
  await parent.getByLabel('作業名', { exact: true }).fill('accepted draft');
  await parent.getByRole('button', { name: '所属コードを検索して選択' }).click();
  const childDialog = page.getByRole('dialog', { name: 'Record child input', exact: true });
  await childDialog.getByRole('button', { name: 'Chosen labelを検索して選択' }).click();
  const list = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await list.getByRole('button', { name: '検索', exact: true }).click();
  // Reload only after the debounced query has been accepted and offered by the server.
  await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await page.reload();
  await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await list.getByRole('button', { name: 'この行を選択' }).click();
  await childDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('A title');
  await expect(parent.getByLabel('費用', { exact: true })).toHaveValue('999999999999999999.99');
  await page.reload();
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('A title');
  await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(
    (await (await page.request.get(f.base + '/execute/Record_TASK_EDIT/records')).json()).total,
  ).toBe(0);
});
