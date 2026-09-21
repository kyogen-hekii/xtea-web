import { expect, test } from '@playwright/test';
import { headerKeyInputFixture } from '../fixtures/header-key-input';

const NOT_FOUND = '＊指定されたキー値を持つデータが存在しません。';
const NULL_REJECTED = '正しい値を指定してください。';

test('missing keys wait for input, allow correcting a missing row and cancel', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerKeyInputFixture('KeyBrowser');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'キー入力の見出し呼出' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: m.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const values of [
    { TENANT: '2026', CODE: 'A', TITLE: '最初の事業所' },
    { TENANT: '2027', CODE: 'B', TITLE: '次の事業所' },
  ])
    expect(
      (
        await page.request.post(base + '/execute/KeyBrowser_PROJECT_EDIT/records', {
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const keyDialog = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(keyDialog.getByText('＊キー値を入力して「OK」を押してください。')).toBeVisible();
  await keyDialog.getByLabel('年度', { exact: true }).fill('2026');
  await keyDialog.getByLabel('コード', { exact: true }).fill('Z');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  // The original re-opens the same dialog with the not-found text and keeps the attempt.
  await expect(keyDialog.getByText(NOT_FOUND)).toBeVisible();
  await expect(keyDialog.getByLabel('年度', { exact: true })).toHaveValue('2026');
  await expect(keyDialog.getByLabel('コード', { exact: true })).toHaveValue('Z');
  await keyDialog.getByLabel('コード', { exact: true }).fill('A');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  const panel = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(panel.getByRole('definition').filter({ hasText: '最初の事業所' })).toBeVisible();
  await panel.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('処理が完了しました');
  expect(errors).toEqual([]);
});

test('empty text keys are rejected, cleared numeric input retries, and reload restores the dialog', async ({
  page,
}) => {
  const m = headerKeyInputFixture('KeyReload');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'キー入力の再読込' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/KeyReload_PROJECT_EDIT/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '再読込の行' } },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let keyDialog = page.getByRole('dialog', { name: m.header.name, exact: true });
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(keyDialog.getByText(NULL_REJECTED)).toBeVisible();
  // The native numeric key can be cleared: its exact reply is accepted as internal string "0",
  // reaches the read, and returns to the correction dialog without the ordinary 422 validation.
  await keyDialog.getByLabel('コード', { exact: true }).fill('A');
  await keyDialog.getByLabel('年度', { exact: true }).fill('');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(keyDialog.getByText(NOT_FOUND)).toBeVisible();
  await expect(keyDialog.getByLabel('年度', { exact: true })).toHaveValue('');
  await expect(keyDialog.getByLabel('コード', { exact: true })).toHaveValue('A');
  // A type/digit violation reuses the shared input dialog rejection and keeps the typed value.
  await keyDialog.getByLabel('年度', { exact: true }).fill('abc');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(keyDialog.getByRole('alert')).toContainText('年度');
  await expect(keyDialog.getByLabel('年度', { exact: true })).toHaveValue('abc');
  // A not-found attempt reaches the server: the retry dialog with kept values survives a reload.
  await keyDialog.getByLabel('年度', { exact: true }).fill('2026');
  await keyDialog.getByLabel('コード', { exact: true }).fill('Z');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(keyDialog.getByText(NOT_FOUND)).toBeVisible();
  await page.reload();
  keyDialog = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(keyDialog.getByText(NOT_FOUND)).toBeVisible();
  await expect(keyDialog.getByLabel('年度', { exact: true })).toHaveValue('2026');
  await expect(keyDialog.getByLabel('コード', { exact: true })).toHaveValue('Z');
  await keyDialog.getByLabel('コード', { exact: true }).fill('A');
  await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
  const panel = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(panel.getByRole('definition').filter({ hasText: '再読込の行' })).toBeVisible();
  // Cancel from the open panel ends the frame like the original close button.
  await panel.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('処理が完了しました');
});

test('cancelling the key input dialog itself closes with 01 and commits the shared transaction', async ({
  page,
}) => {
  const m = headerKeyInputFixture('KeyCancel');
  // A parent pending write before the call: the 01 close shares the commit like closeFunction.
  m.root.scripts[0]!.text =
    `var op=instance.createTableOperator('UPDATE','${m.table.id}');` +
    `op.addValue('TITLE','parent pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();` +
    m.root.scripts[0]!.text;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'キー入力の取消' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/KeyCancel_PROJECT_EDIT/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const keyDialog = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(keyDialog.getByText('＊キー値を入力して「OK」を押してください。')).toBeVisible();
  await keyDialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('処理が完了しました');
  const list = await (await page.request.get(base + '/execute/KeyCancel_LIST/records')).json();
  const parent = (
    list.records as { key: Record<string, string>; values: Record<string, string> }[]
  ).find((row) => row.key.CODE === 'A');
  expect(parent?.values['KeyCancel_PROJECT.TITLE']).toBe('parent pending');
});
