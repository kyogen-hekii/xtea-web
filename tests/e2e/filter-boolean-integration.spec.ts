import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { promptListFixture } from '../fixtures/prompt-list';
import { startAndSettle } from './support/settle';

test('empty BOOLEAN false stays visible on initialization/reset and differs from explicit unspecified', async ({
  page,
}) => {
  const f = promptListFixture('BooleanJoin');
  f.rows.fields.find((field) => field.id === 'STATE')!.attributes.TypeOptions = 'BOOLEAN(Y)';
  f.rows.references = [];
  f.list.filters = [
    {
      source: f.rows.id + '.STATE',
      caption: '真偽条件',
      options: 'PROMPT_LIST1',
      visible: true,
    },
  ];
  // Removing the lookup also removes its alias from the inquiry's filter profiles.
  for (const detail of f.inquiry.details) detail.filters = structuredClone(f.list.filters);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '真偽検索統合' } })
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
  for (const [ID, STATE, TERM] of [
    ['1', 'Y', 'true-row'],
    ['2', '', 'false-row'],
  ]) {
    const response = await page.request.post(base + '/execute/BooleanJoin_Edit/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID, STATE, TERM, OWNER: 'H', CHANNEL: 'beta', REF: null },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の一覧.*BooleanJoin_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  const select = dialog.getByLabel('検索条件 真偽条件');
  const search = async () => {
    await dialog.getByRole('button', { name: /^(検索|再検索)$/ }).click();
  };
  await expect(select.locator('option:checked')).toHaveText('いいえ');
  await search();
  await expect(dialog.getByRole('cell', { name: 'false-row', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'true-row', exact: true })).toHaveCount(0);
  await select.selectOption({ label: '指定なし' });
  await search();
  await expect(dialog.getByRole('cell', { name: 'true-row', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'false-row', exact: true })).toBeVisible();
  await select.selectOption({ label: 'いいえ' });
  await search();
  await expect(dialog.getByRole('cell', { name: 'true-row', exact: true })).toHaveCount(0);
  await select.selectOption({ label: 'はい' });
  await search();
  await expect(dialog.getByRole('cell', { name: 'true-row', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '初期条件に戻す', exact: true }).click();
  await expect(select.locator('option:checked')).toHaveText('いいえ');
  await search();
  await expect(dialog.getByRole('cell', { name: 'false-row', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'true-row', exact: true })).toHaveCount(0);
});
