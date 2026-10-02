import { expect, test } from '@playwright/test';
import { diagnosticFixture } from '../../packages/model/src/definition-diagnostics.fixture';

test('new runtime definition with no declared references shows empty result and coverage limit', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Empty inspection' } });
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/editor`);
  const inspector = page.getByRole('region', { name: '機能の参照を検査' });
  await expect(inspector).toContainText('宣言された参照に確認事項はありません');
  await expect(inspector).toContainText('スクリプト内の動的呼び出し');
});

test('draft inspection navigates owners without save/apply, on narrow viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const created = await page.request.post('/api/projects', {
    data: { name: 'Definition inspection' },
  });
  const { project } = await created.json();
  const endpoint = `/api/projects/${project.id}/application`;
  const saved = await (await page.request.get(endpoint)).json();
  const initialRevision = saved.revision;
  const activeRevision = saved.activeRevision;
  const savedDefinition = structuredClone(saved.definition);
  const fixture = diagnosticFixture();
  fixture.menus[0]!.functions = ['MISSING_MENU'];
  fixture.menus[0]!.options![0]!.functionId = 'MISSING_MENU';
  fixture.functions[0]!.attributes.DetailFunction = 'MISSING_CHILD';
  fixture.menus.push({
    id: 'MENU_2',
    name: 'Second menu',
    functions: ['CHILD', 'MISSING_SECOND'],
    options: [
      { functionId: 'CHILD', index: '01' },
      { functionId: 'MISSING_SECOND', index: '02' },
    ],
  });
  const secondTable = structuredClone(fixture.tables[0]!);
  secondTable.id = 'SECOND_TABLE';
  secondTable.name = 'Second records';
  secondTable.scripts[0]!.id = 'SECOND_SCRIPT';
  fixture.tables[0]!.scripts = [];
  fixture.tables.push(secondTable);
  saved.definition.documents = [fixture];
  await page.goto(`/#/projects/${project.id}/editor`);
  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved.definition)),
  });
  const inspector = page.getByRole('region', { name: '機能の参照を検査' });
  await expect(inspector).toContainText('MISSING_MENU');
  await expect(inspector).toContainText('MISSING_CHILD');
  await expect(inspector).toContainText('未解析');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_MENU' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('MENU メニュー名')).toBeFocused();
  const secondMenu = page.locator('.menu-editor-card[data-menu-id="MENU_2"]');
  await secondMenu.getByRole('button', { name: 'Second menu 2 上へ' }).click();
  await expect(secondMenu.locator('li').first()).toContainText('MISSING_SECOND');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_SECOND' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('MENU_2 メニュー名')).toBeFocused();
  await expect(page.getByLabel('MENU ヘルプURL')).not.toBeFocused();
  await page.getByLabel('MENU_2 メニュー名').fill('Second menu edited');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_SECOND' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('MENU_2 メニュー名')).toBeFocused();
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_CHILD' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.locator('#definition-function-editor')).toContainText('ROOT');
  await page.getByLabel('機能名').fill('Edited but not saved');
  await expect(inspector).toContainText('MISSING_CHILD');
  await page.getByLabel('一覧から開く機能').selectOption('CHILD');
  await expect(inspector).not.toContainText('MISSING_CHILD');
  await inspector
    .locator('li')
    .filter({ hasText: 'ISOLATED' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.locator('#definition-function-editor')).toContainText('ISOLATED');
  await inspector
    .locator('p')
    .filter({ hasText: 'テーブルのスクリプト' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  const tableInspector = page.getByRole('region', {
    name: 'SECOND_TABLE テーブル定義（読み取り専用）',
  });
  await expect(tableInspector).toBeFocused();
  await expect(tableInspector).toContainText('Second records');
  await expect(tableInspector).toContainText('SECOND_SCRIPT');
  await expect(tableInspector).toContainText('throw new Error');
  await expect(tableInspector).not.toContainText('TABLE_SCRIPT');
  await expect(page.getByLabel('MENU_2 メニュー名')).toHaveValue('Second menu edited');
  await page.locator('.function-browser button').filter({ hasText: 'ROOT' }).click();
  await expect(page.getByLabel('機能名')).toHaveValue('Edited but not saved');
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  const persisted = await (await page.request.get(endpoint)).json();
  expect(persisted.revision).toBe(initialRevision);
  expect(persisted.activeRevision).toBe(activeRevision);
  expect(persisted.definition).toEqual(savedDefinition);
  expect(
    await page.evaluate(
      () =>
        (globalThis as typeof globalThis & { __diagnosticsExecuted?: boolean })
          .__diagnosticsExecuted,
    ),
  ).toBeUndefined();
});
