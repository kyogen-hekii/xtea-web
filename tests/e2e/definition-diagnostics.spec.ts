import { expect, test } from './support/owner-test';
import { diagnosticFixture } from '../../packages/model/src/definition-diagnostics.fixture';
import { chooseFiles } from './support/settle';

test('new runtime definition with no declared references shows empty result and coverage limit', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Empty inspection' } });
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/editor`);
  const inspector = page.getByRole('region', { name: '機能の参照を検査' });
  await expect(inspector).toContainText('宣言された参照に確認事項はありません');
  await expect(inspector).toContainText('動的呼び出し');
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
  fixture.menus[0]!.attributes = { FunctionsToBeLoaded: 'UNKNOWN_PRELOAD' };
  fixture.functions[0]!.attributes.DetailFunction = 'MISSING_CHILD';
  fixture.functions[0]!.buttons.push({ caption: 'Unknown', action: 'CALL(DIAGNOSTIC_UNKNOWN)' });
  fixture.functions[0]!.attributes.BatchRecordFunction = 'UNKNOWN_RETAINED';
  fixture.functions[0]!.attributes.KeyFields = 'UNKNOWN_KEY';
  fixture.functions[0]!.attributes.OrderBy = 'TABLE.UNKNOWN_ORDER(D)';
  fixture.attributes.NumberingTable = 'MISSING_NUMBERING';
  fixture.tables[0]!.fields.push({
    id: 'CODE',
    name: 'Code',
    type: 'CHAR',
    size: 8,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  });
  fixture.functions[0]!.columns.push({
    source: 'TABLE.CODE',
    caption: '',
    options: '',
    visible: true,
  });
  fixture.functions[0]!.sourceNodeId = 'SRC_FN';
  fixture.sourceTree = JSON.stringify({
    id: 'SRC_ROOT',
    name: 'System',
    attributes: {},
    children: [
      {
        id: 'SRC_FN',
        name: 'Function',
        attributes: { ID: 'ROOT' },
        children: [
          {
            id: 'SRC_BATCH',
            name: 'BatchField',
            attributes: { DataSource: 'TABLE.CODE', FieldOptions: 'PROMPT_CALL(CHILD)' },
            children: [],
          },
        ],
      },
    ],
  });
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
  secondTable.scripts[0]!.text = 'instance.callFunction(dynamicID)';
  fixture.tables[0]!.scripts = [];
  fixture.tables.push(secondTable);
  saved.definition.documents = [fixture];
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved.definition)),
  });
  const inspector = page.getByRole('region', { name: '機能の参照を検査' });
  await expect(inspector).toContainText('MISSING_MENU');
  await expect(inspector).toContainText('MISSING_CHILD');
  await inspector
    .locator(':scope > ul > li')
    .filter({ hasText: 'UNKNOWN_PRELOAD' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('MENU FunctionsToBeLoaded')).toBeFocused();
  await page.getByLabel('MENU FunctionsToBeLoaded').fill('CHILD');
  await expect(inspector).not.toContainText('UNKNOWN_PRELOAD');
  await inspector
    .locator(':scope > ul > li')
    .filter({ hasText: 'DIAGNOSTIC_UNKNOWN' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(
    page
      .getByRole('region', { name: '操作と呼び出し' })
      .locator('.button-definition')
      .last()
      .locator('label:nth-child(2) input'),
  ).toBeFocused();
  await expect(inspector).toContainText('未確定');
  await inspector
    .locator(':scope > ul > li')
    .filter({ hasText: 'UNKNOWN_RETAINED' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.locator('[data-native-attributes]')).toBeFocused();
  await expect(page.locator('[data-native-attributes]')).toContainText('UNKNOWN_RETAINED');
  for (const missing of ['UNKNOWN_KEY', 'UNKNOWN_ORDER']) {
    const retained = page.locator('details[data-definition-retained]');
    await retained.locator('summary').click();
    await expect(retained).not.toHaveAttribute('open', '');
    await inspector
      .locator(':scope > ul > li')
      .filter({ hasText: missing })
      .getByRole('button', { name: '定義へ移動' })
      .click();
    await expect(retained).toHaveAttribute('open', '');
    await expect(page.locator('[data-native-attributes]')).toBeFocused();
    await expect(page.locator('[data-native-attributes]')).toContainText(missing);
  }
  await inspector
    .locator(':scope > ul > li')
    .filter({ hasText: 'MISSING_NUMBERING' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  const documentInspector = page.getByRole('region', { name: '現在の文書定義（読み取り専用）' });
  await expect(documentInspector).toBeFocused();
  await expect(documentInspector).toContainText('MISSING_NUMBERING');
  await inspector.getByRole('combobox', { name: '使途要素' }).selectOption('field:TABLE.CODE');
  await inspector
    .locator('.field-definition-body li')
    .filter({ hasText: 'function:ROOT / columns[1]' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(
    page.getByRole('region', { name: '一覧の表示項目' }).getByLabel('TABLE.CODE のオプション'),
  ).toBeFocused();
  await inspector
    .locator('.field-definition-body li')
    .filter({ hasText: 'sourceTree.BatchField' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.locator('[data-native-children]')).toBeFocused();
  await expect(page.locator('[data-native-children]')).toContainText('SRC_BATCH');
  await inspector.getByRole('combobox', { name: '使途要素' }).selectOption('function:CHILD');
  await expect(inspector).toContainText('details[TAB].buttons[1]');
  await inspector
    .locator('.field-definition-body li')
    .filter({ hasText: 'function:ROOT / filters' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('機能属性 ID', { exact: true })).toHaveValue('ROOT');
  await inspector.getByRole('combobox', { name: '使途要素' }).selectOption('table:TABLE');
  await expect(inspector.locator('.field-definition-body')).toContainText('function:ROOT / table');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_SCRIPT' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByRole('textbox', { name: 'スクリプト' }).first()).toBeFocused();
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_MENU' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(
    page.locator('.menu-editor-card[data-menu-id="MENU"] .menu-entry-list li').first(),
  ).toBeFocused();
  const secondMenu = page.locator('.menu-editor-card[data-menu-id="MENU_2"]');
  await secondMenu.getByRole('button', { name: 'Second menu 2 上へ' }).click();
  await expect(secondMenu.locator('li').first()).toContainText('MISSING_SECOND');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_SECOND' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(secondMenu.locator('.menu-entry-list li').first()).toBeFocused();
  await expect(page.getByLabel('MENU ヘルプURL')).not.toBeFocused();
  await page.getByLabel('MENU_2 メニュー名').fill('Second menu edited');
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_SECOND' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(secondMenu.locator('.menu-entry-list li').first()).toBeFocused();
  await inspector
    .locator('li')
    .filter({ hasText: 'MISSING_CHILD' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  // The panel also contains references/options for other functions, so merely
  // containing ROOT does not prove the diagnostic navigation selected its owner.
  await expect(page.getByLabel('機能属性 ID', { exact: true })).toHaveValue('ROOT');
  // Diagnostic navigation also schedules focus onto this attribute. Wait for
  // that destination before fill(), otherwise it can steal focus between the
  // native selection and insertText and append the name to MISSING_CHILD.
  await expect(page.getByLabel('機能属性 DetailFunction', { exact: true })).toBeFocused();
  await expect(page.getByLabel('機能属性 DetailFunction', { exact: true })).toHaveValue(
    'MISSING_CHILD',
  );
  await page.getByLabel('機能名').fill('Edited but not saved');
  // Wait for the draft-derived browser label, not the input's native fill value,
  // before another control writes a replacement of the same function definition.
  await expect(page.locator('.function-browser button.selected strong')).toHaveText(
    'Edited but not saved',
  );
  await expect(inspector).toContainText('MISSING_CHILD');
  await page.getByLabel('一覧から開く機能').selectOption('CHILD');
  await expect(page.getByLabel('機能名')).toHaveValue('Edited but not saved');
  await expect(inspector).not.toContainText('MISSING_CHILD');
  await inspector
    .locator(':scope > ul > li')
    .filter({ hasText: '明示的な参照が見つかりません: ISOLATED' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('機能属性 ID', { exact: true })).toHaveValue('ISOLATED');
  await inspector
    .locator('p')
    .filter({ hasText: '動的または解析できない callFunction' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  const tableInspector = page.getByRole('region', {
    name: 'SECOND_TABLE テーブル定義（読み取り専用）',
  });
  await expect(tableInspector).toBeFocused();
  await expect(tableInspector).toContainText('Second records');
  await expect(tableInspector).toContainText('SECOND_SCRIPT');
  await expect(tableInspector).toContainText('instance.callFunction(dynamicID)');
  await expect(tableInspector).not.toContainText('TABLE_SCRIPT');
  await expect(page.getByLabel('MENU_2 メニュー名')).toHaveValue('Second menu edited');
  await page.locator('.function-browser button').filter({ hasText: 'ROOT' }).click();
  await expect(page.getByLabel('機能名')).toHaveValue('Edited but not saved');
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await expect(
    inspector.getByRole('combobox', { name: '使途要素' }).locator('option'),
  ).toContainText([
    '参照先を選択',
    'function: ROOT',
    'function: CHILD',
    'function: AFTER',
    'function: ISOLATED',
    'function: FUNCTION_5',
    'table: TABLE',
    'field: TABLE.CODE',
    'table: SECOND_TABLE',
  ]);
  const persisted = await (await page.request.get(endpoint)).json();
  expect(persisted.revision).toBe(initialRevision);
  expect(persisted.activeRevision).toBe(activeRevision);
  expect(persisted.definition).toEqual(savedDefinition);
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('.function-browser button').filter({ hasText: 'ROOT' }).click();
  await page.getByRole('button', { name: '機能を削除' }).click();
  await expect(
    inspector.getByRole('combobox', { name: '使途要素' }).locator('option[value="function:ROOT"]'),
  ).toHaveCount(0);
  await expect(inspector).toContainText('参照先がありません: ROOT');
  const renamed = structuredClone(saved.definition);
  renamed.documents[0].functions[0].id = 'RENAMED';
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'renamed.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(renamed)),
  });
  await inspector.getByRole('combobox', { name: '使途要素' }).selectOption('function:CHILD');
  await inspector
    .locator('.field-definition-body li')
    .filter({ hasText: 'function:RENAMED / sourceTree.BatchField' })
    .getByRole('button', { name: '定義へ移動' })
    .click();
  await expect(page.getByLabel('機能属性 ID', { exact: true })).toHaveValue('RENAMED');
  await expect(page.locator('[data-native-children]')).toBeFocused();
  expect(
    await page.evaluate(
      () =>
        (globalThis as typeof globalThis & { __diagnosticsExecuted?: boolean })
          .__diagnosticsExecuted,
    ),
  ).toBeUndefined();
});
