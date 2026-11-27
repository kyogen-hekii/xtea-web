import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function open(page: Page, xml: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'procedure.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('手順の道具試験');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /Role/ }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task/ })
    .click();
  await page
    .getByRole('list', { name: 'プロトコル一覧' })
    .getByRole('button', { name: /act/ })
    .click();
}
const xml = `<System><Role ID="R" Name="Role"/><Task ID="T" Name="Task" RoleID="R"><TaskAction Label="act" SortKey="0010" IndentLevel="0"><TaskFunctionIO FunctionID="F" IOID="P" SortKey="0020" Operations="old#EOL#instruction" Custom="keep"/><TaskFunctionIO FunctionID="F" IOID="LOST" SortKey="0030" Operations="unknown"/><TaskFunctionIO FunctionID="DUP" IOID="0" SortKey="0040"/></TaskAction></Task><Function ID="F" Name="Function" Descriptions="function note"><IOPanel ID="P" Name="Panel" Descriptions="visible#EOL#@@TECHNICAL NOTES#EOL#hidden"/><IOSpool ID="S" Name="Spool" ImageText="layout"/><IOWebPage ID="W" Name="Web" FileName="page.html"/><IOTable ID="D" NameExtension="Data" TableID="TABLE"/><IOPanel ID="X"/><IOTable ID="X"/></Function><Function ID="DUP" Name="same"/><Function ID="DUP" Name="same"/></System>`;

test('associate, replace, reorder, detach, instructions, narrow display, inverse navigation, reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, xml);
  const list = page.getByRole('list', { name: '関連ツール一覧' });
  await expect(list.locator('li')).toHaveCount(3);
  await expect(page.getByRole('list', { name: 'プロトコル一覧' })).toContainText('＊ (3)');
  await expect(list).toContainText('参照先が不明');
  await expect(list).toContainText('参照先が曖昧');
  await expect(list.getByRole('button', { name: /Panel/ })).toBeVisible();
  await list.getByRole('button', { name: /Panel/ }).click();
  await expect(page.getByLabel('関連ツールの操作方法')).toHaveValue('old\ninstruction');
  await expect(page.getByLabel('選択した道具の詳細')).toContainText('visible');
  await expect(page.getByLabel('選択した道具の詳細')).not.toContainText('hidden');
  await page.getByLabel('関連ツールの操作方法').fill('step\nnext');
  await page.getByRole('button', { name: '操作方法を確定' }).click();
  await page.getByLabel('関連付ける機能').selectOption({ label: 'Function (F)' });
  await expect(page.getByLabel('関連付ける機能').locator('option')).toHaveCount(2);
  await expect(page.getByLabel('関連付ける入出力').locator('option')).toHaveCount(5); // function + four unique IOs, ambiguous X hidden
  await page.getByLabel('関連付ける入出力').selectOption({ label: '印刷物 Spool (S)' });
  await page.getByRole('button', { name: '選択した関連を置換' }).click();
  await expect(list.locator('li').first()).toContainText('Spool');
  await expect(page.getByLabel('関連ツールの操作方法')).toHaveValue('step\nnext');
  await page.getByLabel('関連付ける入出力').selectOption({ label: 'Webページ Web (W)' });
  await page.getByRole('button', { name: '関連ツールを追加' }).click();
  await page.getByLabel('関連付ける入出力').selectOption({ label: 'テーブル入出力 Data (D)' });
  await page.getByRole('button', { name: '関連ツールを追加' }).click();
  await page.getByRole('button', { name: '関連ツールを追加' }).click(); // function (IOID=0)
  await expect(list.locator('li')).toHaveCount(6);
  await list.getByRole('button', { name: /Web/ }).click();
  await page.getByRole('button', { name: '関連ツールを上へ' }).click();
  await expect(list.locator('li').nth(2)).toContainText('Web');
  await page.getByRole('button', { name: '関連ツールを解除' }).click();
  await expect(list.locator('li')).toHaveCount(5);
  await list.getByRole('button', { name: /Spool/ }).click();
  await expect(page.getByLabel('入出力の配置情報')).toContainText('layout');
  await page.getByRole('button', { name: '機能定義へ移動（入出力を表示）' }).click();
  await expect(page.getByLabel('入出力を選択', { exact: true })).toHaveValue(/.+/);
  await expect(page.getByLabel('選択した入出力の詳細')).toContainText('IOSpool');
  await expect(page.getByRole('list', { name: '利用業務一覧' })).toContainText('act');
  await page
    .getByRole('list', { name: '利用業務一覧' })
    .getByRole('button', { name: /Task/ })
    .first()
    .click();
  await expect(page.getByLabel('アクションの機能・入出力')).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /Role/ }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task/ })
    .click();
  await page
    .getByRole('list', { name: 'プロトコル一覧' })
    .getByRole('button', { name: /act/ })
    .click();
  await expect(page.getByRole('list', { name: '関連ツール一覧' }).locator('li')).toHaveCount(5);
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const application = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const entries = application.definition.documents[0].nativeDefinitions.entries;
  expect(entries.filter((entry: { kind: string }) => entry.kind === 'TaskFunctionIO')).toHaveLength(
    5,
  );
  expect(
    entries.find(
      (entry: { kind: string; attributes: { Operations?: string } }) =>
        entry.kind === 'TaskFunctionIO' && entry.attributes.Operations === 'step#EOL#next',
    ),
  ).toBeTruthy();
  expect(page.viewportSize()?.width).toBe(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('malformed entries remain visible and never navigate arbitrarily; copied action retains tools', async ({
  page,
}) => {
  await open(page, xml);
  const list = page.getByRole('list', { name: '関連ツール一覧' });
  await list.getByRole('button', { name: /LOST/ }).click();
  await expect(page.getByRole('button', { name: /機能定義へ移動/ })).toHaveCount(1); // Function is resolvable, IO is not
  await list.getByRole('button', { name: /DUP/ }).click();
  await expect(page.getByRole('button', { name: /機能定義へ移動/ })).toHaveCount(0);
  await page.getByRole('button', { name: '単体をコピー' }).click();
  await page.getByRole('button', { name: 'アクションを取消' }).click();
  await page.getByRole('button', { name: /選択アクションの子に貼り付け/ }).click();
  await expect(page.getByRole('list', { name: 'プロトコル一覧' })).toContainText('＊ (3)');
  await expect(page.getByRole('list', { name: 'プロトコル一覧' }).locator('li')).toHaveCount(2);
});
