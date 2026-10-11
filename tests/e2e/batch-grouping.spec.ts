import { test, expect } from '@playwright/test';
import {
  addBatchChoices,
  batchGroupingFixture,
  withSimultaneousBatchBindings,
} from '../fixtures/batch-grouping';
import { newField } from '@xtea/model';

for (const prefix of ['BatchGroupsBrowser', 'OtherGroupsBrowser'])
  test(
    prefix +
      ': batch definition authoring, composite initialization, inputs/follow-up restore and child prompt waits',
    async ({ page }) => {
      const f = batchGroupingFixture(prefix);
      const comment = f.batch.batchFields!.find(
        (field) => field.source === f.header.id + '.COMMENT',
      )!;
      comment.options = `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_PUT(${f.header.id}.COMMENT),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.COMMENT)`;
      f.follow.scripts[0]!.text =
        "var d=session.getOptionDialog();d.addOption('選択');var answer=d.request('バッチ項目の候補');instance.returnMap.put('OUTPUT',instance.parmMap.get('INPUT')+(answer<0?' cancelled':' chosen'));";
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Batch grouping' } })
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
      await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
      await expect(page.getByLabel('バッチテーブル', { exact: true })).toHaveValue(f.header.id);
      await expect(page.getByLabel('BatchKeyFields', { exact: true })).toHaveValue('TENANT;GROUP');
      await expect(page.getByLabel('BatchWithKeyFields', { exact: true })).toHaveValue(
        f.table.id + '.TENANT;' + f.table.id + '.GROUP',
      );
      await page
        .getByLabel('BatchRecordFunctionMsg', { exact: true })
        .fill('生成したバッチを処理する');
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
        .toBe(2);
      await page.reload();
      await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
      await expect(page.getByLabel('BatchRecordFunctionMsg', { exact: true })).toHaveValue(
        '生成したバッチを処理する',
      );
      const saved = await (await page.request.get(base + '/application')).json();
      const fn = saved.definition.documents[0].functions.find(
        (fn: { id: string }) => fn.id === f.batch.id,
      );
      expect(
        fn.batchFields.find(
          (field: { source: string }) => field.source === f.header.id + '.COMMENT',
        ).attributes.FutureBatchField,
      ).toBe('retained');
      expect(fn.attributes.Unknown).toBe('preserved');
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 2, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      const seed = await (
        await page.request.post(base + '/execute/' + f.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 2, parameters: {} },
        })
      ).json();
      expect(seed.status, seed.error).toBe('completed');
      await page.setViewportSize({ width: 440, height: 800 });
      await page.goto('/#/projects/' + project.id + '/run');
      await page.reload(); // API apply occurred outside the retained Studio state.
      await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
      let dialog = page.getByRole('dialog', { name: f.batch.name });
      await dialog.getByRole('button', { name: '検索', exact: true }).click();
      await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(3);
      await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
      await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
      await expect(dialog.getByLabel('バッチ 年度', { exact: true })).toHaveValue('2026');
      await expect(dialog.getByLabel('バッチ 分類', { exact: true })).toHaveValue('');
      await expect(dialog.getByLabel('バッチ 分類', { exact: true })).toBeDisabled();
      await expect(
        dialog.getByRole('checkbox', { name: '生成したバッチを処理する' }),
      ).toBeChecked();
      const input = dialog.getByLabel('バッチ バッチ説明', { exact: true });
      await input.fill('draft');
      await dialog.getByRole('checkbox', { name: '生成したバッチを処理する' }).uncheck();
      await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
      await expect(input).toHaveValue('draft');
      await page.reload();
      dialog = page.getByRole('dialog', { name: f.batch.name });
      await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('draft');
      await expect(
        dialog.getByRole('checkbox', { name: '生成したバッチを処理する' }),
      ).not.toBeChecked();
      await dialog.getByRole('button', { name: '検索条件に戻る' }).click();
      await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
      await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('draft');
      await dialog
        .getByRole('region', { name: 'バッチ入力' })
        .getByRole('button', { name: '検索して選択' })
        .click();
      const child = page.getByRole('dialog', { name: 'バッチ項目の候補' });
      await expect(child).toBeVisible();
      await page.reload();
      await expect(child).toBeVisible();
      await child.getByRole('button', { name: '選択', exact: true }).click();
      await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue(
        'draft chosen',
      );
      await expect(
        dialog.getByRole('checkbox', { name: '生成したバッチを処理する' }),
      ).not.toBeChecked();
      // R10 owns UPDATE; this branch verifies the additive R11 browser input/continuation
      // contract. The integration gate adds grouped UPDATE/follow-up end-to-end assertions.
      await dialog.getByRole('button', { name: '閉じて戻る' }).click();
      await expect(dialog).toHaveCount(0);
      const listed = await (
        await page.request.get(base + '/execute/' + f.list.id + '/records?offset=0')
      ).json();
      expect(
        listed.records.every(
          (row: { values: Record<string, string | null> }) =>
            row.values[f.table.id + '.BATCH_ID'] === null,
        ),
      ).toBe(true);
    },
  );

test('RV-09/RV-10: BC sees detail fields, shared aliases use main values after PREV/refresh, and re-NEXT retains batch objects', async ({
  page,
}) => {
  const f = withSimultaneousBatchBindings(batchGroupingFixture('StageBrowser'));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Stage bindings' } })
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status, seed.error).toBe('completed');
  await page.setViewportSize({ width: 440, height: 800 });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  const rows = dialog.locator('tbody tr');
  const select = async (name: string) => {
    await rows
      .filter({ has: page.getByRole('cell', { name, exact: true }) })
      .first()
      .getByRole('checkbox')
      .check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await expect(dialog.getByLabel('バッチ 共有分類名', { exact: true })).toHaveValue(name);
    await expect(dialog.getByLabel('バッチ 明細番号', { exact: true })).toHaveValue(
      name === 'Beta' ? '3' : '2',
    );
  };
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await select('Alpha');
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('held');
  await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
  await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
  const noteIndex = f.batch.columns.findIndex((column) => column.source === f.table.id + '.NOTE');
  for (const name of ['Beta', 'Alpha']) {
    await dialog.getByRole('button', { name: '検索条件に戻る' }).click();
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    // Main rows have a selection cell and a row-number cell before the definition columns.
    await expect(rows.locator('td').nth(0)).toBeVisible();
    await expect(rows.locator(`td:nth-child(${noteIndex + 3})`)).toHaveText([
      'Beta',
      'Alpha',
      'Alpha',
    ]);
    await select(name);
    await page.reload();
    await expect(dialog.getByLabel('バッチ 共有分類名', { exact: true })).toHaveValue(name);
    await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('held');
    await expect(
      dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }),
    ).not.toBeChecked();
  }
  await dialog.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(dialog).toHaveCount(0);
});

test('RV-01/RV-02/RV-04: scalar batch choices render and restore; candidate actions do not run BC and a child 21 does not overwrite input', async ({
  page,
}) => {
  const f = addBatchChoices(batchGroupingFixture('ChoiceBrowser'));
  const count = { ...newField('BC_COUNT', 'BC回数'), type: 'INTEGER', virtual: true };
  f.header.fields.push(count);
  f.batch.batchFields!.push({
    source: f.header.id + '.BC_COUNT',
    caption: 'BC回数',
    options: '',
    visible: true,
  });
  f.header.scripts.push({
    id: 'counter',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `${f.header.id}_BC_COUNT.value=Number(${f.header.id}_BC_COUNT.value)+1;`,
  });
  f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!.options =
    `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.COMMENT)`;
  f.follow.scripts[0]!.text =
    "instance.returnMap.put('RETURN_CODE','21');instance.returnMap.put('OUTPUT','replacement');";
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Batch choices' } })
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status, seed.error).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await expect(dialog.getByLabel('バッチ BC回数', { exact: true })).toHaveValue('1');
  await dialog.getByLabel('バッチ 一次選択', { exact: true }).selectOption('B');
  await dialog.getByLabel('バッチ 一次区分', { exact: true }).selectOption({ label: '受付' });
  await dialog.getByLabel('バッチ 参照選択', { exact: true }).selectOption('Beta');
  await dialog.getByLabel('バッチ 参照区分', { exact: true }).selectOption({ label: '完了' });
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('held');
  await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
  await page.reload();
  for (const [caption, value] of [
    ['一次選択', 'B'],
    ['一次区分', '受付'],
    ['参照選択', 'Beta'],
    ['参照区分', '完了'],
  ])
    await expect(
      dialog.getByLabel('バッチ ' + caption, { exact: true }).locator('option:checked'),
    ).toHaveText(value!);
  await expect(dialog.getByLabel('バッチ BC回数', { exact: true })).toHaveValue('1');
  await dialog
    .getByRole('region', { name: 'バッチ入力' })
    .getByRole('button', { name: '検索して選択' })
    .click();
  await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('held');
  await expect(
    dialog.getByLabel('バッチ 参照選択', { exact: true }).locator('option:checked'),
  ).toHaveText('Beta');
  await expect(dialog.getByLabel('バッチ BC回数', { exact: true })).toHaveValue('1');
  await dialog.getByRole('button', { name: '閉じて戻る' }).click();
});
