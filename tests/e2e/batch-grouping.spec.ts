import { test, expect } from './support/runtime-test';
import {
  addBatchChoices,
  batchGroupingFixture,
  withIndependentBatchList,
  withSimultaneousBatchBindings,
} from '../fixtures/batch-grouping';
import { newField } from '@xtea/model';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { batchNumericKeysFixture, batchSetterKeysFixture } from '../fixtures/batch-numeric-keys';
import { reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';

for (const route of ['authored', 'imported'] as const)
  test(`O09-1111A-10/11 ${route}: numeric NULL/zero UPDATE and positioned precision refusal without silent groups`, async ({
    page,
  }) => {
    const f = batchNumericKeysFixture([null, '0', '9007199254740992.00', '9007199254740993.00']);
    const created =
      route === 'authored'
        ? await page.request.post('/api/projects', { data: { name: 'Numeric grouping' } })
        : await page.request.post('/api/imports', {
            data: {
              name: 'Numeric grouping',
              files: [
                {
                  name: 'numeric.xeaf',
                  base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
                },
              ],
            },
          });
    expect(created.status()).toBe(201);
    const id = (await created.json()).project.id;
    const base = '/api/projects/' + id;
    const definition =
      route === 'authored'
        ? f.definition
        : (await (await page.request.get(base + '/application')).json()).definition;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: definition.documents[0].id },
        })
      ).ok(),
    ).toBe(true);
    const seeded = await (
      await page.request.post(base + '/execute/' + f.seed.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(seeded.status, JSON.stringify(seeded.result)).toBe('completed');
    await page.goto('/#/projects/' + id + '/run');
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    const dialog = page.getByRole('dialog', { name: f.batch.name });
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    const checks = dialog.getByRole('checkbox', { name: /\d行を選択/ });
    await expect(checks).toHaveCount(4);
    // Main order is ID descending: select only zero/NULL first.
    await checks.nth(2).check();
    await checks.nth(3).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await expect(dialog.getByLabel('バッチ 分類', { exact: true })).toHaveValue(/^0(?:\.0+)?$/);
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('全行');
    await dialog.getByRole('button', { name: '更新', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const headers = () =>
      readRecords(page, base + '/execute/' + f.headerForm.id + '/records?offset=0', {
        settle: true,
      });
    const details = () =>
      readRecords(page, base + '/execute/' + f.list.id + '/records?offset=0', { settle: true });
    const beforeHeaders = await headers();
    const beforeDetails = await details();
    expect(beforeHeaders.records).toHaveLength(1);
    expect(Number(beforeHeaders.records[0].values[f.header.id + '.GROUP'])).toBe(0);
    const linked = beforeDetails.records.filter(
      (row: { values: Record<string, string | null> }) =>
        row.values[f.table.id + '.BATCH_ID'] !== null,
    );
    expect(linked).toHaveLength(2);
    expect(linked.map((row: { key: { ID: string } }) => row.key.ID).sort()).toEqual(['1', '2']);
    expect(
      linked.find((row: { key: { ID: string } }) => row.key.ID === '1').values[
        f.table.id + '.GROUP'
      ],
    ).toBeNull();
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    // A completed update requires an explicit new invocation, not replaying it.
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    // The switched Main dialog exposes a positioned validation refusal as an alert.
    const refusal = dialog.getByRole('alert');
    await expect(refusal).toContainText('有効桁数が15桁を超え');
    await expect(refusal).toContainText(
      f.batch.id + ' BatchWithKeyFields[2] ' + f.table.id + '.GROUP',
    );
    await expect(refusal).toContainText('第1行');
    await expect(refusal).toContainText('D16(a)仕様差');
    await expect(dialog.getByRole('checkbox', { name: '表示中の全行を選択' })).toBeVisible();
    await dialog.getByRole('button', { name: '閉じて戻る' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await headers()).toEqual(beforeHeaders);
    expect(await details()).toEqual(beforeDetails);
    await page.goto('/#/projects/' + id + '/editor');
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.batch.id) })
      .click();
    await page.getByLabel('機能名', { exact: true }).fill('Editable refused numeric grouping');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    await reloadSettled(page);
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.batch.id) })
      .click();
    await expect(page.getByLabel('機能名', { exact: true })).toHaveValue(
      'Editable refused numeric grouping',
    );
  });

for (const route of ['authored', 'imported'] as const)
  for (const assignment of ['negative-zero', 'null', 'empty'] as const)
    test(`RV-ACC-1111A-01/03 ${route}: ${assignment} setter retains native groups, AU values, links and successor calls`, async ({
      page,
    }) => {
      const f = batchSetterKeysFixture(assignment, assignment === 'null');
      const created =
        route === 'authored'
          ? await page.request.post('/api/projects', { data: { name: 'Native grouping origin' } })
          : await page.request.post('/api/imports', {
              data: {
                name: 'Native grouping origin',
                files: [
                  {
                    name: 'numeric.xeaf',
                    base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
                  },
                ],
              },
            });
      expect(created.status()).toBe(201);
      const id = (await created.json()).project.id;
      const base = '/api/projects/' + id;
      const definition =
        route === 'authored'
          ? f.definition
          : (await (await page.request.get(base + '/application')).json()).definition;
      expect(
        (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: definition.documents[0].id },
          })
        ).ok(),
      ).toBe(true);
      const seeded = await (
        await page.request.post(base + '/execute/' + f.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seeded.status, JSON.stringify(seeded.result)).toBe('completed');
      await page.goto('/#/projects/' + id + '/run');
      await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
      const dialog = page.getByRole('dialog', { name: f.batch.name });
      await dialog.getByRole('button', { name: '検索', exact: true }).click();
      await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
      await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
      await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
      await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
      await expect(dialog.getByRole('status')).toContainText('全行');
      await dialog.getByRole('button', { name: '更新', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const headers = await readRecords(page, base + '/execute/' + f.headerForm.id + '/records', {
        settle: true,
      });
      expect(headers.records).toHaveLength(2);
      if (assignment === 'empty')
        expect(
          headers.records.map(
            (row: { values: Record<string, string> }) => row.values[f.header.id + '.GROUP'],
          ),
        ).toEqual(['0.000000000000000', '0.000000000000000']);
      const details = await readRecords(page, base + '/execute/' + f.list.id + '/records', {
        settle: true,
      });
      expect(
        details.records
          .map((row: { key: { ID: string }; values: Record<string, string> }) => [
            row.key.ID,
            row.values[f.table.id + '.BATCH_ID'],
          ])
          .sort(),
      ).toEqual([
        ['1', '100'],
        ['2', '101'],
      ]);
      if (assignment === 'empty')
        expect(
          details.records.map(
            (row: { values: Record<string, string> }) => row.values[f.table.id + '.GROUP'],
          ),
        ).toEqual(['0.000000000000000', '0.000000000000000']);
      const calls = await readRecords(page, base + '/execute/' + f.calls.id + '/records', {
        settle: true,
      });
      expect(calls.records).toHaveLength(2);
      expect(
        calls.records
          .map((row: { values: Record<string, string> }) =>
            row.values[f.groups.id + '.CODE']!.trim(),
          )
          .sort(),
      ).toEqual(['100', '101']);
      expect(
        calls.records.every(
          (row: { values: Record<string, string> }) =>
            row.values[f.groups.id + '.NAME'] === 'successor',
        ),
      ).toBe(true);
    });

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
      await reloadSettled(page);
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
      await reloadSettled(page); // API apply occurred outside the retained Studio state.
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
      await reloadSettled(page);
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
      await settled(page);
      const child = page.getByRole('dialog', { name: 'バッチ項目の候補' });
      await expect(child).toBeVisible();
      await reloadSettled(page);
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
      const listed = await readRecords(page, base + '/execute/' + f.list.id + '/records?offset=0', {
        settle: true,
      });
      expect(
        listed.records.every(
          (row: { values: Record<string, string | null> }) =>
            row.values[f.table.id + '.BATCH_ID'] === null,
        ),
      ).toBe(true);
    },
  );

for (const followUp of [false, true])
  test(`integrated grouped UPDATE: generated records and actual follow-up ${followUp ? 'waits/reload' : 'off'}`, async ({
    page,
  }) => {
    const f = withSimultaneousBatchBindings(
      batchGroupingFixture(followUp ? 'WaitGroup' : 'QuietGroup'),
    );
    f.header.references[0]!.attributes.Optional = 'T';
    if (!followUp) {
      f.header.keys[0]!.fields.push('TENANT');
      const link = f.table.references.find((reference) => reference.target === f.header.id)!;
      f.table.fields.push({ ...newField('BATCH_TENANT', '生成した年度'), type: 'CHAR', size: 4 });
      link.fields.push('BATCH_TENANT');
      link.targetFields.push('TENANT');
    }
    f.follow.scripts[0]!.text = `var d=session.getOptionDialog();d.addOption('続行');d.request('生成したバッチ '+instance.parmMap.get('ID'));`;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Grouped UPDATE' } })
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
        await (
          await page.request.post(base + '/execute/' + f.seed.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).json()
      ).status,
    ).toBe('completed');
    await page.setViewportSize({ width: 440, height: 800 });
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    const dialog = page.getByRole('dialog', { name: f.batch.name });
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('browser group');
    if (!followUp)
      await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status')).toContainText('全行');
    const listed = () =>
      readRecords(page, base + '/execute/' + f.list.id + '/records?offset=0', { settle: true });
    // A suspended batch retains its shared transaction, so read storage after EXIT.
    await dialog.getByRole('button', { name: '閉じて戻る' }).click();
    await expect(dialog).toHaveCount(0);
    expect(
      (await listed()).records.every(
        (r: { values: Record<string, string | null> }) =>
          r.values[f.table.id + '.BATCH_ID'] === null,
      ),
    ).toBe(true);
    await reloadSettled(page);
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('browser group');
    if (!followUp)
      await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
    await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
    await reloadSettled(page);
    await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue(
      'browser group',
    );
    const update = dialog.getByRole('button', { name: '更新', exact: true });
    await expect(update).toBeEnabled();
    await update.click();
    if (followUp)
      for (const key of ['100', '101']) {
        const child = page.getByRole('dialog', { name: '生成したバッチ ' + key, exact: true });
        await expect(child).toBeVisible();
        await reloadSettled(page);
        await expect(child).toBeVisible();
        await child.getByRole('button', { name: '続行', exact: true }).click();
      }
    await expect(dialog).toHaveCount(0);
    const rows = (await listed()).records;
    expect(
      rows
        .map((r: { values: Record<string, string | null> }) => r.values[f.table.id + '.BATCH_ID'])
        .sort(),
    ).toEqual(['100', '100', '101']);
    const batches = await readRecords(
      page,
      base + '/execute/' + f.headerForm.id + '/records?offset=0',
      {
        settle: true,
      },
    );
    expect(batches.total).toBe(2);
    expect(
      batches.records.every(
        (r: { values: Record<string, string | null> }) =>
          r.values[f.header.id + '.COMMENT'] === 'browser group',
      ),
    ).toBe(true);
  });

test('RV-R14-12: detail KeyFields do not hide independent batch choices; selection/reload/cancel and UPDATE preserve the right keys', async ({
  page,
}) => {
  const f = withIndependentBatchList(batchGroupingFixture('IndependentBatchBrowser'));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Independent batch keys' } })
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
  const stored = async (fn: string, settle = false) =>
    (await readRecords(page, base + '/execute/' + fn + '/records?offset=0', { settle }))
      .records as { values: Record<string, string | null> }[];
  const before = await stored(f.list.id);
  expect(await stored(f.headerForm.id)).toEqual([]);
  await page.goto('/#/projects/' + project.id + '/run');
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  const choices = dialog.getByLabel('バッチ 独立候補', { exact: true });
  const open = async () => {
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await expect(dialog.getByLabel('バッチ バッチ別値', { exact: true })).toHaveValue('A');
    await expect(choices.locator('option')).toHaveText(['未選択', 'Option A', 'Option B']);
    await choices.selectOption({ label: 'Option B' });
    await expect(dialog.getByLabel('バッチ バッチ別値', { exact: true })).toHaveValue('B');
    await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
    await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
    await reloadSettled(page);
    await expect(choices.locator('option:checked')).toHaveText('Option B');
    await expect(dialog.getByLabel('バッチ バッチ別値', { exact: true })).toHaveValue('B');
    await expect(dialog.getByLabel('バッチ バッチ番号', { exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('バッチ バッチ番号', { exact: true })).toHaveValue('');
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status')).toContainText('全行');
  };
  await open();
  await dialog.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await stored(f.list.id, true)).toEqual(before);
  expect(await stored(f.headerForm.id, true)).toEqual([]);
  await reloadSettled(page);
  await open();
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const batches = await stored(f.headerForm.id, true);
  expect(batches).toHaveLength(1);
  expect(batches[0]!.values).toMatchObject({
    [f.header.id + '.BID']: '100',
    [f.header.id + '.ALT']: 'B',
  });
  const after = await stored(f.list.id, true);
  expect(after.map((row) => row.values[f.table.id + '.ALT'])).toEqual(
    before.map((row) => row.values[f.table.id + '.ALT']),
  );
  expect(after.map((row) => row.values[f.table.id + '.BATCH_ID']).sort()).toEqual([
    '100',
    null,
    null,
  ]);
});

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
    await reloadSettled(page);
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
  await reloadSettled(page);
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
