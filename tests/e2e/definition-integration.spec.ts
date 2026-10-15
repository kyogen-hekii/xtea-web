import { expect, test, type Page } from '@playwright/test';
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
  await page.reload();
  await nodes(page);
  await expect(selection.locator('option[value^="native:"]')).toHaveCount(0);
});
