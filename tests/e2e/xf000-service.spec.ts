import { expect, test } from './support/owner-test';
import { executionFixture } from '../fixtures/execution';
import { pressKey } from './support/settle';

test('owner can explicitly publish and withdraw a noninteractive XF000', async ({ page }) => {
  const { definition, document, root } = executionFixture('WebService');
  root.scripts[0]!.text = "instance.returnMap.put('RESULT', instance.parmMap.get('TEXT'));";
  const created = await page.request.post('/api/projects', {
    data: { name: 'Web service publication' },
  });
  expect(created.status()).toBe(201);
  const {
    project: { id },
  } = await created.json();
  expect(
    (
      await page.request.put(`/api/projects/${id}/application`, {
        data: { revision: 0, definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(`/api/projects/${id}/application/apply`, {
        data: { revision: 1, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  const call = () =>
    page.request.post(`/api/projects/${id}/xf000-service`, {
      data: { FUNCTION: root.id, arguments: { TEXT: '応答' } },
    });
  expect((await call()).status()).toBe(404);
  await page.goto(`/#/projects/${id}/editor`);
  await page.setViewportSize({ width: 390, height: 820 });
  await pressKey(
    page.locator('summary').filter({ hasText: 'XF000 Webサービス公開（所有者のみ）' }),
    'Enter',
  );
  await expect(
    page.getByText(/Webサービス公開設定を読み込みました。公開できる機能:/),
  ).toBeVisible();
  const rootCheckbox = page.getByRole('checkbox', {
    name: `${root.name} (${root.id})`,
    exact: true,
  });
  await rootCheckbox.check();
  const save = page.getByRole('button', { name: 'Webサービス公開設定を保存', exact: true });
  await pressKey(save, 'Enter');
  await expect(
    page.getByText('Webサービス公開設定を保存しました。', { exact: true }),
  ).toBeVisible();
  await expect(save).toBeFocused();
  const response = await call();
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ RESULT: '応答' });
  await rootCheckbox.uncheck();
  await save.click();
  await expect(
    page.getByText('Webサービス公開設定を保存しました。', { exact: true }),
  ).toBeVisible();
  expect((await call()).status()).toBe(404);
});
