import { expect, test } from '@playwright/test';

test('duplicate native owner IDs: source-identity assignment, rename, no ambiguous navigation, and unknown attributes survive reload', async ({
  page,
}) => {
  const xml =
    '<System Name="Identity"><TableType ID="1" Name="Old"/><TableType ID="2" Name="Other"/><Table ID="DUP" Name="Left" TableTypeID="1" Extra="left"/><Table ID="DUP" Name="Right" TableTypeID="2" Extra="right"/></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await page.getByLabel('取り込む定義ファイル').setInputFiles({
    name: 'identity.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('分類の参照識別');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('TableType');
  await page
    .getByRole('list', { name: 'テーブルタイプ一覧' })
    .getByRole('button', { name: 'Old (1)' })
    .click();
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText('Left (Table)');
  await page.getByLabel('分類ID').fill('3');
  await page.getByRole('button', { name: '分類を確定' }).click();
  await page
    .getByRole('list', { name: 'テーブルタイプ一覧' })
    .getByRole('button', { name: 'Other (2)' })
    .click();
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText('Right (Table)');
  await page.getByLabel('分類の参照元').selectOption({ index: 2 });
  await expect(page.getByLabel('分類の割当先')).toHaveValue('2');
  await page.getByLabel('分類の割当先').selectOption('3');
  await expect(page.getByLabel('分類の割当先')).toHaveValue('3');
  await page
    .getByRole('list', { name: 'テーブルタイプ一覧' })
    .getByRole('button', { name: 'Old (3)' })
    .click();
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText('使用箇所 (2)');
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: 'Left (Table)' })
    .click();
  await expect(page.getByRole('alert')).toContainText('同じIDのテーブル');
  await expect(page.getByRole('dialog', { name: '分類辞書' })).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.reload();
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'design');
  expect(doc.tables).toHaveLength(2);
  expect(doc.tables[0].sourceNodeId).not.toBe(doc.tables[1].sourceNodeId);
  expect(
    doc.tables.map((table: { attributes: Record<string, string> }) => [
      table.attributes.TableTypeID,
      table.attributes.Extra,
    ]),
  ).toEqual([
    ['3', 'left'],
    ['3', 'right'],
  ]);
});
