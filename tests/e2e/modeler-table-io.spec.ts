import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const xml = `<System Name="Design"><Subsystem ID="A" Name="Alpha"/><Subsystem ID="B" Name="Beta"/><Table ID="T" Name="Table" SubsystemID="A"><TableField ID="1" Name="First"/><TableField ID="2" Name="Second"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table><Function ID="F" Name="Owner" SubsystemID="A"><IOTable ID="1" TableID="T" Position="PRIMARY" OpR="+" SortKey="0010" Descriptions="前段#EOL#後段"><IOTableField FieldID="1" Descriptions="read"/></IOTable></Function><Function ID="G" Name="External" SubsystemID="B"><IOTable ID="1" TableID="T" OpU="+"/></Function></System>`;
test('native table IO: fields, CRUD, copy/delete, derived cross-subsystem use, persistence and narrow viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'io.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('IO');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('テーブル入出力を選択').selectOption({ index: 1 });
  await expect(page.getByLabel('項目操作 1')).toHaveValue('read');
  await expect(page.getByLabel('入出力 Descriptions')).toHaveValue('前段\n後段');
  await page.getByLabel('入出力 Descriptions').fill('変更後\n複数行');
  await expect(page.getByLabel('項目操作 2')).toHaveValue('');
  await expect(page.getByText(/PK: 1/)).toBeVisible();
  await page.getByLabel('入出力 Position').selectOption('DETAIL');
  await page.getByLabel('入出力 OpC').check();
  await page.getByLabel('入出力 OpD').check();
  await page.getByRole('button', { name: '入出力を保存' }).click();
  await page.getByLabel('項目操作 2').fill('new instruction');
  await page.getByRole('button', { name: '入出力をコピー' }).click();
  await page.getByLabel('テーブル入出力を選択').selectOption({ index: 2 });
  await expect(page.getByLabel('項目操作 2')).toHaveValue('new instruction');
  await page.getByRole('button', { name: '入出力を削除' }).click();
  await page.getByLabel('入出力のテーブル').selectOption('T');
  await page.getByRole('button', { name: 'テーブル入出力を追加' }).click();
  await expect(page.getByLabel('入出力 ID')).toHaveValue('2');
  await expect(page.getByLabel('入出力 OpR')).toBeChecked();
  await expect(page.getByLabel('項目操作 1')).toHaveValue('');
  await expect(page.getByLabel('項目操作 2')).toHaveValue('');
  await page.getByLabel('入出力 Position').selectOption('JOIN');
  await page.getByRole('button', { name: '入出力を保存' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: 'Design / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('テーブル入出力を選択').selectOption({ index: 1 });
  await expect(page.getByLabel('入出力 Position')).toHaveValue('DETAIL');
  await expect(page.getByLabel('入出力 Descriptions')).toHaveValue('変更後\n複数行');
  await expect(page.getByLabel('入出力 OpC')).toBeChecked();
  await expect(page.getByLabel('項目操作 2')).toHaveValue('new instruction');
  await page.getByRole('button', { name: /定義を開く/ }).click();
  await expect(page.getByRole('region', { name: 'テーブル利用機能' })).toContainText('C');
  await expect(page.getByRole('region', { name: 'テーブル利用機能' })).toContainText('外部利用');
  await page.getByRole('button', { name: 'Owner (F) / IO 2' }).click();
  await expect(page.getByLabel('設計機能を選択')).toHaveValue('0');
  await expect(page.getByLabel('入出力 ID')).toHaveValue('2');
  await expect(page.getByLabel('入出力 Position')).toHaveValue('JOIN');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: 'アプリケーション構成' }).click();
  await page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('button', { name: 'A' })
    .click();
  await page.getByLabel('割当機能').selectOption('G');
  await page.getByRole('button', { name: 'アプリケーション構成' }).click();
  const uses = page.getByRole('region', { name: 'テーブル利用機能' });
  await expect(uses.getByRole('listitem').filter({ hasText: 'External (G)' })).toContainText(
    '内部利用',
  );
  await expect(uses.getByRole('listitem').filter({ hasText: 'Owner (F) / IO 2' })).toContainText(
    '内部利用',
  );
});

test('external write warning is shown for newly enabled writes, not internal writes or read-only external IO', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'io.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('external writes');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('テーブル入出力を選択').selectOption({ index: 1 });
  await page.getByLabel('入出力 OpC').check();
  await expect(page.getByText('外部サブシステムのテーブル', { exact: false })).toHaveCount(0);
  await page.getByLabel('設計機能を選択').selectOption('1');
  await page.getByLabel('入出力のテーブル').selectOption('T');
  await page.getByRole('button', { name: 'テーブル入出力を追加' }).click();
  await expect(page.getByText('外部サブシステムのテーブル', { exact: false })).toHaveCount(0);
  await page.getByLabel('入出力 OpC').check();
  await expect(page.getByRole('alert')).toContainText('外部サブシステムのテーブル');
  await page.getByRole('button', { name: '入出力を保存' }).click();
  await expect(page.getByLabel('入出力 OpC')).toBeChecked();
});
