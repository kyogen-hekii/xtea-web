import { expect, test } from './support/owner-test';
import { newFunction, newTable } from '@xtea/model';
import { chooseFiles, reloadSettled } from './support/settle';

test('I01 PDF-spelled menu caption is editable and exports to its original attribute', async ({
  page,
}) => {
  const xml =
    '<System Name="Legacy"><Subsystem ID="S" Name="Functions"/><Function Type="XF000" ID="A" SubsystemID="S" Name="Action" Script="// script"/><Menu ID="M" Name="Menu"><Option FunctionID="A" Index="0" Name="PDF caption" Extra="keep"/></Menu></System>';
  const imported = await page.request.post('/api/imports', {
    data: {
      name: 'Menu dialect',
      files: [{ name: 'legacy.xeaf', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(imported.ok()).toBe(true);
  const { project } = await imported.json();
  await page.goto(`/#/projects/${project.id}/editor`);
  const caption = page.getByLabel('M オプション 1 記述', { exact: true });
  await expect(caption).toHaveValue('PDF caption');
  await caption.fill('New caption');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await expect(caption).toHaveValue('New caption');
  const route = `/api/projects/${project.id}/application`;
  const saved = await (await page.request.get(route)).json();
  const output = await page.request.get(`${route}/export/${saved.definition.documents[0].id}`);
  expect(output.ok()).toBe(true);
  const edited = await output.text();
  expect(edited).toContain('Name="New caption"');
  expect(edited).toContain('Extra="keep"');
  expect(edited).not.toContain('OptionName=');
});

test('E05 canonical menu options retain duplicate and blank links, arbitrary slots, preload and safe help across draft/save/reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const created = await page.request.post('/api/projects', { data: { name: 'Menu E05' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.menus.push({
    id: 'MENU',
    name: 'Menu',
    functions: ['F', 'F'],
    helpUrl: 'javascript:alert(1)',
    attributes: { Future: 'stay', FunctionsToBeLoaded: 'MISSING' },
    options: [
      { identity: crypto.randomUUID(), functionId: 'F', index: '10', attributes: { Extra: 'one' } },
      {
        identity: crypto.randomUUID(),
        functionId: 'F',
        index: '10',
        optionName: 'Other',
        attributes: { Extra: 'two' },
      },
      {
        identity: crypto.randomUUID(),
        functionId: '',
        index: '18',
        attributes: { Extra: 'blank' },
      },
    ],
  });
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const card = page.locator('.menu-editor-card').first();
  await expect(page.getByRole('region', { name: 'メニューの編集' })).toContainText(
    '利用者に許可されたメニューから機能定義を準備します',
  );
  await expect(card.getByRole('alert').filter({ hasText: 'Index が重複' })).toHaveCount(2);
  const helpWarning = card.getByRole('alert').filter({ hasText: '安全なhttp(s)' });
  await expect(helpWarning).toBeVisible();
  await expect(helpWarning).toContainText('相対パスは認可後に隔離表示または資料をダウンロード');
  await expect(helpWarning).toContainText('file: URLは所有者の許可フォルダ内のみ');
  await expect(card.locator('a[href^="javascript:"],a[href^="file:"]')).toHaveCount(0);
  await expect(
    card.getByRole('alert').filter({ hasText: '参照先がありません: MISSING' }),
  ).toBeVisible();
  await card.getByLabel('MENU オプション 2 記述').fill('Alias');
  await card.getByLabel('MENU オプション 2 Index').fill('42');
  await card.getByLabel('MENU オプション 1 機能 ID').fill('');
  await card.getByLabel('MENU FunctionsToBeLoaded').fill('F;MISSING');
  await card.getByLabel('MENU ヘルプURL').fill('https://example.org/help');
  await expect(helpWarning).toHaveCount(0);
  await card.getByRole('button', { name: 'オプションを追加' }).click();
  await card.getByLabel('MENU オプション 4 機能 ID').fill('NEW');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await expect(card.getByLabel('MENU オプション 3 記述')).toHaveValue('Alias');
  await expect(card.getByLabel('MENU オプション 3 Index')).toHaveValue('42');
  await expect(card.getByLabel('MENU オプション 1 機能 ID')).toHaveValue('');
  await expect(card.getByLabel('MENU FunctionsToBeLoaded')).toHaveValue('F;MISSING');
  const saved = await (await page.request.get(route)).json();
  const menu = saved.definition.documents.find((item: { kind: string }) => item.kind === 'runtime')
    .menus[0];
  expect(menu.attributes.Future).toBe('stay');
  expect(menu.options.map((o: { attributes?: { Extra?: string } }) => o.attributes?.Extra)).toEqual(
    ['one', 'blank', 'two', undefined],
  );
  expect(new Set(menu.options.map((o: { identity: string }) => o.identity)).size).toBe(4);
  await card.getByRole('button', { name: 'このメニューを削除' }).click();
  await expect(page.locator('.menu-editor-card')).toHaveCount(0);
  await reloadSettled(page); // unsaved deletion must not affect persisted data
  await expect(page.locator('.menu-editor-card')).toHaveCount(1);
});

test('E05 old functions-only menu materializes distinct native slots on first edit and addition', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Old menus' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.menus = [{ id: 'OLD', name: 'Old', functions: ['A', 'B'] }];
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'old.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const card = page.locator('.menu-editor-card');
  await card.getByLabel('OLD オプション 2 記述').fill('Caption');
  await card.getByLabel('OLD オプション 1 機能 ID').fill('CHANGED');
  await card.getByRole('button', { name: 'オプションを追加' }).click();
  await card.getByLabel('OLD オプション 3 機能 ID').fill('C');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  const saved = await (await page.request.get(route)).json();
  const options = saved.definition.documents.find(
    (item: { kind: string }) => item.kind === 'runtime',
  ).menus[0].options;
  expect(options.map((entry: { index: string }) => entry.index)).toEqual(['0', '1', '2']);
  expect(options.map((entry: { functionId: string }) => entry.functionId)).toEqual([
    'CHANGED',
    'B',
    'C',
  ]);
  await expect(card.getByLabel('OLD オプション 2 記述')).toHaveValue('Caption');
});

test('E05 hierarchy preview navigates call edges without executing; create/edit/remove menus and options', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Menu tree' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  const table = newTable('T', 'T', 0);
  const start = newFunction('START', table, 'XF100');
  start.attributes.DetailFunction = 'NEXT';
  start.buttons = [{ caption: 'missing', action: 'CALL(GONE)' }];
  const next = newFunction('NEXT', table, 'XF200');
  next.attributes.FunctionAfterInsert = 'START';
  doc.tables.push(table);
  doc.functions.push(start, next);
  doc.menus.push({
    id: 'M',
    name: 'Tree',
    functions: ['START'],
    options: [{ identity: crypto.randomUUID(), index: '0', functionId: 'START' }],
  });
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const card = page.locator('.menu-editor-card').first();
  await card.getByText('メニューツリー').click();
  await expect(card.getByText('循環・ここで停止')).toBeVisible();
  await expect(card.getByText('GONE（機能定義なし）')).toBeVisible();
  await card.getByRole('button', { name: /\(NEXT\)/ }).click();
  await expect(page.locator('#definition-function-editor')).toBeVisible();
  await page.getByRole('button', { name: 'メニューを追加', exact: true }).click();
  const added = page.locator('.menu-editor-card').last();
  await added.getByLabel(/メニューID/).fill('SECOND');
  await added.getByRole('button', { name: 'オプションを追加' }).click();
  await added.getByLabel('SECOND オプション 1 機能 ID').fill('NEXT');
  await card.getByRole('button', { name: /1 削除/ }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await expect(page.locator('.menu-editor-card')).toHaveCount(2);
  await expect(
    page.locator('.menu-editor-card').first().locator('.menu-entry-list > li'),
  ).toHaveCount(0);
  await expect(
    page.locator('.menu-editor-card').last().getByLabel('SECOND オプション 1 機能 ID'),
  ).toHaveValue('NEXT');
  await page
    .locator('.menu-editor-card')
    .last()
    .getByRole('button', { name: 'このメニューを削除' })
    .click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await expect(page.locator('.menu-editor-card')).toHaveCount(1);
});
