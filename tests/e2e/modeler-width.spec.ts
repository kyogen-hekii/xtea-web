import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

const widthInput = (page: Page) =>
  page.getByRole('spinbutton', { name: 'この図のボックス幅 (px)' });
const box = (page: Page) => page.locator('.model-table-node');
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}
const xml = `<?xml version="1.0" encoding="UTF-8"?><System Name="図の幅">
<Table ID="T" Name="共通テーブル"><TableField ID="1" Name="識別子"/><TableKey Type="PK"><TableKeyField FieldID="1"/></TableKey></Table>
<Subsystem ID="A" Name="東の図"><SubsystemTable TableID="T" BoxPosition="12,34" ExtDivLoc="600" IntDivLoc="300" Extra="keep"/></Subsystem>
<Subsystem ID="B" Name="西の図"><SubsystemTable TableID="T" BoxPosition="56,78" ExtDivLoc="850"/></Subsystem>
</System>`;

test('imported per-diagram width renders, validates, persists separately and remains usable on narrow screens', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'width.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  const name = '図の幅 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await expect(box(page)).toHaveCSS('width', '600px');
  await page.locator('.model-table-node').click();
  await expect(widthInput(page)).toHaveValue('600');
  await widthInput(page).fill('2100');
  await expect(page.getByRole('alert')).toContainText('220～1100');
  await expect(page.getByRole('button', { name: '幅を適用' })).toBeDisabled();
  await widthInput(page).fill('720');
  await page.getByRole('button', { name: '幅を適用' }).click();
  await expect(box(page)).toHaveCSS('width', '720px');
  const split = page.getByLabel('旧Modelerの内部区切り位置 (IntDivLoc)');
  await expect(split).toHaveValue('300');
  await split.fill('330');
  await page.getByRole('button', { name: '内部区切りを適用', exact: true }).click();
  await expect(box(page)).toHaveCSS('width', '720px');
  await save(page);
  await reloadSettled(page);
  await expect(box(page)).toHaveCSS('width', '720px');
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('B');
  await expect(box(page)).toHaveCSS('width', '850px');
  await page.locator('.model-table-node').click();
  await expect(widthInput(page)).toHaveValue('850');
  await page.setViewportSize({ width: 570, height: 820 });
  await expect(widthInput(page)).toBeVisible();
  await widthInput(page).fill('350');
  await page.getByRole('button', { name: '幅を適用' }).click();
  await expect(box(page)).toHaveCSS('width', '350px');
  await save(page);
  await reloadSettled(page);
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('B');
  await expect(box(page)).toHaveCSS('width', '350px');
  const state = (await (await page.request.get('/api/projects/' + id + '/application')).json())
    .definition.documents[0];
  expect(state.diagrams[0].nodes[0]).toMatchObject({
    attributes: { ExtDivLoc: '720', IntDivLoc: '330', Extra: 'keep', BoxPosition: '12,34' },
  });
  expect(state.diagrams[1].nodes[0]).toMatchObject({
    attributes: { ExtDivLoc: '350', BoxPosition: '56,78' },
  });
  expect(state.sourceTree).toContain('"ExtDivLoc":"600"');
});

test('web-created diagram definitions persist widths and busy save blocks width edits', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  const name = '新しい図 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await save(page);
  const url = '/api/projects/' + id + '/application';
  const state = await (await page.request.get(url)).json();
  const doc = state.definition.documents[0];
  const node = {
    table: doc.tables[0].id,
    x: 15,
    y: 20,
    visible: true,
    instance: '',
    attributes: {},
  };
  doc.diagrams = [
    { id: 'first', name: '第一', nodes: [node], attributes: {} },
    { id: 'second', name: '第二', nodes: [{ ...node, x: 80 }], attributes: {} },
  ];
  doc.groups = [
    { id: 'first', name: '第一' },
    { id: 'second', name: '第二' },
  ];
  const response = await page.request.put(url, {
    data: { revision: state.revision, definition: state.definition },
  });
  expect(response.ok()).toBe(true);
  await reloadSettled(page);
  await expect(box(page)).toHaveCSS('width', '420px');
  await box(page).click();
  await widthInput(page).fill('500');
  await page.getByRole('button', { name: '幅を適用' }).click();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: () => void;
  const reached = new Promise<void>((resolve) => {
    ready = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() === 'PUT') {
      const saved = await route.fetch();
      ready();
      await held;
      await route.fulfill({ response: saved });
    } else await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reached;
  try {
    await expect(widthInput(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: '幅を適用' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await expect(box(page)).toHaveCSS('width', '500px');
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('second');
  await expect(box(page)).toHaveCSS('width', '420px');
  const saved = (await (await page.request.get(url)).json()).definition.documents[0];
  expect(saved.diagrams[0].nodes[0].attributes.ExtDivLoc).toBe('500');
  expect(saved.diagrams[1].nodes[0].attributes.ExtDivLoc).toBeUndefined();
  expect(saved.diagrams[0].nodes[0].x).toBe(15);
  expect(saved.diagrams[1].nodes[0].x).toBe(80);
});
