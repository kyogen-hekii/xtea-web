import { expect, type Page } from './runtime-test';
import { settled } from './settle';

export const authored = {
  name: 'G08.1 Web model journey',
  orders: 'ORDERS',
  lines: 'ORDERLINES',
  control: 'SEQUENCES',
  list: 'OrderList',
  view: 'OrderView',
  edit: 'OrderEdit',
  lineEdit: 'LineEdit',
  controlEdit: 'SequenceEdit',
  batch: 'LineBatch',
  aggregate: 'OrderAggregate',
  pdf: 'OrderPdf',
  output: 'OrderOutputs',
};

export async function modelField(page: Page, id: string) {
  const panel = page.locator('.table-editor .field-definition').filter({
    has: page.getByLabel(id + ' の項目名', { exact: true }),
  });
  if ((await panel.getAttribute('open')) === null) await panel.locator(':scope > summary').click();
  return panel;
}

/** All inputs are authored through the real Modeler; no JSON/PUT model setup. */
export async function createAuthoredDomains(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(authored.name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  const domains = [
    ['Account code', 'String', 12, 'VARCHAR(12)'],
    ['Order code', 'String', 13, 'VARCHAR(13)'],
    ['Line code', 'Integer', 6, 'INTEGER'],
    ['Description', 'String', 80, 'VARCHAR(80)'],
    ['Quantity', 'Integer', 10, 'INTEGER'],
    ['Flag', 'String', 1, 'CHAR(1)'],
  ] as const;
  for (const [name, type, size, sql] of domains) {
    await page.getByRole('button', { name: 'データタイプを追加', exact: true }).click();
    await page.getByLabel('データタイプ名', { exact: true }).fill(name);
    await page.getByLabel('データタイプの型', { exact: true }).fill(type);
    await page.getByLabel('データタイプの桁', { exact: true }).fill(String(size));
    await page.getByLabel('データタイプのSQL表現', { exact: true }).fill(sql);
    await page.getByRole('button', { name: '影響を確認', exact: true }).click();
    await page.getByRole('button', { name: '変更を確定', exact: true }).click();
  }
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
}

const authoredTables = [
  {
    name: 'Orders',
    fields: [
      ['TENANT', 'Account', 1, true],
      ['NUMBER', 'Order number', 2, true],
      ['TITLE', 'Order title', 4, false],
    ],
  },
  {
    name: 'Lines',
    fields: [
      ['TENANT', 'Account', 1, true],
      ['NUMBER', 'Order number', 2, true],
      ['LINE', 'Line number', 3, true],
      ['LABEL', 'Line label', 4, false],
      ['QTY', 'Quantity', 5, false],
    ],
  },
  {
    name: 'Sequence control',
    fields: [
      ['IDNUMBER', 'Numbering ID', 2, true],
      ['NRCURRENT', 'Next number', 5, false],
      ['NRNUMDIGIT', 'Digits', 5, false],
      ['TXPREFIX', 'Prefix', 4, false],
      ['FGWITHCD', 'Check digit', 6, false],
    ],
  },
] as const;

export async function createAuthoredTable(page: Page, index: number) {
  const table = authoredTables[index]!;
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill(table.name);
  for (let i = 1; i < table.fields.length; i++)
    await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  for (const [index, [alias, name, domain, key]] of table.fields.entries()) {
    const id = index ? 'FIELD_' + (index + 1) : 'ID';
    const panel = await modelField(page, id);
    await panel.getByLabel(id + ' の項目名', { exact: true }).fill(name);
    await panel
      .getByLabel(id + ' の共有データタイプ', { exact: true })
      .selectOption('DOMAIN_' + domain);
    await panel.getByRole('checkbox', { name: '主キー', exact: true }).setChecked(key);
    await panel.getByRole('checkbox', { name: '必須', exact: true }).check();
    await panel.getByLabel(id + ' のエイリアス', { exact: true }).fill(alias);
    await panel.getByRole('button', { name: '項目属性を確定', exact: true }).click();
  }
}

export async function relateAuthoredTables(page: Page) {
  await page.getByRole('button', { name: 'Fit View', exact: true }).click();
  await page
    .locator('.react-flow__node[data-id="TABLE_1"] .react-flow__handle-right')
    .dragTo(page.locator('.react-flow__node[data-id="TABLE_2"] .react-flow__handle-left'));
  const relation = page.getByRole('dialog', { name: 'テーブルの関連を追加', exact: true });
  await relation.getByLabel('起点キー', { exact: true }).selectOption('1');
  await relation.getByLabel('関連先キー', { exact: true }).selectOption('1');
  await expect(relation.getByRole('status')).toContainText('親子 (FAMILY)');
  await relation.getByRole('button', { name: '関連を追加', exact: true }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: 'Account code (DOMAIN_1)', exact: true }).click();
  await page.getByLabel('データタイプの桁', { exact: true }).fill('9');
  await page.getByLabel('データタイプのSQL表現', { exact: true }).fill('VARCHAR(9)');
  await page.getByRole('button', { name: '影響を確認', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'データタイプ変更の確認', exact: true }),
  ).toContainText('2 項目');
  await page.getByRole('button', { name: '変更を確定', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
}

export async function createFunction(
  page: Page,
  table: string,
  type: string,
  id: string,
  name: string,
) {
  await page.getByLabel('画面の使用テーブル', { exact: true }).selectOption(table);
  await page.getByLabel('追加する機能タイプ', { exact: true }).selectOption(type);
  await page.getByRole('button', { name: '機能を追加', exact: true }).click();
  const panel = page.locator('#definition-function-editor');
  await panel.getByLabel('機能属性 ID', { exact: true }).fill(id);
  await panel.getByLabel('機能名', { exact: true }).fill(name);
  return panel;
}
async function selectFunction(page: Page, id: string) {
  await page
    .locator('.function-browser')
    .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
    .click();
  return page.locator('#definition-function-editor');
}

/** Normal Editor controls, including the canonical type-specific children. */
export async function defineAuthoredScreens(
  page: Page,
  phase: 'records' | 'search' | 'updates' | 'reports',
) {
  if (phase === 'records') {
    for (const [table, id, name] of [
      [authored.orders, authored.edit, 'Edit order'],
      [authored.lines, authored.lineEdit, 'Edit line'],
      [authored.control, authored.controlEdit, 'Edit sequence'],
    ])
      await createFunction(page, table!, 'XF200', id!, name!);
    return;
  }
  if (phase === 'search') {
    const panel = await createFunction(
      page,
      authored.orders,
      'XF300',
      authored.view,
      'Order details',
    );
    await panel.getByLabel('見出しの編集機能', { exact: true }).selectOption(authored.edit);
    await panel.getByLabel('明細テーブルを追加', { exact: true }).selectOption(authored.lines);
    const list = await createFunction(
      page,
      authored.orders,
      'XF100',
      authored.list,
      'Orders search',
    );
    await list.getByLabel('一覧から開く機能', { exact: true }).selectOption(authored.view);
    await list
      .getByRole('region', { name: '検索項目', exact: true })
      .getByLabel('検索項目を追加', { exact: true })
      .selectOption('ORDERS.TITLE');
    const buttons = list.getByRole('region', { name: '操作と呼び出し', exact: true });
    await buttons.getByRole('button', { name: 'ボタンを追加', exact: true }).click();
    await buttons.getByLabel('ボタン名', { exact: true }).fill('Excelへ出力');
    await buttons.getByLabel('動作', { exact: true }).fill('OUTPUT');
    await buttons.getByLabel('ボタン番号', { exact: true }).fill('6');
    return;
  }
  if (phase === 'updates') {
    let panel = await createFunction(
      page,
      authored.lines,
      'XF110',
      authored.batch,
      'Edit selected lines',
    );
    await panel.getByLabel('機能属性 OrderBy', { exact: true }).fill('ORDERLINES.LINE');
    await panel
      .getByRole('region', { name: '検索項目', exact: true })
      .getByLabel('検索項目を追加', { exact: true })
      .selectOption('ORDERLINES.LABEL');
    panel = await createFunction(
      page,
      authored.orders,
      'XF310',
      authored.aggregate,
      'Edit order and lines',
    );
    await panel.getByLabel('明細テーブルを追加', { exact: true }).selectOption(authored.lines);
    return;
  }
  await createFunction(page, authored.orders, 'XF290', authored.pdf, 'Order PDF');
  await createFunction(page, authored.orders, 'XF000', authored.output, 'Order outputs');
  await page
    .getByLabel('機能属性 Script', { exact: true })
    .fill(
      `instance.parmMap.put('TENANT','ACME'); instance.parmMap.put('NUMBER','A07'); instance.callFunction('${authored.pdf}'); instance.callFunction('${authored.list}');`,
    );
  await page.getByText('採番の設定', { exact: true }).click();
  await page.getByLabel('採番制御テーブル', { exact: true }).selectOption(authored.control);
  // Font settings are a buffered Editor form; publish them before any other edits.
  const system = page.getByRole('region', { name: 'システム・サブシステムの定義', exact: true });
  await system.getByText('印刷用フォント (0)', { exact: true }).click();
  const fonts = system
    .locator('details')
    .filter({ has: page.getByText('印刷用フォント (0)', { exact: true }) });
  page.once('dialog', (dialog) => dialog.accept('BODY'));
  await fonts.getByRole('button', { name: '追加', exact: true }).click();
  for (const [key, value] of Object.entries({
    FontName: 'Body',
    PDFFontName: 'Helvetica',
    PDFEncoding: 'Cp1252',
  }))
    await system.getByLabel('printFonts BODY ' + key, { exact: true }).fill(value);
  await system.getByRole('button', { name: '設定を下書きに反映', exact: true }).click();
  const panel = await selectFunction(page, authored.pdf);
  await panel.getByRole('button', { name: '句を追加', exact: true }).click();
  await panel.getByLabel('句 1 Value', { exact: true }).fill('&DataSource(ORDERS.TITLE)');
  await panel.getByLabel('句 1 FontID', { exact: true }).fill('BODY');
  await settled(page);
}
