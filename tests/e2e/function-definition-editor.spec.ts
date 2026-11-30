import { recordSeedHeaders } from './support/record-seed';
import { readFileSync } from 'node:fs';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import { expect, test, type Page } from './support/runtime-test';
import { functionTypes, functionAttributeMatrix, type ApplicationDefinition } from '@xtea/model';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from '../fixtures/function-definition-editor';
import { chooseFiles, reloadSettled } from './support/settle';

async function setup(page: Page, definition: ApplicationDefinition) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Function definitions' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  return { base, id: project.id as string };
}
async function open(page: Page, id: string) {
  await page
    .locator('.function-browser')
    .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
    .click();
  return page.locator('#definition-function-editor');
}
async function save(page: Page, base: string, revision: number) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(revision);
}
const attributeEdits: Record<string, [string, string]> = {
  XF000: ['TimerMessage', 'timer edited'],
  XF100: ['OrderBy', 'H.ID(D)'],
  XF110: ['BatchRecordFunctionMsg', 'batch edited'],
  XF200: ['DataName', 'record edited'],
  XF290: ['Margins', '20;25;30;35'],
  XF300: ['StructureViewTitle', 'structure edited'],
  XF310: ['DetailOrderBy', 'D.SEQ(D)'],
  XF390: ['PageSize', 'A3'],
};
for (const mode of ['new', 'imported', 'duplicate-owner-identities'] as const)
  test(`RV-01 ${mode}: colliding IDs keep the selected owner through correction, save and single-owner deletion`, async ({
    page,
  }) => {
    const definition =
      mode === 'new' ? newFunctionDefinitionFixture() : importedFunctionDefinitionFixture();
    if (mode === 'duplicate-owner-identities') {
      definition.documents[0]!.functions[0]!.editorIdentity = 'duplicate-owner';
      definition.documents[0]!.functions[1]!.editorIdentity = 'duplicate-owner';
    }
    const original = definition.documents[0]!.functions[0]!;
    const { base } = await setup(page, definition);
    let panel = await open(page, 'F100');
    await panel.getByLabel('機能属性 ID', { exact: true }).fill('F000');
    await expect(panel.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
    await panel.getByLabel('機能名', { exact: true }).fill('Collision target');
    await save(page, base, 2);
    const colliding = (await (await page.request.get(base + '/application')).json()).definition
      .documents[0].functions;
    const owner = colliding.find((fn: { type: string }) => fn.type === 'XF100').editorIdentity;
    expect(owner).toBeTruthy();
    expect(new Set(colliding.map((fn: { editorIdentity: string }) => fn.editorIdentity)).size).toBe(
      colliding.length,
    );
    await reloadSettled(page);
    await page
      .locator('.function-browser')
      .getByRole('button', { name: /Collision target/ })
      .click();
    panel = page.locator('#definition-function-editor');
    await expect(panel.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
    await panel.getByLabel('機能属性 ID', { exact: true }).fill('CORRECTED');
    await save(page, base, 3);
    const corrected = (await (await page.request.get(base + '/application')).json()).definition
      .documents[0].functions;
    expect(corrected.find((fn: { id: string }) => fn.id === 'CORRECTED').editorIdentity).toBe(
      owner,
    );
    await reloadSettled(page);
    panel = await open(page, 'CORRECTED');
    await expect(panel.getByLabel('機能名', { exact: true })).toHaveValue('Collision target');
    // Reintroduce the collision and delete only the selected XF100, not both owners.
    await panel.getByLabel('機能属性 ID', { exact: true }).fill('F000');
    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: '機能を削除', exact: true }).click();
    await save(page, base, 4);
    const state = await (await page.request.get(base + '/application')).json();
    expect(state.definition.documents[0].functions).toHaveLength(7);
    expect(
      state.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'F000'),
    ).toMatchObject({
      type: original.type,
      name: original.name,
      scripts: original.scripts,
    });
    expect(
      state.definition.documents[0].functions.some((fn: { type: string }) => fn.type === 'XF100'),
    ).toBe(false);
  });

test('RV-02: UI deletes canonical native script and aggregate detail without resurrection on save/export/reimport', async ({
  page,
}) => {
  const definition = importedFunctionDefinitionFixture();
  const { base } = await setup(page, definition);
  let panel = await open(page, 'F000');
  await panel.locator('.script-definition > summary').click();
  await panel.getByRole('button', { name: 'ルールを削除', exact: true }).click();
  await expect(panel.getByLabel('機能属性 Script', { exact: true })).toHaveValue('');
  panel = await open(page, 'F310');
  await panel.getByRole('button', { name: '明細を削除', exact: true }).click();
  await expect(panel.getByLabel('機能属性 DetailTable', { exact: true })).toHaveValue('');
  await save(page, base, 2);
  await reloadSettled(page);
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.definition.documents[0].sourceTree).toBe(definition.documents[0]!.sourceTree);
  const again = nativeRoundtrip(saved.definition);
  expect(again.documents[0]!.functions.find((fn) => fn.type === 'XF000')!.scripts).toEqual([]);
  expect(again.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.details).toEqual([]);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'deleted.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(again)),
  });
  await save(page, base, 3);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 3, documentId: again.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  const execution = await page.request.post(base + '/execute/F000/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 3, parameters: {} },
  });
  expect(execution.ok(), await execution.text()).toBe(true);
  // The deleted rule stays gone: the native empty slot completes without evaluating.
  const completed = await execution.json();
  expect(completed).toMatchObject({ status: 'completed', result: { RETURN_CODE: '00' } });
  expect(completed.result.EDITED).toBeUndefined();
});

test('RV-01: metadata-free external reimport keeps unique owners mounted and refuses ambiguous IDs', async ({
  page,
}) => {
  const original = newFunctionDefinitionFixture();
  const { base } = await setup(page, original);
  let panel = await open(page, 'F100');
  await panel.getByLabel('機能名', { exact: true }).fill('Before replacement');
  await save(page, base, 2);
  const replacement = structuredClone(original);
  replacement.documents[0]!.functions[1]!.name = 'Unique replacement';
  const importJson = async () =>
    chooseFiles(page.locator('input[type=file][accept=".json"]'), {
      name: 'older.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(replacement)),
    });
  await importJson();
  await expect(panel.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
  await expect(panel.getByLabel('機能名', { exact: true })).toHaveValue('Unique replacement');
  await save(page, base, 3);
  await expect(panel.getByLabel('機能タイプ', { exact: true })).toHaveValue('XF100');
  await expect(panel.getByLabel('機能名', { exact: true })).toHaveValue('Unique replacement');
  replacement.documents[0]!.functions[0]!.id = 'F100';
  replacement.documents[0]!.functions[0]!.name = 'Ambiguous first';
  replacement.documents[0]!.functions[1]!.name = 'Ambiguous second';
  await importJson();
  await expect(panel).toHaveCount(0);
  await page
    .locator('.function-browser')
    .getByRole('button', { name: /Ambiguous second/ })
    .click();
  panel = page.locator('#definition-function-editor');
  await panel.getByLabel('機能名', { exact: true }).fill('Explicitly selected');
  await save(page, base, 4);
  const state = await (await page.request.get(base + '/application')).json();
  expect(state.definition.documents[0].functions[0]).toMatchObject({
    type: 'XF000',
    name: 'Ambiguous first',
  });
  expect(state.definition.documents[0].functions[1]).toMatchObject({
    type: 'XF100',
    name: 'Explicitly selected',
  });
});

function nativeRoundtrip(definition: ApplicationDefinition) {
  const xml = exportRuntimeFunctionsXml(definition.documents[0]!);
  const { bundle, sources } = importLegacyFiles({
    name: 'Native roundtrip',
    files: [{ name: 'edited.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}

test('RV-04: non-XF200 FieldOptions synchronize caption/visibility across save/native roundtrip and list execution', async ({
  page,
}) => {
  const { base, id } = await setup(page, importedFunctionDefinitionFixture());
  let panel = await open(page, 'F100');
  const columns = panel.getByRole('region', { name: '一覧の表示項目', exact: true });
  await columns
    .getByLabel('H.VALUE のオプション', { exact: true })
    .fill('CAPTION(New list),HIDDEN');
  await expect(columns.getByLabel('H.VALUE を表示', { exact: true })).not.toBeChecked();
  await columns.getByLabel('H.ID のオプション', { exact: true }).fill('CAPTION(New ID)');
  panel = await open(page, 'F110');
  const batch = panel.getByRole('region', { name: 'バッチ項目', exact: true });
  await batch.getByLabel('H.VALUE の見出し', { exact: true }).fill('Manually authored batch');
  await batch.getByLabel('H.VALUE を表示', { exact: true }).uncheck();
  await expect(batch.getByLabel('H.VALUE の見出し', { exact: true })).toHaveValue(
    'Manually authored batch',
  );
  await batch.getByLabel('H.VALUE を表示', { exact: true }).check();
  await expect(batch.getByLabel('H.VALUE の見出し', { exact: true })).toHaveValue(
    'Manually authored batch',
  );
  await batch.getByLabel('H.VALUE のオプション', { exact: true }).fill('CAPTION(New batch),HIDDEN');
  await expect(batch.getByLabel('H.VALUE を表示', { exact: true })).not.toBeChecked();
  await save(page, base, 2);
  await reloadSettled(page);
  panel = await open(page, 'F110');
  await expect(
    panel
      .getByRole('region', { name: 'バッチ項目', exact: true })
      .getByLabel('H.VALUE の見出し', { exact: true }),
  ).toHaveValue('New batch');
  const saved = await (await page.request.get(base + '/application')).json();
  const again = nativeRoundtrip(saved.definition);
  const list = again.documents[0]!.functions.find((fn) => fn.type === 'XF100')!;
  const aggregate = again.documents[0]!.functions.find((fn) => fn.type === 'XF110')!;
  expect(list.columns.find((field) => field.source === 'H.VALUE')).toMatchObject({
    caption: 'New list',
    visible: false,
  });
  expect(aggregate.batchFields![0]).toMatchObject({ caption: 'New batch', visible: false });
  // Feed native reimport back through Web import controls, then apply that exact definition.
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'native.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(again)),
  });
  await save(page, base, 3);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 3, documentId: again.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  const seed = await page.request.post(base + '/execute/F200/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 3, values: { ID: 'A', VALUE: 'hidden value' } },
  });
  expect(seed.ok(), await seed.text()).toBe(true);
  await page.goto(`/#/projects/${id}/run`);
  await reloadSettled(page);
  await page.getByRole('button', { name: /F100/ }).click();
  const dialog = page.getByRole('dialog', { name: 'List', exact: true });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('columnheader', { name: 'New ID', exact: true })).toBeVisible();
  await expect(dialog.getByRole('columnheader', { name: 'New list', exact: true })).toHaveCount(0);
});

for (const mode of ['new', 'imported'] as const) {
  test(`${mode}: all eight function types have typed attributes and child CRUD, save/reload and export/reimport`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const definition =
      mode === 'new' ? newFunctionDefinitionFixture() : importedFunctionDefinitionFixture();
    const original = definition.documents[0]!;
    const { base } = await setup(page, definition);
    for (const type of functionTypes) {
      const panel = await open(page, 'F' + type.slice(2));
      await panel.getByLabel('機能名', { exact: true }).fill('Edited ' + type);
      const attributes = panel.getByRole('region', { name: '型別の機能属性' });
      for (const attribute of functionAttributeMatrix[type]!.filter(
        (name) => !['Name', 'Type'].includes(name),
      ))
        await expect(
          attributes.getByLabel('機能属性 ' + attribute, { exact: true }),
          `${type}.${attribute}`,
        ).toBeVisible();
      const [name, value] = attributeEdits[type]!;
      if (name === 'PageSize')
        await attributes.getByLabel('機能属性 ' + name, { exact: true }).selectOption(value);
      else await attributes.getByLabel('機能属性 ' + name, { exact: true }).fill(value);
      if (type === 'XF000')
        await attributes
          .getByLabel('機能属性 Script', { exact: true })
          .fill("instance.returnMap.put('EDITED', 'from UI');");
      if (type === 'XF100') {
        const fields = panel.getByRole('region', { name: '一覧の表示項目', exact: true });
        await fields.getByLabel('H.VALUE の見出し', { exact: true }).fill('Edited value');
        await fields
          .getByRole('button', {
            name: mode === 'new' ? 'H.VALUE を上へ' : 'H.VALUE を下へ',
            exact: true,
          })
          .click();
        await fields.getByRole('button', { name: 'H.ID を削除', exact: true }).click();
        await fields.getByLabel('一覧の表示項目を追加', { exact: true }).selectOption('H.ID');
        const buttons = panel.getByRole('region', { name: '操作と呼び出し', exact: true });
        await buttons.getByRole('button', { name: 'ボタンを追加', exact: true }).click();
        const last = buttons.locator('.button-definition').last();
        await last.getByLabel('ボタン名', { exact: true }).fill('New action');
        await last.getByLabel('動作', { exact: true }).fill('EXIT');
        await buttons
          .getByRole('button', { name: `ボタン ${mode === 'new' ? 1 : 2} を上へ`, exact: true })
          .isEnabled()
          .then(async (enabled) => {
            if (enabled)
              await buttons.getByRole('button', { name: 'ボタン 2 を上へ', exact: true }).click();
          });
      }
      if (type === 'XF110') {
        const batch = panel.getByRole('region', { name: 'バッチ項目', exact: true });
        if (mode === 'new')
          await batch.getByLabel('バッチ項目を追加', { exact: true }).selectOption('H.VALUE');
        await batch.getByLabel('H.VALUE の見出し', { exact: true }).fill('Edited batch');
        await batch.getByLabel('H.VALUE のオプション', { exact: true }).fill('NON_EDITABLE');
      }
      if (type === 'XF200') {
        await panel.getByRole('button', { name: 'タブを追加', exact: true }).click();
        const tabNumber = mode === 'new' ? 1 : 2;
        await panel.getByLabel(`タブ ${tabNumber} の名前`, { exact: true }).fill('Edited tab');
        const tabId = await panel
          .getByLabel('H.VALUE の配置先', { exact: true })
          .locator('option', { hasText: 'Edited tab' })
          .getAttribute('value');
        await panel.getByLabel('H.VALUE の配置先', { exact: true }).selectOption(tabId!);
        if (mode === 'imported')
          await panel.getByRole('button', { name: 'タブ 2 を上へ', exact: true }).click();
      }
      if (type === 'XF290' || type === 'XF390') {
        await expect(attributes.getByRole('status')).toContainText(
          type === 'XF290'
            ? '呼出元の処理キーでPDFを生成'
            : '見出しキーと最大10個の明細表からPDFを生成',
        );
        const phrases = panel.getByRole('region', { name: '帳票の句', exact: true });
        const count = await phrases.getByRole('group').count();
        await phrases.getByRole('button', { name: '句を追加', exact: true }).click();
        const next = count + 1;
        for (const [key, text] of Object.entries({
          Value: 'Edited phrase',
          FontID: 'body',
          FontSize: '15',
          AlignmentMargin: '3.5',
          SpacingAfter: '-18',
          MarginLeft: '12',
          MarginRight: '15',
        }))
          await phrases.getByLabel(`句 ${next} ${key}`, { exact: true }).fill(text);
        await phrases.getByLabel(`句 ${next} FontStyle`, { exact: true }).selectOption('BOLD');
        await phrases.getByLabel(`句 ${next} Alignment`, { exact: true }).selectOption('CENTER');
        await phrases
          .getByLabel(`句 ${next} Block`, { exact: true })
          .selectOption(type === 'XF390' ? 'FOOTER' : 'HEADER');
        if (count) {
          await phrases.getByRole('button', { name: `句 ${next} を上へ`, exact: true }).click();
          await phrases.getByRole('button', { name: `句 ${next} を削除`, exact: true }).click();
        }
      }
      if (type === 'XF300' || type === 'XF390') {
        let detail = panel.getByRole('region', { name: '明細定義 1', exact: true });
        await detail.getByLabel('明細名', { exact: true }).fill('Edited rows');
        const key = type === 'XF390' ? 'FontSize' : 'InitialMsg';
        await detail
          .getByLabel('明細属性 ' + key, { exact: true })
          .fill(type === 'XF390' ? '17' : 'Edited detail');
        if (type === 'XF390') {
          await detail.getByLabel('項目 1 Width', { exact: true }).fill('123');
          const rowWidth = detail.getByLabel('明細属性 RowNoWidth', { exact: true });
          if (mode === 'imported') await expect(rowWidth).toHaveValue('7');
          await rowWidth.fill('5');
        }
        await panel.getByLabel('明細テーブルを追加', { exact: true }).selectOption('D');
        detail = panel.getByRole('region', { name: '明細定義 2', exact: true });
        await detail.getByRole('button', { name: 'タブを前へ', exact: true }).click();
        await panel
          .getByRole('region', { name: '明細定義 1', exact: true })
          .getByRole('button', { name: '明細を削除', exact: true })
          .click();
      }
    }
    await save(page, base, 2);
    await reloadSettled(page);
    for (const type of functionTypes) {
      const panel = await open(page, 'F' + type.slice(2));
      await expect(panel.getByLabel('機能名', { exact: true })).toHaveValue('Edited ' + type);
      const [name, value] = attributeEdits[type]!;
      await expect(panel.getByLabel('機能属性 ' + name, { exact: true })).toHaveValue(value);
    }
    let state = await (await page.request.get(base + '/application')).json();
    const doc = state.definition.documents[0];
    expect(doc.sourceTree).toBe(original.sourceTree);
    expect(doc.sourceHash).toBe(original.sourceHash);
    expect(
      doc.functions.find((fn: { type: string }) => fn.type === 'XF110').batchFields[0].caption,
    ).toBe('Edited batch');
    expect(doc.functions.find((fn: { type: string }) => fn.type === 'XF200').tabs[0].caption).toBe(
      'Edited tab',
    );
    expect(
      doc.functions.find((fn: { type: string }) => fn.type === 'XF390').details[0].columns[0]
        .attributes.Width,
    ).toBe('123');
    if (mode === 'imported')
      expect(
        doc.functions.find((fn: { type: string }) => fn.type === 'XF390').details[0].attributes
          .Future,
      ).toBe('reportdetail');
    // Use the real Web export and import controls, never a JSON-only editing path.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const bytes = readFileSync((await (await download).path())!);
    await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
      name: 'edited.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await save(page, base, 3);
    state = await (await page.request.get(base + '/application')).json();
    expect(state.definition.documents[0].functions).toEqual(doc.functions);
    expect(state.activeRevision).toBeNull();
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect
      .poll(
        async () => (await (await page.request.get(base + '/application')).json()).activeRevision,
      )
      .toBe(3);
    const execution = await page.request.post(base + '/execute/F000/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 3, parameters: {} },
    });
    expect(execution.ok(), await execution.text()).toBe(true);
    expect((await execution.json()).result.EDITED).toBe('from UI');
    for (const key of ['A', 'B']) {
      const write = await page.request.post(base + '/execute/F200/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 3, values: { ID: key, VALUE: 'value ' + key } },
      });
      expect(write.ok(), await write.text()).toBe(true);
    }
    const listed = await page.request.get(base + '/execute/F100/records');
    expect(listed.ok(), await listed.text()).toBe(true);
    expect(
      (await listed.json()).records.map(
        (record: { values: Record<string, string> }) => record.values['H.ID'],
      ),
    ).toEqual(['B', 'A']);
    const report = await page.request.post(base + '/execute/F390/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 3, parameters: {} },
    });
    // This editor fixture has deliberately malformed phrases. S12f-reports
    // projects a definition/render catch as native Map99 plus a diagnostic,
    // not a transport failure (XF390.java:179–199,520–531).
    expect(report.ok(), await report.text()).toBe(true);
    const rejected = await report.json();
    expect(rejected).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { RETURN_CODE: '99' },
    });
    expect(rejected.errorDiagnostics).toEqual([
      '句は &Text(...) 等のキーワードで指定してください。',
    ]);
    expect(rejected.error).toBeUndefined();
    expect(rejected.outputs ?? []).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('invalid combinations have navigable diagnostics; validation and conflicts retain draft and active values', async ({
  page,
}) => {
  const definition = importedFunctionDefinitionFixture();
  const { base } = await setup(page, definition);
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: definition.documents[0]!.id },
  });
  let panel = await open(page, 'F100');
  await panel.getByLabel('機能タイプ', { exact: true }).selectOption('XF290');
  const diagnostic = page
    .getByRole('region', { name: '機能の参照を検査', exact: true })
    .getByRole('listitem')
    .filter({ hasText: /F100 \/ columns/ });
  await expect(diagnostic).toContainText('定義できません');
  await diagnostic.getByRole('button', { name: '定義へ移動', exact: true }).click();
  await expect(panel).toBeFocused();
  await panel.getByRole('button', { name: 'columns の不正な子要素を削除', exact: true }).click();
  await expect(diagnostic).toHaveCount(0);
  // Revert the type, then save a real executable edit as a draft only.
  await panel.getByLabel('機能タイプ', { exact: true }).selectOption('XF100');
  panel = await open(page, 'F000');
  await panel
    .getByLabel('機能属性 Script', { exact: true })
    .fill("instance.returnMap.put('EDITED', 'draft');");
  await save(page, base, 2);
  const running = await page.request.post(base + '/execute/F000/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  expect((await running.json()).result.EDITED).toBe('original');
  const other = await (await page.request.get(base + '/application')).json();
  other.definition.documents[0].functions[0].name = 'Other editor';
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 2, definition: other.definition },
      })
    ).ok(),
  ).toBe(true);
  await panel.getByLabel('機能属性 TimerMessage', { exact: true }).fill('unsaved conflict');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('別の画面で設計が変更');
  await expect(panel.getByLabel('機能属性 TimerMessage', { exact: true })).toHaveValue(
    'unsaved conflict',
  );
  let state = await (await page.request.get(base + '/application')).json();
  expect(state.activeRevision).toBe(1);
  expect(state.revision).toBe(3);
  expect(state.definition.documents[0].functions[0].attributes.TimerMessage).toBeUndefined();
  // Schema rejection must not advance the saved revision or discard local edits.
  await reloadSettled(page);
  panel = await open(page, 'F000');
  await panel.getByLabel('機能属性 ID', { exact: true }).fill('');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(panel.getByLabel('機能属性 ID', { exact: true })).toHaveValue('');
  state = await (await page.request.get(base + '/application')).json();
  expect(state.revision).toBe(3);
  expect(state.activeRevision).toBe(1);
});

test('all eight types can be created from the UI, including a table-free launcher', async ({
  page,
}) => {
  const definition = newFunctionDefinitionFixture();
  definition.documents[0]!.functions = [];
  const { base } = await setup(page, definition);
  for (const type of functionTypes) {
    await page.getByLabel('追加する機能タイプ', { exact: true }).selectOption(type);
    await page.getByRole('button', { name: '機能を追加', exact: true }).click();
    await expect(
      page.locator('#definition-function-editor').getByLabel('機能タイプ', { exact: true }),
    ).toHaveValue(type);
  }
  await save(page, base, 2);
  const state = await (await page.request.get(base + '/application')).json();
  expect(state.definition.documents[0].functions.map((fn: { type: string }) => fn.type)).toEqual([
    ...functionTypes,
  ]);
  const empty = newFunctionDefinitionFixture();
  empty.documents[0]!.tables = [];
  empty.documents[0]!.functions = [];
  await setup(page, empty);
  await page.getByRole('button', { name: '機能を追加', exact: true }).click();
  await expect(page.getByLabel('機能属性 Script', { exact: true })).toBeVisible();
});
