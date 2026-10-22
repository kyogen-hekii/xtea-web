import { test, expect } from './support/runtime-test';
import { filterHistoryFixture } from '../fixtures/filter-history';
import { reloadSettled } from './support/settle';

test('normal filter defaults stay typed and tab-local; held invocation overrides, search and reload retain the current values', async ({
  page,
  context,
}) => {
  const f = filterHistoryFixture('BrowserHistory');
  f.list.filters[0]!.options = 'VALUE(SESSION_ATTRIBUTE:Initial)';
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('Initial','A');",
    },
  ];
  f.start.scripts[0]!.text = `instance.parmMap.put('${f.table.id}.NOTE','B');instance.callFunction('${f.list.id}');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索履歴と初期値' } })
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
  for (const [ID, NOTE, N, FLAG] of [
    ['a', 'A', '0', 'N'],
    ['b', 'B', '0', 'N'],
    ['yes', 'A', '0', 'Y'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/' + f.edit.id + '/records', {
          data: { definitionRevision: 1, values: { ID, NOTE, N, FLAG } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  await expect(page.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('A');
  await expect(page.getByLabel('検索条件 数値', { exact: true })).toHaveValue('0');
  await expect(page.getByLabel('検索条件 確認', { exact: true })).toHaveValue('v:1'); // the select encodes false code N by index
  const second = await context.newPage();
  await second.goto('/#/projects/' + project.id + '/run');
  // The same client resumes the existing direct XF100 invocation on another browser tab.
  await expect(second.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('A');
  await page.getByLabel('検索条件 メモ', { exact: true }).fill('B');
  await expect(second.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('A');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'yes', exact: true })).toHaveCount(0);
  await second.close();
  await page
    .getByRole('dialog', { name: f.list.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: f.list.name })).toHaveCount(0);
  await page.getByRole('button', { name: new RegExp(f.start.id) }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: f.list.name });
  await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('B');
  await expect(dialog.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.list.name });
  await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('B');
  await expect(dialog.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});

test('unbound user defaults stay visible and recoverable, and cookies never become authenticated user history', async ({
  page,
  browser,
}) => {
  const f = filterHistoryFixture('BrowserUnbound');
  f.list.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:EmployeeNo)';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '未認証の検索値' } })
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
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name });
  await expect(dialog.getByText(/利用者の選択・認証/)).toBeVisible();
  await dialog.getByLabel('検索条件 メモ', { exact: true }).fill('MANUAL');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByText('候補がありません。')).toBeVisible();
  const active = await (await page.request.get(base + '/execute')).json();
  const run = active.execution;
  const otherContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const denied = await otherContext.request.post(base + '/execute/runs/' + run.id + '/query', {
    data: { stepId: run.pending.stepId, query: { filters: '{"0":"CHANGED"}' } },
  });
  expect(denied.status()).toBe(404);
  await otherContext.close();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const stale = await page.request.post(base + '/execute/runs/' + run.id + '/query', {
    data: { stepId: run.pending.stepId, query: { filters: '{"0":"STALE"}' } },
  });
  expect(stale.status()).toBe(409);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: f.list.name }).getByLabel('検索条件 メモ', { exact: true }),
  ).toHaveValue('');
  await page
    .getByRole('dialog', { name: f.list.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
});
