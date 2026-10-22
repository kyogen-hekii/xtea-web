import { expect, test } from './support/runtime-test';
import { sessionOffsetFixture } from '../fixtures/session-offset';
import { reloadSettled } from './support/settle';

test('imported format rule and UI-edited saved rule reload and execute for arbitrary application IDs', async ({
  page,
}) => {
  const definition = sessionOffsetFixture('CALENDAR_CUSTOM');
  const doc = definition.documents[0]!;
  doc.attributes.DateFormat = 'jp50';
  const fn = doc.functions.find((item) => item.id === 'CALENDAR_CUSTOM_RUN')!;
  const script = fn.scripts[0]!;
  script.text = `session.setAttribute('FormatResult', session.formatDate('2028-03-02', 'en11') + '|' + session.getOffsetTime(2330,120) + '|' + session.getMinutesBetweenTimes(930,1030) + '|' + session.formatDate('2028-02-29'));`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '日付表示' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: doc.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /CALENDAR_CUSTOM_RUN/ }).click();
  await page.getByRole('button', { name: '処理を開始' }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.FormatResult,
    )
    .toBe('Thur,Mar02,2028|1:01:30|60|令和10年02月29日');
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: /CALENDAR_CUSTOM_RUN/ }).click();
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const changed = `session.setAttribute('FormatResult', session.formatDate('2019-05-01', 'jp51') + '|' + session.getOffsetTime(0,-1) + '|' + session.getMinutesBetweenTimes(2330,30));`;
  await panel.getByRole('textbox', { name: 'スクリプト' }).fill(changed);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: /CALENDAR_CUSTOM_RUN/ }).click();
  await page.locator('.script-definition').first().locator('summary').click();
  await expect(
    page.locator('.script-definition').first().getByRole('textbox', { name: 'スクリプト' }),
  ).toHaveValue(changed);
  const persisted = await (await page.request.get(base + '/application')).json();
  expect(
    persisted.definition.documents[0].functions.find((item: { id: string }) => item.id === fn.id)
      .scripts[0].attributes.UnknownImportedOption,
  ).toBe('keep');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /CALENDAR_CUSTOM_RUN/ }).click();
  await page.getByRole('button', { name: '処理を開始' }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.FormatResult,
    )
    .toBe('令和01年05月01日(水)|-1:23:59|-1380');
});
