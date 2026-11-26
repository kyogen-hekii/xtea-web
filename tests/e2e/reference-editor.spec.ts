import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page, type Locator } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import {
  importedReferenceEditorFixture,
  referenceEditorFixture,
} from '../fixtures/reference-editor';
import type { ApplicationDefinition } from '@xtea/model';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { calibrationReferencesFixture } from '../fixtures/calibration-references';
import {
  headerDetailReferenceEditorFixture,
  referenceReportTrace,
} from '../fixtures/header-detail-reference-editor';
import { chooseFiles, reloadSettled, startAndSettle, typeKeys } from './support/settle';

async function typeComposite(control: Locator, text: string) {
  const separator = text.indexOf(';');
  await control.fill('');
  await typeKeys(control, text.slice(0, separator + 1));
  await expect(control).toHaveValue(text.slice(0, separator + 1)); // trailing delimiter survives
  await typeKeys(control, text.slice(separator + 1));
  await expect(control).toHaveValue(text);
}

async function waitForAppliedRunner(page: Page, base: string) {
  // A previously retained runner can still be mounted while apply swaps the
  // active revision. Select functions only after the new runner has loaded.
  await expect(
    page.getByText('バックアップを作成して、保存した定義を実行に適用しました。', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('dialog', { name: '実行への適用内容', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\/run$/);
  const state = await (await page.request.get(base + '/application')).json();
  await expect(page.getByText('実行版 ' + state.activeRevision, { exact: true })).toBeVisible();
}

async function openReferenceEditor(page: Page) {
  await page.getByText('キー・参照を編集', { exact: true }).click();
  return page.getByRole('group', { name: 'キー・参照の編集', exact: true });
}

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} table DB assignment roundtrips canonical definitions and preserves unknown connections`, async ({
    page,
  }) => {
    const prefix = imported ? 'DbNative' : 'DbWeb';
    const definition = imported
      ? importedReferenceEditorFixture(prefix)
      : referenceEditorFixture(prefix);
    const doc = definition.documents[0]!;
    const [first, second] = doc.tables;
    first!.attributes.FutureAttribute = 'keep';
    second!.attributes.DB = 'UnknownDb';
    doc.editorSystem = {
      format: 1,
      subDBs: [
        {
          id: 'READ',
          attributes: { ID: 'READ', Name: 'jdbc:postgresql://legacy', Future: 'retained' },
        },
        { id: 'ALT', attributes: { ID: 'ALT', Name: 'jdbc:sqlite:old' } },
      ],
      printFonts: [],
    };
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const route = `/api/projects/${project.id}/application`;
    const saveDraft = async () => {
      const response = page.waitForResponse(
        (result) => result.url().endsWith('/application') && result.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      expect((await response).ok()).toBe(true);
      await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    };
    expect((await page.request.put(route, { data: { revision: 0, definition } })).ok()).toBe(true);
    await page.goto(`/#/projects/${project.id}/editor`);
    await openReferenceEditor(page);
    const select = page.getByLabel('テーブルの接続先', { exact: true });
    await expect(select).toHaveValue('');
    await select.selectOption('READ');
    await page.getByLabel('キー・参照のテーブル').selectOption(second!.id);
    await expect(select).toHaveValue('UnknownDb');
    await expect(select.locator('option[value="UnknownDb"]')).toHaveAttribute('disabled', '');
    await saveDraft();
    await reloadSettled(page);
    await openReferenceEditor(page);
    await expect(select).toHaveValue('READ');
    const saved = (await (await page.request.get(route)).json())
      .definition as ApplicationDefinition;
    expect(saved.documents[0]!.tables[0]!.attributes).toMatchObject({
      DB: 'READ',
      FutureAttribute: 'keep',
    });
    expect(saved.documents[0]!.tables[1]!.attributes.DB).toBe('UnknownDb');
    expect(saved.documents[0]!.editorSystem!.subDBs[0]!.attributes.Future).toBe('retained');
    if (imported) expect(saved.documents[0]!.sourceTree).toBe(doc.sourceTree);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const bytes = readFileSync((await (await download).path())!);
    const exported = JSON.parse(bytes.toString()) as ApplicationDefinition;
    expect(exported.documents[0]!.tables[0]!.attributes.DB).toBe('READ');
    expect(exported.documents[0]!.tables[1]!.attributes.DB).toBe('UnknownDb');
    const { project: restored } = await (
      await page.request.post('/api/projects', { data: { name: prefix + ' copy' } })
    ).json();
    await page.goto(`/#/projects/${restored.id}/editor`);
    await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
      name: 'definition.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await openReferenceEditor(page);
    await expect(select).toHaveValue('READ');
    await saveDraft();
    await reloadSettled(page);
    await openReferenceEditor(page);
    await expect(select).toHaveValue('READ');
    await select.selectOption('');
    await saveDraft();
    const copy = (await (await page.request.get(`/api/projects/${restored.id}/application`)).json())
      .definition as ApplicationDefinition;
    expect(copy.documents[0]!.tables[0]!.attributes.DB).toBeUndefined();
    expect(copy.documents[0]!.tables[0]!.attributes.FutureAttribute).toBe('keep');
    expect(copy.documents[0]!.tables[1]!.attributes.DB).toBe('UnknownDb');
  });

test('ambiguous table and sub-DB IDs cannot be silently reassigned in the connection selector', async ({
  page,
}) => {
  const definition = referenceEditorFixture('DbDuplicate');
  const doc = definition.documents[0]!;
  doc.tables.push(structuredClone(doc.tables[0]!));
  doc.tables.at(-1)!.attributes.DB = 'old';
  doc.editorSystem = {
    format: 1,
    subDBs: [
      { id: 'READ', attributes: { ID: 'READ' } },
      { id: 'READ-copy', attributes: { ID: 'READ' } },
    ],
    printFonts: [],
  };
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Ambiguous DB IDs' } })
  ).json();
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'ambiguous.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await openReferenceEditor(page);
  const select = page.getByLabel('テーブルの接続先', { exact: true });
  await expect(select).toBeDisabled();
  await expect(select.locator('option[value="READ"]')).toHaveAttribute('disabled', '');
  await expect(
    page.getByText('同じテーブルIDが複数あるため接続先を変更できません。'),
  ).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
  const exported = JSON.parse(
    readFileSync((await (await download).path())!, 'utf8'),
  ) as ApplicationDefinition;
  const copies = exported.documents[0]!.tables.filter((table) => table.id === doc.tables[0]!.id);
  expect(copies).toHaveLength(2);
  expect(copies.map((table) => table.attributes.DB ?? '')).toEqual(['', 'old']);
});

for (const imported of [false, true])
  test(`S08 ${imported ? 'imported' : 'Web'} opaque table attributes edit, save, reload, export and conflict`, async ({
    page,
  }) => {
    const definition = imported
      ? importedReferenceEditorFixture('OpaqueNative')
      : referenceEditorFixture('OpaqueWeb');
    const doc = definition.documents[0]!;
    const [primary, target] = doc.tables;
    if (imported) {
      primary!.attributes.RangeKey = ';';
      primary!.attributes.ActiveWhere = "STATE = 'unterminated";
    }
    const opaqueWhere = "STATE = 'unterminated\n &\t value";
    const originalTree = doc.sourceTree;
    const originalKeys = structuredClone(primary!.keys);
    const originalReferences = structuredClone(primary!.references);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'S08 metadata' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    let editor = await openReferenceEditor(page);
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue(
      imported ? ';' : '',
    );
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill('START;END');
    await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill(opaqueWhere);
    await page.getByLabel('キー・参照のテーブル').selectOption(target!.id);
    editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill(';');
    await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill('other & value');
    await page.getByLabel('キー・参照のテーブル').selectOption(primary!.id);
    editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue('START;END');
    let release!: () => void;
    let signal!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      signal = resolve;
    });
    await page.route('**/api/projects/*/application', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      const response = await route.fetch();
      signal();
      await released;
      await route.fulfill({ response });
    });
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await ready;
    try {
      await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toBeDisabled();
      await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toBeDisabled();
    } finally {
      release();
    }
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await page.unroute('**/api/projects/*/application');
    const saved = await (await page.request.get(base + '/application')).json();
    expect(saved.activeRevision).toBeNull();
    expect(saved.definition.documents[0].tables[0].attributes).toMatchObject({
      RangeKey: 'START;END',
      ActiveWhere: opaqueWhere,
    });
    expect(saved.definition.documents[0].tables[1].attributes).toMatchObject({
      RangeKey: ';',
      ActiveWhere: 'other & value',
    });
    expect(saved.definition.documents[0].tables[0].keys).toEqual(originalKeys);
    expect(saved.definition.documents[0].tables[0].references).toEqual(originalReferences);
    expect(saved.definition.documents[0].sourceTree).toBe(originalTree);
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue(
      opaqueWhere,
    );
    await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill('');
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill('');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue('');
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue('');
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill('START;END');
    await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill("new ' & value");
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const exported: ApplicationDefinition = JSON.parse(
      readFileSync((await (await download).path())!, 'utf8'),
    );
    expect(exported.documents[0]!.tables[0]!.attributes.ActiveWhere).toBe("new ' & value");
    expect(exported.documents[0]!.tables[1]!.attributes.RangeKey).toBe(';');
    await chooseFiles(page.getByLabel('Web定義をインポート'), {
      name: 'roundtrip.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(exported)),
    });
    await expect(page.getByText('定義を読み込みました。', { exact: false })).toBeVisible();
    editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue(
      "new ' & value",
    );
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const current = await (await page.request.get(base + '/application')).json();
    current.definition.documents[0].attributes.Concurrent = 'kept';
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: current.revision, definition: current.definition },
        })
      ).ok(),
    ).toBe(true);
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill('unsaved');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(
      page.getByText('別の画面で設計が変更されています。', { exact: false }),
    ).toBeVisible();
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue('unsaved');
  });

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'}: accessible composite reference/key editing, roundtrip, apply/run and conflict retention`, async ({
    page,
  }) => {
    const prefix = imported ? 'NativeRoutes' : 'Warehouse';
    const definition = imported
      ? importedReferenceEditorFixture(prefix, true)
      : referenceEditorFixture(prefix, true);
    const doc = definition.documents[0]!;
    const [entry, catalog, destination] = doc.tables;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    let editor = await openReferenceEditor(page);
    if (!imported) {
      await editor.getByLabel('追加する参照先').selectOption(catalog!.id);
      await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    }
    let first = editor.getByRole('region', { name: '参照 1', exact: true });
    await first.getByLabel('参照先テーブル', { exact: true }).selectOption(catalog!.id);
    await first.getByLabel('参照別名').fill('catalog');
    // Explicit order is positional, not matching field names.
    await typeComposite(
      first.getByLabel('対応元キー'),
      entry!.id + '.CODE;' + entry!.id + '.TENANT',
    );
    await typeComposite(first.getByLabel('対応先キー'), 'TOKEN;SPACE');
    await typeComposite(first.getByLabel('取得項目'), 'NUMBER;REGION');
    await first.getByLabel('存在任意 Optional').check();
    await editor.getByLabel('追加する参照先').selectOption(destination!.id);
    await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    let second = editor.getByRole('region', { name: '参照 2', exact: true });
    await second.getByLabel('参照別名').fill('destination');
    await second.getByLabel('対応元キー').fill('catalog.NUMBER;catalog.REGION');
    await second.getByLabel('対応先キー').fill('NO;ZONE');
    await second.getByLabel('取得項目').fill('NAME');
    await second.getByLabel('存在任意 Optional').check();
    await second.getByLabel('参照の固定条件').fill("STATE = 'active'");
    await second.getByRole('button', { name: '参照を前へ', exact: true }).click();
    await expect(
      editor
        .getByText('参照元の別名は先行する参照にしてください: catalog', { exact: true })
        .first(),
    ).toBeVisible();
    await editor
      .getByRole('region', { name: '参照 1', exact: true })
      .getByRole('button', { name: '参照を後へ' })
      .click();
    // Add/remove a separate reference, without erasing the imported one's identity/extension.
    await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    await editor
      .getByRole('region', { name: '参照 3', exact: true })
      .getByRole('button', { name: '参照を削除' })
      .click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    const savedTable = saved.definition.documents[0].tables[0];
    const identities = savedTable.references.map((ref: { id: string }) => ref.id);
    if (imported) {
      expect(savedTable.references[0].attributes.Future).toBe('reference');
      expect(saved.definition.documents[0].sourceTree).toBe(doc.sourceTree);
    }
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    first = editor.getByRole('region', { name: '参照 1', exact: true });
    second = editor.getByRole('region', { name: '参照 2', exact: true });
    await expect(first.getByLabel('対応元キー')).toHaveValue(
      entry!.id + '.CODE;' + entry!.id + '.TENANT',
    );
    await expect(second.getByLabel('対応先キー')).toHaveValue('NO;ZONE');
    // Invalid mappings are saved as a diagnosable draft, and inputs survive reload/correction.
    await second.getByLabel('対応先キー').fill('NO');
    await expect(
      second.getByText('複合参照キーの対応数が一致しません。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('対応先キー'),
    ).toHaveValue('NO');
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('対応先キー')
      .fill('NO;ZONE');
    await page.getByLabel('キー・参照のテーブル').selectOption(catalog!.id);
    editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await typeComposite(editor.getByLabel('キー 1の項目'), 'TOKEN;SPACE');
    await editor.getByRole('button', { name: 'SKキーを追加' }).click();
    await editor.getByLabel('キー 2の項目').fill('NUMBER;REGION');
    await editor
      .getByRole('region', { name: 'キー 2', exact: true })
      .getByRole('button', { name: 'キーを削除' })
      .click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const exported: ApplicationDefinition = JSON.parse(
      readFileSync((await (await download).path())!, 'utf8'),
    );
    expect(exported.documents[0]!.tables[0]!.references.map((ref) => ref.id)).toEqual(identities);
    expect(exported.documents[0]!.tables[1]!.keys[0]!.fields).toEqual(['TOKEN', 'SPACE']);
    if (imported) expect(exported.documents[0]!.sourceTree).toBe(doc.sourceTree);
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await waitForAppliedRunner(page, base);
    const state = await (await page.request.get(base + '/application')).json();
    const create = async (fn: string, values: Record<string, string | null>) =>
      expect(
        (
          await page.request.post(base + '/execute/' + fn + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: state.revision, values },
          })
        ).ok(),
      ).toBe(true);
    await create(catalog!.id + '_Edit', { SPACE: 'N', TOKEN: 'A', REGION: 'west', NUMBER: '9' });
    await create(destination!.id + '_Edit', {
      ZONE: 'west',
      NO: '9',
      NAME: 'arrived',
      STATE: 'active',
    });
    await create(entry!.id + '_Edit', { ID: 'one', TENANT: 'N', CODE: 'A' });
    await startAndSettle(page.getByRole('button', { name: new RegExp(prefix + '_Browse.*XF100') }));
    await expect(page.getByRole('cell', { name: 'arrived', exact: true })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '閉じる', exact: true }).click();
    // The very same UI-edited graph drives XF290, not an independently assembled report join.
    const root = doc.functions.find((fn) => fn.type === 'XF000')!;
    await page.getByRole('button', { name: new RegExp(root.id + '.*XF000') }).click();
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/' + root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const report = await (await started).json();
    expect(report.status, report.error).toBe('completed');
    expect(report.result).toMatchObject({
      NAME: 'arrived',
      REGION: 'west',
      EVENTS: 'BR|BR()|BR(catalog)|AR(catalog)|BR(destination)|AR(destination)|AR()|',
    });
    const pdfDownload = page.waitForEvent('download');
    await page.getByRole('link', { name: 'PDFをダウンロード', exact: true }).click();
    expect(
      (await inspectPdf(readFileSync((await (await pdfDownload).path())!))).text.replace(
        /\s+/g,
        ' ',
      ),
    ).toContain('Reference result:arrived');
    // Optional missing and component-null references still run BR(alias), clear the alias,
    // omit successful AR(alias) and produce an empty destination, not stale report content.
    for (const [ID, TENANT, CODE] of [
      ['missing', 'N', 'X'],
      ['nullable', null, 'A'],
    ] as const) {
      await create(entry!.id + '_Edit', { ID, TENANT, CODE });
      const result = await (
        await page.request.post(base + '/execute/' + root.id + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: state.revision,
            parameters: { ROW: ID },
          },
        })
      ).json();
      expect(result.status, result.error).toBe('completed');
      expect(result.result).toMatchObject({
        NAME: '',
        REGION: '',
        EVENTS: 'BR|BR()|BR(catalog)|BR(destination)|AR()|',
      });
    }
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('参照の固定条件')
      .fill("STATE = 'inactive'");
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('参照の固定条件'),
    ).toHaveValue("STATE = 'inactive'");
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await waitForAppliedRunner(page, base);
    await page.getByRole('button', { name: new RegExp(root.id + '.*XF000') }).click();
    const filteredStart = page.waitForResponse((response) =>
      response.url().endsWith('/' + root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const filtered = await (await filteredStart).json();
    expect(filtered.status, filtered.error).toBe('completed');
    expect(filtered.result).toMatchObject({
      NAME: '',
      REGION: 'west',
      EVENTS: 'BR|BR()|BR(catalog)|AR(catalog)|BR(destination)|AR()|',
    });
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('参照別名')
      .fill('my-unsaved-alias');
    const concurrent = await (await page.request.get(base + '/application')).json();
    concurrent.definition.documents[0].attributes.Concurrent = 'keep';
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: concurrent.revision, definition: concurrent.definition },
        })
      ).ok(),
    ).toBe(true);
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(
      page.getByText('別の画面で設計が変更されています。', { exact: false }),
    ).toBeVisible();
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('参照別名'),
    ).toHaveValue('my-unsaved-alias');
  });

test('RV-02: mixed DATE/INTEGER/DECIMAL three-part mapping and branching hidden prerequisites edit/reorder/reload/apply/report through the UI', async ({
  page,
}) => {
  const definition = calibrationReferencesFixture();
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: 'Calibration structural acceptance' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  let editor = await openReferenceEditor(page);
  // One three-component prerequisite, followed by two different-arity branches.
  for (const [target, alias, from, to, fetched] of [
    ['Calibration', 'zcal', 'Reading.GAIN;Reading.RUN;Reading.PROBE', 'FACTOR;VALID;CODE', ''],
    ['Unit', 'alpha', 'zcal.UNIT', '', 'NAME'],
    ['Certificate', 'beta', 'zcal.LAB;Reading.RUN', 'LAB;ISSUED', 'LABEL'],
  ]) {
    await editor.getByLabel('追加する参照先').selectOption(target!);
    await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    const region = editor.getByRole('region', { name: /^参照 \d+$/ }).last();
    await region.getByLabel('参照別名').fill(alias!);
    await region.getByLabel('対応元キー').fill(from!);
    await region.getByLabel('対応先キー').fill(to!);
    await region.getByLabel('取得項目').fill(fetched!);
    await region.getByLabel('存在任意 Optional').check();
  }
  // Reorder independent siblings while preserving their prerequisite and identities.
  await editor
    .getByRole('region', { name: '参照 3', exact: true })
    .getByRole('button', { name: '参照を前へ', exact: true })
    .click();
  await expect(
    editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('参照別名'),
  ).toHaveValue('beta');
  await page.getByLabel('キー・参照のテーブル').selectOption('Calibration');
  await typeComposite(editor.getByLabel('キー 1の項目'), 'CODE;FACTOR;VALID');
  await editor.getByRole('button', { name: 'SKキーを追加' }).click();
  await typeComposite(editor.getByLabel('キー 2の項目'), 'LAB;UNIT');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  const saved = await (await page.request.get(base + '/application')).json();
  const references = saved.definition.documents[0].tables[0].references;
  expect(references.map((ref: { alias: string }) => ref.alias)).toEqual(['zcal', 'beta', 'alpha']);
  expect(
    saved.definition.documents[0].tables[1].fields.map((field: { type: string }) => field.type),
  ).toEqual(['DATE', 'INTEGER', 'DECIMAL', 'INTEGER', 'VARCHAR', 'DECIMAL']);
  await reloadSettled(page);
  editor = await openReferenceEditor(page);
  await expect(
    editor.getByRole('region', { name: '参照 1', exact: true }).getByLabel('対応元キー'),
  ).toHaveValue('Reading.GAIN;Reading.RUN;Reading.PROBE');
  await expect(
    editor.getByRole('region', { name: '参照 1', exact: true }).getByLabel('取得項目'),
  ).toHaveValue('');
  await expect(
    editor.getByRole('region', { name: '参照 3', exact: true }).getByLabel('対応先キー'),
  ).toHaveValue('');
  await page.getByLabel('キー・参照のテーブル').selectOption('Calibration');
  await expect(editor.getByLabel('キー 1の項目')).toHaveValue('CODE;FACTOR;VALID');
  await expect(editor.getByLabel('キー 2の項目')).toHaveValue('LAB;UNIT');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await waitForAppliedRunner(page, base);
  const create = async (fn: string, values: Record<string, string>) => {
    const response = await page.request.post(base + '/execute/' + fn + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: saved.revision, values },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await create('Unit_Edit', { ID: '41', NAME: 'kelvin' });
  await create('Certificate_Edit', {
    ISSUED: '2026-10-01',
    LAB: 'Spectro',
    LABEL: 'certified measurement',
  });
  await create('Calibration_Edit', {
    VALID: '2026-10-01',
    CODE: '7',
    FACTOR: '1.25',
    UNIT: '41',
    LAB: 'Spectro',
    CEILING: '3.50',
  });
  // Same first two components but a different decimal component must not win the lookup.
  await create('Calibration_Edit', {
    VALID: '2026-10-01',
    CODE: '7',
    FACTOR: '2.50',
    UNIT: '42',
    LAB: 'Other',
    CEILING: '9.75',
  });
  await create('Reading_Edit', { RUN: '2026-10-01', SLOT: '2', PROBE: '7', GAIN: '1.25' });
  await page.getByRole('button', { name: /Calibration_Run.*XF000/ }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/Calibration_Run/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const result = await (await started).json();
  expect(result.status, result.error).toBe('completed');
  expect(result.result.EVENTS).toBe(
    'BR|BR()|BR(zcal)|AR(zcal)|BR(beta)|AR(beta)|BR(alpha)|AR(alpha)|AR()|',
  );
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: 'PDFをダウンロード', exact: true }).click();
  expect(
    (await inspectPdf(readFileSync((await (await downloaded).path())!))).text.replace(/\s+/g, ' '),
  ).toContain('kelvin / certified measurement');
  const after = await (await page.request.get(base + '/application')).json();
  expect(after.definition.documents[0].tables[0].references).toEqual(references);
});

for (const form of ['web', 'modern', 'legacy'] as const)
  test(`E08 XF390 ${form}: edit composite header/detail references, hidden dependency, save/reload/apply/PDF and condition isolation`, async ({
    page,
  }) => {
    // Edit, save, reload, apply with backup, PDF and filtered runs in one
    // journey: it took 28.7–31.8 s under the 4-worker gate, at the 30 s default.
    test.setTimeout(90_000);
    const f = headerDetailReferenceEditorFixture(form, true);
    const definition = f.definition;
    const document = definition.documents[0]!;
    const report = document.functions.find((fn) => fn.type === 'XF390')!;
    const owners = [report.table, ...report.details.map((detail) => detail.table)];
    if (form === 'web')
      for (const table of document.tables.filter((table) => owners.includes(table.id))) {
        table.references = [];
        table.scripts = table.scripts.filter((script) => script.id !== 'inactive');
      }
    const source = document.sourceTree;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'E08 XF390 ' + form } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    let editor = await openReferenceEditor(page);
    for (const tableId of owners) {
      await page.getByLabel('キー・参照のテーブル').selectOption(tableId);
      for (const [index, target, alias, from, to, fetched] of [
        [1, f.lookup.id, 'zed', tableId + '.LOOKUP;' + tableId + '.SCOPE', 'CODE;AREA', ''],
        [2, f.destination.id, 'alpha', 'zed.NEXT;zed.ZONE', '', 'LABEL'],
      ] as const) {
        if (form === 'web') {
          await editor.getByLabel('追加する参照先').selectOption(target);
          await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
        }
        const region = editor.getByRole('region', { name: '参照 ' + index, exact: true });
        await region.getByLabel('参照先テーブル', { exact: true }).selectOption(target);
        await region.getByLabel('参照別名').fill(alias);
        await typeComposite(region.getByLabel('対応元キー'), from);
        if (to) await typeComposite(region.getByLabel('対応先キー'), to);
        else await region.getByLabel('対応先キー').fill(''); // independent target PK fallback
        await region.getByLabel('取得項目').fill(fetched);
        await region.getByLabel('存在任意 Optional').check();
        if (index === 2) await region.getByLabel('参照の固定条件').fill("STATE = 'active'");
      }
      // A dependency cannot be executed before its prerequisite; move/revert via UI.
      await editor
        .getByRole('region', { name: '参照 2', exact: true })
        .getByRole('button', { name: '参照を前へ', exact: true })
        .click();
      await expect(
        editor.getByText('参照元の別名は先行する参照にしてください: zed', { exact: true }).first(),
      ).toBeVisible();
      await editor
        .getByRole('region', { name: '参照 1', exact: true })
        .getByRole('button', { name: '参照を後へ', exact: true })
        .click();
    }
    // Malformed composite drafts retain inputs through save/reload, before correction.
    await editor
      .getByRole('region', { name: '参照 1', exact: true })
      .getByLabel('対応先キー')
      .fill('CODE');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await page.getByLabel('キー・参照のテーブル').selectOption(owners.at(-1)!);
    await expect(
      editor.getByRole('region', { name: '参照 1', exact: true }).getByLabel('対応先キー'),
    ).toHaveValue('CODE');
    await editor
      .getByRole('region', { name: '参照 1', exact: true })
      .getByLabel('対応先キー')
      .fill('CODE;AREA');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    const mappings = saved.definition.documents[0].tables.filter((table: { id: string }) =>
      owners.includes(table.id),
    );
    expect(saved.definition.documents[0].sourceTree).toBe(source);
    if (form !== 'web') expect(mappings[0].references[0].attributes.Future).toBe('keep-0');
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    for (const tableId of owners) {
      await page.getByLabel('キー・参照のテーブル').selectOption(tableId);
      await expect(
        editor.getByRole('region', { name: '参照 1', exact: true }).getByLabel('取得項目'),
      ).toHaveValue('');
      await expect(
        editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('対応元キー'),
      ).toHaveValue('zed.NEXT;zed.ZONE');
    }
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await waitForAppliedRunner(page, base);
    const seed = await (
      await page.request.post(base + '/execute/' + f.seed.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: saved.revision,
          parameters: {},
        },
      })
    ).json();
    expect(seed.status, seed.error).toBe('completed');
    await page.getByRole('button', { name: new RegExp(f.root.id + '.*XF000') }).click();
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const state = await (await started).json();
    expect(state.status, state.error).toBe('completed');
    expect(state.result.EVENTS).toBe(referenceReportTrace(true, form === 'legacy'));
    const downloaded = page.waitForEvent('download');
    await page.getByRole('link', { name: 'PDFをダウンロード', exact: true }).click();
    const text = (await inspectPdf(readFileSync((await (await downloaded).path())!))).text.replace(
      /\s+/g,
      ' ',
    );
    expect(text).toContain('Header:arrived');
    expect(text.indexOf('one-line-2')).toBeLessThan(text.indexOf('one-line-1'));
    if (form !== 'legacy') expect(text).toContain('one-note');
    // Edit the actual report header graph, save/reload/apply and produce a filtered PDF.
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await page.getByLabel('キー・参照のテーブル').selectOption(report.table);
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('参照の固定条件')
      .fill("STATE = 'inactive'");
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await reloadSettled(page);
    editor = await openReferenceEditor(page);
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('参照の固定条件'),
    ).toHaveValue("STATE = 'inactive'");
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await waitForAppliedRunner(page, base);
    await page.getByRole('button', { name: new RegExp(f.root.id + '.*XF000') }).click();
    const filteredStart = page.waitForResponse((response) =>
      response.url().endsWith('/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const filtered = await (await filteredStart).json();
    expect(filtered.status, filtered.error).toBe('completed');
    expect(filtered.result.EVENTS).toBe(
      referenceReportTrace(true, form === 'legacy')
        .split('|')
        .filter((phase) => phase !== 'H:AR(alpha)')
        .join('|'),
    );
    const filteredDownload = page.waitForEvent('download');
    await page.getByRole('link', { name: 'PDFをダウンロード', exact: true }).click();
    expect(
      (await inspectPdf(readFileSync((await (await filteredDownload).path())!))).text.replace(
        /\s+/g,
        ' ',
      ),
    ).toContain('Header:Prepared');
    const after = await (await page.request.get(base + '/application')).json();
    expect(after.definition.documents[0].sourceTree).toBe(source);
    for (const table of mappings) {
      const current = after.definition.documents[0].tables.find(
        (t: { id: string }) => t.id === table.id,
      );
      expect(current.references.map((ref: { id: string }) => ref.id)).toEqual(
        table.references.map((ref: { id: string }) => ref.id),
      );
    }
  });

test('design-only reference editing saves without database apply', async ({ page }) => {
  const definition = referenceEditorFixture('DesignOnly');
  const doc = definition.documents[0]!;
  doc.kind = 'design';
  doc.functions = [];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Design refs' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', { data: { revision: 0, definition } });
  await page.goto('/#/projects/' + project.id + '/modeler');
  await page.locator(`.react-flow__node[data-id="${doc.tables[0]!.id}"]`).click();
  const editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
  await editor.getByLabel('追加する参照先').selectOption(doc.tables[1]!.id);
  await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
  await editor.getByLabel('参照別名').fill('design-alias');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '実行に適用', exact: true })).toBeDisabled();
  await reloadSettled(page);
  await page.locator(`.react-flow__node[data-id="${doc.tables[0]!.id}"]`).click();
  await expect(page.getByLabel('参照別名')).toHaveValue('design-alias');
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBeNull();
});
