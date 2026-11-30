import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { computedQueryFixture } from '../fixtures/computed-query';
import { startAndSettle } from './support/settle';

test('XF100 source-row blocks use the physical order before computed selection', async ({
  page,
}) => {
  const id = 'PhysicalBlocks';
  const fixture = computedQueryFixture(id);
  const fn = fixture.documents[0]!.functions.find((fn) => fn.id === id + '_COMPUTED')!;
  fn.attributes.InitialReadCount = '1';
  fn.attributes.OrderBy = id + '_TASK.SEQ(D)';
  fn.columns.find((item) => item.source === id + '_TASK.LABEL')!.caption = '名称';
  fn.filters.push({
    source: id + '_TASK.LABEL',
    caption: '候補ベクトル',
    options: `SCAN,PROMPT_CALL(${fn.id})`,
    visible: true,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Physical read blocks' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', { data: { revision: 0, definition: fixture } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: id },
      })
    ).ok(),
  ).toBe(true);
  for (const [name, values] of [
    ['PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'Parent' }],
    ...[29, 30, 31].map(
      (seq) =>
        [
          'TASK_EDIT',
          { YEAR: '2026', OWNER: 'A', SEQ: String(seq), LABEL: 'row ' + seq, COST: '1.00' },
        ] as const,
    ),
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + id + '_' + name + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(fn.id) }));
  const dialog = page.getByRole('dialog', { name: fn.name, exact: true });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 31', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row 30', exact: true })).toHaveCount(0);
  page.once('dialog', (prompt) => void prompt.accept());
  await dialog.getByRole('button', { name: '続きを読む', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 30', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row 29', exact: true })).toHaveCount(0);
  await dialog.getByRole('columnheader').filter({ hasText: '名称' }).getByRole('button').click();
  await expect(dialog.getByRole('columnheader').filter({ hasText: '名称' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await dialog.getByRole('button', { name: '定義順に戻す' }).click();
  await expect(dialog.getByRole('cell', { name: 'row 31', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row 30', exact: true })).toHaveCount(0);
  await dialog
    .getByRole('textbox', { name: '検索条件 候補ベクトル', exact: true })
    .fill('row %9;row 3_0;row %0');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 30', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row 31', exact: true })).toHaveCount(0);
});

test('computed conditions filter the imported-style list and reset to the definition default', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '計算した項目の検索' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: computedQueryFixture('WEB') },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'WEB' },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/WEB_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { TENANT: '2026', CODE: 'A', TITLE: '検索用プロジェクト' },
        },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of [29, 30, 31])
    expect(
      (
        await page.request.post(base + '/execute/WEB_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: 'A',
              SEQ: String(seq),
              LABEL: '作業' + seq,
              COST: '999999999999999999.12',
            },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: /計算結果の検索.*WEB_COMPUTED/ }));
  const filter = page.getByRole('textbox', { name: '検索条件 状態', exact: true });
  await expect(filter).toHaveValue('対象');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '作業29', exact: true })).toHaveCount(0);
  await filter.fill('対象外');
  await expect(page.getByRole('cell', { name: '作業29', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '初期条件に戻す' }).click();
  await expect(filter).toHaveValue('対象');
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '検索条件 プロジェクト', exact: true }).fill('該当なし');
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toHaveCount(0);
  const refer = page.getByRole('textbox', { name: '検索条件 プロジェクト', exact: true });
  await refer.fill('%');
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toHaveCount(0);
  await refer.fill("''");
  await page.getByRole('textbox', { name: '検索条件 名称', exact: true }).fill('作業3_');
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toBeVisible();
  await refer.fill('検索用');
  await expect(page.getByRole('cell', { name: '作業30', exact: true })).toBeVisible();
  await page.screenshot({ path: '.scratch/computed-query-desktop.png', fullPage: true });
  expect(errors).toEqual([]);
});
