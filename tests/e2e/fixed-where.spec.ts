import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { headerDetailFixture } from '../fixtures/header-detail';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { filterHistoryFixture } from '../fixtures/filter-history';
import { reloadSettled, settled } from './support/settle';

test('the editor saves fixed header/detail conditions; applying them scopes the runtime and clearing restores rows', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '固定条件の設計' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: headerDetailFixture('FIXED') },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'FIXED' },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B']) {
    expect(
      (
        await page.request.post(base + '/execute/FIXED_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
    for (const seq of ['1', '2'])
      expect(
        (
          await page.request.post(base + '/execute/FIXED_TASK_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { YEAR: '2026', OWNER: code, SEQ: seq, LABEL: code + '作業' + seq },
            },
          })
        ).ok(),
      ).toBe(true);
  }
  const editorInquiry = page
    .locator('.editor-panels .function-browser')
    .getByRole('button', { name: /プロジェクトの詳細.*FIXED_INQUIRY/ });
  const runtimeInquiry = page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /プロジェクトの詳細.*FIXED_INQUIRY/ });
  await page.goto('/#/projects/' + project.id + '/editor');
  await editorInquiry.click();
  const headerWhere = "CODE IN (SELECT CODE FROM FIXED_PROJECT p WHERE p.TITLE = 'A計画')";
  const detailWhere =
    'ABS(SEQ) >= 2 AND EXISTS (SELECT 1 FROM FIXED_PROJECT p WHERE p.CODE = FIXED_TASK.OWNER AND p.TENANT = FIXED_TASK.YEAR)';
  await page.getByLabel('固定検索条件', { exact: true }).fill(headerWhere);
  const detail = page.getByRole('region', { name: '明細定義 1', exact: true });
  await detail.getByLabel('明細の固定検索条件', { exact: true }).fill(detailWhere);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await editorInquiry.click();
  await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue(headerWhere);
  await expect(detail.getByLabel('明細の固定検索条件', { exact: true })).toHaveValue(detailWhere);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/projects/' + project.id + '/run$'));
  await runtimeInquiry.click();
  await expect(page.locator('.header-picker .reference-option')).toHaveCount(1);
  await page.locator('.header-picker .reference-option').first().click();
  await settled(page);
  const header = page.getByRole('dialog', { name: 'プロジェクトの詳細', exact: true });
  await expect(header.getByRole('cell', { name: 'A作業2', exact: true })).toBeVisible();
  await expect(header.getByRole('cell', { name: 'A作業1', exact: true })).toHaveCount(0);
  await expect(header.getByRole('cell', { name: 'B作業2', exact: true })).toHaveCount(0);
  const searched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery' &&
      response.request().postDataJSON()?.query.search === 'A作業1',
  );
  await header.getByLabel('明細を検索', { exact: true }).fill('A作業1');
  expect((await searched).ok()).toBe(true);
  await expect(header.locator('tbody tr')).toHaveCount(0);
  await expect(header.getByRole('cell', { name: 'A作業1', exact: true })).toHaveCount(0);
  // Ordinary XF300 now owns a retained modal/run; close it before editing definitions.
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await editorInquiry.click();
  await page.getByLabel('固定検索条件', { exact: true }).fill('');
  await detail.getByLabel('明細の固定検索条件', { exact: true }).fill('');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/projects/' + project.id + '/run$'));
  await runtimeInquiry.click();
  await expect(page.locator('.header-picker .reference-option')).toHaveCount(2);
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  await expect(header.getByRole('cell', { name: 'A作業1', exact: true })).toBeVisible();
  await expect(header.getByRole('cell', { name: 'A作業2', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const native of [false, true])
  test(`ordinary ${native ? 'imported' : 'Web'} predicate editing saves diagnostics but blocks all application inspection/apply before staging`, async ({
    page,
  }) => {
    const table = newTable('ROWS', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), size: 8, nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const document = {
      ...newDocument('runtime', 'Validation', 'Validation'),
      tables: [table],
      functions: [newFunction('F', table, 'XF100'), newFunction('E', table, 'XF200')],
    };
    document.functions[0]!.name = 'Predicate validation';
    let definition: ApplicationDefinition = {
      formatVersion: 2,
      documents: [document],
      mappings: [],
    };
    if (native) {
      const xml =
        '<System Name="Validation"><Table ID="ROWS" Name="Rows"><Field ID="ID" Name="ID" Type="VARCHAR" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/></Table><Function ID="F" Name="Predicate validation" Type="XF100" PrimaryTable="ROWS"><Column DataSource="ROWS.ID"/></Function><Function ID="E" Name="Edit" Type="XF200" PrimaryTable="ROWS"><Field DataSource="ROWS.ID"/></Function></System>';
      const { bundle, sources } = importLegacyFiles({
        name: 'Validation',
        files: [{ name: 'validation.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Predicate preflight' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: definition.documents[0]!.id },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/E/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ID: 'A' } },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    await page
      .locator('.editor-panels .function-browser')
      .getByRole('button', { name: /Predicate validation/ })
      .click();
    await page.getByLabel('固定検索条件', { exact: true }).fill('ID = CURRENT_USER');
    const issues = page.locator('details.definition-issues').filter({
      has: page.locator('summary', { hasText: /^定義の確認事項/ }),
    });
    await issues.locator('summary').click();
    await expect(issues.getByRole('listitem').filter({ hasText: 'D15' })).toBeVisible();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeDisabled();
    await reloadSettled(page);
    await page
      .locator('.editor-panels .function-browser')
      .getByRole('button', { name: /Predicate validation/ })
      .click();
    await expect(page.getByLabel('固定検索条件', { exact: true })).toHaveValue('ID = CURRENT_USER');
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    const plan = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
    await expect(plan).toContainText('D15');
    await expect(plan).toContainText('DB構造・全値の検査や変更は行っていません');
    await expect(
      plan.getByRole('button', { name: 'バックアップして適用', exact: true }),
    ).toBeDisabled();
    expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
    const rows = await (await page.request.get(base + '/execute/F/records')).json();
    expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['A']);
    await plan.getByLabel('閉じる', { exact: true }).click();
    await expect(plan).not.toBeVisible();
  });

test('a named USER_ATTRIBUTE fixed condition reads the login-script session attribute without treating it as authentication', async ({
  page,
}) => {
  const f = filterHistoryFixture('FixedUserAttribute');
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('Scope', 'A');",
    },
  ];
  f.list.attributes.FixedWhere = "NOTE = 'USER_ATTRIBUTE:Scope'";
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '固定条件の属性' } })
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
  for (const note of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/' + f.edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ID: note, NOTE: note, N: '0', FLAG: 'N' } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'A', exact: true }).first()).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'B', exact: true })).toHaveCount(0);
  await reloadSettled(page);
  await expect(dialog.getByRole('cell', { name: 'A', exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});
