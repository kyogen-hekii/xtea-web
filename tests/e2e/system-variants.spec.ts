import { expect, test } from './support/runtime-test';
import { newFunction } from '@xtea/model';
import { systemVariantsFixture } from '../fixtures/system-variants';
import { reloadSettled, startAndSettle } from './support/settle';

test('Web-created control metadata drives guest updates and persists across browser reload', async ({
  page,
}) => {
  const model = systemVariantsFixture('OtherSettings');
  const writer = newFunction('OtherSettings_write', model.table, 'XF000');
  writer.scripts = [
    {
      id: 'write',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    session.setSystemVariant('NEW_SETTING', "O'Brien");
    session.setSystemVariant('NEW_SETTING', "<CURRENT>/reports");
    session.setAttribute('Saved',session.getSystemVariantString('NEW_SETTING'));
    instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','Settings saved');
  `,
    },
  ];
  writer.name = 'Update settings';
  const viewer = newFunction('OtherSettings_view', model.table, 'XF100');
  viewer.name = 'Read settings';
  model.document.functions.push(writer, viewer);
  model.document.menus = [{ id: 'MAIN', name: 'Settings menu', functions: [writer.id, viewer.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'settings test' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const save = await page.request.put(base + '/application', {
    data: { revision: 0, definition: model.definition },
  });
  expect(save.ok(), await save.text()).toBe(true);
  const apply = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: model.document.id },
  });
  expect(apply.ok(), await apply.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /Update settings.*OtherSettings_write/ }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Settings saved');
  await startAndSettle(page.getByRole('button', { name: /Read settings.*OtherSettings_view/ }));
  await expect(page.getByRole('cell', { name: '<CURRENT>/reports', exact: true })).toBeVisible();
  await reloadSettled(page);
  const restored = page.getByRole('dialog', { name: viewer.name, exact: true });
  await expect(
    restored.getByRole('cell', { name: '<CURRENT>/reports', exact: true }),
  ).toBeVisible();
  await restored.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(restored).toHaveCount(0);
});
