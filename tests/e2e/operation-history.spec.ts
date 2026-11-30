import { expect, test } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { settled, reloadSettled } from './support/settle';

test('restores progress and lets the owner inspect the settled log and change retention', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '処理履歴の確認' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = executionFixture('ProgressHistory');
  f.root.scripts[0]!.text = `
    session.startProgress('取込進捗', 3); session.incrementProgress();
    instance.setStatusMessage('置換前'); instance.setStatusMessage('置換後', true);
    var d=session.getOptionDialog(); d.addOption('続ける'); d.request('履歴の入力待ち');
    session.endProgress(); instance.setProcessLog('処理を記録しました');
  `;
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
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '履歴の入力待ち' })).toBeVisible();
  await reloadSettled(page);
  await expect(page.locator('progress')).toHaveAttribute('value', '1');
  await page
    .getByRole('dialog', { name: '履歴の入力待ち' })
    .getByRole('button', { name: '続ける', exact: true })
    .click();
  await settled(page);
  await expect(page.locator('progress')).toHaveCount(0);
  const panel = page.getByRole('region', { name: '実行履歴と保持設定' });
  await panel.getByRole('button', { name: '実行履歴を表示', exact: true }).click();
  const frame = panel.locator('details').filter({ hasText: '処理を記録しました' });
  await frame.locator('summary').click();
  await expect(frame.getByText('状態: 置換後', { exact: true })).toBeVisible();
  await expect(frame.getByText('置換前')).toHaveCount(0);
  await panel.getByLabel('履歴の保持日数').fill('14');
  await panel.getByRole('button', { name: '保持設定を保存', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('保持設定を保存しました。');
});
