import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import type { ApplicationDefinition } from '@xtea/model';
import { batchFilterGroupsFixture, filterGroupsFixture } from '../fixtures/filter-groups';
import { readFileSync } from 'node:fs';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFilterConditionsFixture } from '../fixtures/report-filter-conditions';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { floatingFilterFixture } from '../fixtures/filter-floating';
import { reloadSettled } from './support/settle';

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
        headers: recordSeedHeaders(),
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
          headers: recordSeedHeaders(),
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
  await reloadSettled(page);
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
        headers: recordSeedHeaders(),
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
          headers: recordSeedHeaders(),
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
  await reloadSettled(page);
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
  await reloadSettled(page);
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

for (const native of [false, true]) {
  test(`XF390 ${native ? 'native compound' : 'web single'} FixedWhere edit/reload filters PDF rows without inventing interactive report filters`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const f = reportFilterConditionsFixture(
      native ? 'BrowserNativeConditions' : 'BrowserConditions',
      native,
    );
    let definition: ApplicationDefinition = f.definition;
    if (native) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Report conditions',
        files: [
          {
            name: 'conditions.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
      definition.documents[0]!.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Report filter conditions' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    const selectReport = () =>
      page
        .locator('.function-browser')
        .getByRole('button', { name: new RegExp(f.report.id) })
        .click();
    await selectReport();
    const panel = page.locator('#definition-function-editor');
    const detail = panel.getByRole('region', { name: '明細定義 1', exact: true });
    await expect(panel.getByRole('region', { name: '検索項目', exact: true })).toHaveCount(0);
    await expect(detail.getByRole('region', { name: '明細の検索項目', exact: true })).toHaveCount(
      0,
    );
    const condition = detail.getByRole('textbox', { name: '明細の固定検索条件', exact: true });
    await expect(condition).toHaveValue(f.condition);
    const edited = f.condition + ' AND SEQ <= 60';
    await condition.fill(edited);
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect
      .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
      .toBe(2);
    await reloadSettled(page);
    await selectReport();
    await expect(condition).toHaveValue(edited);
    const saved = await (await page.request.get(base + '/application')).json();
    const report = saved.definition.documents[0].functions.find(
      (fn: { id: string }) => fn.id === f.report.id,
    );
    expect(report.details[0].attributes.FixedWhere).toBe(edited);
    expect(report.details[0].filters).toEqual([]);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 2, documentId: definition.documents[0]!.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await reloadSettled(page);
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^検索条件 / })).toHaveCount(0);
    const downloadEvent = page.waitForEvent('download');
    await link.click();
    const download = await downloadEvent;
    const pdf = await inspectPdf(readFileSync((await download.path())!));
    expect([...pdf.text.matchAll(/Printed (\d+)/g)].map((match) => Number(match[1]))).toEqual(
      Array.from({ length: 60 }, (_, index) => 60 - index),
    );
    expect(pdf.pdf.getPageCount()).toBeGreaterThan(3);
    expect(pdf.text).toContain('Selected note');
    expect(pdf.text).not.toContain('EXCLUDED');
    // Server rejects a forged canonical report Filter too, without deleting its
    // editable draft or replacing the still-valid published application.
    const owner = native ? report.details[0] : report;
    owner.filters = [
      {
        source: native ? f.lines.id + '.TEXT' : f.table.id + '.COMPUTED',
        caption: 'Invalid report filter',
        options: 'REFLECT,VALUE(unused)',
        visible: true,
      },
    ];
    const invalid = await page.request.put(base + '/application', {
      data: { revision: 2, definition: saved.definition },
    });
    expect(invalid.ok()).toBe(true);
    const rejected = await page.request.post(base + '/application/apply', {
      data: { revision: 3, documentId: definition.documents[0]!.id },
    });
    expect(rejected.status()).toBe(422);
    const after = await (await page.request.get(base + '/application')).json();
    expect(after.activeRevision).toBe(2);
    const reloaded = after.definition.documents[0].functions.find(
      (fn: { id: string }) => fn.id === f.report.id,
    );
    expect((native ? reloaded.details[0] : reloaded).filters).toEqual(owner.filters);
    expect(errors).toEqual([]);
  });
}

test('R25-RV-01/RV-02 virtual FLOAT comparisons and guest REFLECT agree in real browser selection without physical FLOAT storage', async ({
  page,
}) => {
  const f = floatingFilterFixture('BrowserFloat', 'FLOAT', 'XF110');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Virtual FLOAT filters' } })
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
      await page.request.post(base + '/execute/BrowserFloat_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Alpha Plan' } },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of ['28', '33', '37', '38', '65'])
    expect(
      (
        await page.request.post(base + '/execute/BrowserFloat_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: 'A',
              SEQ: seq,
              LABEL: 'row' + seq,
              COST: '-1.25',
              DAY: '2028-02-29',
              STAMP: '2028-02-29 12:30:00',
            },
          },
        })
      ).ok(),
    ).toBe(true);
  for (const index of [0, 3])
    expect(
      (
        await page.request.get(base + '/execute/' + f.list.id + '/records', {
          params: { filters: JSON.stringify({ [index]: 'Infinity' }) },
        })
      ).status(),
    ).toBe(422);
  const unicodeNumber = '\u00a01E2\u00a0';
  const ordinary = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: JSON.stringify({ 3: unicodeNumber, 5: unicodeNumber }) },
  });
  expect(ordinary.ok(), await ordinary.text()).toBe(true);
  const ordinaryPage = await ordinary.json();
  expect(ordinaryPage.total).toBe(1);
  expect(ordinaryPage.records[0].key.SEQ).toBe('33');
  expect(ordinaryPage.records[0].values[f.table.id + '.INPUT']).toBe('0');
  expect(ordinaryPage.records[0].values[f.table.id + '.TRACE']).toBe(
    'primary:0|refer:0|terminal:0',
  );
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name });
  const input = (caption: string) =>
    dialog.getByRole('textbox', { name: '検索条件 ' + caption, exact: true });
  await input('GE').fill('1.25');
  await input('Float reflection').fill('2.5');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
  await expect(dialog.getByRole('cell', { name: 'row28', exact: true })).toHaveCount(0);
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:2.5|terminal:2.5', exact: true }),
  ).toHaveCount(2);
  await reloadSettled(page);
  await expect(input('Float reflection')).toHaveValue('2.5');
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:2.5|terminal:2.5', exact: true }),
  ).toHaveCount(2);
  await input('Float reflection').fill('');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:0|terminal:0', exact: true }),
  ).toHaveCount(2);
  // Unicode-space uppercase E follows Java's parse/catch => 0, not JS trim =>
  // 100. Use the same accepted value for comparison and the actual guest setter.
  await input('GE').fill('');
  await input('EQ one').fill(unicodeNumber);
  await input('Float reflection').fill(unicodeNumber);
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(1);
  await expect(dialog.getByRole('cell', { name: 'row33', exact: true })).toHaveCount(1);
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:0|terminal:0', exact: true }),
  ).toHaveCount(1);
  await reloadSettled(page);
  await expect(input('EQ one')).toHaveValue(unicodeNumber);
  await expect(input('Float reflection')).toHaveValue(unicodeNumber);
  await expect(dialog.getByRole('cell', { name: 'row33', exact: true })).toHaveCount(1);
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:0|terminal:0', exact: true }),
  ).toHaveCount(1);
  // ASCII whitespace remains accepted by the exponent parser, unlike NBSP.
  await input('EQ one').fill(' 1E0 ');
  await input('Float reflection').fill(' 1E0 ');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(1);
  await expect(dialog.getByRole('cell', { name: 'row37', exact: true })).toHaveCount(1);
  await expect(
    dialog.getByRole('cell', { name: 'primary:0|refer:1|terminal:1', exact: true }),
  ).toHaveCount(1);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const response = await page.request.post(base + '/execute/BrowserFloat_TASK_EDIT/record', {
    data: { YEAR: '2026', OWNER: 'A', SEQ: '38' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const stored = await response.json();
  expect(stored.values[f.table.id + '.COST']).toBe('-1.25');
  expect(stored.values[f.table.id + '.LABEL']).toBe('row38');
});
