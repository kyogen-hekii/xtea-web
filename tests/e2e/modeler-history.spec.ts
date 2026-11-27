import { expect, test, type Page } from './support/owner-test';
import type { ApplicationDefinition } from '@xtea/model';
import { chooseFiles, focusOn, pressFocused, reloadSettled, typeKeys } from './support/settle';

const undo = (page: Page) => page.getByRole('button', { name: '定義を元に戻す', exact: true });
const redo = (page: Page) => page.getByRole('button', { name: '定義をやり直す', exact: true });
const save = (page: Page) => page.getByRole('button', { name: '設計を保存', exact: true });
const revert = (page: Page) => page.getByRole('button', { name: '保存版に復帰', exact: true });
async function snapshot(page: Page): Promise<ApplicationDefinition> {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
  const stream = await (await pending).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString());
}
async function create(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Modeler history');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
  return /#\/projects\/([^/]+)/.exec(page.url())![1]!;
}
async function saved(page: Page) {
  await save(page).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await expect(undo(page)).toBeDisabled();
  await expect(redo(page)).toBeDisabled();
}
const xml = `<System Name="History" Future="system"><DataType ID="D" Name="Shared" BasicType="String" Length="10" Future="domain"/>
<Table ID="A" Name="First" Future="table"><TableField ID="X" Name="Code" DataTypeID="D" Future="field"/><TableKey ID="1" Type="PK" Future="key"><TableKeyField FieldID="X"/></TableKey><Extension Value="unknown"><Nested/></Extension></Table>
<Table ID="B" Name="Second"><TableField ID="Y" Name="Code" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="Y"/></TableKey></Table>
<Relationship ID="R" Table1ID="A" Table2ID="B" TableKey1ID="1" TableKey2ID="1" Type="FAMILY" Future="relation"/>
<Subsystem ID="S" Name="Diagram"><SubsystemTable TableID="A" BoxPosition="12,34" ExtDivLoc="600"/><SubsystemTable TableID="B" BoxPosition="300,100" ExtDivLoc="600"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="23" TerminalIndex2="8"/></Subsystem></System>`;
async function imported(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'history.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Imported history');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
}

test('RV-01 open subsystem buffers and selection reset on undo, redo and saved-version revert', async ({
  page,
}) => {
  await imported(page);
  const initial = await snapshot(page);
  await page.getByRole('button', { name: 'アプリケーション構成', exact: true }).click();
  const panel = page.getByRole('region', { name: 'アプリケーション構成', exact: true });
  const editor = panel.getByRole('region', { name: 'サブシステム編集', exact: true });
  const select = () => panel.getByRole('button', { name: 'S', exact: true }).click();
  await select();
  await page.getByLabel('サブシステム名', { exact: true }).fill('Changed subsystem');
  await page.getByRole('button', { name: 'サブシステムを確定', exact: true }).click();
  const changed = await snapshot(page);
  await select();
  await expect(page.getByLabel('サブシステム名', { exact: true })).toHaveValue('Changed subsystem');
  await undo(page).click();
  await expect(editor).toHaveCount(0);
  await expect(panel.getByRole('region', { name: 'サブシステムの子要素' })).toHaveCount(0);
  expect(await snapshot(page)).toEqual(initial);
  await select();
  await expect(page.getByLabel('サブシステム名', { exact: true })).toHaveValue('Diagram');
  await redo(page).click();
  await expect(editor).toHaveCount(0);
  expect(await snapshot(page)).toEqual(changed);
  await select();
  await expect(page.getByLabel('サブシステム名', { exact: true })).toHaveValue('Changed subsystem');
  await page.getByLabel('サブシステム名', { exact: true }).fill('Discard this uncommitted buffer');
  page.once('dialog', (dialog) => dialog.accept());
  await revert(page).click();
  await expect(editor).toHaveCount(0);
  await expect(panel.getByRole('region', { name: 'サブシステムの子要素' })).toHaveCount(0);
  expect(await snapshot(page)).toEqual(initial);
  await select();
  await expect(page.getByLabel('サブシステム名', { exact: true })).toHaveValue('Diagram');
  await expect(undo(page)).toBeDisabled();
  await expect(redo(page)).toBeDisabled();
});

test('RV-02 no-change confirmation of imported table preserves omitted attributes and the redo branch', async ({
  page,
}) => {
  await imported(page);
  await page.getByLabel('テーブル定義を選ぶ').selectOption({ index: 1 });
  const initial = await snapshot(page);
  expect(initial.documents[0]!.tables[0]!.attributes).not.toHaveProperty('SubsystemID');
  expect(initial.documents[0]!.tables[0]!.attributes).not.toHaveProperty('Descriptions');
  await page.getByLabel('テーブル名', { exact: true }).fill('Renamed');
  const changed = await snapshot(page);
  await undo(page).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('First');
  expect(await snapshot(page)).toEqual(initial);
  const redoLabel = await redo(page).getAttribute('title');
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
    await expect(undo(page)).toBeDisabled();
    await expect(redo(page)).toBeEnabled();
    await expect(redo(page)).toHaveAttribute('title', redoLabel!);
    expect(await snapshot(page)).toEqual(initial);
  }
  await redo(page).click();
  expect(await snapshot(page)).toEqual(changed);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(initial);
  await expect(undo(page)).toBeDisabled();
});

test('new narrow-screen model: table/field/key operations restore exact content, branch history and guard text undo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await create(page);
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();
  const initial = await snapshot(page);
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  const table = await snapshot(page);
  await expect(undo(page)).toHaveAttribute('title', /テーブル.*追加/);
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  const field = await snapshot(page);
  await page.getByLabel('追加するキーの種類', { exact: true }).selectOption('XK');
  await page.getByRole('button', { name: 'キーを追加', exact: true }).click();
  const key = await snapshot(page);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(field);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(table);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(initial);
  for (let i = 0; i < 3; i++) await redo(page).click();
  expect(await snapshot(page)).toEqual(key);
  // Reselect by the stable owner picker, not the graph's viewport position.
  await page.getByLabel('テーブル定義を選ぶ').selectOption({ index: 1 });
  await page.getByLabel('テーブル名', { exact: true }).fill('Typed');
  await typeKeys(page.getByLabel('テーブル名', { exact: true }), ' name');
  const intercepted = await page.getByLabel('テーブル名', { exact: true }).evaluate((input) => {
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(intercepted).toBe(false);
  await focusOn(undo(page));
  await pressFocused(page, 'Control+z');
  expect(await snapshot(page)).toEqual(key);
  await pressFocused(page, 'Control+Shift+z');
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('Typed name');
  await undo(page).click();
  await page.getByRole('button', { name: 'テーブルをコピー', exact: true }).click();
  await expect(redo(page)).toBeDisabled();
  const copied = await snapshot(page);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(key);
  await redo(page).click();
  expect(await snapshot(page)).toEqual(copied);
  await page.getByLabel('テーブル定義を選ぶ').selectOption({ index: 2 });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'テーブル定義を削除', exact: true }).click();
  expect(await snapshot(page)).toEqual(key);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(copied);
});

test('imported domain propagation, cancelled preview and diagram multi-edit are single exact operations', async ({
  page,
}) => {
  await imported(page);
  const initial = await snapshot(page);
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: /Shared \(D\)/ }).click();
  await page.getByLabel('データタイプの桁').fill('18');
  await page.getByRole('button', { name: '影響を確認', exact: true }).click();
  await page.getByRole('button', { name: '変更を取消', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
  expect(await snapshot(page)).toEqual(initial);
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: /Shared \(D\)/ }).click();
  await page.getByLabel('データタイプの桁').fill('18');
  await page.getByRole('button', { name: '影響を確認', exact: true }).click();
  await page.getByRole('button', { name: '変更を確定', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const propagated = await snapshot(page);
  expect(propagated.documents[0]!.tables.map((t) => t.fields[0]!.size)).toEqual([18, 18]);
  expect(propagated.documents[0]!.sourceTree).toBe(initial.documents[0]!.sourceTree);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(initial);
  await redo(page).click();
  expect(await snapshot(page)).toEqual(propagated);
  await page.getByRole('button', { name: '全テーブルを選択', exact: true }).click();
  await page.getByRole('button', { name: '選択を右へ移動', exact: true }).click();
  const moved = await snapshot(page);
  expect(moved.documents[0]!.diagrams[0]!.nodes.map((n) => n.x)).toEqual(
    propagated.documents[0]!.diagrams[0]!.nodes.map((n) => n.x + 24),
  );
  await undo(page).click();
  expect(await snapshot(page)).toEqual(propagated);
  await redo(page).click();
  expect(await snapshot(page)).toEqual(moved);
  await saved(page);
  await reloadSettled(page);
  expect((await snapshot(page)).documents).toEqual(moved.documents);
  await expect(undo(page)).toBeDisabled();
});

test('runtime reference plus generated fields is atomic; cancellation and failed metadata do not enter history', async ({
  page,
}) => {
  await create(page);
  for (let i = 0; i < 2; i++)
    await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await saved(page);
  const before = await snapshot(page);
  const link = async () => {
    await page.getByRole('button', { name: 'Fit View', exact: true }).click();
    await page
      .locator('.react-flow__node[data-id="TABLE_1"] .react-flow__handle-right')
      .dragTo(page.locator('.react-flow__node[data-id="TABLE_2"] .react-flow__handle-left'));
    await expect(page.getByRole('dialog', { name: 'テーブルの参照を追加' })).toBeVisible();
  };
  await link();
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
  await link();
  await page.getByRole('button', { name: '参照と項目を追加', exact: true }).click();
  const after = await snapshot(page);
  expect(after.documents[0]!.tables[1]!.references).toHaveLength(1);
  expect(after.documents[0]!.tables[1]!.fields).toHaveLength(2);
  await undo(page).click();
  expect(await snapshot(page)).toEqual(before);
  await expect(undo(page)).toBeDisabled();
  await redo(page).click();
  expect(await snapshot(page)).toEqual(after);
  await page.getByLabel('テーブルID', { exact: true }).fill('TABLE_1');
  const label = await undo(page).getAttribute('title');
  await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('同じテーブルID');
  await expect(undo(page)).toHaveAttribute('title', label!);
  expect(await snapshot(page)).toEqual(after);
});

test('save lock/reset, document-local switch/revert/cancel, conflict and import/load/project boundaries', async ({
  page,
}) => {
  const id = await create(page);
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  const url = `/api/projects/${id}/application`;
  let release!: () => void;
  const latch = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${url}`, async (route) => {
    if (route.request().method() === 'PUT') await latch;
    await route.continue();
  });
  await save(page).click();
  await expect(undo(page)).toBeDisabled();
  await expect(page.getByLabel('編集中の定義')).toBeDisabled();
  await expect(revert(page)).toBeDisabled();
  release();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.unroute(`**${url}`);
  await expect(undo(page)).toBeDisabled();
  const baseline = await snapshot(page);
  const originalId = baseline.documents[0]!.id;
  await page.getByLabel('テーブル名', { exact: true }).fill('Local');
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  const other = (await snapshot(page)).documents[1]!;
  await page.getByLabel('編集中の定義').selectOption(originalId);
  await expect(undo(page)).toBeEnabled();
  page.once('dialog', (dialog) => dialog.dismiss());
  await revert(page).click();
  await expect(undo(page)).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await revert(page).click();
  const reverted = await snapshot(page);
  expect(reverted.documents[0]).toEqual(baseline.documents[0]);
  expect(reverted.documents[1]).toEqual(other);
  await expect(undo(page)).toBeDisabled();
  await page.getByLabel('編集中の定義').selectOption(other.id);
  await expect(undo(page)).toBeEnabled();
  await page.getByLabel('編集中の定義').selectOption(originalId);
  await page.getByLabel('テーブル定義を選ぶ').selectOption({ index: 1 });
  await page.getByLabel('テーブル名', { exact: true }).fill('Conflict');
  const stored = await (await page.request.get(url)).json();
  stored.definition.documents[0].name = 'External writer';
  expect(
    (
      await page.request.put(url, {
        data: { revision: stored.revision, definition: stored.definition },
      })
    ).ok(),
  ).toBe(true);
  await save(page).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await undo(page).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('新しいテーブル');
  await redo(page).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('Conflict');
  // Cancelling replacement keeps history; accepting it creates a fresh document interval.
  page.once('dialog', (dialog) => dialog.dismiss());
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'cancel.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(baseline)),
  });
  await expect(undo(page)).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'replace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(baseline)),
  });
  await expect(undo(page)).toBeDisabled();
  expect(await snapshot(page)).toEqual(baseline);
  await reloadSettled(page);
  await expect(undo(page)).toBeDisabled();
  await expect(page.getByLabel('編集中の定義')).toContainText('External writer');
  const persisted = await (await page.request.get(url)).json();
  expect(persisted.activeRevision).toBeNull();
  await create(page);
  await expect(redo(page)).toBeDisabled();
  const untouched = await (await page.request.get(url)).json();
  expect(untouched).toEqual(persisted);
});
