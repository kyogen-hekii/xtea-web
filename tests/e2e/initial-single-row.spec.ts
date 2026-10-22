import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { initialListingFixture } from '../fixtures/initial-listing';
import { reloadSettled } from './support/settle';

test('XF100 only-one row automatically returns once on held and direct launch, including browser reload', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserSingle', 1);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.selection.attributes.InitialReadCount = '1';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '単行' } })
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
  let reads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: f.selection.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(reads).toBe(1);
  await reloadSettled(page);
  expect(reads).toBe(1);
  await page.getByRole('button', { name: new RegExp(f.selection.id) }).click();
  dialog = page.getByRole('dialog', { name: f.selection.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(reads).toBe(2);
});
