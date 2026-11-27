import { expect, test, type Page } from './support/owner-test';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { reloadSettled, settled } from './support/settle';

const scan = (page: Page) => page.getByRole('region', { name: '編集定義を走査・置換' });
async function setup(page: Page) {
  const document = newDocument('runtime', 'GRAMMAR', 'Grammar');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    newField('LABEL', 'Label'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('SCAN', table, 'XF100');
  fn.name = 'LABEL function';
  fn.attributes.FixedWhere = "LABEL = 'Needle'";
  fn.scripts = [
    {
      id: 'RULE',
      name: 'Rule',
      event: 'BR',
      phase: '',
      text: 'var message = "Needle";',
      attributes: { Keep: 'unknown' },
    },
  ];
  document.tables = [table];
  document.functions = [fn];
  document.sourceTree = '<System Name="unchanged provenance"/>';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'E14 grammar' } })
  ).json();
  const route = '/api/projects/' + project.id + '/application';
  expect(
    (
      await page.request.put(route, {
        data: {
          revision: 0,
          definition: { formatVersion: 2, documents: [document], mappings: [] },
        },
      })
    ).ok(),
  ).toBeTruthy();
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: /SCAN/ }).click();
  return { route, document };
}
async function select(page: Page, query: string, attribute: string) {
  await scan(page).getByLabel('定義走査の検索文字列').fill(query);
  await scan(page)
    .getByRole('list', { name: '定義走査の結果' })
    .getByRole('button')
    .filter({ hasText: attribute })
    .click();
}
async function preview(page: Page, query: string, replacement: string) {
  await scan(page).getByLabel('定義走査の検索文字列').fill(query);
  await scan(page).getByLabel('定義走査の置換文字列').fill(replacement);
  await scan(page).getByRole('button', { name: '置換をプレビュー' }).click();
  await scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
}

test('E14 SQL replacement and direct confirmation reject malformed/reference/unsupported SQL atomically, then save valid literal edits', async ({
  page,
}) => {
  const { route, document } = await setup(page);
  await preview(page, 'LABEL', 'MISSING');
  await expect(scan(page).getByRole('alert')).toContainText('物理項目を特定できません');
  await expect(scan(page).getByRole('alert')).toContainText('位置 1');
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('LABEL function');
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue("LABEL = 'Needle'");
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  for (const sql of ['LABEL = (', "other.LABEL = 'Needle'", 'ID = UNSUPPORTED(1)', 'ID = :input']) {
    await select(page, 'Needle', 'FixedWhere');
    await scan(page).getByLabel('走査結果の本文').fill(sql);
    await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue("LABEL = 'Needle'");
    await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
    await expect(scan(page).getByRole('alert')).toContainText('位置');
    await scan(page).getByRole('button', { name: '本文の編集をキャンセル' }).click();
  }
  await preview(page, 'Needle', '京都');
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue("LABEL = '京都'");
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  const saved = await (await page.request.get(route)).json();
  expect(saved.definition.documents[0].functions[0].scripts[0]).toMatchObject({
    text: 'var message = "京都";',
    attributes: { Keep: 'unknown' },
  });
  expect(saved.definition.documents[0].sourceTree).toBe(document.sourceTree);
  expect(saved.activeRevision).not.toBe(saved.revision);
  await reloadSettled(page);
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue("LABEL = '京都'");
  await select(page, '京都', 'FixedWhere');
  const parametric = "LABEL = '京都' AND ID >= SESSION_ATTRIBUTE:Minimum";
  await scan(page).getByLabel('走査結果の本文').fill(parametric);
  await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue(parametric);
  await select(page, '京都', 'FixedWhere');
  const subquery =
    'LABEL IN (SELECT LABEL FROM ROWS chosen WHERE chosen.ID = ROWS.ID AND chosen.ID >= SESSION_ATTRIBUTE:Minimum)';
  await scan(page).getByLabel('走査結果の本文').fill(subquery);
  await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue(subquery);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  await reloadSettled(page);
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue(subquery);
});

test('RV-01 Web-only direct edits and selected replacement confirm with compatibility notices and save unchanged surrounding content', async ({
  page,
}) => {
  const { route } = await setup(page);
  await select(page, 'var message', 'script:RULE');
  const modern = 'const accepted = "😀";';
  await scan(page).getByLabel('走査結果の本文').fill(modern);
  await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
  await expect(scan(page).getByRole('status').filter({ hasText: '互換性の注意' })).toBeVisible();
  await expect(scan(page).getByRole('alert')).toHaveCount(0);
  await page.getByLabel('機能名', { exact: true }).fill(modern);
  await scan(page).getByLabel('定義走査の検索文字列').fill(modern);
  const arrow = 'const arrow = value => value;';
  await scan(page).getByLabel('定義走査の置換文字列').fill(arrow);
  await scan(page).getByRole('button', { name: '置換をプレビュー' }).click();
  const choices = scan(page).getByRole('list', { name: '定義置換のプレビュー' });
  await expect(choices.getByRole('checkbox')).toHaveCount(2);
  await choices.getByRole('checkbox', { name: 'function:SCAN name を置換' }).uncheck();
  await scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await expect(scan(page).getByRole('status').filter({ hasText: '互換性の注意' })).toBeVisible();
  await expect(scan(page).getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue(modern);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await settled(page);
  const saved = await (await page.request.get(route)).json();
  expect(saved.definition.documents[0].functions[0].scripts[0]).toMatchObject({
    text: arrow,
    attributes: { Keep: 'unknown' },
  });
  expect(saved.definition.documents[0].functions[0].name).toBe(modern);
  await reloadSettled(page);
  await select(page, 'const arrow', 'script:RULE');
  await expect(scan(page).getByLabel('走査結果の本文')).toHaveValue(arrow);
});

test('E14 script replacement and direct confirmation distinguish native grammar errors, unsupported extensions and valid code', async ({
  page,
}) => {
  const { route } = await setup(page);
  await select(page, 'var message', 'script:RULE');
  const text = scan(page).getByLabel('走査結果の本文');
  for (const [code, message] of [
    ['var broken = ;', 'ECMAScript構文エラー'],
    ['for each(var x in values) {}', 'Web実行未対応'],
    ['for each(var x in values) {} var broken=;', 'ECMAScript構文エラー'],
  ] as const) {
    await text.fill(code);
    await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
    await expect(scan(page).getByRole('alert')).toContainText(message);
    await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  }
  await scan(page).getByRole('button', { name: '本文の編集をキャンセル' }).click();
  await preview(page, 'var message = "Needle";', 'function closure(x) x;');
  await expect(scan(page).getByRole('alert')).toContainText('Web実行未対応');
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  await select(page, 'var message', 'script:RULE');
  await text.fill('var accepted = "😀";');
  await scan(page).getByRole('button', { name: '本文の編集を確認' }).click();
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeEnabled();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await settled(page);
  const saved = await (await page.request.get(route)).json();
  expect(saved.definition.documents[0].functions[0].scripts[0].text).toBe('var accepted = "😀";');
});
