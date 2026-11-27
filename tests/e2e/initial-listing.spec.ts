import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { initialListingFixture } from '../fixtures/initial-listing';
import { initialListingMetadataFixture } from '../fixtures/initial-listing-metadata';
import { reloadSettled, startAndSettle } from './support/settle';

test('editable XF100 waits for explicit search, keeps the loaded page on reload and editor opt-in restores automatic listing', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserInitial');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '初期一覧' } })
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
  let queries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) queries++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  expect(queries).toBe(0);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  expect(queries).toBe(0);
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  // BR() mutates the physical row after the row was fetched: this first page shows its prior value.
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(queries).toBe(1);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(queries).toBe(1);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.observer.id) }));
  await expect(page.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'read' })).toBeVisible();
  // Navigation retains a running selection now; finish it before saving/applying definitions.
  await page.getByRole('dialog').getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.selection.id) }).click();
  await page.getByLabel('起動時に一覧表示する', { exact: true }).check();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.selection.id) }).click();
  await expect(page.getByLabel('起動時に一覧表示する', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse(
    (r) => r.url().endsWith('/execute/' + f.root.id + '/start') && r.request().method() === 'POST',
  );
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByRole('cell', { name: 'read' })).toBeVisible();
  // XF100.java:433–469 reads before display; the switched start carries the page.
  const state = await (await started).json();
  expect(state).toMatchObject({
    pending: {
      dialog: {
        kind: 'selection',
        functionId: f.selection.id,
        page: { offset: 0, loadedCount: 3, readCount: 3, hasMore: false },
      },
    },
  });
  expect(
    state.pending.dialog.page.records.map((row: { key: { ID: string } }) => row.key.ID),
  ).toEqual(['1', '2', '3']);
  expect(queries).toBe(2); // the first explicit search and the direct observer, no repeated read
});

test('direct and held deferred XF100 prepare session defaults and KUBUN/BOOLEAN choices without listing', async ({
  page,
}) => {
  const f = initialListingMetadataFixture('BrowserPreflight');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一覧の条件準備' } })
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
  for (const [code, label, order] of [
    ['A', '受付', '1'],
    ['Z', '最後', '2'],
  ]) {
    expect(
      (
        await page.request.post(
          base +
            '/execute/' +
            f.document.functions.find((fn) => fn.id.endsWith('_CodesEdit'))!.id +
            '/records',
          {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: {
                IDUSERKUBUN: 'STATUS',
                KBUSERKUBUN: code,
                TXUSERKUBUN: label,
                SQLIST: order,
              },
            },
          },
        )
      ).ok(),
    ).toBe(true);
  }
  for (const [ID, STATE, CONFIRM] of [
    ['A_FALSE', 'A', ''],
    ['A_TRUE', 'A', 'Y'],
    ['Z_FALSE', 'Z', ''],
  ]) {
    expect(
      (
        await page.request.post(base + '/execute/' + f.edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { ID, STATE, CONFIRM, CHANNEL: 'email', AMOUNT: '1.5' },
          },
        })
      ).ok(),
    ).toBe(true);
  }
  let directReads = 0;
  let heldReads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) {
      directReads++;
      heldReads++;
    }
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.list.id) }));
  const state = page.getByRole('combobox', { name: '検索条件 状態' });
  const confirm = page.getByRole('combobox', { name: '検索条件 確認済み' });
  await expect(state.locator('option:checked')).toHaveText('受付');
  await expect(state.locator('option')).toContainText(['指定なし', '受付', '最後']);
  await expect(confirm.locator('option')).toContainText(['指定なし', 'はい', 'いいえ']);
  expect(directReads).toBe(0);
  expect(
    (await (await page.request.get(base + '/execute')).json()).session.attributes.ListReads,
  ).toBe('0');
  await confirm.selectOption({ label: 'いいえ' });
  expect(directReads).toBe(0);
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'A_FALSE' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'A_TRUE' })).toHaveCount(0);
  expect(directReads).toBe(1);
  await page
    .getByRole('dialog', { name: f.list.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  heldReads = 0;
  await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.list.name });
  const nestedState = dialog.getByRole('combobox', { name: '検索条件 状態' });
  const nestedConfirm = dialog.getByRole('combobox', { name: '検索条件 確認済み' });
  await expect(nestedState.locator('option:checked')).toHaveText('受付');
  await expect(nestedState.locator('option')).toContainText(['指定なし', '受付', '最後']);
  await expect(nestedConfirm.locator('option')).toContainText(['指定なし', 'はい', 'いいえ']);
  expect(heldReads).toBe(0);
  await nestedState.selectOption({ label: '最後' });
  await nestedConfirm.selectOption({ label: 'いいえ' });
  expect(heldReads).toBe(0);
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'Z_FALSE' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'A_FALSE' })).toHaveCount(0);
  expect(heldReads).toBe(1);
});
