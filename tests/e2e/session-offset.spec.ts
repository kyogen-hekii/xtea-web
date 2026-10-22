import { expect, test } from './support/runtime-test';
import { sessionOffsetFixture } from '../fixtures/session-offset';
import { reloadSettled } from './support/settle';

test('imported offset script runs in UI; edited definition persists after reload and applies', async ({
  page,
}) => {
  const definition = sessionOffsetFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '日時の計算' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: 'OFFSET' },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /日時を計算 OFFSET_RUN/ }).click();
  await page.getByRole('button', { name: '処理を開始' }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.OffsetResult,
    )
    .toBe('2028-02-29 00:01');
  const before = await (await page.request.get(base + '/application')).json();
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: /OFFSET_RUN/ }).click();
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const script = `session.setAttribute('OffsetResult', session.getOffsetDateTime('2028-12-31', '23:59', 2));`;
  await panel.getByRole('textbox', { name: 'スクリプト' }).fill(script);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: /OFFSET_RUN/ }).click();
  await page.locator('.script-definition').first().locator('summary').click();
  await expect(
    page.locator('.script-definition').first().getByRole('textbox', { name: 'スクリプト' }),
  ).toHaveValue(script);
  const persisted = await (await page.request.get(base + '/application')).json();
  expect(persisted.revision).toBe(before.revision + 1);
  expect(
    persisted.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'OFFSET_RUN')
      .scripts[0].attributes.UnknownImportedOption,
  ).toBe('keep');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /日時を計算 OFFSET_RUN/ }).click();
  await page.getByRole('button', { name: '処理を開始' }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.OffsetResult,
    )
    .toBe('2029-01-01 00:01');
});
