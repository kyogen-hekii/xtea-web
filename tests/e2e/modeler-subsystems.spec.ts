import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function open(page: Page) {
  await page.getByRole('button', { name: 'アプリケーション構成' }).click();
}
async function add(page: Page, id: string, name: string) {
  await page.getByRole('button', { name: 'サブシステムを追加' }).click();
  await page.getByLabel('サブシステムID').fill(id);
  await page.getByLabel('サブシステム名').fill(name);
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
}

test('new design: validation, create/edit/assign and reload preserve hierarchy', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('構成モデル');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await open(page);
  await page.getByRole('button', { name: 'サブシステムを追加' }).click();
  await page.getByLabel('サブシステムID').fill('bad id');
  await page.getByLabel('サブシステム名').fill('Bad');
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
  await expect(page.getByRole('alert')).toContainText('ID は');
  await page.getByLabel('サブシステムID').fill('A');
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
  await add(page, 'B', 'Beta');
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('button', { name: 'A' })
    .click();
  await page.getByLabel('サブシステム一覧順').fill('010');
  await page.getByLabel('サブシステム説明').fill('Business area');
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
  await page.getByLabel('割当テーブル').selectOption('TABLE_1');
  await expect(page.getByRole('region', { name: 'サブシステムの子要素' })).toContainText('TABLE_1');
  await expect(
    page
      .getByRole('table', { name: 'サブシステム一覧' })
      .getByRole('row')
      .filter({ hasText: 'Business area' }),
  ).toContainText('1');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await expect(page.getByRole('table', { name: 'サブシステム一覧' })).toContainText(
    'Business area',
  );
  await page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('button', { name: 'A' })
    .click();
  await page.getByRole('button', { name: 'サブシステムを削除' }).click();
  await expect(page.getByRole('alert')).toContainText('テーブルまたは機能');
});

test('imported design: metrics, children, cross-subsystem calls and unknown metadata survive edit/save', async ({
  page,
}) => {
  const xml = `<System Name="Import"><Subsystem ID="A" Name="Alpha" SortKey="010" Descriptions="old" Unknown="keep"><SubsystemTable TableID="T"/><SubsystemTable TableID="T"/></Subsystem><Subsystem ID="B" Name="Beta"/><Table ID="T" Name="Table" SubsystemID="B"/><Function ID="F" Name="Caller" SubsystemID="A"><IOTable ID="1" TableID="T" OpC="+" OpR="+"/><IOTable ID="2" TableID="T" OpC="+" OpU="+"/><FunctionUsedByThis FunctionID="G" LaunchEvent="GO"/></Function><Function ID="G" Name="Callee" SubsystemID="B"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'subsystem.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('構成取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  const row = page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'A', exact: true }) });
  await expect(row.locator('td')).toContainText([
    'A',
    '010',
    'Alpha',
    '0',
    '1',
    '1',
    '1',
    '1',
    '0',
    '1',
    'old',
  ]);
  await page.getByRole('button', { name: '機能階層ビュー' }).click();
  await expect(page.getByLabel('機能階層ビュー')).toContainText('Caller (F)');
  await expect(page.getByLabel('機能階層ビュー')).toContainText('Callee (G)');
  await page.getByRole('button', { name: 'サブシステム一覧' }).click();
  await row.getByRole('button', { name: 'A' }).click();
  await page.getByLabel('サブシステムID').fill('C');
  await page.getByLabel('サブシステム名').fill('Edited');
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
  await page.getByLabel('割当機能').selectOption('G');
  await expect(page.getByRole('region', { name: 'サブシステムの子要素' })).toContainText(
    'Callee (G)',
  );
  await expect(
    page
      .getByRole('table', { name: 'サブシステム一覧' })
      .getByRole('row')
      .filter({ hasText: 'Edited' })
      .locator('td')
      .nth(9),
  ).toHaveText('0');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = state.definition.documents[0];
  expect(doc.groups[0]).toMatchObject({
    id: 'C',
    name: 'Edited',
    description: 'old',
    attributes: { Unknown: 'keep' },
  });
  expect(doc.diagrams[0].nodes).toHaveLength(2);
  expect(doc.diagrams[0].id).toBe('C');
  expect(doc.functions.map((fn: { group: string }) => fn.group)).toEqual(['C', 'C']);
  await reloadSettled(page);
  await open(page);
  await expect(page.getByRole('table', { name: 'サブシステム一覧' })).toContainText('Edited');
});

test('native SortKey reorders only displayed subsystem rows and independent function roots', async ({
  page,
}) => {
  const xml = `<System Name="Ordering"><Subsystem ID="A" Name="First" SortKey="020"/><Subsystem ID="B" Name="Second" SortKey="010"/><Function ID="F" Name="First root" SortKey="020" SubsystemID="A"/><Function ID="G" Name="Second root" SortKey="010" SubsystemID="B"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'order.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('順序検証');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  const rows = page.getByRole('table', { name: 'サブシステム一覧' }).locator('tbody tr');
  await expect(rows.first()).toContainText('Second');
  await page.getByRole('button', { name: '機能階層ビュー' }).click();
  await expect(page.getByLabel('機能階層ビュー').locator(':scope > ul > li').first()).toContainText(
    'Second root',
  );
  await page.getByRole('button', { name: 'サブシステム一覧' }).click();
  await rows.getByRole('button', { name: 'A' }).click();
  await page.getByLabel('サブシステム一覧順').fill('005');
  await page.getByRole('button', { name: 'サブシステムを確定' }).click();
  await expect(rows.first()).toContainText('First');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await open(page);
  await expect(
    page.getByRole('table', { name: 'サブシステム一覧' }).locator('tbody tr').first(),
  ).toContainText('First');
});

test('function move deduplicates IO display nodes and links connected tables in an explicit imported diagram', async ({
  page,
}) => {
  const xml = `<System Name="Links"><Subsystem ID="A" Name="Target"><SubsystemTable TableID="T"/></Subsystem><Subsystem ID="B" Name="Source"/><Table ID="T" Name="First" SubsystemID="A"/><Table ID="U" Name="Second" SubsystemID="B"/><Relationship ID="R" Table1ID="T" Table2ID="U" Type="FAMILY"/><Function ID="F" Name="Using" SubsystemID="B"><IOTable ID="1" TableID="U" OpC="+"/><IOTable ID="2" TableID="U" OpU="+"/></Function></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'links.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('移動検証');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  await page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('button', { name: 'A' })
    .click();
  await page.getByLabel('割当機能').selectOption('F');
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = saved.definition.documents[0];
  expect(
    doc.diagrams
      .find((item: { id: string }) => item.id === 'A')
      .nodes.map((node: { table: string }) => node.table),
  ).toEqual(['T', 'U']);
  expect(
    doc.diagrams
      .find((item: { id: string }) => item.id === 'A')
      .relations.map((rel: { relationship: string }) => rel.relationship),
  ).toEqual(['R']);
  await reloadSettled(page);
  await open(page);
  await page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('button', { name: 'A' })
    .click();
  await expect(page.getByRole('region', { name: 'サブシステムの子要素' })).toContainText(
    'Using (F)',
  );
});
