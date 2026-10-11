import { expect, test } from '@playwright/test';
import { batchFilterGroupsFixture, filterGroupsFixture } from '../fixtures/filter-groups';

test('web filter options edit/save/reload and browser OR/AND, zero and REFLECT use the shared runtime', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = filterGroupsFixture('BrowserGroups');
  f.header.fields.find((field) => field.id === 'ECHO')!.type = 'CHAR';
  // A specified reference between the two physical filters must not split SQL OR.
  f.list.filters[1] = f.filter('project.TITLE', '間の参照', 'SCAN');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索条件グループ' } })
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
  expect(
    (
      await page.request.post(base + '/execute/BrowserGroups_PROJECT_EDIT/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Alpha Plan' } },
      })
    ).ok(),
  ).toBe(true);
  for (const [seq, label, cost] of [
    ['1', 'Alpha', '-1'],
    ['2', 'Beta', '0'],
    ['3', 'Gamma', '1'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/BrowserGroups_TASK_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: 'A',
              SEQ: seq,
              LABEL: label,
              COST: cost,
              DAY: '2028-02-29',
              STAMP: '2028-02-29 12:30:00',
            },
          },
        })
      ).ok(),
    ).toBe(true);

  await page.goto('/#/projects/' + project.id + '/definitions');
  // Navigate using the public link, not a guessed route, if the initial route is not the Editor.
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: /条件グループ.*BrowserGroups_FILTERS/ }).click();
  const filters = page.getByRole('region', { name: '検索項目', exact: true });
  const labelOptions = filters.getByRole('textbox', {
    name: 'BrowserGroups_TASK.LABEL のオプション',
    exact: true,
  });
  await labelOptions.nth(0).fill('SCAN');
  await labelOptions.nth(1).fill('SCAN');
  await filters
    .getByRole('textbox', { name: 'BrowserGroups_TASK.COST のオプション', exact: true })
    .fill('EQ,IGNORE_IF_ZERO');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: /条件グループ.*BrowserGroups_FILTERS/ }).click();
  await expect(labelOptions.nth(0)).toHaveValue('SCAN');
  await expect(
    filters.getByRole('textbox', { name: 'BrowserGroups_TASK.COST のオプション', exact: true }),
  ).toHaveValue('EQ,IGNORE_IF_ZERO');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /条件グループ.*BrowserGroups_FILTERS/ }).click();
  const input = (name: string) =>
    page.getByRole('textbox', { name: '検索条件 ' + name, exact: true });
  await input('名称A').fill('al');
  await page.getByRole('button', { name: '再検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Alpha', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toHaveCount(0);
  await input('名称B').fill('et');
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toBeVisible();
  await input('間の参照').fill('alpha');
  await expect(page.getByRole('cell', { name: 'Alpha', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toBeVisible();
  await input('下限').fill('0');
  await expect(page.getByRole('cell', { name: 'Alpha', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toBeVisible();
  await input('反映').fill('  from filter  ');
  await input('参照反映').fill('  from refer  ');
  await expect(page.getByRole('cell', { name: 'from filter', exact: true })).toBeVisible();
  await expect(
    page.getByRole('cell', {
      name: 'primary:blank|refer:from filter|terminal:from filter:from refer',
      exact: true,
    }),
  ).toBeVisible();
  await input('下限').fill('');
  await expect(page.getByRole('cell', { name: 'Alpha', exact: true })).toBeVisible();
  await input('参照名').fill('not found');
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toHaveCount(0);
  await input('参照名').fill('alpha');
  await expect(page.getByRole('cell', { name: 'Beta', exact: true })).toBeVisible();
  await page.screenshot({ path: '.scratch/filter-groups.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('XF110 Editor reload, real grouped filtering and selection-only REFLECT survive browser restore', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = batchFilterGroupsFixture('BrowserBatchGroups');
  f.table.fields.find((field) => field.id === 'INPUT')!.type = 'CHAR';
  // Assigned only at terminal AR(): REFLECT must not ready this virtual at AR(project).
  f.list.filters.splice(4, 0, f.filter('INPUT', '最終計算値', 'EQ,VALUE(terminal rule)'));
  f.list.filters[1] = f.filter('project.TITLE', '間の参照', 'SCAN');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一括検索条件' } })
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
  expect(
    (
      await page.request.post(base + '/execute/BrowserBatchGroups_PROJECT_EDIT/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Alpha Plan' } },
      })
    ).ok(),
  ).toBe(true);
  for (const [seq, label, cost] of [
    ['1', 'Alpha', '-1'],
    ['2', 'Beta', '0'],
    ['3', 'Gamma', '1'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/BrowserBatchGroups_TASK_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: 'A',
              SEQ: seq,
              LABEL: label,
              COST: cost,
              DAY: '2028-02-29',
              STAMP: '2028-02-29 12:30:00',
            },
          },
        })
      ).ok(),
    ).toBe(true);
  const invalid = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"99":"x"}' },
  });
  expect(invalid.status()).toBe(422);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  const filters = page.getByRole('region', { name: '検索項目', exact: true });
  const labelOptions = filters.getByRole('textbox', {
    name: f.table.id + '.LABEL のオプション',
    exact: true,
  });
  await labelOptions.nth(0).fill('SCAN');
  await labelOptions.nth(1).fill('SCAN');
  const amountOptions = filters.getByRole('textbox', {
    name: f.table.id + '.COST のオプション',
    exact: true,
  });
  await amountOptions.fill('EQ,IGNORE_IF_ZERO');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await page.reload();
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  await expect(labelOptions.nth(0)).toHaveValue('SCAN');
  await expect(amountOptions).toHaveValue('EQ,IGNORE_IF_ZERO');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name });
  const input = (caption: string) =>
    dialog.getByRole('textbox', { name: '検索条件 ' + caption, exact: true });
  const search = () => dialog.getByRole('button', { name: '検索', exact: true }).click();
  await input('名称A').fill('al');
  await input('名称B').fill('et');
  await input('間の参照').fill('alpha');
  await input('反映').fill('  filter input  ');
  await input('参照反映').fill('  refer input  ');
  await search();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
  await expect(
    dialog.getByRole('cell', {
      name: 'primary:blank|refer:filter input|terminal:filter input:refer input',
      exact: true,
    }),
  ).toHaveCount(2);
  await input('下限').fill('0');
  await search();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(1);
  await expect(dialog.getByRole('cell', { name: 'Beta', exact: true })).toBeVisible();
  await input('参照名').fill('missing');
  await search();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(0);
  await input('参照名').fill('alpha');
  await search();
  await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
  await page.reload();
  await expect(input('反映')).toHaveValue('  filter input  ');
  await expect(dialog.getByRole('checkbox', { name: '1行を選択', exact: true })).toBeChecked();
  await page.screenshot({ path: '.scratch/filter-groups-xf110.png', fullPage: true });
  await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '1行 編集開始値', exact: true })).toHaveValue(
    'edit:blank:Beta',
  );
  await expect(dialog.getByRole('textbox', { name: '1行 反映値', exact: true })).toHaveValue(
    'terminal rule',
  );
  await dialog.getByRole('button', { name: '検索条件に戻る', exact: true }).click();
  await expect(input('反映')).toHaveValue('  filter input  ');
  await expect(dialog.getByRole('cell', { name: 'filter input', exact: true })).toBeVisible();
  await input('反映').fill('');
  await input('参照反映').fill('');
  await search();
  await expect(dialog.getByRole('cell', { name: 'terminal rule', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const stored = await (
    await page.request.post(base + '/execute/BrowserBatchGroups_TASK_EDIT/record', {
      data: { YEAR: '2026', OWNER: 'A', SEQ: '2' },
    })
  ).json();
  expect(stored.values[f.table.id + '.COST']).toBe('0.00');
  expect(stored.values[f.table.id + '.LABEL']).toBe('Beta');
  expect(errors).toEqual([]);
});
