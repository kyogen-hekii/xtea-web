import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const xml = `<System Name="Native scan"><Subsystem ID="1" Name="Diagram"><SubsystemTable TableID="2" Instance="First object"/><SubsystemTable TableID="2" Instance="Second object"/></Subsystem><Department ID="3" Name="Documentation" UserRemarks="Owner extension to scan"/><Extension ID="immutable">Old extension notes</Extension><Table ID="2" Name="Items" SubsystemID="1"><TableField ID="F"/><TableKey ID="K" Type="XK"><TableKeyField FieldID="F" UserRemarks="Nested original notes"/></TableKey></Table></System>`;

test('browse native fields, add absent text, and bookmark a repeated instance', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'native-scan.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByLabel('プロジェクト名 必須').fill('Native definitions');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  const query = page.getByLabel('全体スキャンの検索文字列');
  const results = page.getByRole('list', { name: '全体スキャン結果' });
  await query.fill('Documentation');
  await results.getByRole('button').click();
  await page.getByLabel('編集する属性').selectOption({ label: '@Descriptions' });
  const text = page.getByLabel('スキャン対象の本文');
  await expect(text).toHaveValue('');
  await text.fill('Added description');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await query.fill('Owner extension to scan');
  await results.getByRole('button').click();
  await text.fill('Revised owner extension');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await query.fill('Old extension notes');
  await results.getByRole('button').click();
  await text.fill('New extension notes');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await query.fill('Nested original notes');
  await results.getByRole('button').click();
  await expect(text).toHaveValue('Nested original notes');
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByRole('button', { name: '全体しおり3を設定・解除' }).click();
  await text.fill('Updated key component');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '全体しおり3へジャンプ' }).click();
  await expect(text).toHaveValue('Updated key component');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await query.fill('Second object');
  await results.getByRole('button').click();
  await page.getByRole('button', { name: '全体しおり4を設定・解除' }).click();
  await text.fill('Renamed object');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '全体しおり4へジャンプ' }).click();
  await expect(text).toHaveValue('Renamed object');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByRole('button', { name: '全体しおり4へジャンプ' }).click();
  await expect(text).toHaveValue('Renamed object');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await query.fill('Revised owner extension');
  await expect(results.getByRole('button')).toHaveCount(1);
  await query.fill('New extension notes');
  await expect(results.getByRole('button')).toHaveCount(1);
  await query.fill('Added description');
  await expect(results.getByRole('button')).toHaveCount(1);
  await query.fill('First object');
  await expect(results.getByRole('button')).toHaveCount(1);
  await query.fill('Renamed object');
  await expect(results.getByRole('button')).toHaveCount(1);
});
