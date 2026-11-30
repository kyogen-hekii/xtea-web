import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const xml =
  '<System Name="Placement"><Function ID="1" Name="Original"><IOSpool ID="1" Name="Weekly report" Size="20,8" SortKey="0010" ImageText="ABCD"><IOSpoolStyle Value="0,2,UL"/></IOSpool></Function><Function ID="2" Name="Destination"/></System>';

test('move a report across functions, jump from scan, relocate styled cells and reload', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'placement.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByLabel('プロジェクト名 必須').fill('Native placement');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByText('ネイティブ定義の配置', { exact: true }).click();
  const owner = page.getByLabel('配置する要素');
  const option = owner.getByRole('option', { name: /IOSpool Weekly report \/ Original/ });
  await owner.selectOption((await option.getAttribute('value'))!);
  await page.getByLabel('移動先の機能').selectOption('2');
  await page.getByRole('button', { name: '機能間で入出力を移動' }).click();
  await expect(owner.locator('option:checked')).toContainText('Destination');
  const scan = async () => {
    await page.getByLabel('全体スキャンの検索文字列').fill('Weekly report');
    await page.getByRole('list', { name: '全体スキャン結果' }).getByRole('button').click();
    await page.getByRole('button', { name: '専用の設計編集を開く' }).click();
    await expect(page.getByLabel('設計機能を選択')).toHaveValue('1');
  };
  await scan();
  await page.getByLabel('選択幅').fill('2');
  await page.getByLabel('移動先の列').fill('2');
  await page.getByRole('button', { name: '矩形を移動（上書き）' }).click();
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue(' ABD');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await scan();
  await expect(page.getByLabel('キャンバス テキスト')).toHaveValue(' ABD');
});
