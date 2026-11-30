import { expect, test } from './support/owner-test';
import { newFunction, newTable, systemFields } from '@xtea/model';
import { chooseFiles, pressKey, reloadSettled, settled } from './support/settle';

test('system settings and subsystem structure survive save/reload; rejected changes remain drafts', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Editor system' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const runtime = state.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  runtime.attributes.Future = 'keep';
  const table = newTable('T', 'Records');
  runtime.tables.push(table);
  runtime.functions.push(newFunction('F', table, 'XF100'));
  runtime.editorSystem = {
    format: 1,
    subDBs: [{ id: 'R', attributes: { ID: 'R', Name: 'read', Future: 'keep' } }],
    printFonts: [{ id: 'P', attributes: { ID: 'P', FontName: 'print', Future: 'keep' } }],
  };
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const editor = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  await editor.getByLabel('システム名', { exact: true }).fill('東京 System');
  await editor.getByLabel('システムのバージョン').fill('1.2');
  await editor.getByLabel('システムの説明', { exact: true }).fill('第一行\n第二行');
  await editor.getByLabel('メインDB JDBC URL').fill('jdbc:postgresql://localhost/app');
  await editor.getByLabel('メインDB パスワード').fill('private');
  await editor.getByText('Proxy / SMTP（送信未対応）').click();
  await editor.getByLabel('Proxy Port').fill('70000');
  await editor.getByRole('button', { name: '設定を下書きに反映' }).click();
  await expect(editor.getByRole('status')).toContainText('ProxyPort');
  const rejected = (await (await page.request.get(route)).json()).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  expect(rejected.attributes.ProxyPort).toBeUndefined();
  // Import and inspector edits are still unsaved; the persisted native draft has no SubDB.
  expect(rejected.editorSystem.subDBs).toEqual([]);
  await editor.getByLabel('Proxy Port').fill('8080');
  await editor.getByText('サブDB（読み取り専用の定義）').click();
  await editor.getByLabel('subDBs R Name').fill('read-only');
  await editor.getByText('印刷用フォント').click();
  await editor.getByLabel('printFonts P PDFFontName').fill('Helvetica');
  await editor.getByLabel('新しいサブシステムID').fill('CORE');
  await editor.getByLabel('新しいサブシステム名').fill('東京部門');
  await editor.getByRole('button', { name: 'サブシステムを追加' }).click();
  await editor.getByLabel('CORE サブシステムの説明').fill('説明\n続き');
  await editor.getByLabel('table T サブシステム').selectOption('CORE');
  await editor.getByLabel('function F サブシステム').selectOption('CORE');
  await editor
    .getByRole('group', { name: 'CORE（IDは変更不可）' })
    .getByRole('button', { name: 'サブシステムを削除' })
    .click();
  await expect(editor.getByRole('status')).toContainText('削除できません');
  await editor.getByRole('button', { name: '設定を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await expect(editor.getByLabel('システム名', { exact: true })).toHaveValue('東京 System');
  await expect(editor.getByLabel('システムの説明', { exact: true })).toHaveValue('第一行\n第二行');
  await expect(editor.getByLabel('CORE サブシステムの説明')).toHaveValue('説明\n続き');
  const saved = (await (await page.request.get(route)).json()).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  expect(saved.attributes.Future).toBe('keep');
  expect(saved.editorSystem.subDBs[0].attributes.Future).toBe('keep');
  expect(saved.editorSystem.printFonts[0].attributes.Future).toBe('keep');
  expect(saved.editorSystem.printFonts[0].attributes.PDFFontName).toBe('Helvetica');
  expect(saved.attributes.DatabasePassword).toBe('private');
  expect(saved.tables[0].group).toBe('CORE');
  expect(saved.functions[0].group).toBe('CORE');
  expect(saved.functions[0].attributes.SubsystemID).toBe('CORE');
  expect(saved.functions[0].columns).toHaveLength(0);
  const search = page.getByRole('region', { name: '実行定義本文を検索' });
  await search.locator('textarea').fill('東京');
  await search
    .getByRole('button', { name: /サブシステム CORE/ })
    .first()
    .click();
  await expect(editor.getByLabel('CORE サブシステム名')).toBeFocused();
  await search.locator('textarea').fill('東京');
  await editor.getByLabel('システム名', { exact: true }).fill('cancelled');
  await editor.getByRole('button', { name: '変更を破棄' }).click();
  await expect(editor.getByLabel('システム名', { exact: true })).toHaveValue('東京 System');
  await page.getByLabel('名前置換の検索文字列').fill('東京');
  await page.getByLabel('名前置換の置換文字列').fill('大阪');
  await page.getByRole('button', { name: '名前の置換をプレビュー' }).click();
  await expect(
    page.getByRole('list', { name: '名前置換のプレビュー' }).getByRole('listitem'),
  ).toHaveCount(2);
  await page.getByRole('button', { name: 'プレビューした名前を下書きに反映' }).click();
  await expect(editor.getByLabel('システム名', { exact: true })).toHaveValue('大阪 System');
  await expect(editor.getByLabel('CORE サブシステム名')).toHaveValue('大阪部門');
});

test('all original System settings, both scripts and child list CRUD roundtrip; history resets only after save', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'System completeness' } })
  ).json();
  const route = `/api/projects/${project.id}/application`;
  await page.goto(`/#/projects/${project.id}/editor`);
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  const fields = Object.values(systemFields).flat();
  const booleans = new Set(['AutoConnectToEdit', 'SkipModuleCheck', 'SkipPreload']);
  const values: Record<string, string> = {};
  const exceptions: Record<string, string> = {
    DatabaseName: 'jdbc:postgresql://localhost/system',
    AppServerName: 'https://example.org/db',
    LoggingSize: '0',
    DateFormat: 'jp31',
    HashFormat: 'SHA-256;1000;true',
    ProxyPort: '8080',
    SmtpPort: '2525',
  };
  for (const [section, names] of Object.entries(systemFields)) {
    if (section !== 'database')
      await inspector
        .getByText(
          (
            {
              control: 'システム制御テーブル',
              files: '画像・メニュー・出力・ログ（旧アダプター未対応）',
              startup: '起動・日付・フォント・ハッシュ',
              network: 'Proxy / SMTP（送信未対応）',
            } as Record<string, string>
          )[section]!,
        )
        .click();
    for (const name of names) {
      const control = inspector.locator(`[data-system-attribute="${name}"]`);
      if (booleans.has(name)) {
        await control.check();
        values[name] = 'T';
      } else {
        const text = exceptions[name] ?? `edited-${name}`;
        if (name === 'DateFormat') await control.selectOption(text);
        else await control.fill(text);
        values[name] = text;
      }
    }
  }
  await inspector.getByLabel('システムのバージョン').fill('v2.1');
  await inspector.getByLabel('システム名', { exact: true }).fill('Renamed system');
  await inspector.getByLabel('システムの説明', { exact: true }).fill('updated\nremarks');
  await inspector.getByText('ログインスクリプト・共通スクリプト').click();
  for (const [index, id] of ['LoginScript', 'ScriptFunctions'].entries()) {
    const script = inspector.getByRole('textbox', { name: `${id} のスクリプト`, exact: true });
    await inspector.locator('.system-script-definition').nth(index).locator('summary').click();
    await script.fill(`// ${id}\nvar example = 1;`);
  }
  await inspector.getByText('サブDB（読み取り専用の定義）').click();
  page.once('dialog', (dialog) => dialog.accept('READ'));
  await inspector
    .getByText('サブDB（読み取り専用の定義）')
    .locator('..')
    .getByRole('button', { name: '追加' })
    .click();
  const db: Record<string, string> = {
    Name: 'jdbc:h2:tcp://localhost/sub',
    Description: 'Read data',
    User: 'reader',
    Password: 'db-secret',
    DBCP: 'MaxActive=3',
  };
  for (const [key, text] of Object.entries(db))
    await inspector.getByLabel(`subDBs READ ${key}`).fill(text);
  const visibility = inspector.getByRole('button', { name: 'READ のパスワードの表示' });
  const credential = inspector.getByLabel('subDBs READ Password');
  await expect(credential).toHaveAttribute('type', 'password');
  await pressKey(visibility, 'Space');
  await expect(visibility).toHaveAttribute('aria-pressed', 'true');
  await expect(credential).toHaveAttribute('type', 'text');
  await pressKey(visibility, 'Space');
  await expect(credential).toHaveAttribute('type', 'password');
  await expect(visibility).toBeFocused();
  await inspector.getByText('印刷用フォント').click();
  page.once('dialog', (dialog) => dialog.accept('PDF'));
  await inspector
    .getByText('印刷用フォント')
    .locator('..')
    .getByRole('button', { name: '追加' })
    .click();
  const font: Record<string, string> = {
    FontName: 'Sans',
    PDFFontName: 'Helvetica',
    PDFEncoding: 'Identity-H',
  };
  for (const [key, text] of Object.entries(font))
    await inspector.getByLabel(`printFonts PDF ${key}`).fill(text);
  await inspector.getByLabel('新しいサブシステムID').fill('TMP');
  await inspector.getByLabel('新しいサブシステム名').fill('Temporary');
  await inspector.getByRole('button', { name: 'サブシステムを追加' }).click();
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  const history = page.getByRole('region', { name: '保守履歴' });
  await history.getByRole('button', { name: '履歴を追加' }).click();
  await expect(history.getByLabel('保守履歴の見出し')).toHaveValue('v2.1');
  await expect(history.getByLabel('保守履歴の説明')).toContainText(
    'システム「Renamed system」：変更',
  );
  await expect(history.getByLabel('保守履歴の説明')).toContainText('サブDB「READ」：追加');
  await expect(history.getByLabel('保守履歴の説明')).toContainText(
    'アプリケーション「Temporary」：追加',
  );
  await expect(history.getByLabel('保守履歴の説明')).not.toContainText('db-secret');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  for (const key of fields) {
    const control = inspector.locator(`[data-system-attribute="${key}"]`);
    if (booleans.has(key)) await expect(control).toBeChecked();
    else await expect(control).toHaveValue(values[key]!);
  }
  const saved = (await (await page.request.get(route)).json()).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  for (const key of fields) expect(saved.attributes[key]).toBe(values[key]);
  expect(saved.system.version).toBe('v2.1');
  expect(saved.attributes.Remarks).toBe('updated#EOL#remarks');
  expect(
    saved.scripts
      .filter((script: { id: string }) => ['LoginScript', 'ScriptFunctions'].includes(script.id))
      .map((script: { text: string }) => script.text),
  ).toEqual(['// LoginScript\nvar example = 1;', '// ScriptFunctions\nvar example = 1;']);
  expect(saved.attributes.ScriptFunctions).toBe('// ScriptFunctions#EOL#var example = 1;');
  expect(saved.editorSystem.subDBs[0].attributes).toMatchObject({ ID: 'READ', ...db });
  expect(saved.editorSystem.printFonts[0].attributes).toMatchObject({ ID: 'PDF', ...font });
  expect(saved.groups.map((group: { id: string }) => group.id)).toContain('TMP');
  await history.getByRole('button', { name: '履歴を追加' }).click();
  await expect(history.getByLabel('保守履歴の見出し')).toHaveValue('v2.1');
  await expect(history.getByLabel('保守履歴の説明')).toHaveValue('');
  await inspector.getByText('サブDB（読み取り専用の定義）').click();
  await inspector.getByText('印刷用フォント').click();
  await inspector
    .getByLabel('subDBs READ Name')
    .locator('xpath=../..')
    .getByRole('button', { name: '削除' })
    .click();
  await inspector
    .getByLabel('printFonts PDF FontName')
    .locator('xpath=../..')
    .getByRole('button', { name: '削除' })
    .click();
  await inspector
    .getByRole('group', { name: 'TMP（IDは変更不可）' })
    .getByRole('button', { name: 'サブシステムを削除' })
    .click();
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  const after = (await (await page.request.get(route)).json()).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  expect(after.editorSystem.subDBs).toEqual([]);
  expect(after.editorSystem.printFonts).toEqual([]);
  expect(after.groups.some((group: { id: string }) => group.id === 'TMP')).toBe(false);
  expect(after.maintenanceLogs[0].description).toContain('サブDB「READ」：追加');
  expect(after.maintenanceLogs[1].description).toBe('');
});

test('imported xeaf edits through the same inspector without changing unknown native source', async ({
  page,
}) => {
  const xml = `<System Name="Imported" Version="1" Future="root"><Subsystem ID="BASE" Name="Base" Remarks="old" Extra="keep"/><SubDB ID="READ" Name="jdbc:h2:tcp://localhost/old" User="old" Future="db"/><PrintFont ID="PDF" FontName="serif" PDFFontName="Times" PDFEncoding="Identity-H" Future="font"/><Table ID="T" Name="Records" SubsystemID="BASE"><Field ID="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="F" Name="Find" Type="XF100" PrimaryTable="T" SubsystemID="BASE"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'native.xeaf',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill('Native E04');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Native E04', level: 1 })).toBeVisible();
  const id = new URL(page.url()).hash.match(/projects\/([^/]+)/)?.[1];
  expect(id).toBeTruthy();
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  await inspector.getByLabel('システム名', { exact: true }).fill('Imported edited');
  await inspector.getByLabel('システムのバージョン').fill('2');
  await inspector.getByLabel('BASE サブシステム名').fill('Reorganized');
  await inspector.getByLabel('BASE サブシステムの説明').fill('updated');
  await inspector.getByText('サブDB（読み取り専用の定義）').click();
  await inspector.getByLabel('subDBs READ Name').fill('jdbc:h2:tcp://localhost/new');
  await inspector.getByText('印刷用フォント').click();
  await inspector.getByLabel('printFonts PDF PDFEncoding').fill('UTF-8');
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await expect(inspector.getByLabel('BASE サブシステム名')).toHaveValue('Reorganized');
  await expect(inspector.getByLabel('subDBs READ Name')).toHaveValue('jdbc:h2:tcp://localhost/new');
  const saved = (
    await (await page.request.get(`/api/projects/${id}/application`)).json()
  ).definition.documents.find((doc: { kind: string }) => doc.kind === 'runtime');
  expect(saved.attributes.Future).toBe('root');
  expect(saved.editorSystem.subDBs[0].attributes.Future).toBe('db');
  expect(saved.editorSystem.printFonts[0].attributes.Future).toBe('font');
  expect(saved.editorSystem.printFonts[0].attributes.PDFEncoding).toBe('UTF-8');
  expect(saved.diagrams[0].attributes).toMatchObject({
    ID: 'BASE',
    Name: 'Reorganized',
    Remarks: 'updated',
    Extra: 'keep',
  });
  expect(saved.tables[0].group).toBe('BASE');
  expect(saved.functions[0].group).toBe('BASE');
  expect(JSON.parse(saved.sourceTree).attributes).toMatchObject({
    Name: 'Imported',
    Version: '1',
    Future: 'root',
  });
});

test('legacy control-table IDs remain distinct while duplicated Editor entry points share canonical values', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Control identities' } })
  ).json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const runtime = state.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  runtime.tables.push(newTable('FIRST', 'First'), newTable('SECOND', 'Second'));
  runtime.attributes.VariantsTable = 'independent-legacy-control';
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  const numbering = page.getByLabel('採番制御テーブル', { exact: true });
  const variants = page.getByLabel('区分テーブル', { exact: true });
  await expect(numbering).toHaveCount(1);
  await expect(variants).toHaveCount(1);
  await expect(inspector.locator('[data-system-attribute="VariantsTable"]')).toHaveValue(
    'independent-legacy-control',
  );
  await page.getByText('採番の設定', { exact: true }).click();
  await numbering.selectOption('FIRST');
  await page.getByText('区分の設定', { exact: true }).click();
  await variants.selectOption('FIRST');
  await expect(inspector.locator('[data-system-attribute="NumberingTable"]')).toHaveValue('FIRST');
  await expect(inspector.locator('[data-system-attribute="UserVariantsTable"]')).toHaveValue(
    'FIRST',
  );
  await expect(inspector.locator('[data-system-attribute="VariantsTable"]')).toHaveValue(
    'independent-legacy-control',
  );
  await inspector.getByText('システム制御テーブル', { exact: true }).click();
  await inspector.locator('[data-system-attribute="NumberingTable"]').fill('SECOND');
  await inspector.locator('[data-system-attribute="UserVariantsTable"]').fill('SECOND');
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await expect(numbering).toHaveValue('SECOND');
  await expect(variants).toHaveValue('SECOND');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await expect(numbering).toHaveValue('SECOND');
  await expect(variants).toHaveValue('SECOND');
  const saved = (await (await page.request.get(route)).json()).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  );
  expect(saved.attributes).toMatchObject({
    NumberingTable: 'SECOND',
    UserVariantsTable: 'SECOND',
    VariantsTable: 'independent-legacy-control',
  });
});
