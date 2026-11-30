import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const xml = `<System Name="Field Work" RefFiles="refs/other.xead" DocFileFormat="&lt;CURRENT&gt;/docs/&amp;ID&amp;NAME.txt"><Table ID="PART" Name="Local"><TableField ID="SKU" Name="Old label"/><TableField ID="OWN" Name="Local addition"/></Table><Role ID="TECH" Name="Technician"/><Task ID="CHECK" Name="Stock check" RoleID="TECH"><TaskAction Label="Count parts" SortKey="0010" IndentLevel="0"><TaskFunctionIO FunctionID="COUNT" IOID="PANEL" Operations="Compare the label"/></TaskAction></Task><Function ID="COUNT" Name="Counter" DocFile="docs/work.txt"><IOPanel ID="PANEL" Name="Parts screen" ImageText="[ Count ]"/></Function></System>`;
const remote = (name: string) =>
  `<System Name="Remote"><Table ID="PART" Name="Remote"><TableField ID="SKU" Name="${name}"/><TableField ID="SCAN" Name="New field"/></Table></System>`;
async function create(page: Page, source: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'field-work.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(source),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Field Work');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(page.getByRole('button', { name: 'システム定義', exact: true })).toBeVisible();
  return `/api/projects/${/#\/projects\/([^/]+)/.exec(page.url())![1]!}`;
}
async function asset(page: Page, base: string, revision: number, path: string, content: string) {
  expect(
    (
      await page.request.put(`${base}/assets`, {
        data: {
          revision,
          asset: {
            path,
            name: path.split('/').at(-1),
            kind: 'attachment',
            mime: 'application/octet-stream',
            metadata: {},
            base64: Buffer.from(content).toString('base64'),
          },
        },
      })
    ).ok(),
  ).toBeTruthy();
}

async function selectPart(page: Page) {
  const select = page.getByRole('combobox', { name: 'テーブル定義を選ぶ', exact: true });
  const option = select.getByRole('option', { name: /^Local \(PART\) · / });
  await select.selectOption({ value: (await option.getAttribute('value'))! });
}

test('resolves saved function documents and previews/reloads an external table update', async ({
  page,
}) => {
  const base = await create(
    page,
    xml.replace('ID="PART" Name="Local"', 'ID="PART" Name="Local" SynchFile="refs/other.xead"'),
  );
  await asset(page, base, 0, 'refs/other.xead', remote('Source label'));
  await asset(page, base, 1, 'docs/work.txt', 'Work');
  await asset(page, base, 2, 'docs/COUNTCounter.txt', 'Template');
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await page.getByText('参照元モデルを確認', { exact: true }).click();
  await page.getByRole('button', { name: '参照元を確認: refs/other.xead' }).click();
  await expect(page.getByText(/Remote \(1 テーブル/)).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByRole('button', { name: '資料を確認: docs/work.txt' }).click();
  await expect(page.getByRole('link', { name: '資料を取得: docs/work.txt' })).toBeVisible();
  await page.getByText('システムの外部資料Path様式から探す').click();
  await page.getByRole('button', { name: '資料を確認: <CURRENT>/docs/COUNTCounter.txt' }).click();
  await expect(
    page.getByRole('link', { name: '資料を取得: <CURRENT>/docs/COUNTCounter.txt' }),
  ).toBeVisible();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await selectPart(page);
  await expect(page.getByText('追加項目: SCAN', { exact: false })).toBeVisible();
  await expect(page.getByText('削除キー: なし / 削除項目: なし', { exact: false })).toBeVisible();
  const apply = page.getByRole('button', { name: '同期結果を下書きに反映' });
  const save = page.getByRole('button', { name: '設計を保存', exact: true });
  const recheck = page.getByRole('button', { name: '外部テーブルの同期を確認' });
  await page.getByText('外部モデルの利用機能', { exact: true }).click();
  await page.getByRole('button', { name: '保存版の参照元をたどる' }).click();
  await expect(
    page.getByText('同じIDの候補（同期元を確認できません）', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: '同期を見送る' }).click();
  await expect(apply).toHaveCount(0);
  await recheck.click();
  await expect(apply).toBeEnabled();
  await asset(page, base, 3, 'refs/other.xead', remote('Source label reviewed'));
  await apply.click();
  await expect(
    page.getByText('確認中に参照先ファイルが変わりました。新しい差分を確認してください。'),
  ).toBeVisible();
  await apply.click();
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await save.click();
  await expect(page.getByText('設計を保存しました')).toBeVisible();
  await reloadSettled(page);
  const response = await (await page.request.get(`${base}/application`)).json();
  expect(
    response.definition.documents[0].tables[0].fields.map((field: { id: string; name: string }) => [
      field.id,
      field.name,
    ]),
  ).toEqual([
    ['SKU', 'Source label reviewed'],
    ['OWN', 'Local addition'],
    ['SCAN', 'New field'],
  ]);
  await selectPart(page);
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await asset(page, base, 4, 'refs/other.xead', remote('Next label'));
  await page.getByText('設計全体の同期元を監視', { exact: true }).click();
  await page
    .getByRole('checkbox', { name: '同期済みテーブルの変更を30秒ごとに確認（保存しない）' })
    .check();
  await expect(page.getByRole('list', { name: '変更のある同期元' })).toContainText('PART');
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await recheck.click();
  await expect(page.getByText('参照先ファイル: 新規または変更あり')).toBeVisible();
});

test('publishes an older design manual without using the newer design name', async ({ page }) => {
  const base = await create(page, xml);
  const state = await (await page.request.get(`${base}/application`)).json();
  const saved = await (
    await page.request.put(`${base}/application`, {
      data: { revision: state.revision, definition: state.definition },
    })
  ).json();
  state.definition.documents[0].name = 'New edition';
  const newer = await page.request.put(`${base}/application`, {
    data: { revision: saved.revision, definition: state.definition },
  });
  expect(newer.ok()).toBeTruthy();
  await reloadSettled(page);
  await page.getByText('以前の設計版からマニュアルを再生成', { exact: true }).click();
  await page.getByLabel('以前の保存版番号').fill(String(saved.revision));
  await page.getByRole('button', { name: '以前の設計版を再生成・公開' }).click();
  const link = page.getByRole('link', { name: '公開したマニュアルを開く' });
  const popup = page.waitForEvent('popup');
  await link.click();
  const manual = await popup;
  await expect(manual.getByText(/過去の保存定義から再生成/)).toBeVisible();
  await expect(manual.getByRole('heading', { name: 'Field Work — 業務マニュアル' })).toBeVisible();
});

test('previews a replacement primary ID without changing the local key identity', async ({
  page,
}) => {
  const primary = (id: string) =>
    `<TableKey ID="${id}" Type="PK"><TableKeyField FieldID="SKU"/></TableKey>`;
  const withKey = (model: string, id: string) =>
    model.replace('</Table>', `${primary(id)}</Table>`);
  const base = await create(
    page,
    withKey(xml.replace('Name="Local"', 'Name="Local" SynchFile="refs/other.xead"'), '1'),
  );
  await asset(page, base, 0, 'refs/other.xead', withKey(remote('Old label'), '1'));
  await selectPart(page);
  const apply = page.getByRole('button', { name: '同期結果を下書きに反映' });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await asset(page, base, 1, 'refs/other.xead', withKey(remote('Old label'), '2'));
  await page.getByRole('button', { name: '外部テーブルの同期を確認' }).click();
  await expect(page.getByText('同期元の一次識別子ID: 1 → 2（同期先のID 1 は保持）')).toBeVisible();
  await apply.click();
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました')).toBeVisible();
  const saved = await (await page.request.get(`${base}/application`)).json();
  const table = saved.definition.documents[0].tables[0];
  expect(table.keys[0].id).toBe('1');
  expect(table.externalSync.keys[0].upstream.id).toBe('2');
});

test('opt-in automatic sync updates only the open draft', async ({ page }) => {
  const base = await create(
    page,
    xml.replace('Name="Local"', 'Name="Local" SynchFile="refs/other.xead"'),
  );
  await asset(page, base, 0, 'refs/other.xead', remote('Automatic label'));
  await selectPart(page);
  await expect(page.getByText('追加項目: SCAN', { exact: false })).toBeVisible();
  const skuName = page.getByLabel('SKU の項目名', { exact: true });
  await expect(skuName).toHaveValue('Old label');
  await page.getByRole('checkbox', { name: /30秒ごとに確認/ }).check();
  await expect(page.getByText('参照先ファイル: 変更なし')).toBeVisible();
  await expect(skuName).toHaveValue('Automatic label');
  const saved = await (await page.request.get(`${base}/application`)).json();
  expect(saved.definition.documents[0].tables[0].fields[0].name).toBe('Old label');
});

test('publishes the saved model and follows role, task and screen links', async ({ page }) => {
  const base = await create(page, xml);
  const publish = page.getByRole('button', { name: '業務マニュアルを公開' });
  if (await publish.isDisabled()) {
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました')).toBeVisible();
  }
  await publish.click();
  await expect(page.getByText(/設計の保存版 \d+ のマニュアルを公開しました/)).toBeVisible();
  await expect(publish).toBeFocused();
  const file = page.waitForEvent('download');
  await page.getByRole('link', { name: 'マニュアルHTMLを保存' }).click();
  expect((await file).suggestedFilename()).toBe('index.html');
  const link = page.getByRole('link', { name: '公開したマニュアルを開く' });
  const popup = page.waitForEvent('popup');
  await link.click();
  const manual = await popup;
  await manual.setViewportSize({ width: 390, height: 820 });
  // raw-keys: static manual has no app activity tracker; the popup link is the readiness boundary.
  await manual.getByRole('link', { name: 'Technician' }).press('Enter');
  await expect(manual).toHaveURL(/#role-0$/);
  const role = manual.getByRole('region', { name: 'Technician', exact: true });
  await expect(role).toBeFocused();
  await role.getByRole('link', { name: 'Stock check', exact: true }).click();
  await expect(manual).toHaveURL(/#task-0-0$/);
  const task = manual.getByRole('region', { name: 'Stock check', exact: true });
  await task.getByRole('link', { name: '手順 1: Count parts', exact: true }).click();
  await expect(manual).toHaveURL(/#step-0-0-0$/);
  const step = task.getByRole('article', { name: '1. Count parts', exact: true });
  await expect(step.getByRole('heading', { name: '1. Count parts' })).toBeVisible();
  await expect(step.getByText('Compare the label')).toBeVisible();
  await step.getByRole('link', { name: 'Parts screen', exact: true }).click();
  await expect(manual).toHaveURL(/#screen-0$/);
  await expect(manual.getByRole('img', { name: 'Parts screen' })).toBeVisible();
  const screen = manual.getByRole('region', { name: 'Parts screen' });
  await expect(screen).toBeFocused();
  // raw-keys: static manual has no app activity tracker; the focused fragment is ready.
  await screen.locator('summary', { hasText: '画面のテキスト' }).press('Enter');
  await expect(screen.getByText('[ Count ]', { exact: true })).toBeVisible();
  await screen.getByRole('link', { name: 'Stock check — 1. Count parts', exact: true }).click();
  await expect(manual).toHaveURL(/#step-0-0-0$/);
  const workspace = await (await page.request.get(`${base}/workspace`)).json();
  expect(workspace.files).toContainEqual(
    expect.objectContaining({
      path: expect.stringMatching(/^manuals\/[a-f0-9]{64}\/index\.html$/),
    }),
  );
  await reloadSettled(page);
  await page.getByText('公開済みマニュアル', { exact: true }).click();
  await page.getByRole('button', { name: '公開一覧を取得' }).click();
  await expect(page.getByRole('link', { name: /公開版 .* を開く/ })).toBeVisible();
  await page.getByRole('button', { name: '公開取消', exact: true }).click();
  await page.getByRole('button', { name: 'この版の公開を取り消す' }).click();
  await expect(page.getByText('公開済みの版はありません。')).toBeVisible();
});
