import { test, expect } from './support/owner-test';
import { modelerScanScopes, newDetail, newFunction, newTable } from '@xtea/model';
import { chooseFiles, pressFocused, pressKey, reloadSettled, settled } from './support/settle';

async function create(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('全体スキャン');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
}

test('sibling editor open/close and history replay retain exactly one live whole-scan UI', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await page.getByLabel('システムの説明').fill('scan baseline');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  // DOM counts include any orphaned/hidden scan, not only the currently accessible one.
  const scan = page.locator('section[aria-label="設計全体のスキャンと置換"]');
  const query = page.getByLabel('全体スキャンの検索文字列', { exact: true });
  const assertSingleScan = async (text: string) => {
    await expect(scan).toHaveCount(1);
    await expect(query).toHaveCount(1);
    await query.fill(text);
    await expect(
      page.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
    ).toHaveCount(1);
  };
  const browseSiblings = async (text: string) => {
    await assertSingleScan(text);
    for (const label of [
      'システム定義',
      '共有データタイプ',
      '分類辞書',
      '職種別担当業務',
      '設計機能',
    ]) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(scan).toHaveCount(1);
      await page.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(scan).toHaveCount(1);
      // Merely browsing a sibling must not replace the scan's in-progress query.
      await expect(query).toHaveValue(text);
    }
    await assertSingleScan(text);
  };
  await browseSiblings('scan baseline');
  await browseSiblings('scan baseline');
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await page.getByLabel('システムの説明').fill('scan changed');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await browseSiblings('scan changed');
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await browseSiblings('scan baseline');
  await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
  await browseSiblings('scan changed');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '保存版に復帰', exact: true }).click();
  await browseSiblings('scan baseline');
});

test('design-only: select literal repeated matches, preview, cancel, apply, save and reload; bookmarks on term', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByLabel('システムの説明').fill('東京 東京');
  await page.getByRole('button', { name: '用語を追加' }).click();
  await page.getByLabel('用語のタイトル').fill('東京の用語');
  await page.getByRole('button', { name: '閉じる' }).click();
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  const list = page.getByRole('list', { name: '全体スキャン結果' });
  await expect(list.getByRole('button')).toHaveCount(3);
  await list.getByRole('button').filter({ hasText: 'Terms' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('東京の用語');
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByRole('button', { name: '全体しおり1を設定・解除' }).click();
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '全体しおり1へジャンプ' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('東京の用語');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await list.getByRole('checkbox').nth(1).check();
  await page.getByLabel('全体スキャンの置換文字列').fill('$&\\1');
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await expect(page.getByRole('list', { name: '全体スキャンの置換プレビュー' })).toContainText(
    '$&\\1',
  );
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await page.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await page.getByRole('button', { name: 'システム定義' }).click();
  await expect(page.getByLabel('システムの説明')).toHaveValue('東京 $&\\1');
  await page.getByRole('button', { name: '閉じる' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: 'システム定義' }).click();
  await expect(page.getByLabel('システムの説明')).toHaveValue('東京 $&\\1');
  await page.getByRole('button', { name: '閉じる' }).click();
  await expect(page.getByLabel('全体スキャンの検索文字列')).toHaveValue('');
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByRole('button', { name: '全体しおり1へジャンプ' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('東京の用語');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('imported design retains provenance and searches projected term', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'scan.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><System Name="取込" Descriptions="東京" Unknown="東京"><Terms ID="1" Header="東京" Descriptions="東京"/></System>',
    ),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('取込スキャン');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  await expect(
    page.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(3);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const original = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const sourceTree = original.definition.documents[0].sourceTree;
  await page.getByLabel('全体スキャンの検索文字列').fill('Unknown');
  await expect(
    page.getByRole('region', { name: '設計全体のスキャンと置換' }).getByText('0 件の一致'),
  ).toBeVisible();
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  await page.getByRole('list', { name: '全体スキャン結果' }).getByRole('checkbox').last().check();
  await page.getByLabel('全体スキャンの置換文字列').fill('大阪');
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await page.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByLabel('全体スキャンの検索文字列').fill('大阪');
  await expect(
    page.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(1);
  const saved = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const imported = saved.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  expect(imported.sourceTree).toBe(sourceTree);
  expect(imported.attributes.Unknown).toBe('東京');
  expect(saved.activeRevision).toBeNull();
});

test('imported projected table/field metadata replaces safely and reloads without changing unknowns', async ({
  page,
}) => {
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><System Name="定義" Hidden="秘密"><DataType ID="D" Name="型" BasicType="String" Length="010"/><Table ID="A" Name="表" Alias="東京" SynchFile="東京" Descriptions="東京" Extra="秘密"><TableField ID="X" Name="項" Alias="東京" Default="東京" Descriptions="東京" DataTypeID="D" Extra="秘密"/></Table></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'metadata.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('投影属性');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: '投影属性', level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const before = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const original = before.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  const result = page.getByRole('list', { name: '全体スキャン結果' });
  await expect(result.getByRole('button')).toHaveCount(6);
  await result.getByRole('button').filter({ hasText: '@Default' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('東京');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await page.getByLabel('全体スキャンの置換文字列').fill('$&');
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await page.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  const after = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const saved = after.definition.documents.find((doc: { kind: string }) => doc.kind === 'design');
  expect(saved.tables[0].id).toBe('A');
  expect(saved.tables[0].fields[0].id).toBe('X');
  expect(saved.tables[0].fields[0].attributes.Default).toBe('$&');
  expect(saved.tables[0].attributes.Alias).toBe('$&');
  expect(saved.tables[0].attributes.Extra).toBe('秘密');
  expect(saved.tables[0].fields[0].attributes.Extra).toBe('秘密');
  expect(saved.sourceTree).toBe(original.sourceTree);
});

test('projected field/key bookmarks follow renames, show deletions and survive leaving Modeler', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('button', { name: '項目を追加' }).click();
  await page.getByText('ノード一覧・一時しおり').click();
  const picker = page.getByLabel('しおり対象ノード');
  const keyHeading = page
    .getByRole('dialog', { name: 'スキャン対象の編集' })
    .getByRole('heading', { name: 'TableKey TABLE_1/1 / sortKey', exact: true });
  await picker.selectOption({ label: 'keys / TABLE_1/1' });
  await pressKey(picker, 'Control+Shift+Digit4');
  await expect(page.getByRole('button', { name: '全体しおり4へジャンプ' })).toBeDisabled();
  await page.getByRole('heading', { name: '設計全体のスキャン・置換' }).click();
  await pressFocused(page, 'Control+f');
  await expect(page.getByLabel('全体スキャンの検索文字列')).toBeFocused();
  await page.getByRole('heading', { name: '設計全体のスキャン・置換' }).click();
  await pressFocused(page, 'Control+Shift+Digit4');
  await expect(page.getByRole('button', { name: '全体しおり4へジャンプ' })).toBeEnabled();
  await pressFocused(page, 'Control+Digit4');
  await expect(keyHeading).toBeVisible();
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '全体しおり4を消去' }).click();
  await page.getByRole('button', { name: '全体しおり2を設定・解除' }).click();
  await page.getByRole('button', { name: '全体しおり2へジャンプ' }).click();
  await expect(keyHeading).toBeVisible();
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByLabel('テーブル名').fill('改名したテーブル');
  await page.getByRole('button', { name: '全体しおり2へジャンプ' }).click();
  await expect(keyHeading).toBeVisible();
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await picker.selectOption({ label: 'fields / TABLE_1/FIELD_2' });
  await page.getByRole('button', { name: '全体しおり3を設定・解除' }).click();
  await page.getByRole('button', { name: '全体しおり3へジャンプ' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('新しい項目');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page
    .locator('.field-definition')
    .filter({ has: page.getByLabel('FIELD_2 の項目名') })
    .getByRole('button', { name: '項目を削除' })
    .click();
  await expect(page.getByRole('button', { name: '全体しおり3へジャンプ' })).toBeDisabled();
  await expect(page.getByText('3: 削除済み')).toBeVisible();
  await expect(picker).toHaveValue('');
  await page.getByRole('button', { name: '項目を追加' }).click();
  await expect(picker).toHaveValue('');
  await expect(page.getByRole('button', { name: '全体しおり3へジャンプ' })).toBeDisabled();
  // Old slot is tombstoned, but a newly created FIELD_2 must still be searchable
  // and editable. Clearing the old slot then permits explicitly assigning it anew.
  await page.getByLabel('全体スキャンの検索文字列').fill('新しい項目');
  await page
    .getByRole('list', { name: '全体スキャン結果' })
    .getByRole('button')
    .filter({ hasText: 'FIELD_2' })
    .first()
    .click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('新しい項目');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await expect(page.getByRole('button', { name: '全体しおり3へジャンプ' })).toBeDisabled();
  await page.getByRole('button', { name: '全体しおり3を消去' }).click();
  await picker.selectOption({ label: 'tables / TABLE_1' });
  await picker.selectOption({ label: 'fields / TABLE_1/FIELD_2' });
  await page.getByRole('button', { name: '全体しおり3を設定・解除' }).click();
  await expect(page.getByRole('button', { name: '全体しおり3へジャンプ' })).toBeEnabled();
  await page.getByRole('button', { name: '全体しおり3へジャンプ' }).click();
  await expect(page.getByLabel('スキャン対象の本文')).toHaveValue('新しい項目');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '全体しおり2へジャンプ' }).click();
  await expect(keyHeading).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  const tableSlots = page.getByRole('region', { name: 'モデルのテーブルの一時しおり' });
  const jumpToTable = tableSlots.getByRole('button', { name: 'しおり2へジャンプ' });
  await tableSlots.getByRole('button', { name: 'しおり2を設定・解除' }).click();
  await expect(jumpToTable).toBeEnabled();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await expect(page.getByLabel('全体スキャンの検索文字列')).toHaveCount(0);
  await page.getByRole('link', { name: 'モデルを設計' }).click();
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await expect(jumpToTable).toBeDisabled();
  await expect(page.getByLabel('全体スキャンの検索文字列')).toHaveValue('');
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByRole('button', { name: '全体しおり2へジャンプ' }).click();
  await expect(keyHeading).toBeVisible();
});

test('imported relationship without searchable text remains a stable navigable bookmark', async ({
  page,
}) => {
  const xml = `<System Name="設計">
    <Table ID="A" Name="起点"><TableField ID="X" Name="識別"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table>
    <Table ID="B" Name="関連先"><TableField ID="Y" Name="識別"/><TableKey ID="1" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table>
    <Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="1"/>
    <Relationship ID="D" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="1"/>
    <Relationship ID="D" Type="REFFER" Table1ID="B" TableKey1ID="1" Table2ID="A" TableKey2ID="1"/>
  </System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'relation.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('関係しおり');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByText('ノード一覧・一時しおり').click();
  const picker = page.getByLabel('しおり対象ノード');
  const relationSelection = page.getByLabel('関連定義を選ぶ').locator('option:checked');
  const dialog = page.getByRole('dialog', { name: 'スキャン対象の編集' });
  const uniqueHeading = dialog.getByRole('heading', { name: 'relationships / R', exact: true });
  await picker.selectOption({ label: 'relationships / R' });
  await page.getByRole('button', { name: '全体しおり5を設定・解除' }).click();
  await page.getByRole('button', { name: '全体しおり5へジャンプ' }).click();
  await expect(uniqueHeading).toBeVisible();
  await expect(dialog.getByLabel('スキャン対象の本文')).toHaveCount(0);
  await expect(relationSelection).toContainText('A → B (R)');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  // Duplicate business IDs need distinct, usable picker choices.
  await expect(picker.getByRole('option', { name: /^relationships \/ D \(A → B ·/ })).toHaveCount(
    1,
  );
  const reverse = picker.getByRole('option', { name: /^relationships \/ D \(B → A ·/ });
  await picker.selectOption({ label: await reverse.innerText() });
  await page.getByRole('button', { name: '全体しおり6を設定・解除' }).click();
  await page.getByRole('button', { name: '全体しおり6へジャンプ' }).click();
  await expect(relationSelection).toContainText('B → A (D)');
  await page.getByRole('button', { name: '編集を閉じる' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await page.getByRole('button', { name: '全体しおり5へジャンプ' }).click();
  await expect(uniqueHeading).toBeVisible();
  await expect(relationSelection).toContainText('A → B (R)');
});

test('select-all after preview cannot confirm the old subset; re-preview applies all selected matches', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByLabel('システムの説明').fill('東京 東京');
  await page.getByRole('button', { name: '閉じる' }).click();
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  await page.getByLabel('全体スキャンの置換文字列').fill('京都');
  const matches = page.getByRole('list', { name: '全体スキャン結果' });
  await expect(matches.getByRole('checkbox')).toHaveCount(2);
  await matches.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await expect(page.getByRole('list', { name: '全体スキャンの置換プレビュー' })).toContainText(
    '1 箇所',
  );
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await expect(matches.getByRole('checkbox').first()).toBeChecked();
  await expect(matches.getByRole('checkbox').last()).toBeChecked();
  await expect(page.getByRole('button', { name: 'プレビューした置換を下書きに反映' })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await expect(page.getByRole('list', { name: '全体スキャンの置換プレビュー' })).toContainText(
    '2 箇所',
  );
  await page.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await page.getByRole('button', { name: 'システム定義' }).click();
  await expect(page.getByLabel('システムの説明')).toHaveValue('京都 京都');
});

test('all displayed scopes can be excluded, then WebGroup and WebDetail individually selected', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const definition = state.definition;
  const doc = definition.documents.find((entry: { kind: string }) => entry.kind === 'design');
  const table = newTable('TABLE', '土台');
  const fn = newFunction('FUNCTION', table, 'XF100');
  fn.details.push({ ...newDetail('DETAIL', table, table), name: '対象明細' });
  doc.tables.push(table);
  doc.functions.push(fn);
  doc.groups.push({ id: 'GROUP', name: '対象グループ' });
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'scoped.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await expect(page.getByText('定義を読み込みました。保存前に内容を確認できます。')).toBeVisible();
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  const region = page.getByRole('region', { name: '設計全体のスキャンと置換' });
  await page.getByLabel('全体スキャンの検索文字列').fill('対象');
  await expect(
    region.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(2);
  await region.getByText(/検索範囲（/).click();
  const boxes = region.locator('details').first().getByRole('checkbox');
  await expect(boxes).toHaveCount(modelerScanScopes.length);
  for (let index = modelerScanScopes.length - 1; index >= 0; index--)
    await boxes.nth(index).uncheck();
  await expect(region.getByRole('list', { name: '全体スキャン結果' })).toHaveCount(0);
  await expect(region.getByText('0 件の一致')).toBeVisible();
  await region.locator('details').first().getByRole('checkbox', { name: 'WebGroup' }).check();
  await expect(region.getByRole('list', { name: '全体スキャン結果' })).toContainText(
    '対象グループ',
  );
  await expect(
    region.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(1);
  await region.locator('details').first().getByRole('checkbox', { name: 'WebDetail' }).check();
  await expect(
    region.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(2);
  await region.locator('details').first().getByRole('checkbox', { name: 'WebGroup' }).uncheck();
  await expect(region.getByRole('list', { name: '全体スキャン結果' })).toContainText('対象明細');
  await expect(
    region.getByRole('list', { name: '全体スキャン結果' }).getByRole('button'),
  ).toHaveCount(1);
  await region.locator('details').first().getByRole('checkbox', { name: 'WebDetail' }).uncheck();
  await expect(region.getByRole('list', { name: '全体スキャン結果' })).toHaveCount(0);
});

test('stale draft, failed conflict and in-flight save invalidate a selected preview; no DB apply', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByLabel('システムの説明').fill('東京 東京');
  await page.getByRole('button', { name: '閉じる' }).click();
  await page.getByLabel('全体スキャンの検索文字列').fill('東京');
  await page.getByText('ノード一覧・一時しおり').click();
  await page.getByLabel('しおり対象ノード').selectOption({ label: 'system / System' });
  await page.getByRole('button', { name: '全体しおり1を設定・解除' }).click();
  await page.getByLabel('全体スキャンの置換文字列').fill('京都');
  const choose = () =>
    page.getByRole('list', { name: '全体スキャン結果' }).getByRole('checkbox').first().check();
  const preview = () => page.getByRole('button', { name: '選択した一致をプレビュー' }).click();
  await choose();
  await preview();
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByLabel('システムの説明').fill('東京 東京 未保存');
  await page.getByRole('button', { name: '閉じる' }).click();
  await expect(
    page.getByText('下書きまたは条件が変わりました。プレビューをやり直してください。'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'プレビューした置換を下書きに反映' })).toHaveCount(
    0,
  );
  await preview();
  let conflict = true;
  await page.route('**/api/projects/*/application', async (route) => {
    if (conflict && route.request().method() === 'PUT') {
      conflict = false;
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: '競合しました' }),
      });
      return;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('競合しました')).toBeVisible();
  await expect(page.getByRole('button', { name: 'プレビューした置換を下書きに反映' })).toHaveCount(
    0,
  );
  await preview();
  let release!: () => void, observed!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    observed = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    observed();
    await held;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await entered;
    await expect(page.getByRole('button', { name: '選択した一致をプレビュー' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '全体しおり1へジャンプ' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '全体しおり1を設定・解除' })).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'プレビューした置換を下書きに反映' }),
    ).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await expect(page.getByRole('button', { name: '実行に適用' })).toBeDisabled();
});
