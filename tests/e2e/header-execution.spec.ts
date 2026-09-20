import { expect, test } from '@playwright/test';
import { headerExecutionFixture, headerRule } from '../fixtures/header-execution';

test('common XF300 retains search and tab through child save, browser recovery and mobile layout', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerExecutionFixture('HeaderBrowser');
  m.root.scripts[0]!.text =
    "instance.parmMap.put('DISABLED_BUTTON_LIST','3');" + m.root.scripts[0]!.text;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '共通呼出の見出し・明細' } })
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
  expect(
    (
      await page.request.post(base + '/execute/' + m.edit.id + '/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '親の名前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.request.post(base + '/execute/HeaderBrowser_TASK_EDIT/records', {
    data: {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'visible task' },
    },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('visible task', { exact: true })).toBeVisible();
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeDisabled();
  const searched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery',
  );
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('visible');
  await searched;
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeFocused();
  await header.getByRole('tab').nth(1).click();
  await expect(header.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await header.getByRole('tab').nth(0).click();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
  const record = page.getByRole('dialog', { name: m.edit.name, exact: true });
  await record.getByRole('button', { name: '編集する', exact: true }).click();
  await record.getByLabel('プロジェクト名', { exact: true }).fill('子で保存');
  await record.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(header.getByRole('definition').filter({ hasText: '子で保存' })).toBeVisible();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/execute/runs/*', async (route) => {
    if (route.request().method() === 'GET') {
      await gate;
      await route.continue();
    } else await route.continue();
  });
  await page.reload();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeDisabled();
  release();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeEnabled();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  await page.unrouteAll({ behavior: 'wait' });
  await page.screenshot({ path: '.scratch/header-execution-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: '.scratch/header-execution-mobile.png', fullPage: true });
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).press('Escape');
  await expect(header).toHaveCount(0);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  const detail = page.getByRole('region', { name: '明細定義 1', exact: true });
  const add = detail.getByRole('group', { name: 'ボタン 2', exact: true });
  await add.getByLabel('ボタン番号', { exact: true }).fill('13');
  await add.getByRole('combobox', { name: '配置位置', exact: true }).selectOption('0');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await page.reload();
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await expect(add.getByLabel('ボタン番号', { exact: true })).toHaveValue('13');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(m.root.id) }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeEnabled();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('detail read input resumes the pending search instead of using a separate query connection', async ({
  page,
}) => {
  const m = headerExecutionFixture('HeaderInput');
  m.header.details[0]!.scripts.push(
    headerRule(
      `
    var count=(instance.getVariant('count') || 0) + 1; instance.setVariant('count',count);
    session.getInputDialog().request('読取確認 ' + count);
  `,
      'BR',
    ),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '明細読取の入力待ち' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.edit.id + '/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '入力待ちの親' } },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '読取確認 1', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('kept');
  await page
    .getByRole('dialog', { name: '読取確認 2', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'kept',
  );
  await page.reload();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'kept',
  );
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
});
