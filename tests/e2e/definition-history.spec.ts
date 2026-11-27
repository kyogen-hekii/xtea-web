import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, reloadSettled, typeKeys } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('定義履歴');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  return new URL(page.url()).hash.split('/')[2]!;
}
const undo = (page: Page) => page.getByRole('button', { name: '定義を元に戻す', exact: true });
const redo = (page: Page) => page.getByRole('button', { name: '定義をやり直す', exact: true });
const name = (page: Page) => page.getByLabel('機能名', { exact: true });
async function openNodes(page: Page) {
  const summary = page.getByText('ノードのコピー・一括編集', { exact: true });
  if (!(await page.getByLabel('操作するノード').isVisible())) await summary.click();
  return page.getByRole('region', { name: 'ノード操作', exact: true });
}
const path = (...parts: (string | number)[]) => JSON.stringify(parts);
async function select(page: Page, keys: string[]) {
  await openNodes(page);
  await page.getByLabel('操作するノード').selectOption(keys);
}

test('created definitions: text transactions, save/undo/redo, native text shortcuts, branch invalidation and reload lifetime', async ({
  page,
}) => {
  const id = await setup(page);
  const initial = await name(page).inputValue();
  await undo(page).click();
  await expect(name(page)).toHaveCount(0);
  await redo(page).click();
  await expect(name(page)).toHaveValue(initial);
  await name(page).fill('保存した');
  await typeKeys(name(page), '名前');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await undo(page).click();
  await expect(name(page)).toHaveValue(initial);
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  await redo(page).click();
  await expect(name(page)).toHaveValue('保存した名前');
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await focusOn(undo(page));
  await pressFocused(page, 'Control+z');
  await expect(name(page)).toHaveValue(initial);
  await pressFocused(page, 'Control+y');
  await expect(name(page)).toHaveValue('保存した名前');
  // Native text-editing events must not be preventDefault'ed by document history.
  const intercepted = await name(page).evaluate((input) => {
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
  await undo(page).click();
  await name(page).fill('別の枝');
  await expect(redo(page)).toBeDisabled();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(state.activeRevision).toBeNull();
  await reloadSettled(page);
  await expect(name(page)).toHaveValue('別の枝');
  await expect(undo(page)).toBeDisabled();
  const identical = await (await page.request.get(`/api/projects/${id}/application`)).json();
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'same.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(identical.definition)),
  });
  await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeEnabled();
  await expect(undo(page)).toBeDisabled();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await expect(name(page)).toHaveValue('別の枝');
});

test('copy and atomic bulk edits, validation recovery, reorder/delete and document-local history', async ({
  page,
}) => {
  await setup(page);
  const initial = await name(page).inputValue();
  await select(page, [path('functions', 0)]);
  await page.getByLabel('コピー先の新ID').fill('COPY');
  await page.getByRole('button', { name: 'ノードをコピー', exact: true }).click();
  await expect(page.getByLabel('操作するノード').locator('option')).toContainText([
    'functions: ' + initial + ' (コピー)',
  ]);
  await undo(page).click();
  await expect(
    page.getByLabel('操作するノード').locator('option').filter({ hasText: '(コピー)' }),
  ).toHaveCount(0);
  await redo(page).click();
  await select(page, [path('functions', 0), path('functions', 1)]);
  await page.getByLabel('一括設定する値').fill('一括共通');
  await page.getByRole('button', { name: '選択ノードに一括設定', exact: true }).click();
  await expect(name(page)).toHaveValue('一括共通');
  await undo(page).click();
  await expect(name(page)).toHaveValue(initial);
  await select(page, [path('functions', 0), path('functions', 1)]);
  let values = JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue());
  values[0].name = '一括A';
  values[1].name = '一括B';
  await page.getByLabel('選択ノードのJSON').fill(JSON.stringify(values));
  await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
  await expect(name(page)).toHaveValue('一括A');
  await undo(page).click();
  await expect(name(page)).toHaveValue(initial);
  await redo(page).click();
  await expect(name(page)).toHaveValue('一括A');
  await select(page, [path('functions', 0)]);
  values = JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue());
  values[0].table = 'MISSING';
  await page.getByLabel('選択ノードのJSON').fill(JSON.stringify(values));
  await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
  await expect((await openNodes(page)).getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('選択ノードのJSON')).toHaveValue(JSON.stringify(values));
  await expect(name(page)).toHaveValue('一括A');
  await page.getByRole('button', { name: '選択内容を再読込', exact: true }).click();
  await page.getByRole('button', { name: 'ノードを下へ', exact: true }).click();
  await select(page, [path('functions', 0)]);
  expect(JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue())[0].name).toBe('一括B');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '選択ノードを削除', exact: true }).click();
  await undo(page).click();
  await select(page, [path('functions', 0)]);
  expect(JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue())[0].name).toBe('一括B');
  await page.getByRole('button', { name: '実行定義を追加', exact: true }).click();
  await expect(undo(page)).toBeDisabled();
  const options = await page.getByLabel('編集中の定義').locator('option').allTextContents();
  const original = options.findIndex((label) => label.includes('実行定義'));
  await page.getByLabel('編集中の定義').selectOption({ index: original });
  await expect(undo(page)).toBeEnabled();
  await undo(page).click(); // Original document's reorder only; no edit into the new document.
  await select(page, [path('functions', 0)]);
  expect(JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue())[0].name).toBe('一括A');
});

test('import boundary, dependent references, unknown native subtree, save conflict and recovery', async ({
  page,
}) => {
  const id = await setup(page);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  const stored = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = stored.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.functions[0].sourceNodeId = 'native-function';
  doc.menus = [{ id: 'M', name: 'Incoming', functions: [doc.functions[0].id] }];
  doc.sourceTree = JSON.stringify({
    id: 'root',
    name: 'System',
    path: '',
    text: '',
    attributes: {},
    children: [
      {
        id: 'native-function',
        name: 'Function',
        path: '',
        text: '',
        attributes: { ID: doc.functions[0].id, Type: 'XF100', Future: 'preserve' },
        children: [
          {
            id: 'unknown-child',
            name: 'Extension',
            path: '',
            text: 'verbatim',
            attributes: { Future: 'preserve' },
            children: [],
          },
        ],
      },
    ],
  });
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'history.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(stored.definition)),
  });
  await expect(undo(page)).toBeDisabled();
  await select(page, [path('functions', 0)]);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '選択ノードを削除', exact: true }).click();
  await expect((await openNodes(page)).getByRole('alert')).toBeVisible();
  await expect(undo(page)).toBeDisabled();
  await page.getByLabel('コピー先の新ID').fill('IMPORTED');
  await page.getByRole('button', { name: 'ノードをコピー', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const result = saved.definition.documents.find((item: { id: string }) => item.id === doc.id);
  expect(result.menus[0].functions).toEqual([doc.functions[0].id]);
  const root = JSON.parse(result.sourceTree);
  expect(root.children[0].children[0].text).toBe('verbatim');
  expect(root.children[1].children[0].text).toBe('verbatim');
  expect(root.children[1].children[0].id).not.toBe('unknown-child');
  await undo(page).click();
  await expect(redo(page)).toBeEnabled();
  await redo(page).click();
  await name(page).fill('競合する編集');
  const external = structuredClone(saved.definition);
  external.documents[0].name = 'external writer';
  expect(
    (
      await page.request.put(`/api/projects/${id}/application`, {
        data: { revision: saved.revision, definition: external },
      })
    ).ok(),
  ).toBe(true);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(name(page)).toHaveValue('競合する編集');
  await undo(page).click();
  await expect(name(page)).not.toHaveValue('競合する編集');
  await redo(page).click();
  await expect(name(page)).toHaveValue('競合する編集');
  await reloadSettled(page);
  await expect(name(page)).not.toHaveValue('競合する編集');
  await expect(undo(page)).toBeDisabled();
});

async function importReviewFixture(page: Page) {
  const id = await setup(page);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const stored = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = stored.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  const tableTemplate = structuredClone(doc.tables[0]);
  doc.tables = ['A', 'B', 'C'].map((tableId) => ({
    ...structuredClone(tableTemplate),
    id: tableId,
    name: tableId,
    code: tableId,
    group: '',
    sourceNodeId: undefined,
    templateSourceNodeId: undefined,
    fields: ['V', 'ID'].map((fieldId) => ({
      id: fieldId,
      name: fieldId,
      type: 'VARCHAR',
      size: 100,
      scale: 0,
      nullable: false,
      virtual: false,
      description: '',
      attributes: {},
    })),
    keys: [{ type: 'PK', fields: ['ID'] }],
    references: [],
    scripts: [],
    attributes: tableId === 'A' ? { DB: 'DB' } : {},
  }));
  doc.tables[1].references = ['one', 'two'].map((alias, index) => ({
    id: alias,
    alias,
    target: 'C',
    fields: ['B.ID'],
    targetFields: ['ID'],
    displayFields: [],
    enforce: false,
    attributes: { Order: String((index + 1) * 10).padStart(4, '0') },
  }));
  const functionTemplate = structuredClone(doc.functions[0]);
  doc.functions = ['FIRST', 'SECOND'].map((functionId, index) => ({
    ...structuredClone(functionTemplate),
    id: functionId,
    name: functionId,
    type: index === 0 ? 'XF290' : 'XF100',
    table: 'C',
    group: '',
    sourceNodeId: index === 0 ? 'native-first' : undefined,
    columns: [],
    fields: [],
    filters: [],
    buttons: [],
    details: [],
    scripts: [],
    attributes: index === 0 ? { TableFontID: 'FONT' } : {},
  }));
  doc.menus = [
    {
      id: 'M',
      name: 'Menu',
      functions: ['FIRST', 'SECOND'],
      options: [
        { functionId: 'FIRST', index: '0' },
        { functionId: 'SECOND', index: '1' },
      ],
    },
  ];
  doc.editorSystem = {
    format: 1,
    subDBs: [{ id: 'DB', attributes: { ID: 'DB' } }],
    printFonts: [{ id: 'FONT', attributes: { ID: 'FONT' } }],
  };
  doc.sourceTree = JSON.stringify({
    id: 'root',
    name: 'System',
    path: '',
    text: '',
    attributes: {},
    children: [
      {
        id: 'native-first',
        name: 'Function',
        path: '',
        text: '',
        attributes: { ID: 'FIRST', Type: 'XF290', TableFontID: 'FONT' },
        children: [
          {
            id: 'phrase',
            name: 'Phrase',
            path: '',
            text: '',
            attributes: { Value: 'original', FontID: 'FONT', Order: '0010' },
            children: ['a', 'b'].map((suffix) => ({
              id: 'extra-' + suffix,
              name: 'Extra',
              path: '',
              text: suffix,
              attributes: { Future: suffix },
              children: [],
            })),
            content: [{ nodeId: 'extra-a' }, 'between', { comment: 'keep' }, { nodeId: 'extra-b' }],
          },
          {
            id: 'script',
            name: 'Script',
            path: '',
            text: '',
            attributes: { Future: 'keep' },
            children: [],
          },
          {
            id: 'phrase-b',
            name: 'Phrase',
            path: '',
            text: '',
            attributes: { Value: 'second', Order: '0020' },
            children: [],
          },
        ],
        content: [
          'prefix',
          { nodeId: 'phrase' },
          { comment: 'keep' },
          { nodeId: 'script' },
          { instruction: { target: 'keep', body: 'body' } },
          { nodeId: 'phrase-b' },
          'tail',
        ],
      },
    ],
  });
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'review.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(stored.definition)),
  });
  await expect(undo(page)).toBeDisabled();
  return { id, documentId: doc.id };
}
async function savedReviewDocument(page: Page, id: string, documentId: string) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  return state.definition.documents.find((item: { id: string }) => item.id === documentId);
}
async function deleteSelection(page: Page) {
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '選択ノードを削除', exact: true }).click();
}

test('RV-01 node panel deletes mixed owners atomically and undo restores the exact nodes', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  await select(page, [path('tables', 0), path('tables', 1, 'fields', 0)]);
  await deleteSelection(page);
  let doc = await savedReviewDocument(page, id, documentId);
  expect(
    doc.tables.map((table: { id: string; fields: { id: string }[] }) => [
      table.id,
      table.fields.map((field) => field.id),
    ]),
  ).toEqual([
    ['B', ['ID']],
    ['C', ['V', 'ID']],
  ]);
  await undo(page).click();
  doc = await savedReviewDocument(page, id, documentId);
  expect(
    doc.tables.map((table: { id: string; fields: { id: string }[] }) => [
      table.id,
      table.fields.map((field) => field.id),
    ]),
  ).toEqual([
    ['A', ['V', 'ID']],
    ['B', ['V', 'ID']],
    ['C', ['V', 'ID']],
  ]);
});

test('RV-02 node panel uses menu slots and reference Order on move/save/reload', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  await select(page, [path('menus', 0, 'options', 1)]);
  await page.getByRole('button', { name: 'ノードを上へ', exact: true }).click();
  await select(page, [path('tables', 1, 'references', 1)]);
  await page.getByRole('button', { name: 'ノードを上へ', exact: true }).click();
  const doc = await savedReviewDocument(page, id, documentId);
  expect(
    doc.menus[0].options.map((entry: { functionId: string; index: string }) => [
      entry.functionId,
      entry.index,
    ]),
  ).toEqual([
    ['SECOND', '0'],
    ['FIRST', '1'],
  ]);
  expect(doc.menus[0].functions).toEqual(['SECOND', 'FIRST']);
  expect(
    doc.tables[1].references.map((ref: { alias: string; attributes: { Order: string } }) => [
      ref.alias,
      ref.attributes.Order,
    ]),
  ).toEqual([
    ['two', '0010'],
    ['one', '0020'],
  ]);
  await reloadSettled(page);
  await select(page, [path('menus', 0, 'options', 0)]);
  expect(JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue())[0].functionId).toBe(
    'SECOND',
  );
  await select(page, [path('tables', 1, 'references', 0)]);
  expect(JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue())[0].alias).toBe('two');
});

test('RV-03 node panel protects used DB/fonts and permits final-state dependency removal', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  await select(page, [path('editorSystem', 'subDBs', 0)]);
  await deleteSelection(page);
  await expect((await openNodes(page)).getByRole('alert')).toContainText('削除できません');
  await expect(undo(page)).toBeDisabled();
  await select(page, [path('editorSystem', 'subDBs', 0), path('tables', 0)]);
  await deleteSelection(page);
  await expect((await openNodes(page)).getByRole('alert')).toHaveCount(0);
  await undo(page).click();
  await select(page, [path('editorSystem', 'printFonts', 0)]);
  await deleteSelection(page);
  await expect((await openNodes(page)).getByRole('alert')).toContainText('削除できません');
  await select(page, [
    path('editorSystem', 'printFonts', 0),
    path('functions', 0),
    path('menus', 0, 'options', 0),
  ]);
  await deleteSelection(page);
  const doc = await savedReviewDocument(page, id, documentId);
  expect(doc.editorSystem.printFonts).toEqual([]);
  expect(doc.functions.map((fn: { id: string }) => fn.id)).toEqual(['SECOND']);
  expect(doc.menus[0].functions).toEqual(['SECOND']);
  await undo(page).click();
  const restored = await savedReviewDocument(page, id, documentId);
  expect(restored.editorSystem.printFonts[0].id).toBe('FONT');
  expect(restored.functions[0].attributes.TableFontID).toBe('FONT');
});

test('RV-05 sequential owner/font deletion survives save/reload without reviving native phrases', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  const original = await savedReviewDocument(page, id, documentId);
  await select(page, [path('functions', 0), path('menus', 0, 'options', 0)]);
  await deleteSelection(page);
  const removedOwner = await savedReviewDocument(page, id, documentId);
  expect(removedOwner.sourceTree).toBe(original.sourceTree);
  await reloadSettled(page);
  await expect(undo(page)).toBeDisabled();
  await select(page, [path('editorSystem', 'printFonts', 0)]);
  await expect(
    page.getByLabel('操作するノード').locator('option[value="native:phrase"]'),
  ).toHaveCount(0);
  await deleteSelection(page);
  await expect((await openNodes(page)).getByRole('alert')).toHaveCount(0);
  const removedFont = await savedReviewDocument(page, id, documentId);
  expect(removedFont.editorSystem.printFonts).toEqual([]);
  expect(removedFont.functions.map((fn: { id: string }) => fn.id)).toEqual(['SECOND']);
  expect(removedFont.sourceTree).toBe(original.sourceTree);
  await undo(page).click();
  const restoredFont = await savedReviewDocument(page, id, documentId);
  expect(restoredFont.editorSystem.printFonts[0].id).toBe('FONT');
  expect(restoredFont.functions.map((fn: { id: string }) => fn.id)).toEqual(['SECOND']);
  await redo(page).click();
  expect((await savedReviewDocument(page, id, documentId)).editorSystem.printFonts).toEqual([]);
});

for (const fontPath of ['node panel', 'system inspector'] as const) {
  test(`RV-05 existing owner delete button records provenance through save/reload and ${fontPath} font deletion`, async ({
    page,
  }) => {
    const { id, documentId } = await importReviewFixture(page);
    await expect(name(page)).toHaveValue('FIRST');
    // Unregister the incoming call through the existing UI, then isolate button history.
    await page.getByRole('checkbox', { name: 'Menu', exact: true }).uncheck();
    const original = await savedReviewDocument(page, id, documentId);
    expect(original.menus[0].functions).toEqual(['SECOND']);
    await reloadSettled(page);
    await expect(name(page)).toHaveValue('FIRST');
    await expect(undo(page)).toBeDisabled();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '機能を削除', exact: true }).click();
    await expect(name(page)).toHaveValue('SECOND');
    const removed = await savedReviewDocument(page, id, documentId);
    expect(removed.functions.map((fn: { id: string }) => fn.id)).toEqual(['SECOND']);
    expect(removed.sourceTree).toBe(original.sourceTree);
    expect(removed.deletedDefinitionSources).toEqual({ format: 1, ownerIds: ['native-first'] });
    await undo(page).click();
    const restoredOwner = await savedReviewDocument(page, id, documentId);
    expect(restoredOwner.functions).toEqual(original.functions);
    expect(restoredOwner.deletedDefinitionSources).toBeUndefined();
    await select(page, ['native:phrase']);
    await redo(page).click();
    const redoneOwner = await savedReviewDocument(page, id, documentId);
    expect(redoneOwner.functions).toEqual(removed.functions);
    expect(redoneOwner.deletedDefinitionSources).toEqual(removed.deletedDefinitionSources);
    await reloadSettled(page);
    await expect(undo(page)).toBeDisabled();
    await openNodes(page);
    await expect(page.getByLabel('操作するノード').locator('option[value^="native:"]')).toHaveCount(
      0,
    );
    if (fontPath === 'node panel') {
      await select(page, [path('editorSystem', 'printFonts', 0)]);
      await deleteSelection(page);
      await expect((await openNodes(page)).getByRole('alert')).toHaveCount(0);
    } else {
      const inspector = page.getByRole('region', {
        name: 'システム・サブシステムの定義',
        exact: true,
      });
      await inspector.getByText('印刷用フォント (1)', { exact: true }).click();
      await inspector
        .getByLabel('printFonts FONT FontName', { exact: true })
        .locator('xpath=../..')
        .getByRole('button', { name: '削除', exact: true })
        .click();
      await expect(inspector.getByRole('status')).not.toContainText('削除できません');
      await inspector.getByRole('button', { name: '設定を下書きに反映', exact: true }).click();
    }
    const noFont = await savedReviewDocument(page, id, documentId);
    expect(noFont.editorSystem.printFonts).toEqual([]);
    expect(noFont.sourceTree).toBe(original.sourceTree);
    expect(noFont.deletedDefinitionSources).toEqual(removed.deletedDefinitionSources);
    await undo(page).click();
    const restoredFont = await savedReviewDocument(page, id, documentId);
    expect(restoredFont.functions.map((fn: { id: string }) => fn.id)).toEqual(['SECOND']);
    expect(restoredFont.editorSystem.printFonts[0].id).toBe('FONT');
    expect(restoredFont.deletedDefinitionSources).toEqual(removed.deletedDefinitionSources);
    await redo(page).click();
    expect((await savedReviewDocument(page, id, documentId)).editorSystem.printFonts).toEqual([]);
  });
}

test('RV-06 interleaved phrase move changes effective Order and retains native mixed content across history/save', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  const original = await savedReviewDocument(page, id, documentId);
  await select(page, ['native:phrase']);
  await page.getByRole('button', { name: 'ノードを上へ', exact: true }).click();
  await expect((await openNodes(page)).getByRole('alert')).toContainText('これ以上');
  await expect(undo(page)).toBeDisabled();
  await select(page, ['native:phrase-b']);
  await page.getByRole('button', { name: 'ノードを上へ', exact: true }).click();
  const saved = await savedReviewDocument(page, id, documentId);
  const owner = JSON.parse(saved.sourceTree).children[0];
  expect(owner.children.map((child: { id: string }) => child.id)).toEqual([
    'phrase-b',
    'script',
    'phrase',
  ]);
  expect(
    owner.children
      .filter((child: { name: string }) => child.name === 'Phrase')
      .map((child: { attributes: { Order: string } }) => child.attributes.Order),
  ).toEqual(['0000', '0010']);
  expect(owner.children[2].children).toEqual(
    JSON.parse(original.sourceTree).children[0].children[0].children,
  );
  expect(owner.content).toEqual([
    'prefix',
    { nodeId: 'phrase-b' },
    { comment: 'keep' },
    { nodeId: 'script' },
    { instruction: { target: 'keep', body: 'body' } },
    { nodeId: 'phrase' },
    'tail',
  ]);
  await undo(page).click();
  expect((await savedReviewDocument(page, id, documentId)).sourceTree).toBe(original.sourceTree);
  await redo(page).click();
  expect((await savedReviewDocument(page, id, documentId)).sourceTree).toBe(saved.sourceTree);
  await reloadSettled(page);
  await select(page, ['native:phrase-b']);
  const nativeIds = await page
    .getByLabel('操作するノード')
    .locator('option[value^="native:"]')
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(nativeIds).toEqual(['native:phrase-b', 'native:phrase']);
});

test('RV-07 JSON child-link mutations reject atomically and retain the buffer and unknown children', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  const original = await savedReviewDocument(page, id, documentId);
  await select(page, ['native:phrase']);
  const values = JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue());
  for (const content of [
    [{ nodeId: 'extra-a' }, 'between', { comment: 'keep' }, { nodeId: 'extra-a' }],
    [{ nodeId: 'extra-b' }, 'between', { comment: 'keep' }, { nodeId: 'extra-a' }],
    [{ nodeId: 'extra-a' }],
  ]) {
    const invalid = JSON.stringify([{ ...values[0], content }]);
    await page.getByLabel('選択ノードのJSON').fill(invalid);
    await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
    await expect((await openNodes(page)).getByRole('alert')).toContainText('識別子');
    await expect(page.getByLabel('選択ノードのJSON')).toHaveValue(invalid);
    await expect(undo(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeDisabled();
  }
  values[0].attributes.Value = 'corrected';
  await page.getByLabel('選択ノードのJSON').fill(JSON.stringify(values));
  await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
  const saved = await savedReviewDocument(page, id, documentId);
  const phrase = JSON.parse(saved.sourceTree).children[0].children[0];
  expect(phrase).toEqual({
    ...JSON.parse(original.sourceTree).children[0].children[0],
    attributes: { ...values[0].attributes },
  });
  await undo(page).click();
  expect((await savedReviewDocument(page, id, documentId)).sourceTree).toBe(original.sourceTree);
});

test('RV-04 invalid native attribute names retain the JSON buffer and do not enter history', async ({
  page,
}) => {
  const { id, documentId } = await importReviewFixture(page);
  await select(page, ['native:phrase']);
  const values = JSON.parse(await page.getByLabel('選択ノードのJSON').inputValue());
  values[0].attributes['bad name'] = 'x';
  const invalid = JSON.stringify(values);
  await page.getByLabel('選択ノードのJSON').fill(invalid);
  await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
  await expect((await openNodes(page)).getByRole('alert')).toContainText('Invalid native XML name');
  await expect(page.getByLabel('選択ノードのJSON')).toHaveValue(invalid);
  await expect(undo(page)).toBeDisabled();
  delete values[0].attributes['bad name'];
  values[0].attributes.拡張 = 'retained';
  await page.getByLabel('選択ノードのJSON').fill(JSON.stringify(values));
  await page.getByRole('button', { name: 'JSON一括編集を反映', exact: true }).click();
  const doc = await savedReviewDocument(page, id, documentId);
  expect(JSON.parse(doc.sourceTree).children[0].children[0].attributes).toMatchObject({
    Value: 'original',
    拡張: 'retained',
  });
  expect(JSON.parse(doc.sourceTree).children[0].children[0].attributes).not.toHaveProperty(
    'bad name',
  );
});
