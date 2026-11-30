import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const xml = `<System Name="Structure"><Subsystem ID="1" Name="Area"><SubsystemTable TableID="2"/><SubsystemTable TableID="3"/><SubsystemRelationship RelationshipID="4"/></Subsystem><Table ID="2" Name="One"/><Table ID="3" Name="Two"/><Relationship ID="4" Type="1:n" Table1ID="2" Table2ID="3"/><Relationship ID="5" Type="1:n" Table1ID="2" Table2ID="3"/></System>`;

test('Modeler removes and reorders genuine diagram placements without deleting tables or relationships', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'structure.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Structure');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByText('図の配置と順序', { exact: true }).click();
  await page.getByRole('button', { name: '2 の配置を解除' }).click();
  await expect(page.getByText(/このテーブルに接続する関連/)).toBeVisible();
  await page.getByRole('button', { name: '4 の配置を解除' }).click();
  await page.getByRole('button', { name: '2 の配置を解除' }).click();
  await expect(page.getByRole('button', { name: '2 の配置を解除' })).toHaveCount(0);
  await page.getByLabel('この図にテーブルを配置').selectOption('2');
  await page.getByRole('button', { name: '2 の配置を前へ' }).click();
  await page.getByLabel('図に配置する関連').selectOption('4');
  const relations = page.getByLabel('関連定義を選ぶ');
  await relations.selectOption(
    (await relations.getByRole('option', { name: /\(5\)$/ }).getAttribute('value'))!,
  );
  await page.getByRole('button', { name: '関連定義を前へ' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await expect(relations.getByRole('option').nth(1)).toHaveText(/\(5\)$/);
  await page.getByText('図の配置と順序', { exact: true }).click();
  const nodes = page.getByRole('list', { name: 'テーブルの配置順' });
  await expect(
    nodes.getByRole('listitem').first().getByRole('button', { name: '2 の配置を解除' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '4 の配置を解除' })).toBeVisible();
});
