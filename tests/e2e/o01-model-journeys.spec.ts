import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { expect, test, type Page, type Request } from './support/runtime-test';
import { journeyApplication } from './support/o01-applications';
import {
  readModelApplication,
  readCommittedRestore,
  recordRestore,
  snapshotFor,
  type Journey,
} from './support/o01-model-restore';
import { observeBusiness } from './support/o01-observe';
import {
  authored,
  createAuthoredDomains,
  createAuthoredTable,
  relateAuthoredTables,
  defineAuthoredScreens,
} from './support/o01-authored';
import { chooseFiles, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readXlsx } from '../fixtures/read-xlsx';

// Independent applications can overlap; each project's persisted journey stays ordered.
test.describe.configure({ mode: 'parallel' });

const importedName = 'G08.1 native expedition model journey';
const fixture = journeyApplication(true);
const projectId = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;
const state = (page: Page) => readModelApplication(page, projectId(page));
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり', { exact: true })).toHaveCount(0);
  await settled(page);
}
async function table(page: Page, id: string) {
  const picker = page.getByLabel('テーブル定義を選ぶ', { exact: true });
  const value = await picker
    .locator('option')
    .filter({ hasText: '(' + id + ')' })
    .getAttribute('value');
  await picker.selectOption(value!);
}
async function field(page: Page, id: string) {
  const panel = page.locator('.table-editor .field-definition').filter({
    has: page.getByLabel(id + ' の項目名', { exact: true }),
  });
  if ((await panel.getAttribute('open')) === null) await panel.locator(':scope > summary').click();
  return panel;
}
async function openFunction(page: Page, id: string) {
  await page
    .locator('.function-browser')
    .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
    .click();
  return page.locator('#definition-function-editor');
}
async function openProject(page: Page, name = importedName) {
  // Catalog search is not the subject of these phases. Look up the exact
  // UI-created project (never a restored copy) without booting the home page.
  const response = await page.request.get('/api/projects');
  expect(response.ok(), await response.text()).toBe(true);
  const { projects }: { projects: { id: string; name: string }[] } = await response.json();
  const matching = projects.filter((project) => project.name === name);
  expect(matching, name).toHaveLength(1);
  await page.goto('/#/projects/' + matching[0]!.id);
  await settled(page);
}
async function runtime(page: Page) {
  const link = page.getByRole('link', { name: 'アプリを実行', exact: true });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
  await settled(page);
  await expect(page.getByTestId('launch-identity')).toBeVisible();
  return page.locator('.runner-layout');
}
async function openCommonFunction(page: Page, id: string) {
  await settled(page);
  const origin = new URL(page.url()).origin;
  const path = `/api/projects/${projectId(page)}/execute/${encodeURIComponent(id)}/start`;
  const starts: Request[] = [];
  const record = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.origin === origin && url.pathname === path)
      starts.push(request);
  };
  const validateStart = async () => {
    if (starts.length !== 1)
      throw Error(`Common start ${id} failed: expected one request, got ${starts.length}`);
    const response = await starts[0]!.response();
    if (!response)
      throw Error(
        `Common start ${id} failed: transport ${starts[0]!.failure()?.errorText ?? 'no response'}`,
      );
    if (!response.ok()) throw Error(`Common start ${id} failed: HTTP ${response.status()}`);
    let body: { status?: unknown };
    try {
      body = await response.json();
    } catch {
      throw Error(`Common start ${id} failed: invalid JSON response`);
    }
    if (!['waiting', 'running', 'completed', 'cancelled'].includes(String(body?.status)))
      throw Error(`Common start ${id} failed: execution status ${String(body?.status)}`);
    // Body processing must not conceal any duplicate sent while it was awaited.
    if (starts.length !== 1) throw Error(`Common start ${id} failed: duplicate requests`);
  };
  page.on('request', record);
  try {
    await page
      .locator('.runner-layout')
      .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
      .click();
    await settled(page);
    if (starts.length) {
      await validateStart(); // A failed automatic start must never fall through to a new start.
      return 'automatic';
    }
    // Only a selection that sent no start may use the ordinary restored-state button.
    const start = page.getByRole('button', { name: '処理を開始', exact: true });
    if (!(await start.isVisible())) return 'retained';
    await startAndSettle(start);
    await validateStart();
    return 'explicit';
  } finally {
    page.off('request', record);
  }
}
async function register(page: Page, functionId: string, values: Record<string, string>) {
  await page
    .locator('.runner-layout')
    .getByRole('button', { name: new RegExp(`\\b${functionId}\\b`) })
    .click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page.getByRole('dialog');
  for (const [label, value] of Object.entries(values))
    await dialog.getByLabel(label, { exact: true }).fill(value);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await settled(page);
}

async function openCommittedJourney(page: Page, journey: Journey) {
  await openProject(page, journey === 'authored' ? authored.name : importedName);
  const id = projectId(page);
  const saved = await state(page);
  expect(saved.activeRevision).not.toBeNull();
  expect(saved.activeRevision).toBe(saved.revision);
  const snapshot = snapshotFor(saved);
  const baseline = snapshot(id);
  const rows = (table: string) => baseline.tables.find((record) => record.table === table)?.rows;
  if (journey === 'authored') {
    expect(rows(authored.orders)).toMatchObject([
      { TENANT: 'ACME', NUMBER: 'A07', TITLE: 'Authored saved header' },
    ]);
    expect(rows(authored.lines)).toMatchObject([
      { LABEL: 'Authored saved line', QTY: 11 },
      { QTY: 12 },
      { QTY: 3 },
    ]);
  } else {
    expect(rows(fixture.prefix + '_PROJECT')).toMatchObject([
      { CODE: 'P9'.padEnd(8), TITLE: 'Journey saved header' },
    ]);
    expect(rows(fixture.prefix + '_TASK')).toMatchObject([
      { LABEL: 'Journey saved line', COST: '1.25' },
    ]);
    expect(rows(fixture.batch.table.id)).toMatchObject([
      { ID: 1, COUNT: 11 },
      { ID: 2, COUNT: 12 },
      { ID: 3, COUNT: 3 },
    ]);
  }
  return { id, saved, snapshot, baseline };
}

async function openRestoredRun(page: Page, id: string) {
  await page.goto('/#/projects/' + id);
  await settled(page);
  await runtime(page);
}

async function openAuthoredDesign(page: Page) {
  await openProject(page, authored.name);
  const design = (await state(page)).definition.documents.find((doc) => doc.kind === 'design')!;
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(design.id);
  return design;
}

async function openAuthoredEditor(page: Page) {
  await openProject(page, authored.name);
  const document = (await state(page)).definition.documents.find((doc) =>
    doc.tables.some((item) => item.id === authored.orders),
  )!;
  const link = page.getByRole('link', { name: '画面・ルールを設計', exact: true });
  await link.click();
  // Editor and Modeler retain independent selections. Do not select through the
  // departing Modeler control before the Editor route/effects have settled.
  await expect(link).toHaveAttribute('aria-current', 'page');
  await settled(page);
  const picker = page.getByLabel('編集中の定義', { exact: true });
  await picker.selectOption(document.id);
  await expect(picker).toHaveValue(document.id);
  await settled(page);
  await expect(
    page.getByLabel('画面の使用テーブル', { exact: true }).locator('option[value="ORDERS"]'),
  ).toHaveCount(1);
  return document;
}

test.describe('G08.1 A: authored model-to-restore journey', () => {
  // Preserve committed ordering without skipping after an assertion failure.
  test.describe.configure({ mode: 'default' });
  test('UI empty project and six SQL domains → save', async ({ page }) => {
    await createAuthoredDomains(page);
    await save(page);
    const design = (await state(page)).definition.documents.find((doc) => doc.kind === 'design')!;
    expect(design.domains!.entries).toHaveLength(6);
    expect(design.tables).toHaveLength(0);
  });
  for (const [index, name] of ['Orders', 'Lines', 'Sequence control'].entries())
    test(`UI design ${name} table/aliases/keys → save`, async ({ page }) => {
      await openAuthoredDesign(page);
      await createAuthoredTable(page, index);
      await save(page);
      const design = (await state(page)).definition.documents.find((doc) => doc.kind === 'design')!;
      expect(design.tables).toHaveLength(index + 1);
      expect(design.tables[index]!.name).toBe(name);
    });

  test('UI compound FAMILY/domain propagation and control schema → save/reload', async ({
    page,
  }) => {
    await openAuthoredDesign(page);
    await relateAuthoredTables(page);
    await save(page);
    const saved = await state(page);
    const design = saved.definition.documents.find((doc) => doc.kind === 'design')!;
    expect(design.domains!.entries.map((entry) => entry.sqlExpression)).toEqual([
      'VARCHAR(9)',
      'VARCHAR(13)',
      'INTEGER',
      'VARCHAR(80)',
      'INTEGER',
      'CHAR(1)',
    ]);
    expect(design.tables.map((item) => item.keys[0]!.fields)).toEqual([
      ['ID', 'FIELD_2'],
      ['ID', 'FIELD_2', 'FIELD_3'],
      ['ID'],
    ]);
    expect(design.tables.slice(0, 2).map((item) => item.fields[0]!.size)).toEqual([9, 9]);
    expect(design.tables[2]!.fields.map((item) => item.attributes.Alias)).toEqual([
      'IDNUMBER',
      'NRCURRENT',
      'NRNUMDIGIT',
      'TXPREFIX',
      'FGWITHCD',
    ]);
    expect(design.relationships[0]).toMatchObject({
      type: 'FAMILY',
      from: 'TABLE_1',
      to: 'TABLE_2',
      mapping: {
        format: 1,
        pairs: [
          { from: 'ID', to: 'ID', domainId: 'DOMAIN_1' },
          { from: 'FIELD_2', to: 'FIELD_2', domainId: 'DOMAIN_2' },
        ],
      },
    });
    await reloadSettled(page);
    await page.getByLabel('編集中の定義', { exact: true }).selectOption(design.id);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await table(page, 'TABLE_1');
    await expect(
      (await field(page, 'FIELD_2')).getByRole('checkbox', { name: '主キー', exact: true }),
    ).toBeDisabled();
    expect((await state(page)).definition).toEqual(saved.definition);
  });

  test('UI E02 preview/convert → preserved design, mapped keys/reference → numbering definition', async ({
    page,
  }) => {
    await openProject(page, authored.name);
    const design = (await state(page)).definition.documents.find((doc) => doc.kind === 'design')!;
    await page.getByLabel('編集中の定義', { exact: true }).selectOption(design.id);
    await page.getByRole('button', { name: '設計から実行定義へ', exact: true }).click();
    const conversion = page.getByRole('dialog', { name: '設計から実行定義へ', exact: true });
    for (const [index, id] of [authored.orders, authored.lines, authored.control].entries())
      await conversion.getByLabel(`TABLE_${index + 1} の実行テーブルID`, { exact: true }).fill(id);
    await conversion.getByRole('button', { name: '変換内容を確認', exact: true }).click();
    await expect(conversion.getByRole('alert')).toHaveCount(0);
    await conversion.getByRole('button', { name: '変換を下書きに反映', exact: true }).click();
    await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
    await table(page, authored.orders);
    await (
      await field(page, 'NUMBER')
    )
      .getByLabel('NUMBER の採番ID', { exact: true })
      .fill('ORDER');
    await save(page);
    const converted = await state(page);
    expect(converted.activeRevision).toBeNull();
    expect(converted.definition.documents.find((doc) => doc.id === design.id)).toEqual(design);
    const document = converted.definition.documents.find((doc) =>
      doc.tables.some((item) => item.id === authored.orders),
    )!;
    expect(document.tables.map((item) => item.keys[0]!.fields)).toEqual([
      ['TENANT', 'NUMBER'],
      ['TENANT', 'NUMBER', 'LINE'],
      ['IDNUMBER'],
    ]);
    expect(document.tables[1]!.references[0]).toMatchObject({
      target: authored.orders,
      fields: ['ORDERLINES.TENANT', 'ORDERLINES.NUMBER'],
      targetFields: ['TENANT', 'NUMBER'],
    });
    expect(
      converted.definition.designConversions![0]!.entries.filter((entry) => entry.kind === 'field'),
    ).toHaveLength(13);
  });

  for (const [phase, count] of [
    ['records', 3],
    ['search', 5],
    ['updates', 7],
    ['reports', 9],
  ] as const)
    test(`UI author ${phase} functions/settings → save`, async ({ page }) => {
      const document = await openAuthoredEditor(page);
      await defineAuthoredScreens(page, phase);
      await save(page);
      const saved = await state(page);
      expect(
        saved.definition.documents.find((doc) => doc.id === document.id)!.functions,
      ).toHaveLength(count);
      expect(saved.activeRevision).toBeNull();
    });

  test('UI reload all authored screens/settings → apply', async ({ page }) => {
    const document = await openAuthoredEditor(page);
    const saved = await state(page);
    const defined = saved.definition.documents.find((doc) => doc.id === document.id)!;
    expect(defined.functions.map((fn) => fn.type)).toEqual([
      'XF200',
      'XF200',
      'XF200',
      'XF300',
      'XF100',
      'XF110',
      'XF310',
      'XF290',
      'XF000',
    ]);
    expect(defined.attributes.NumberingTable).toBe(authored.control);
    await reloadSettled(page);
    await page.getByLabel('編集中の定義', { exact: true }).selectOption(document.id);
    await openFunction(page, authored.list);
    await expect(page.getByLabel('一覧から開く機能', { exact: true })).toHaveValue(authored.view);
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect(page.getByTestId('launch-identity')).toBeVisible();
    expect((await state(page)).activeDocument).toBe(document.id);
    expect((await state(page)).activeRevision).toBe(saved.revision);
  });

  test('UI control and numbered parent registration', async ({ page }) => {
    await openProject(page, authored.name);
    await runtime(page);
    await register(page, authored.controlEdit, {
      'Numbering ID': 'ORDER',
      'Next number': '7',
      Digits: '2',
      Prefix: 'A',
      'Check digit': 'F',
    });
    await register(page, authored.edit, { Account: 'ACME', 'Order title': 'Authored order' });
    await expect(page.getByRole('cell', { name: 'A07', exact: true })).toBeVisible();
  });

  test('UI register three child lines', async ({ page }) => {
    await openProject(page, authored.name);
    await runtime(page);
    for (const id of [1, 2, 3])
      await register(page, authored.lineEdit, {
        Account: 'ACME',
        'Order number': 'A07',
        'Line number': String(id),
        'Line label': id === 3 ? 'Excluded' : 'Selected ' + id,
        Quantity: String(id),
      });
  });

  test('UI search and child call retain the parent condition', async ({ page }) => {
    await openProject(page, authored.name);
    await runtime(page);
    await openCommonFunction(page, authored.list);
    const list = page.getByRole('dialog', { name: 'Orders search', exact: true });
    await list.getByLabel('検索条件 Order title', { exact: true }).fill('missing');
    await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
    await settled(page);
    await expect(list.getByText('Authored order', { exact: true })).toHaveCount(0);
    await list.getByLabel('検索条件 Order title', { exact: true }).fill('Authored order');
    await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
    await list.getByRole('button', { name: 'この行を選択', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Order details', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Selected 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await expect(list.getByLabel('検索条件 Order title', { exact: true })).toHaveValue(
      'Authored order',
    );
    await pressKey(list, 'Escape');
  });

  test('UI XF110 selected updates preserve the excluded row', async ({ page }) => {
    await openProject(page, authored.name);
    await runtime(page);
    const document = (await state(page)).definition.documents.find((doc) =>
      doc.tables.some((item) => item.id === authored.orders),
    )!;
    const rows = () =>
      observeBusiness(projectId(page), document.id, [authored.lines]).tables[0]!.rows;
    const unselected = rows()[2];
    await openCommonFunction(page, authored.batch);
    const batch = page.getByRole('dialog', { name: 'Edit selected lines', exact: true });
    await batch.getByLabel('検索条件 Line label', { exact: true }).fill('Selected');
    await batch.getByRole('button', { name: '検索', exact: true }).click();
    await expect(batch.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
    await batch.getByRole('checkbox', { name: '表示中の全行を選択', exact: true }).check();
    await batch.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
    await batch.getByLabel('1行 Quantity', { exact: true }).fill('11');
    await batch.getByLabel('2行 Quantity', { exact: true }).fill('12');
    await batch.getByRole('button', { name: '更新', exact: true }).click();
    await expect(batch).toHaveCount(0);
    await settled(page);
    expect(rows().map((row) => row.QTY)).toEqual([11, 12, 3]);
    expect(rows()[2]).toEqual(unselected);
  });

  test('UI XF310 CHECK and header/detail save', async ({ page }) => {
    await openProject(page, authored.name);
    const runner = await runtime(page);
    const document = (await state(page)).definition.documents.find((doc) =>
      doc.tables.some((item) => item.id === authored.orders),
    )!;
    const snapshot = () =>
      observeBusiness(
        projectId(page),
        document.id,
        document.tables.map((item) => item.id),
      );
    await runner.getByRole('button', { name: new RegExp(`\\b${authored.aggregate}\\b`) }).click();
    await page.getByRole('button', { name: /ACME \/ A07 \/ Authored order/ }).click();
    await page.getByLabel('Order title', { exact: true }).fill('Authored saved header');
    await page
      .getByRole('region', { name: '明細行 1', exact: true })
      .getByLabel('Line label', { exact: true })
      .fill('Authored saved line');
    const before = snapshot();
    await page.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('まだ保存していません');
    await settled(page);
    expect(snapshot()).toEqual(before);
    await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
    ).toBeVisible();
    await settled(page);
    expect(snapshot().tables.slice(0, 2)).toMatchObject([
      { rows: [{ TITLE: 'Authored saved header' }] },
      { rows: [{ LABEL: 'Authored saved line', QTY: 11 }, { QTY: 12 }, { QTY: 3 }] },
    ]);
  });

  test('PDF/XLSX before backup leave committed state unchanged', async ({ page }) => {
    const { id, snapshot, baseline } = await openCommittedJourney(page, 'authored');
    await runtime(page);
    await authoredOutputs(page);
    expect(snapshot(id)).toEqual(baseline);
  });

  test('UI backup/new-directory restore → exact design and committed state', async ({ page }) => {
    const { id, saved, snapshot, baseline } = await openCommittedJourney(page, 'authored');
    await runtime(page);
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true }).click();
    const bytes = readFileSync((await (await pending).path())!);
    await page.goto('/#/');
    await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
    await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
      name: 'authored.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await expect(page.getByRole('region', { name: '復元の検証結果', exact: true })).toBeVisible();
    await page
      .getByLabel('新しいプロジェクトに復元することを確認しました', { exact: true })
      .check();
    await page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true }).click();
    await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
    const restored = projectId(page);
    expect(restored).not.toBe(id);
    recordRestore('authored', { original: id, restored, saved, baseline });
    await reloadSettled(page);
    expect(await state(page)).toEqual(saved);
    expect(snapshot(restored)).toEqual(baseline);
    expect(snapshot(restored).tables[1]!.rows.map((row) => row.QTY)).toEqual([11, 12, 3]);
    const design = saved.definition.documents.find((doc) => doc.kind === 'design')!;
    await page.getByLabel('編集中の定義', { exact: true }).selectOption(design.id);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await table(page, 'TABLE_3');
    await expect(
      (await field(page, 'ID')).getByLabel('ID のエイリアス', { exact: true }),
    ).toHaveValue('IDNUMBER');
  });

  test('Restored UI repeats PDF/XLSX without writes', async ({ page }) => {
    const { original, restored, snapshot, baseline } = await readCommittedRestore(page, 'authored');
    await openRestoredRun(page, restored);
    await authoredOutputs(page);
    expect(snapshot(restored)).toEqual(baseline);
    expect(snapshot(original)).toEqual(baseline);
  });

  test('Restored UI assigns A08 without changing the original', async ({ page }) => {
    const { original, restored, snapshot, baseline } = await readCommittedRestore(page, 'authored');
    await openRestoredRun(page, restored);
    await register(page, authored.edit, { Account: 'ACME', 'Order title': 'Restored next order' });
    await expect(page.getByRole('cell', { name: 'A08', exact: true })).toBeVisible();
    expect(snapshot(original)).toEqual(baseline);
  });
});

test.describe('G08.1 B: native expedition model-to-restore journey', () => {
  test.describe.configure({ mode: 'default' });
  test('UI native import → unsaved Modeler field/key edits → Editor edits → one save', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
    await chooseFiles(page.getByLabel('取り込む定義ファイル', { exact: true }), {
      name: 'expedition.xeaf',
      mimeType: 'application/xml',
      buffer: Buffer.from(exportRuntimeFunctionsXml(fixture.document)),
    });
    await page
      .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
      .fill(importedName);
    await page.getByRole('button', { name: '取り込む', exact: true }).click();
    await expect(page.getByRole('heading', { name: importedName, exact: true })).toBeVisible();
    const original = await state(page);
    await table(page, 'TravelDates');
    await page.getByRole('button', { name: '項目を追加', exact: true }).click();
    const added = await field(page, 'FIELD_2');
    await added.getByLabel('FIELD_2 の項目名', { exact: true }).fill('Journey station');
    await added.getByRole('checkbox', { name: '必須', exact: true }).check();
    await page.getByLabel('追加するキーの種類', { exact: true }).selectOption('SK');
    await page.getByRole('button', { name: 'キーを追加', exact: true }).click();
    await page
      .locator('.key-definition')
      .last()
      .getByRole('combobox')
      .last()
      .selectOption('FIELD_2');
    const dirty = page.getByText('未保存の変更あり', { exact: true });
    await expect(dirty).toBeVisible();
    const link = page.getByRole('link', { name: '画面・ルールを設計', exact: true });
    await link.click();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await settled(page);
    await expect(dirty).toBeVisible();
    expect(await state(page)).toEqual(original);
    const panel = await openFunction(page, fixture.list.id);
    await panel.getByLabel('機能名', { exact: true }).fill('Journey search');
    await panel
      .getByRole('region', { name: '検索項目', exact: true })
      .getByLabel('検索項目を追加', { exact: true })
      .selectOption(fixture.prefix + '_PROJECT.TITLE');
    // The native fixture has no group-maintenance screen. Create one in Editor
    // so the later XF110 setup also uses ordinary business UI, not its seed script.
    await page
      .getByLabel('画面の使用テーブル', { exact: true })
      .selectOption(fixture.batch.groups.id);
    await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
    await page.getByLabel('機能属性 ID', { exact: true }).fill('JourneyGroupEdit');
    await page.getByLabel('機能名', { exact: true }).fill('Journey stock groups');
    await save(page);
    const designed = await state(page);
    const doc = designed.definition.documents[0]!;
    expect(doc.sourceTree).toBe(original.definition.documents[0]!.sourceTree);
    expect(doc.tables.find((item) => item.id === 'TravelDates')).toMatchObject({
      fields: [
        { id: 'DAY', type: 'DATE' },
        { id: 'FIELD_2', name: 'Journey station', nullable: false },
      ],
      keys: [
        { type: 'PK', fields: ['DAY'] },
        { type: 'SK', fields: ['FIELD_2'] },
      ],
    });
    expect(doc.functions.find((fn) => fn.id === 'JourneyGroupEdit')).toMatchObject({
      name: 'Journey stock groups',
      table: fixture.batch.groups.id,
    });
    expect(doc.functions.find((fn) => fn.id === fixture.list.id)!.filters).toMatchObject([
      { source: fixture.prefix + '_PROJECT.TITLE' },
    ]);
  });

  test('UI reopen saved native definitions → apply', async ({ page }) => {
    await openProject(page);
    const designed = await state(page);
    const link = page.getByRole('link', { name: '画面・ルールを設計', exact: true });
    await link.click();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await reloadSettled(page);
    await openFunction(page, fixture.list.id);
    await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('Journey search');
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await settled(page);
    await expect(page.getByTestId('launch-identity')).toBeVisible();
    expect((await state(page)).activeRevision).toBe(designed.revision);
  });

  test('UI control/numbered and header/line registration', async ({ page }) => {
    await openProject(page);
    await runtime(page);
    await register(page, fixture.control.id, {
      採番ID: 'PLAIN',
      NRCURRENT: '9',
      NRNUMDIGIT: '1',
      接頭辞: 'P',
      チェック文字: 'F',
    });
    await register(page, fixture.numbers.document.id + '_Edit', { 名称: 'Journey ticket' });
    await expect(page.getByRole('cell', { name: 'P9', exact: true })).toBeVisible();
    await register(page, fixture.prefix + '_PROJECT_EDIT', {
      年度: '2026',
      コード: 'P9',
      プロジェクト名: 'Initial journey',
    });
    await register(page, fixture.prefix + '_TASK_EDIT', {
      所属年度: '2026',
      所属コード: 'P9',
      作業番号: '1',
      作業名: 'Initial line',
      費用: '1.25',
    });
  });

  test('UI search/child call retains the condition', async ({ page }) => {
    await openProject(page);
    await runtime(page);
    await openCommonFunction(page, fixture.list.id);
    const list = page.getByRole('dialog', { name: 'Journey search', exact: true });
    await list
      .getByRole('textbox', { name: '検索条件 プロジェクト名', exact: true })
      .fill('missing');
    await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
    await settled(page);
    await expect(list.getByText('Initial journey', { exact: true })).toHaveCount(0);
    await list
      .getByRole('textbox', { name: '検索条件 プロジェクト名', exact: true })
      .fill('Initial journey');
    await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
    await list
      .getByRole('row')
      .filter({ hasText: 'Initial journey' })
      .getByRole('button', { name: 'この行を選択', exact: true })
      .click();
    const header = page.getByRole('heading', { name: 'プロジェクトの詳細', exact: true });
    await expect(header).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Initial line', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await expect(header).toHaveCount(0);
    await expect(
      list.getByRole('textbox', { name: '検索条件 プロジェクト名', exact: true }),
    ).toHaveValue('Initial journey');
    await pressKey(list, 'Escape');
    await expect(list).toHaveCount(0);
  });

  test('UI header/detail CHECK, save and reload', async ({ page }) => {
    await openProject(page);
    const runner = await runtime(page);
    await runner.getByRole('button', { name: new RegExp(`\\b${fixture.prefix}_BATCH\\b`) }).click();
    await page.getByRole('button', { name: /2026 \/ P9 \/ Initial journey/ }).click();
    await page.getByLabel('プロジェクト名', { exact: true }).fill('Journey saved header');
    await page
      .getByRole('region', { name: '明細行 1', exact: true })
      .getByLabel('作業名', { exact: true })
      .fill('Journey saved line');
    const before = await state(page);
    const document = before.definition.documents[0]!;
    const snapshot = () =>
      observeBusiness(
        projectId(page),
        document.id,
        document.tables.map((item) => item.id),
      );
    const baseline = snapshot();
    await page.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('まだ保存していません');
    await settled(page);
    expect(snapshot()).toEqual(baseline);
    await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
    ).toBeVisible();
    await settled(page);
    expect(
      observeBusiness(projectId(page), document.id, [
        fixture.prefix + '_PROJECT',
        fixture.prefix + '_TASK',
      ]).tables,
    ).toMatchObject([
      { rows: [{ TITLE: 'Journey saved header' }] },
      { rows: [{ LABEL: 'Journey saved line', COST: '1.25' }] },
    ]);
    await reloadSettled(page);
    // Recovery reopens the retained aggregate, not its record chooser.
    await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
      'Journey saved header',
    );
    await expect(
      page
        .getByRole('region', { name: '明細行 1', exact: true })
        .getByLabel('作業名', { exact: true }),
    ).toHaveValue('Journey saved line');
  });

  test('UI register groups through the new Editor-authored screen', async ({ page }) => {
    await openProject(page);
    await runtime(page);
    for (const [code, name] of [
      ['1', 'Alpha'],
      ['2', 'Beta'],
    ] as const)
      await register(page, 'JourneyGroupEdit', { 年度: '2026', 分類: code, 分類名: name });
  });

  test('UI register referenced stock rows for XF110', async ({ page }) => {
    await openProject(page);
    await runtime(page);
    for (const id of [1, 2, 3])
      await register(page, fixture.batch.edit.id, {
        年度: '2026',
        番号: String(id),
        分類: id === 3 ? '2' : '1',
        数量: String(id),
        説明: 'row' + id,
      });
  });

  test('UI XF110 selection → selected-row edits/update; unselected row stays unchanged', async ({
    page,
  }) => {
    await openProject(page);
    await runtime(page);
    const document = (await state(page)).definition.documents[0]!;
    const rows = () =>
      observeBusiness(projectId(page), document.id, [fixture.batch.table.id]).tables[0]!.rows;
    const unselected = rows().find((row) => row.ID === 3);
    expect(unselected).toBeDefined();
    await openCommonFunction(page, fixture.batch.batch.id);
    const batch = page.getByRole('dialog', { name: fixture.batch.batch.name, exact: true });
    await batch.getByRole('textbox', { name: '検索条件 分類名', exact: true }).fill('Alpha');
    await batch.getByRole('button', { name: '検索', exact: true }).click();
    await expect(batch.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
    await batch.getByRole('checkbox', { name: '表示中の全行を選択', exact: true }).check();
    await batch.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
    // The native definition orders ID descending: row 1 = ID2, row 2 = ID1.
    await batch.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
    await batch.getByRole('textbox', { name: '2行 数量', exact: true }).fill('11');
    await batch.getByRole('button', { name: '更新', exact: true }).click();
    await expect(batch).toHaveCount(0);
    await settled(page);
    expect(rows().map((row) => ({ ID: row.ID, COUNT: row.COUNT }))).toEqual([
      { ID: 1, COUNT: 11 },
      { ID: 2, COUNT: 12 },
      { ID: 3, COUNT: 3 },
    ]);
    expect(rows().find((row) => row.ID === 3)).toEqual(unselected);
  });

  test('PDF/XLSX before backup leave committed state unchanged', async ({ page }) => {
    const { id, snapshot, baseline } = await openCommittedJourney(page, 'native');
    await runtime(page);
    await outputs(page);
    expect(snapshot(id)).toEqual(baseline);
  });

  test('UI backup/other directory restore → exact design and committed state', async ({ page }) => {
    const { id, saved, snapshot, baseline } = await openCommittedJourney(page, 'native');
    const document = saved.definition.documents[0]!;
    await runtime(page);
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true }).click();
    const bytes = readFileSync((await (await pending).path())!);
    await page.goto('/#/');
    await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
    await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
      name: 'expedition-backup.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await expect(page.getByRole('region', { name: '復元の検証結果', exact: true })).toBeVisible();
    await page
      .getByLabel('新しいプロジェクトに復元することを確認しました', { exact: true })
      .check();
    await page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true }).click();
    await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
    const restored = projectId(page);
    expect(restored).not.toBe(id); // each UUID is a separate on-disk project directory
    recordRestore('native', { original: id, restored, saved, baseline });
    await reloadSettled(page);
    expect(await state(page)).toEqual(saved);
    expect(snapshot(restored)).toEqual(baseline);
    expect(
      observeBusiness(restored, document.id, [fixture.batch.table.id]).tables[0]!.rows.map(
        (row) => ({ ID: row.ID, COUNT: row.COUNT }),
      ),
    ).toEqual([
      { ID: 1, COUNT: 11 },
      { ID: 2, COUNT: 12 },
      { ID: 3, COUNT: 3 },
    ]);
    await table(page, 'TravelDates');
    const added = await field(page, 'FIELD_2');
    await expect(added.getByLabel('FIELD_2 の項目名', { exact: true })).toHaveValue(
      'Journey station',
    );
    await expect(page.locator('.key-definition').last()).toContainText('Journey station');
  });

  test('Restored UI repeats PDF/XLSX without writes', async ({ page }) => {
    const { original, restored, snapshot, baseline } = await readCommittedRestore(page, 'native');
    await openRestoredRun(page, restored);
    await outputs(page);
    expect(snapshot(restored)).toEqual(baseline);
    expect(snapshot(original)).toEqual(baseline);
  });

  test('Restored UI assigns P1 without changing the original', async ({ page }) => {
    const { original, restored, snapshot, baseline } = await readCommittedRestore(page, 'native');
    await openRestoredRun(page, restored);
    await register(page, fixture.numbers.document.id + '_Edit', { 名称: 'Restored ticket' });
    await expect(page.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
    expect(snapshot(original)).toEqual(baseline);
  });
});

// Isolated helper-policy regressions, not setup shortcuts for the A/B journeys.
async function commonStartProbe(page: Page) {
  const created = await page.request.post('/api/projects', {
    data: { name: 'O01 start-policy ' + randomUUID() },
  });
  expect(created.ok()).toBe(true);
  const id = (await created.json()).project.id as string;
  const base = `/api/projects/${id}`;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition: fixture.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: fixture.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto('/#/projects/' + id);
  await runtime(page);
  return { id, path: base + '/execute/' + fixture.batch.batch.id + '/start' };
}

for (const failure of ['HTTP', 'execution', 'transport'] as const)
  test(`start policy: first ${failure} failure is terminal, never retried by selection`, async ({
    page,
  }) => {
    const { id, path } = await commonStartProbe(page);
    const snapshot = () =>
      observeBusiness(
        id,
        fixture.document.id,
        fixture.document.tables.map((table) => table.id),
      );
    const before = snapshot();
    let starts = 0;
    await page.route('**' + path, async (route) => {
      starts++;
      // A wrongly issued second request is allowed to succeed normally. The test
      // must reject the helper and assert one request, not merely observe an error UI.
      if (starts > 1) {
        await route.continue();
        return;
      }
      if (failure === 'transport') {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: failure === 'HTTP' ? 422 : 200,
        contentType: 'application/json',
        body: JSON.stringify(
          failure === 'HTTP'
            ? { error: 'Injected first start rejection' }
            : {
                id: randomUUID(),
                functionId: fixture.batch.batch.id,
                status: 'failed',
                error: 'Injected failed execution',
                logs: [],
                commits: 0,
                result: { RETURN_CODE: '99' },
              },
        ),
      });
    });
    await expect(openCommonFunction(page, fixture.batch.batch.id)).rejects.toThrow(
      /Common start .* failed:/,
    );
    await settled(page);
    expect(starts).toBe(1);
    await expect(page.getByRole('button', { name: '処理を開始', exact: true })).toBeVisible();
    expect(snapshot()).toEqual(before);
  });

test('start policy: automatic success and an offered new explicit start each send exactly once', async ({
  page,
}) => {
  const { path } = await commonStartProbe(page);
  let starts = 0;
  await page.route('**' + path, async (route) => {
    starts++;
    await route.continue();
  });
  expect(await openCommonFunction(page, fixture.batch.batch.id)).toBe('automatic');
  const batch = page.getByRole('dialog', { name: fixture.batch.batch.name, exact: true });
  await expect(batch).toBeVisible();
  expect(starts).toBe(1);
  await batch.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(batch).toHaveCount(0);
  await settled(page);
  await expect(page.getByRole('button', { name: '処理を開始', exact: true })).toBeVisible();
  expect(await openCommonFunction(page, fixture.batch.batch.id)).toBe('explicit');
  await expect(batch).toBeVisible();
  expect(starts).toBe(2);
  await batch.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});

async function authoredOutputs(page: Page) {
  await page
    .locator('.runner-layout')
    .getByRole('button', { name: new RegExp(`\\b${authored.output}\\b`) })
    .click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const list = page.getByRole('dialog', { name: 'Orders search', exact: true });
  await list.getByLabel('検索条件 Order title', { exact: true }).fill('Authored saved header');
  await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
  await expect(list.getByText('Authored saved header', { exact: true })).toBeVisible();
  let pending = page.waitForEvent('download');
  await list.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
  const workbook = readXlsx(readFileSync((await (await pending).path())!));
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('Authored saved header');
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('A07');
  await settled(page);
  await pressKey(list, 'Escape');
  const pdf = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(pdf).toBeVisible();
  pending = page.waitForEvent('download');
  await pdf.click();
  const inspected = await inspectPdf(readFileSync((await (await pending).path())!));
  expect(inspected.text).toContain('Authored saved header');
  expect(inspected.sizes).toHaveLength(1);
  await settled(page);
}

async function outputs(page: Page) {
  await page
    .locator('.runner-layout')
    .getByRole('button', { name: new RegExp(`\\b${fixture.output.id}\\b`) })
    .click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const list = page.getByRole('dialog', { name: 'Journey search', exact: true });
  await list
    .getByRole('textbox', { name: '検索条件 プロジェクト名', exact: true })
    .fill('Journey saved header');
  await list.getByRole('button', { name: /^(?:再)?検索$/ }).click();
  await expect(list.getByText('Journey saved header', { exact: true })).toBeVisible();
  let pending = page.waitForEvent('download');
  await list.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
  const workbook = readXlsx(readFileSync((await (await pending).path())!));
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('Journey saved header');
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('P9');
  await settled(page);
  await pressKey(list, 'Escape');
  await expect(list).toHaveCount(0);
  const pdf = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(pdf).toBeVisible();
  pending = page.waitForEvent('download');
  await pdf.click();
  const inspected = await inspectPdf(readFileSync((await (await pending).path())!));
  expect(inspected.text).toContain('Journey saved header');
  expect(inspected.sizes).toHaveLength(1);
  await settled(page);
}
