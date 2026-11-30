import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, pressKey, reloadSettled } from './support/settle';

async function openFunction(page: Page) {
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
}
const project = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;

test('new form: field roles, placed text, M16 undo/redo, save and reopen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByLabel('プロジェクト名 必須').fill('Form design');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByRole('button', { name: '機能を追加' }).click();
  await page.getByLabel('設計機能 ID').fill('F');
  await page.getByLabel('設計機能名').fill('Form owner');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: 'フォームを追加', exact: true }).click();
  const fields = page.getByRole('region', { name: 'キャンバス項目一覧' });
  for (const [type, name] of [
    ['INPUT', 'Optional'],
    ['REQUIRED', 'Required'],
    ['OUTPUT', 'Display'],
    ['CONTROL', 'Button'],
  ]) {
    await fields.getByLabel('項目名').fill(name!);
    await fields.getByLabel('フォーム項目タイプ').selectOption(type!);
    await fields.getByRole('button', { name: 'キャンバス項目を追加' }).click();
  }
  await page.getByLabel('開始行').fill('2');
  await page.getByLabel('開始列').fill('3');
  await page.getByLabel('配置する文字').fill('[OK]');
  await pressKey(page.getByRole('button', { name: '開始位置に文字を配置' }), 'Enter');
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('\n  [OK]');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await openFunction(page);
  await page.getByLabel('キャンバスを選択').selectOption({ index: 1 });
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await openFunction(page);
  await page.getByLabel('キャンバスを選択').selectOption({ index: 1 });
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('\n  [OK]');
  await fields.getByLabel('キャンバス項目を選択').selectOption({ label: '0020 Required' });
  await expect(fields.getByLabel('フォーム項目タイプ')).toHaveValue('REQUIRED');
  await fields.getByLabel('キャンバス項目を選択').selectOption({ label: '0040 Button' });
  await expect(fields.getByLabel('フォーム項目タイプ')).toHaveValue('CONTROL');
});

const report =
  '<System Name="Report model"><Subsystem ID="1" Name="Design"/><Function ID="1" Name="Report owner" SubsystemID="1"><IOSpool ID="1" Name="Report" Size="20,8" ImageText="AB#EOL#CD"><IOSpoolField Name="Name" SortKey="0010"/><IOSpoolField Name="Total" SortKey="0020"/></IOSpool></Function></System>';
test('imported report: rectangular style, border, order and xead download/reimport', async ({
  page,
}) => {
  await page.goto('/');
  async function importDesign(name: string, buffer: Buffer) {
    await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
    await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
      name: 'report.xead',
      mimeType: 'application/xml',
      buffer,
    });
    await page.getByLabel('プロジェクト名 必須').fill(name);
    await page.getByRole('button', { name: '取り込む', exact: true }).click();
  }
  await importDesign('Report design', Buffer.from(report));
  await openFunction(page);
  await page.getByLabel('キャンバスを選択').selectOption({ index: 1 });
  await page.getByLabel('選択幅').fill('2');
  await page.getByLabel('選択高').fill('2');
  await page.getByRole('button', { name: '文字色を適用', exact: true }).click();
  const canvas = page.getByRole('region', { name: 'キャンバス プレビュー' });
  await expect(canvas.getByText('AB', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(canvas.getByText('CD', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  const border = page.getByRole('button', { name: '選択範囲に罫線を引く' });
  await border.click();
  await expect(page.getByRole('alert')).toContainText('既存の文字');
  await page.getByLabel('開始行').fill('3');
  await page.getByLabel('選択幅').fill('5');
  await border.click();
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('AB\nCD\n┌───┐\n└───┘');
  const selectField = page.getByLabel('キャンバス項目を選択');
  await selectField.selectOption({ label: '0020 Total' });
  await page.getByRole('button', { name: 'キャンバス項目を上へ' }).click();
  await expect(selectField.getByRole('option').nth(1)).toHaveText('0010 Total');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  const path = `/api/projects/${project(page)}/application`;
  const state = await (await page.request.get(path)).json();
  const download = await page.request.get(
    `${path}/export/${state.definition.documents[0].id}?encoding=utf8`,
  );
  expect(download.ok()).toBe(true);
  const bytes = await download.body();
  expect(bytes.toString()).toContain('Value="3,5,FG,BLUE"');
  await page.goto('/');
  await importDesign('Reopened report', bytes);
  await openFunction(page);
  await page.getByLabel('キャンバスを選択').selectOption({ index: 1 });
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('AB\nCD\n┌───┐\n└───┘');
  await expect(
    page.getByRole('region', { name: 'キャンバス プレビュー' }).getByText('CD', { exact: true }),
  ).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(page.getByLabel('キャンバス項目を選択').getByRole('option').nth(1)).toHaveText(
    '0010 Total',
  );
});

test('drag selects a report rectangle; cut, paste and clear affect only its cells', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'drag-report.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(report),
  });
  await page.getByLabel('プロジェクト名 必須').fill('Rectangle tools');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await openFunction(page);
  await page.getByLabel('キャンバスを選択').selectOption({ index: 1 });
  const preview = page.getByRole('region', { name: 'キャンバス プレビュー' });
  await preview.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await preview.locator('.io-canvas-metric').boundingBox())!;
  await page.mouse.move(x + 1.5 * width, y + 1.5 * height);
  await page.mouse.down();
  await page.mouse.move(x + 0.5 * width, y + 0.5 * height);
  await page.mouse.up();
  await expect(page.getByLabel('選択幅')).toHaveValue('2');
  await expect(page.getByLabel('選択高')).toHaveValue('2');
  await page.getByRole('button', { name: '文字色を適用', exact: true }).click();
  await page.getByRole('button', { name: '矩形を切り取り' }).click();
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('  \n  ');
  await page.getByLabel('開始列').fill('3');
  await page.getByRole('button', { name: '矩形を貼り付け' }).click();
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('  AB\n  CD');
  await expect(preview.getByText('AB', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await page.getByLabel('開始列').fill('4');
  await page.getByLabel('選択幅').fill('1');
  await page.getByRole('button', { name: '選択範囲の書式をクリア' }).click();
  await expect(preview.getByText('A', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue('  AB\n  CD');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
});
