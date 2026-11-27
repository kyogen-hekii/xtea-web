import { expect, test, type Page } from './support/owner-test';
import {
  exportRuntimeFunctionsXml,
  applicationFromLegacy,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ApplicationDefinition } from '@xtea/model';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from '../fixtures/function-definition-editor';
import { chooseFiles, reloadSettled } from './support/settle';

const path = (...parts: (string | number)[]) => JSON.stringify(parts);
async function setup(page: Page, definition: ApplicationDefinition) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Integrated definition operations' } })
  ).json();
  const base = `/api/projects/${project.id}/application`;
  expect((await page.request.put(base, { data: { revision: 0, definition } })).ok()).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  return base;
}
async function nodes(page: Page) {
  await page.getByText('ノードのコピー・一括編集', { exact: true }).click();
  return page.getByLabel('操作するノード', { exact: true });
}

test('stable function owners survive colliding-ID undo/redo and copying retains the new node selection', async ({
  page,
}) => {
  const base = await setup(page, newFunctionDefinitionFixture());
  await page.locator('.function-browser').getByRole('button', { name: /F100/ }).click();
  const owner = page.getByLabel('機能属性 ID', { exact: true });
  const name = page.getByLabel('機能名', { exact: true });
  await owner.fill('F000');
  await name.fill('Changed list');
  const undo = page.getByRole('button', { name: '定義を元に戻す', exact: true });
  const redo = page.getByRole('button', { name: '定義をやり直す', exact: true });
  await undo.click();
  await expect(owner).toHaveValue('F000');
  await expect(page.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
  await undo.click();
  await expect(owner).toHaveValue('F100');
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await redo.click();
  await redo.click();
  await expect(name).toHaveValue('Changed list');
  await expect(page.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
  await owner.fill('F100');
  const selection = await nodes(page);
  await selection.selectOption(path('functions', 1));
  await page.getByLabel('コピー先の新ID').fill('COPY');
  await page.getByRole('button', { name: 'ノードをコピー', exact: true }).click();
  await expect(selection).toHaveValues([path('functions', 2)]);
  await page.getByLabel('一括設定する値').fill('Independent copy');
  await page.getByRole('button', { name: '選択ノードに一括設定', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const saved = (await (await page.request.get(base)).json()).definition.documents[0];
  expect(
    saved.functions.slice(0, 3).map((fn: { id: string; name: string }) => [fn.id, fn.name]),
  ).toEqual([
    ['F000', 'XF000'],
    ['F100', 'Changed list'],
    ['COPY', 'Independent copy'],
  ]);
  expect(
    new Set(saved.functions.map((fn: { editorIdentity: string }) => fn.editorIdentity)).size,
  ).toBe(9);
});

test('RV-INT-01: bulk FieldOptions agree with the form across history, persistence and native reimport', async ({
  page,
}) => {
  const definition = importedFunctionDefinitionFixture();
  const base = await setup(page, definition);
  const index = definition.documents[0]!.functions.findIndex((fn) => fn.id === 'F100');
  const column = definition.documents[0]!.functions[index]!.columns.findIndex(
    (field) => field.source === 'H.ID',
  );
  const open = async () => {
    await page.locator('.function-browser').getByRole('button', { name: /F100/ }).click();
    return page.getByRole('region', { name: '一覧の表示項目', exact: true });
  };
  let form = await open();
  await form.getByLabel('H.ID のオプション', { exact: true }).fill('CAPTION(Old),HIDDEN');
  await expect(form.getByLabel('H.ID の見出し', { exact: true })).toHaveValue('Old');
  await expect(form.getByLabel('H.ID を表示', { exact: true })).not.toBeChecked();
  const selection = await nodes(page);
  await selection.selectOption(path('functions', index, 'columns', column));
  await page.getByLabel('一括編集する項目').selectOption('options');
  await page.getByLabel('一括設定する値').fill('CAPTION(New)');
  await page.getByRole('button', { name: '選択ノードに一括設定', exact: true }).click();
  const assertForm = async (caption: string, visible: boolean) => {
    await expect(form.getByLabel('H.ID の見出し', { exact: true })).toHaveValue(caption);
    await expect(form.getByLabel('H.ID を表示', { exact: true })).toBeChecked({ checked: visible });
  };
  await assertForm('New', true);
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await assertForm('Old', false);
  await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
  await assertForm('New', true);
  const save = async () => {
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    return (await (await page.request.get(base)).json()).definition as ApplicationDefinition;
  };
  const saved = await save();
  const savedField = saved.documents[0]!.functions[index]!.columns[column]!;
  expect(savedField).toMatchObject({ options: 'CAPTION(New)', caption: 'New', visible: true });
  await reloadSettled(page);
  form = await open();
  await assertForm('New', true);
  const xml = exportRuntimeFunctionsXml(saved.documents[0]!);
  const { bundle, sources } = importLegacyFiles({
    name: 'Bulk options',
    files: [{ name: 'bulk.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const roundtrip = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  expect(
    roundtrip.documents[0]!.functions.find((fn) => fn.id === 'F100')!.columns.find(
      (field) => field.source === 'H.ID',
    ),
  ).toMatchObject({ options: 'CAPTION(New)', caption: 'New', visible: true });
  expect(xml).toContain('token="id"');
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'bulk.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(roundtrip)),
  });
  form = await open();
  await assertForm('New', true);
  await form.getByLabel('H.ID のオプション', { exact: true }).fill('CAPTION(Form again),HIDDEN');
  await assertForm('Form again', false);
  const final = await save();
  expect(
    final.documents[0]!.functions.find((fn) => fn.id === 'F100')!.columns.find(
      (field) => field.source === 'H.ID',
    ),
  ).toMatchObject({ options: 'CAPTION(Form again),HIDDEN', caption: 'Form again', visible: false });
});

for (const colliding of [false, true]) {
  test(`RV-INT-02: metadata-free scan edits retain the non-first owner and its input surface (colliding IDs: ${colliding})`, async ({
    page,
  }) => {
    const definition = newFunctionDefinitionFixture();
    const fn = definition.documents[0]!.functions[1]!;
    fn.name = 'Scan Target';
    fn.scripts = [
      {
        id: 'scan-script',
        name: 'Retained input',
        event: 'AR',
        phase: '',
        text: '// retained',
        attributes: {},
      },
    ];
    expect(
      definition.documents[0]!.functions.every(
        (owner) => !owner.editorIdentity && !owner.sourceNodeId,
      ),
    ).toBe(true);
    await setup(page, definition);
    if (colliding) {
      fn.id = definition.documents[0]!.functions[0]!.id;
      await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
        name: 'colliding.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(definition)),
      });
    }
    await page
      .locator('.function-browser')
      .getByRole('button', { name: /Scan Target/ })
      .click();
    const scriptPanel = page.locator('[data-script-id="scan-script"]');
    await scriptPanel.locator('summary').click();
    const input = scriptPanel.getByRole('textbox', { name: 'スクリプト', exact: true });
    await input.evaluate((node) => {
      node.setAttribute('data-retained-proof', 'same-owner-input');
    });
    const scan = page.getByRole('region', { name: '編集定義を走査・置換', exact: true });
    // Ambiguous business-ID owners are intentionally excluded from scan results.
    // Editing System still deep-clones that selected owner and must not rebind it.
    await scan.getByLabel('定義走査の検索文字列').fill(colliding ? 'Web functions' : 'Scan Target');
    await scan
      .getByRole('list', { name: '定義走査の結果' })
      .getByRole('button')
      .filter({ hasText: colliding ? 'system · Name' : `function:${fn.id} · Name` })
      .click();
    const text = scan.getByLabel('走査結果の本文');
    const editedText = colliding ? 'Renamed context' : 'Renamed owner';
    await text.fill(editedText);
    const assertOwner = async (name: string) => {
      await expect(page.getByLabel('機能名', { exact: true })).toHaveValue(name);
      await expect(page.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
      await expect(page.locator('.function-browser button.selected')).toContainText(name);
      await expect(input).toHaveAttribute('data-retained-proof', 'same-owner-input');
      await expect(input).toHaveValue('// retained');
    };
    await assertOwner(colliding ? 'Scan Target' : 'Renamed owner');
    await expect(text).toBeFocused();
    await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
    await assertOwner('Scan Target');
    await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
    await assertOwner(colliding ? 'Scan Target' : 'Renamed owner');
    await scan.getByLabel('定義走査の検索文字列').fill(editedText);
    await scan.getByLabel('定義走査の置換文字列').fill('Replaced owner');
    await scan.getByRole('button', { name: '置換をプレビュー', exact: true }).click();
    await scan
      .getByRole('button', { name: 'プレビューした置換を下書きに反映', exact: true })
      .click();
    await assertOwner(colliding ? 'Scan Target' : 'Replaced owner');
  });
}

test('native projected phrases use canonical node operations through bulk edit/copy/delete, undo and export/reimport', async ({
  page,
}) => {
  const definition = importedFunctionDefinitionFixture();
  const base = await setup(page, definition);
  const index = definition.documents[0]!.functions.findIndex((fn) => fn.id === 'F290');
  const selection = await nodes(page);
  await expect(selection.locator('option[value^="native:"]')).toHaveCount(0);
  await selection.selectOption(path('functions', index, 'phrases', 0));
  await page.getByLabel('一括編集する項目').selectOption('phraseValue');
  await page.getByLabel('一括設定する値').fill('canonical edit');
  await page.getByRole('button', { name: '選択ノードに一括設定', exact: true }).click();
  await expect(selection).toHaveValues([path('functions', index, 'phrases', 0)]);
  await page.getByRole('button', { name: 'ノードをコピー', exact: true }).click();
  await expect(selection).toHaveValues([path('functions', index, 'phrases', 1)]);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '選択ノードを削除', exact: true }).click();
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const saved = (await (await page.request.get(base)).json()).definition.documents[0];
  const xml = exportRuntimeFunctionsXml(saved);
  const { bundle, sources } = importLegacyFiles({
    name: 'Reimport',
    files: [{ name: 'roundtrip.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const roundtrip = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const phrases = roundtrip.functions.find((fn) => fn.id === 'F290')!.phrases!;
  expect(phrases.map((p) => p.attributes.Value)).toEqual([
    'canonical edit',
    'canonical edit',
    'second',
  ]);
  expect(xml.match(/token="first"/g)).toHaveLength(2);
  await reloadSettled(page);
  await nodes(page);
  await expect(selection.locator('option[value^="native:"]')).toHaveCount(0);
});
