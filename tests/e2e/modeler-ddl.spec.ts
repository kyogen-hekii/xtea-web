import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

const xml = `<System Name="DDL design" DDLCommentMark="--" DDLSectionMark=";" DDLCommentWithAlias="0" DDLConvertCamel="true" UseTableNameToCreateTable="false" Custom="retain"><Future Value="keep"/><DataType ID="A" Name="Account" BasicType="INTEGER" Length="8" Decimal="0" SQLExpression="BIGINT"/><DataType ID="B" Name="Period" BasicType="String" Length="6" Decimal="0" SQLExpression="CHAR(6)"/><Table ID="P" Name="Parent" Alias="ParentAccount"><TableField ID="a" Name="Account" Alias="AccountId" DataTypeID="A" NotNull="true"/><TableField ID="b" Name="Period" Alias="YearMonth" DataTypeID="B"/><TableKey ID="pk" Type="PK"><TableKeyField FieldID="b" SortKey="0010"/><TableKeyField FieldID="a" SortKey="0020"/></TableKey></Table><Table ID="C" Name="Child" Alias="ChildAccount"><TableField ID="x" Name="Account" Alias="LocalAccount" DataTypeID="A"/><TableField ID="y" Name="Period" Alias="LocalPeriod" DataTypeID="B"/><TableKey ID="fk" Type="FK"><TableKeyField FieldID="x" SortKey="0010"/><TableKeyField FieldID="y" SortKey="0020"/></TableKey><TableKey ID="ix" Type="XK"><TableKeyField FieldID="y" SortKey="0010" AscDesc="D"/><TableKeyField FieldID="x" SortKey="0020" AscDesc="A"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="P" Table2ID="C" TableKey1ID="pk" TableKey2ID="fk" ExistWhen1="" ExistWhen2="opposite" Custom="keep"/></System>`;
async function importDesign(page: Page, content = xml) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'ddl.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(content),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('DDL design');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
}
async function newDesignTable(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Web DDL');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
}
async function downloadSql(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'SQLファイルをダウンロード' }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('CreateTables.sql');
  return readFileSync((await download.path())!, 'utf8');
}

test('SQLite preview downloads exactly the disposable apply artifact and compares structure without changing project state', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importDesign(page);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const before = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const sqlite = page.getByRole('region', { name: 'SQLite DDL', exact: true });
  await expect(sqlite).toContainText('他DB方言のDDLは未提供');
  const preview = sqlite.getByLabel('SQLite SQLプレビュー');
  await expect(preview).toContainText('"ACCOUNT_ID" INTEGER NOT NULL');
  await expect(preview).toContainText('FOREIGN KEY ("LOCAL_PERIOD", "LOCAL_ACCOUNT")');
  expect(await preview.inputValue()).not.toMatch(/ALTER TABLE|COMMENT ON/);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await sqlite.getByRole('button', { name: 'SQLite DDLをコピー', exact: true }).click();
  await expect(
    sqlite.getByRole('status').filter({ hasText: 'SQLite DDLをコピーしました' }),
  ).toBeVisible();
  // Windows clipboard text uses CRLF; file download below still checks exact artifact bytes.
  expect((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')).toBe(
    await preview.inputValue(),
  );
  const pendingDownload = page.waitForEvent('download');
  await sqlite.getByRole('button', { name: 'SQLite SQLをダウンロード', exact: true }).click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe('CreateTables.sqlite.sql');
  expect(readFileSync((await download.path())!, 'utf8')).toBe(await preview.inputValue());
  await sqlite.getByRole('button', { name: '一時SQLite DBへ適用して照合', exact: true }).click();
  await expect(page.getByRole('status', { name: 'SQLite照合結果' })).toContainText(
    '構造一致（2テーブル）',
  );
  await page.getByLabel('外部キー制約を出力しない').check();
  await expect(page.getByRole('status', { name: 'SQLite照合結果' })).toHaveCount(0);
  await expect(preview).not.toContainText('FOREIGN KEY');
  await sqlite.getByRole('button', { name: '一時SQLite DBへ適用して照合', exact: true }).click();
  await expect(page.getByRole('status', { name: 'SQLite照合結果' })).toContainText('構造一致');
  await settled(page);
  expect(await (await page.request.get(`/api/projects/${projectId}/application`)).json()).toEqual(
    before,
  );
});

test('SQLite preview ignores delayed obsolete responses and closing the dialog safely disposes pending UI work', async ({
  page,
}) => {
  let release!: () => void;
  let received!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    received = resolve;
  });
  let first = true;
  await page.route('**/modeler/sqlite-preview', async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    received();
    await held;
    await route.fulfill({ response });
  });
  await importDesign(page);
  try {
    await started;
    await expect(page.getByLabel('SQLite SQLプレビュー')).toHaveValue('');
    await expect(
      page.getByRole('button', { name: '一時SQLite DBへ適用して照合', exact: true }),
    ).toBeDisabled();
    await page.getByLabel('テーブルのSQL名').selectOption('name');
    await expect(page.getByLabel('SQLite SQLプレビュー')).toContainText('CREATE TABLE "PARENT"');
  } finally {
    release();
  }
  await settled(page);
  await expect(page.getByLabel('SQLite SQLプレビュー')).not.toContainText(
    'CREATE TABLE "PARENT_ACCOUNT"',
  );
  let releaseClose!: () => void;
  let receivedClose!: () => void;
  const closeHeld = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  const closeStarted = new Promise<void>((resolve) => {
    receivedClose = resolve;
  });
  let holdNext = true;
  await page.route('**/modeler/sqlite-preview', async (route) => {
    if (!holdNext) return route.continue();
    holdNext = false;
    const response = await route.fetch();
    receivedClose();
    await closeHeld;
    await route.fulfill({ response });
  });
  await page.getByLabel('外部キー制約を出力しない').check();
  try {
    await closeStarted;
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
  } finally {
    releaseClose();
  }
  await settled(page);
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  await expect(page.getByLabel('SQLite SQLプレビュー')).toContainText(
    'CREATE TABLE "PARENT_ACCOUNT"',
  );
});

test('imported design previews composite reordered keys, settings, selection and download without DB apply; persists only on explicit save', async ({
  page,
}) => {
  await importDesign(page);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const initial = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const preview = page.getByLabel('DDLプレビュー');
  await expect(preview).toContainText('FOREIGN KEY ("LOCAL_PERIOD", "LOCAL_ACCOUNT")');
  await expect(preview).toContainText('REFERENCES "PARENT_ACCOUNT" ("YEAR_MONTH", "ACCOUNT_ID")');
  await expect(preview).toContainText(
    'CREATE INDEX "CHILD_ACCOUNT_XK1" ON "CHILD_ACCOUNT" ("LOCAL_PERIOD" DESC, "LOCAL_ACCOUNT" ASC)',
  );
  const all = await preview.inputValue();
  expect(await downloadSql(page)).toBe(all);
  await page.getByRole('checkbox', { name: 'Parent (P)', exact: true }).uncheck();
  await expect(preview).not.toContainText('CREATE TABLE "PARENT_ACCOUNT"');
  await expect(page.getByRole('region', { name: 'DDL診断' })).toContainText('CREATE対象外');
  await page.getByRole('button', { name: 'すべて選択', exact: true }).click();
  await page.getByLabel('テーブルのSQL名').selectOption('name');
  await page.getByLabel('Camel表記を大文字スネーク表記に変換').uncheck();
  await page.getByLabel('フィールド注釈').selectOption('2');
  await expect(preview).toContainText('COMMENT ON COLUMN "Parent"."AccountId" IS \'Account\'');
  const changed = await preview.inputValue();
  expect(await downloadSql(page)).toBe(changed);
  const afterPreview = await (
    await page.request.get(`/api/projects/${projectId}/application`)
  ).json();
  expect(afterPreview.revision).toBe(initial.revision);
  expect(afterPreview.activeRevision).toBeNull();
  await page.getByRole('button', { name: 'DDL設定を下書きに反映' }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('下書きに反映');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  await expect(preview).toHaveValue(changed);
  const saved = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  expect(saved.activeRevision).toBeNull();
  const doc = saved.definition.documents[0];
  expect(doc.attributes).toMatchObject({
    Custom: 'retain',
    DDLCommentWithAlias: '2',
    DDLConvertCamel: 'false',
  });
  expect(doc.relationships[0].attributes).toMatchObject({
    ExistWhen1: '',
    ExistWhen2: 'opposite',
    Custom: 'keep',
  });
  expect(doc.sourceTree).toContain('Future');
});

test('narrow accessible UI, conditional exclusions, invalid settings/input diagnostics and disabled download', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importDesign(page, xml.replace('ExistWhen1=""', 'ExistWhen1="x != 0"'));
  const dialog = page.getByRole('dialog', { name: 'DDLの設定と出力' });
  const preview = page.getByLabel('DDLプレビュー');
  await expect(preview).not.toContainText('ALTER TABLE');
  await expect(page.getByRole('region', { name: 'DDL診断' })).toContainText('ExistWhen1');
  await page.getByLabel('一般警告・情報を非表示（エラーは常に表示）').check();
  await expect(page.getByRole('region', { name: 'DDL診断' })).not.toContainText('ExistWhen1');
  expect(await downloadSql(page)).not.toContain('ALTER TABLE');
  await page.getByLabel('テーブル内追加パラメータ').fill('CHECK (1=1)); DROP TABLE data;--');
  await expect(page.getByRole('region', { name: 'DDL診断' }).getByRole('alert')).toContainText(
    '追加パラメータ',
  );
  await expect(preview).toHaveValue('');
  await expect(page.getByRole('button', { name: 'SQLファイルをダウンロード' })).toBeDisabled();
  await page.getByLabel('テーブル内追加パラメータ').fill('');
  await page.getByRole('button', { name: 'すべて解除', exact: true }).click();
  await expect(page.getByRole('region', { name: 'DDL診断' }).getByRole('alert')).toContainText(
    '選択が空',
  );
  await page.getByRole('button', { name: 'すべて選択', exact: true }).click();
  await expect(page.getByRole('button', { name: 'SQLファイルをダウンロード' })).toBeEnabled();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  );
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(page.getByRole('button', { name: 'DDLの設定と出力', exact: true })).toBeFocused();
});

test('new design-only model uses the same renderer and needs no runtime application or shared domain', async ({
  page,
}) => {
  await newDesignTable(page);
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  await expect(page.getByLabel('DDLプレビュー')).toContainText('CREATE TABLE "新しいテーブル"');
  await expect(page.getByLabel('DDLプレビュー')).toContainText('VARCHAR(100) NOT NULL');
  const sql = await downloadSql(page);
  expect(sql).toContain('PRIMARY KEY');
  await page.getByLabel('外部キー制約を出力しない').check();
  await expect(page.getByRole('region', { name: 'DDL診断' })).toContainText('すべての外部キー');
});

test('RV-M35-01: backslash-quote logical comments cannot be downloaded under either comment style', async ({
  page,
}) => {
  const attack = String.raw`x\'); DROP TABLE victim; -- `;
  await importDesign(
    page,
    xml.replace('Name="Account" Alias="AccountId"', `Name="${attack}" Alias="AccountId"`),
  );
  const button = page.getByRole('button', { name: 'SQLファイルをダウンロード' });
  await expect(button).toBeEnabled();
  for (const style of ['1', '2']) {
    await page.getByLabel('フィールド注釈').selectOption(style);
    await expect(page.getByRole('region', { name: 'DDL診断' })).toContainText('バックスラッシュ');
    await expect(page.getByLabel('DDLプレビュー')).toHaveValue('');
    await expect(button).toBeDisabled();
  }
  await page.getByLabel('フィールド注釈').selectOption('0');
  expect(await downloadSql(page)).not.toContain(attack);
});

test('RV-M35-02: hash-comment SQL fragment bypass is an error even when general warnings are hidden', async ({
  page,
}) => {
  await importDesign(page);
  await page.getByLabel('一般警告・情報を非表示（エラーは常に表示）').check();
  await page
    .getByLabel('テーブル内追加パラメータ')
    .fill("CHECK (1=1) # '\n);\nDROP TABLE victim;-- \n'");
  await expect(page.getByRole('region', { name: 'DDL診断' }).getByRole('alert')).toContainText(
    '追加パラメータ',
  );
  await expect(page.getByLabel('DDLプレビュー')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'SQLファイルをダウンロード' })).toBeDisabled();
  await page
    .getByLabel('テーブル内追加パラメータ')
    .fill("CHECK ('#; DROP TABLE literal;' = '#; DROP TABLE literal;')");
  expect(await downloadSql(page)).toContain(
    "CHECK ('#; DROP TABLE literal;' = '#; DROP TABLE literal;')",
  );
});

test('RV-M35-03: unsaved invalid physical sizes/scales block preview/download until corrected', async ({
  page,
}) => {
  await newDesignTable(page);
  await page.locator('.table-editor .field-definition > summary').first().click();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const before = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  for (const [type, dimension, value] of [
    ['VARCHAR', 'size', '10.5'],
    ['VARCHAR', 'size', '-1'],
    ['DECIMAL', 'size', '10.5'],
    ['DECIMAL', 'scale', '1.5'],
    ['DECIMAL', 'scale', '-1'],
    ['VARCHAR', 'size', '1000001'],
    ['DECIMAL', 'scale', '101'],
  ] as const) {
    await page.getByLabel('ID の型', { exact: true }).selectOption(type);
    await page.getByLabel('ID の長さ', { exact: true }).fill('10');
    await page.getByLabel('ID の小数桁', { exact: true }).fill('0');
    // The table editor already rejects this write. DDL must not expose a stale valid
    // artifact while the rejected input/error is still visible to the user.
    await page
      .getByLabel(dimension === 'size' ? 'ID の長さ' : 'ID の小数桁', { exact: true })
      .fill(value);
    await expect(page.getByRole('alert')).toContainText(dimension);
    await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
    await expect(page.getByRole('region', { name: 'DDL診断' })).toContainText(
      '未反映のテーブル編集エラー',
    );
    await expect(page.getByLabel('DDLプレビュー')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'SQLファイルをダウンロード' })).toBeDisabled();
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
  }
  await page.getByLabel('ID の長さ', { exact: true }).fill('10');
  await page.getByLabel('ID の小数桁', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  expect(await downloadSql(page)).toContain('DECIMAL(10,2) NOT NULL');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByLabel('ID の型', { exact: true }).selectOption('VARCHAR');
  await page.getByLabel('ID の小数桁', { exact: true }).fill('0');
  await page.getByLabel('ID の長さ', { exact: true }).fill('0');
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  await expect(page.getByLabel('DDLプレビュー')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'SQLファイルをダウンロード' })).toBeDisabled();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByLabel('ID の長さ', { exact: true }).fill('24');
  await page.getByRole('button', { name: 'DDLの設定と出力', exact: true }).click();
  expect(await downloadSql(page)).toContain('VARCHAR(24) NOT NULL');
  const after = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  expect(after.revision).toBe(before.revision);
  expect(after.activeRevision).toBeNull();
});
