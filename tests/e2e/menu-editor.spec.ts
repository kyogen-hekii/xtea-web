import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

test('menu editing saves/reloads, keeps a saved draft inactive until apply and renders safe help/order', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Menu workflow' } });
  const { project } = await created.json();
  const path = `/#/projects/${project.id}`;
  await page.goto(path + '/modeler');
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
  await page.getByRole('button', { name: 'メニューを追加', exact: true }).click();
  const menu = page.locator('.menu-editor-card');
  const menuId = await menu.getByLabel(/ メニュー名/).getAttribute('aria-label');
  await menu.getByLabel(/ メニュー名/).fill('Operations');
  await page.locator('.function-browser button').filter({ hasText: 'FUNCTION_1' }).click();
  await page.getByRole('checkbox', { name: 'Operations' }).check();
  await page.locator('.function-browser button').filter({ hasText: 'FUNCTION_2' }).click();
  await page.getByRole('checkbox', { name: 'Operations' }).check();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByLabel('実行メニュー').selectOption({ label: 'Operations' });
  await expect(page.locator('.runner-layout .function-browser > button').first()).toContainText(
    'FUNCTION_1',
  );
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await menu.getByLabel(/ メニュー名/).fill('Operations updated');
  await menu.getByLabel(/ ヘルプURL/).fill('https://example.org/manual');
  await menu.getByRole('button', { name: /2 上へ/ }).click();
  await expect(menu.locator('li').first()).toContainText('FUNCTION_2');
  let resumePut!: () => void;
  let putStarted!: () => void;
  const pendingPut = new Promise<void>((resolve) => {
    resumePut = resolve;
  });
  const interceptedPut = new Promise<void>((resolve) => {
    putStarted = resolve;
  });
  await page.route(`**/api/projects/${project.id}/application`, async (route) => {
    if (route.request().method() === 'PUT') {
      putStarted();
      await pendingPut;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await interceptedPut;
  await expect(menu.getByLabel(/ メニュー名/)).toBeDisabled();
  await expect(menu.getByLabel(/ ヘルプURL/)).toBeDisabled();
  await expect(menu.getByRole('button', { name: /1 下へ/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'メニューを追加', exact: true })).toBeDisabled();
  await expect(
    menu.getByLabel(/ メニュー名/).fill('Lost during save', { timeout: 250 }),
  ).rejects.toThrow();
  resumePut();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await page.unroute(`**/api/projects/${project.id}/application`);
  await expect(menu.getByLabel(/ メニュー名/)).toHaveValue('Operations updated');
  await expect(menu.getByLabel(/ ヘルプURL/)).toHaveValue('https://example.org/manual');
  await expect(menu.locator('li').first()).toContainText('FUNCTION_2');
  await reloadSettled(page);
  await expect(page.getByLabel(menuId!)).toHaveValue('Operations updated');
  await expect(menu.locator('li').first()).toContainText('FUNCTION_2');
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByLabel('実行メニュー').selectOption({ label: 'Operations' });
  await expect(page.locator('.runner-layout .function-browser > button').first()).toContainText(
    'FUNCTION_1',
  );
  await expect(
    page.getByLabel('実行メニュー').locator('option', { hasText: 'Operations updated' }),
  ).toHaveCount(0);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByLabel('実行メニュー').selectOption({ label: 'Operations updated' });
  await expect(page.locator('.runner-layout .function-browser > button').first()).toContainText(
    'FUNCTION_2',
  );
  expect(
    (
      await page.request.put(`/api/projects/${project.id}/host-access`, {
        data: {
          revision: 0,
          policy: { programs: [], folders: [], destinations: ['https://example.org'] },
        },
      })
    ).ok(),
  ).toBe(true);
  await reloadSettled(page);
  await page.getByLabel('実行メニュー').selectOption({ label: 'Operations updated' });
  await expect(page.getByRole('link', { name: 'Operations updated のヘルプ' })).toHaveAttribute(
    'href',
    '#help',
  );
  await expect(page.getByRole('link', { name: 'Operations updated のヘルプ' })).not.toHaveAttribute(
    'target',
    '_blank',
  );
});

test('imported unsafe/broken menu references remain visible but never launch', async ({ page }) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Imported menu' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const response = await page.request.get(route);
  const state = await response.json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  expect(doc).toBeTruthy();
  doc.menus.push({
    id: 'IMPORTED',
    name: 'Unsafe',
    helpUrl: 'javascript:alert(1)',
    functions: ['missing'],
    options: [{ functionId: 'missing', index: '07', attributes: { Future: 'keep' } }],
  });
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  await expect(
    page.getByRole('alert').filter({ hasText: 'プロジェクト内の相対パス' }),
  ).toBeVisible();
  await expect(page.locator('.menu-editor-card .menu-entry-list > li')).toContainText(
    '機能定義なし',
  );
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await expect(page.locator('.menu-editor-card .menu-entry-list > li')).toContainText(
    '機能定義なし',
  );
  const persisted = await (await page.request.get(route)).json();
  expect(
    persisted.definition.documents.find((item: { kind: string }) => item.kind === 'runtime')
      .menus[0].options[0].attributes.Future,
  ).toBe('keep');
  await expect(page.locator('.menu-editor-card a[href^="javascript:"]')).toHaveCount(0);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByLabel('実行メニュー').selectOption({ label: 'Unsafe' });
  await expect(page.getByRole('alert').filter({ hasText: '安全でないパス' })).toBeVisible();
  await expect(
    page.locator('.runner-layout .function-browser > button').filter({ hasText: 'missing' }),
  ).toBeDisabled();
  await expect(page.locator('.runner-layout a[href^="javascript:"]')).toHaveCount(0);
});
