import { recordSeedHeaders } from './support/record-seed';
import { test, expect, type Page } from './support/runtime-test';
import { newField, type ApplicationDefinition } from '@xtea/model';
import {
  instanceReferenceAggregateFixture,
  instanceBatchFixture,
} from '../fixtures/instance-state';
import { recordRuleCallFixture } from '../fixtures/record-rule-call';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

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
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: 'A', LABEL: '保存前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '編集', exact: true }).click();
  const input = page.getByRole('dialog', { name: '親ルールからの入力' });
  await input.getByLabel('確認用の名前').fill('dynamic');
  await input.getByRole('button', { name: '確定' }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '子の処理記録' });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await expect(child.getByLabel('番号')).toBeEnabled();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await settled(page);
  const parent = page.getByRole('dialog', { name: '親のメモ' });
  await expect(parent.getByLabel('呼出の状態')).toHaveValue('dynamic / 11 / 1');
  await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const records = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
    settle: true,
  });
  expect(records.records[0].values[f.table.id + '.LABEL']).toBe('保存前');
});

async function prepare(page: Page, definition: ApplicationDefinition) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'S05 lifetimes' } })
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
  return { base, project };
}

test('XF110 SubList dynamic input and child cancellation survive browser recovery and CHECK retry', async ({
  page,
}) => {
  const f = instanceBatchFixture('BrowserBatchState');
  const { base, project } = await prepare(page, f.definition);
  expect(
    (
      await (
        await page.request.post(base + '/execute/' + f.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json()
    ).status,
  ).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const batch = page.getByRole('dialog', { name: f.batch.name, exact: true });
  await batch.getByRole('button', { name: '検索', exact: true }).click();
  await batch.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
  await batch.getByRole('button', { name: '選択した対象を編集' }).click();
  const note = batch.getByRole('textbox', { name: '1行 説明', exact: true });
  await note.fill('wait');
  await batch.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  const input = page.getByRole('dialog', { name: 'Instance input', exact: true });
  await input.getByLabel('Answer', { exact: true }).fill('browser');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Instance child', exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(note).toHaveValue('browser / 11');
  await note.fill('reject');
  await batch.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(batch.getByRole('alert').filter({ hasText: 'correct and retry' })).toBeVisible();
  await note.fill('fixed');
  await batch.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  await expect(batch.getByRole('status')).toContainText('全行');
  await reloadSettled(page);
  await expect(note).toHaveValue('fixed');
  await batch.getByRole('button', { name: '検索条件に戻る', exact: true }).click();
  await expect(batch.getByRole('checkbox', { name: '1行を選択', exact: true })).toBeChecked();
  await batch.getByRole('button', { name: '選択した対象を編集' }).click();
  await expect(note).toHaveValue('fixed');
  await batch.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  await expect(batch.getByRole('status')).toContainText('全行');
  await batch.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(batch).toHaveCount(0);
  const saved = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/record', {
      data: { TENANT: '2026', ID: '3' },
    })
  ).json();
  expect(saved.values[f.table.id + '.NOTE']).toBe('row3');
});

test('XF310 shared header/row objects survive dynamic input, child return, retry, reload and cancel', async ({
  page,
}) => {
  const f = instanceReferenceAggregateFixture('BrowserAggregateState');
  f.header.fields.push({
    ...newField('ALT', 'Alternate key'),
    type: 'CHAR',
    size: 8,
    nullable: false,
  });
  f.header.keys.push({ type: 'SK', fields: ['ALT'] });
  f.document.functions
    .find((fn) => fn.id === 'BrowserAggregateState_PROJECT_EDIT')!
    .fields.push({
      source: f.header.id + '.ALT',
      caption: 'Alternate key',
      options: '',
      visible: true,
    });
  f.fn.headerKeys = ['ALT'];
  f.root.scripts[0]!.text = "instance.parmMap.put('ALT','ALTA');" + f.root.scripts[0]!.text;
  const { base, project } = await prepare(page, f.definition);
  for (const [fn, values] of [
    [f.referenceEdit.id, { CODE: 'A', NAME: 'Lookup A', NUMBER: '42.25', NEXT: 'B' }],
    [f.referenceEdit.id, { CODE: 'B', NAME: 'Lookup B' }],
    [
      'BrowserAggregateState_PROJECT_EDIT',
      { TENANT: '2026', CODE: 'A', ALT: 'ALTA', TITLE: 'before', REF_CODE: 'A' },
    ],
    ['BrowserAggregateState_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row1' }],
    ['BrowserAggregateState_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'row2' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const editor = page.getByRole('dialog', { name: f.fn.name, exact: true });
  await expect(editor).toBeVisible();
  const title = editor.getByLabel('プロジェクト名', { exact: true });
  const lookup = editor.getByLabel('lookup name', { exact: true });
  await expect(lookup).toHaveValue('Lookup A');
  await title.fill('wait');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  const input = page.getByRole('dialog', { name: 'Instance input', exact: true });
  await input.getByLabel('Answer', { exact: true }).fill('browser');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Instance child', exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(title).toHaveValue('browser / 11');
  await title.fill('reject');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(
    editor.getByRole('alert').filter({ hasText: 'correct and retry' }).first(),
  ).toBeVisible();
  await title.fill('fixed');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await editor.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
  await expect(title).toHaveValue('before');
  await expect(lookup).toHaveValue('Lookup A');
  await expect(editor.getByLabel('fallback name', { exact: true })).toHaveValue('Lookup B');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await editor.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await (
    await page.request.post(base + '/execute/BrowserAggregateState_PROJECT_EDIT/record', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  expect(saved.values[f.header.id + '.TITLE']).toBe('before');
});
