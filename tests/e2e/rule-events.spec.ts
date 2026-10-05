import { expect, test } from '@playwright/test';
import { recordExecutionFixture } from '../fixtures/record-execution';

test('imported multi-event rule and held rule survive apply; read and update continuation dispatch once', async ({
  page,
}) => {
  const model = recordExecutionFixture('EventBrowser');
  model.table.scripts.push({
    id: 'shared-event',
    name: 'shared-event',
    event: 'AR,BU',
    phase: 'AR()',
    text: `var steps=(instance.getVariant('steps')||'')+(instance.getVariant('loaded')?'seen|':'new|');instance.setVariant('steps',steps);`,
    attributes: {},
  });
  model.table.scripts.push({
    id: 'scope-event',
    name: 'scope-event',
    event: 'BR',
    phase: '',
    text: '',
    attributes: { ReadScope: 'ROW' },
  });
  model.table.scripts.push({
    id: 'held-event',
    name: 'held-event',
    event: 'BU',
    phase: 'unknown-phase',
    text: "throw new Error('held event executed');",
    attributes: { Hold: 'T' },
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Event regression' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + model.form.id + '/records', {
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', LOCKED: 'initial', STATE: 'new' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByLabel('実行状態', { exact: true })).toHaveValue('read=1; checks=1');
  await dialog.getByLabel('件名', { exact: true }).fill('saved');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('単票から戻りました');
  const state = await (await page.request.get(base + '/application')).json();
  const scripts = state.definition.documents[0].tables[0].scripts;
  expect(scripts.find((rule: { id: string }) => rule.id === 'shared-event')).toMatchObject({
    event: 'AR,BU',
    phase: 'AR()',
  });
  expect(scripts.find((rule: { id: string }) => rule.id === 'held-event').attributes.Hold).toBe(
    'T',
  );
  await page.goto('/#/projects/' + project.id + '/modeler');
  await page
    .locator('.modeler-inspector')
    .getByRole('button', { name: /EventBrowser_Rows/ })
    .click();
  const held = page
    .locator('.modeler-inspector .script-definition')
    .filter({ hasText: 'held-event' });
  await held.locator('summary').click();
  await expect(held.getByRole('checkbox', { name: 'ルールを保留' })).toBeChecked();
  await held.getByRole('checkbox', { name: 'ルールを保留' }).uncheck();
  const target = page
    .locator('.modeler-inspector .script-definition')
    .filter({ hasText: 'scope-event' });
  await target.locator('summary').click();
  await target.getByRole('combobox', { name: '読込前ルールの対象' }).selectOption('QUERY');
  await page.getByRole('button', { name: '設計を保存' }).click();
  const changed = await (await page.request.get(base + '/application')).json();
  expect(
    changed.definition.documents[0].tables[0].scripts.find(
      (rule: { id: string }) => rule.id === 'held-event',
    ).attributes.Hold,
  ).toBe('F');
  expect(
    changed.definition.documents[0].tables[0].scripts.find(
      (rule: { id: string }) => rule.id === 'scope-event',
    ).attributes.ReadScope,
  ).toBe('QUERY');
});
