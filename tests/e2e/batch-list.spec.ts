import { test, expect } from './support/runtime-test';
import { batchFixture } from '../fixtures/batch-list';
import { focusOn, pressFocused, reloadSettled, startAndSettle } from './support/settle';

for (const prefix of ['BatchBrowser', 'OtherBatchBrowser'])
  test(
    prefix +
      ': extraction, selection, keyboard NEXT, edit validation/retry, restore, PREV and changed conditions',
    async ({ page }) => {
      const f = batchFixture(prefix);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Batch navigation' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      const saved = await (await page.request.get(base + '/application')).json();
      expect(
        saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === f.batch.id)
          .attributes.Unknown,
      ).toBe('preserved');
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      const seeded = await (
        await page.request.post(base + '/execute/' + f.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seeded.status, seeded.error).toBe('completed');
      await page.goto('/#/projects/' + project.id + '/run');
      await startAndSettle(page.getByRole('button', { name: new RegExp(f.batch.id) }));
      let dialog = page.getByRole('dialog', { name: f.batch.name });
      await expect(dialog.getByRole('button', { name: '選択した対象を編集' })).toBeDisabled();
      await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
      await dialog.getByRole('button', { name: '検索', exact: true }).click();
      await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
      await dialog.getByRole('checkbox', { name: '2行を選択', exact: true }).check();
      await expect(dialog.getByRole('button', { name: '選択した対象を編集' })).toBeEnabled();
      await reloadSettled(page);
      dialog = page.getByRole('dialog', { name: f.batch.name });
      await expect(dialog.getByRole('checkbox', { name: '2行を選択', exact: true })).toBeChecked();
      await focusOn(dialog.getByRole('checkbox', { name: '2行を選択', exact: true }));
      await pressFocused(page, 'F6');
      await expect(dialog.getByRole('heading', { name: '選択した対象の確認・編集' })).toBeVisible();
      await expect(dialog.locator('.runtime-list-read-state')).toHaveCount(0);
      await expect(dialog.getByRole('table')).not.toHaveAttribute('aria-describedby', /.+/);
      await expect(dialog.getByRole('textbox', { name: '1行 説明', exact: true })).toHaveValue(
        'edit-ready',
      );
      await expect(dialog.getByRole('textbox', { name: '1行 番号', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: '更新', exact: true })).toBeEnabled();
      await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('1000');
      await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
      await expect(dialog.getByRole('alert').filter({ hasText: '桁数' })).toBeVisible();
      await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('9');
      await dialog.getByRole('textbox', { name: '1行 説明', exact: true }).fill('retained draft');
      await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
      await expect(
        dialog.getByRole('status').filter({ hasText: '業務データは未保存' }),
      ).toBeVisible();
      await reloadSettled(page);
      dialog = page.getByRole('dialog', { name: f.batch.name });
      await expect(dialog.getByRole('textbox', { name: '1行 説明', exact: true })).toHaveValue(
        'retained draft',
      );
      await dialog.getByRole('button', { name: '検索条件に戻る' }).click();
      await expect(dialog.getByRole('textbox', { name: '検索条件 分類名' })).toHaveValue('Alpha');
      await expect(dialog.getByRole('checkbox', { name: '2行を選択', exact: true })).toBeChecked();
      await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
      await expect(dialog.getByRole('textbox', { name: '1行 説明', exact: true })).toHaveValue(
        'retained draft',
      );
      await dialog.getByRole('button', { name: '検索条件に戻る' }).click();
      await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Beta');
      await dialog.getByRole('button', { name: '検索', exact: true }).click();
      await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(1);
      await expect(
        dialog.getByRole('checkbox', { name: '1行を選択', exact: true }),
      ).not.toBeChecked();
      await expect(dialog.getByRole('button', { name: '選択した対象を編集' })).toBeDisabled();
      await dialog.getByRole('button', { name: '閉じて戻る' }).click();
      await expect(dialog).toHaveCount(0);
      const row = await (
        await page.request.post(base + '/execute/' + f.edit.id + '/record', {
          data: { TENANT: '2026', ID: '1' },
        })
      ).json();
      expect(row.values[f.table.id + '.COUNT']).toBe('1');
    },
  );

test('XF110 editor save/reload and apply agree with runtime initial listing/read count while preserving metadata', async ({
  page,
}) => {
  const f = batchFixture('BatchEditor');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Batch editor' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.request.post(base + '/execute/' + f.seed.id + '/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  await page.getByLabel('起動時に一覧表示する', { exact: true }).check();
  await page.getByLabel('初期検索件数', { exact: true }).fill('1');
  await expect(page.getByLabel('１行だけなら明細処理実行')).toHaveCount(0);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  await expect(page.getByLabel('起動時に一覧表示する', { exact: true })).toBeChecked();
  await expect(page.getByLabel('初期検索件数', { exact: true })).toHaveValue('1');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.batch.id) }));
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(1);
  await dialog.getByRole('button', { name: '続きを読む' }).click();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
  const saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === f.batch.id)
      .attributes.Unknown,
  ).toBe('preserved');
  await dialog.getByRole('button', { name: '閉じて戻る' }).click();
});

test('251 selected targets survive page-crossing NEXT, sparse edits, PREV and browser restore as one set', async ({
  page,
}) => {
  test.setTimeout(60000);
  // Read All and Enter Edit run BR/AR or BU for all 251 targets in one server reply
  // (about 3 s alone on the switched host, 2.4 s on the legacy host; S12m-perf).
  // Under the gate's four workers that one reply can exceed the 5 s default, so
  // only these whole-set waits get a longer budget. User decision 2026-11-28.
  const wholeSet = { timeout: 15_000 };
  // Exercise real in-flight page transitions rather than depending on local response speed.
  await page.route('**/execute/runs/*/reply', async (route) => {
    const reply = route.request().postDataJSON();
    if (reply.action === 'batchQuery' && reply.query?.offset > 0)
      await new Promise((resolve) => setTimeout(resolve, 200));
    await route.continue();
  });
  const f = batchFixture('BatchLargeBrowser');
  f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=251;');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Large batch navigation' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  const seeded = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seeded.status, seeded.error).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  let dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  // This regression intentionally edits the whole set; D13 makes that choice explicit.
  await dialog.getByRole('button', { name: '全件を読む', exact: true }).click();
  for (let offset = 0; offset < 251; offset += 50) {
    if (offset) await dialog.getByRole('button', { name: '次のページ', exact: true }).click();
    // check() is idempotent: on the outgoing, already-selected page it can return
    // before the query finishes. Wait for the incoming page's actual data first.
    await expect(
      dialog.getByRole('cell', { name: 'row' + (251 - offset), exact: true }),
    ).toBeVisible(offset ? undefined : wholeSet); // offset 0 waits for Read All
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択', exact: true }).check();
    await expect(
      dialog.getByText(`${Math.min(offset + 50, 251)}件を選択 / 対象 251件`, { exact: true }),
    ).toBeVisible();
  }
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.batch.name });
  await expect(dialog.getByText('251件を選択 / 対象 251件', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: '1行を選択', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
  await expect(dialog.getByText('1–50 / 編集対象 251件', { exact: true })).toBeVisible(wholeSet);
  await dialog.getByRole('textbox', { name: '1行 説明', exact: true }).fill('first draft');
  for (let offset = 50; offset <= 250; offset += 50)
    await dialog.getByRole('button', { name: '次の編集ページ', exact: true }).click();
  await expect(dialog.getByText('251–251 / 編集対象 251件', { exact: true })).toBeVisible();
  await dialog.getByRole('textbox', { name: '251行 説明', exact: true }).fill('last draft');
  await dialog.getByRole('button', { name: '編集値を保持', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: '業務データは未保存' })).toBeVisible();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.batch.name });
  await expect(dialog.getByRole('textbox', { name: '251行 説明', exact: true })).toHaveValue(
    'last draft',
  );
  await dialog.getByRole('button', { name: '検索条件に戻る', exact: true }).click();
  await expect(dialog.getByText('251件を選択 / 対象 251件', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '1行 説明', exact: true })).toHaveValue(
    'first draft',
    wholeSet,
  );
  for (let offset = 50; offset <= 250; offset += 50)
    await dialog.getByRole('button', { name: '次の編集ページ', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '251行 説明', exact: true })).toHaveValue(
    'last draft',
  );
  await expect(dialog.getByRole('button', { name: '更新', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});

test('batch API rejects stale step, foreign record, wrong screen and forged UPDATE without consuming held input', async ({
  page,
}) => {
  const f = batchFixture('BatchApi');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Batch API' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.request.post(base + '/execute/' + f.seed.id + '/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  let state = await (
    await page.request.post(base + '/execute/' + f.batch.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  const run = base + '/execute/runs/' + state.id;
  const oldStep = state.pending.stepId;
  state = await (
    await page.request.post(run + '/reply', {
      data: { stepId: oldStep, action: 'batchQuery', query: { refresh: crypto.randomUUID() } },
    })
  ).json();
  const stepId = state.pending.stepId;
  expect(
    (
      await page.request.post(run + '/reply', {
        data: { stepId: oldStep, action: 'batchSelect', selections: [] },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await page.request.post(run + '/reply', {
        data: {
          stepId,
          action: 'batchSelect',
          selections: [
            {
              key: { TENANT: '2026', ID: '99' },
              revision: state.pending.dialog.page.records[0].revision,
            },
          ],
        },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await page.request.post(run + '/reply', {
        data: { stepId, action: 'batchButton', source: '3' },
      })
    ).status(),
  ).toBe(422);
  expect(
    (
      await page.request.post(run + '/reply', { data: { stepId, action: 'batchEdit', edits: [] } })
    ).status(),
  ).toBe(422);
  expect((await page.request.get(run)).ok()).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).status(),
  ).toBe(409);
  const exit = await (
    await page.request.post(run + '/reply', { data: { stepId, cancel: true, source: 'MENU' } })
  ).json();
  expect(exit.result).toMatchObject({ RETURN_CODE: '21', RETURN_TO: 'MENU' });
});
