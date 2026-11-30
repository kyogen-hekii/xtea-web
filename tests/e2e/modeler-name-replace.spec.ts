import { expect, test, type Page } from './support/owner-test';
import { fieldEditorSummaries } from './support/modeler-fields';
import { chooseFiles, reloadSettled } from './support/settle';

const panel = (page: Page) => page.getByRole('region', { name: 'モデルのテーブル・項目名を置換' });
async function preview(page: Page, query: string, replacement: string) {
  await page.getByLabel('モデル名置換の検索文字列').fill(query);
  await page.getByLabel('モデル名置換の置換文字列').fill(replacement);
  await panel(page).getByRole('button', { name: 'モデル名の置換をプレビュー' }).click();
}
async function create(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('モデル名置換');
  await page.getByRole('button', { name: '作成する' }).click();
}
test('new design: preview, cancel, edit/stale rejection, confirm and save/reload without DB apply', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  const name = page.getByLabel('テーブル名');
  await name.fill('東京東京');
  await fieldEditorSummaries(page).first().click();
  await page.getByLabel('ID の項目名').fill('東京');
  await page.getByLabel('テーブル説明', { exact: true }).fill('東京の説明');
  await expect(
    panel(page).getByRole('button', { name: 'モデル名の置換をプレビュー' }),
  ).toBeDisabled();
  await preview(page, '東京', '$&');
  await expect(
    panel(page).getByRole('list', { name: 'モデル名置換のプレビュー' }).getByRole('listitem'),
  ).toHaveCount(2);
  await expect(name).toHaveValue('東京東京');
  await panel(page).getByRole('button', { name: '置換をキャンセル' }).click();
  await expect(name).toHaveValue('東京東京');
  await preview(page, '東京', 'X');
  await name.fill('東京編集');
  await expect(
    panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
  ).toHaveCount(0);
  await preview(page, '東京', '$&');
  await panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }).click();
  await expect(name).toHaveValue('$&編集');
  await expect(page.getByLabel('ID の項目名')).toHaveValue('$&');
  await expect(page.getByLabel('テーブル説明', { exact: true })).toHaveValue('東京の説明');
  const id = new URL(page.url()).hash.split('/')[2];
  const before = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(before.definition.documents.some((doc: { kind: string }) => doc.kind === 'design')).toBe(
    false,
  );
  await expect(page.getByRole('button', { name: '実行に適用' })).toBeDisabled();
  await preview(page, '$&', 'should-not-apply');
  let release!: () => void;
  let signal!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    signal = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    signal();
    await held;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await observed;
    await expect(
      panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
    ).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  await expect(
    panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
  ).toHaveCount(0);
  await reloadSettled(page);
  await page
    .getByRole('combobox', { name: '編集中の定義' })
    .selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.locator('.table-selector button').first().click();
  await expect(page.getByLabel('テーブル名')).toHaveValue('$&編集');
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const table = saved.definition.documents.find((doc: { kind: string }) => doc.kind === 'design')
    .tables[0];
  expect(table.id).toBe('TABLE_1');
  expect(table.fields[0].id).toBe('ID');
  expect(table.keys[0].fields).toEqual(['ID']);
  expect(table.name).toBe('$&編集');
  expect(table.fields[0].name).toBe('$&');
  expect(
    saved.active?.documents?.find((doc: { kind: string }) => doc.kind === 'design')?.tables?.[0]
      ?.name,
  ).not.toBe('$&編集');
});

test('small imported design: same projected names, Unicode/literal, no sourceTree or domain change', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'names.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><System Name="取込"><DataType ID="D" Name="İ東京" BasicType="String" Length="010"/><Table ID="A" Name="İ東京" Descriptions="İ東京"><TableField ID="X" Name="İ東京" DataTypeID="D"/></Table></System>',
    ),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('取込モデル名置換');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await preview(page, 'i\u0307', '$&');
  await expect(panel(page).getByRole('listitem')).toHaveCount(2);
  await panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }).click();
  await page.locator('.table-selector button').first().click();
  await expect(page.getByLabel('テーブル名')).toHaveValue('$&東京');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await page.locator('.table-selector button').first().click();
  await expect(page.getByLabel('テーブル名')).toHaveValue('$&東京');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const id = new URL(page.url()).hash.split('/')[2];
  const data = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = data.definition.documents.find((entry: { kind: string }) => entry.kind === 'design');
  expect(doc.tables[0].id).toBe('A');
  expect(doc.tables[0].fields[0].id).toBe('X');
  expect(doc.tables[0].fields[0].name).toBe('$&東京');
  expect(doc.tables[0].description).toBe('İ東京');
  expect(doc.domains.entries[0].name).toBe('İ東京');
  const source = JSON.parse(doc.sourceTree);
  expect(
    source.children.find((entry: { name: string }) => entry.name === 'Table').attributes.Name,
  ).toBe('İ東京');
  expect(
    source.children.find((entry: { name: string }) => entry.name === 'Table').children[0].attributes
      .Name,
  ).toBe('İ東京');
});

/** Persist a small design before taking a preview, so both projects can hold identical document IDs/content. */
async function savedDesign(page: Page) {
  await create(page);
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByLabel('テーブル名').fill('同一の東京');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const projectId = new URL(page.url()).hash.split('/')[2]!;
  const response = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const design = response.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  expect(design.tables[0].name).toBe('同一の東京');
  return { projectId, definition: response.definition, design };
}

test('same-content re-import invalidates an old preview without editing the matching design draft', async ({
  page,
}) => {
  const { projectId, definition, design } = await savedDesign(page);
  // Import selects the first document. Put this very same design first and save it as the baseline.
  const designFirst = {
    ...definition,
    documents: [
      design,
      ...definition.documents.filter((doc: { id: string }) => doc.id !== design.id),
    ],
  };
  const file = {
    name: 'identical-design.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(designFirst)),
  };
  await chooseFiles(page.getByLabel('Web定義をインポート'), file);
  await expect(page.getByLabel('編集中の定義')).toHaveValue(design.id);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const baseline = (await (await page.request.get(`/api/projects/${projectId}/application`)).json())
    .definition;
  await preview(page, '東京', 'stale-replacement');
  await expect(panel(page).getByRole('listitem')).toHaveCount(1);
  // Re-import exact bytes: document ID, table ID, contents and search conditions all remain equal.
  await chooseFiles(page.getByLabel('Web定義をインポート'), file);
  await expect(page.getByLabel('編集中の定義')).toHaveValue(design.id);
  await expect(
    panel(page).getByText('下書きまたは検索条件が変わりました。プレビューをやり直してください。'),
  ).toBeVisible();
  await expect(
    panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
  ).toHaveCount(0);
  await expect(page.getByLabel('テーブル名')).toHaveValue('同一の東京');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const after = (await (await page.request.get(`/api/projects/${projectId}/application`)).json())
    .definition;
  expect(after).toEqual(baseline);
  expect(after.documents[0].id).toBe(design.id);
  expect(after.documents[0].tables[0].id).toBe(design.tables[0].id);
});

test('project switch with identical document/content and delayed load cannot apply an old preview to either draft', async ({
  page,
}) => {
  const { projectId: firstId, definition, design } = await savedDesign(page);
  const created = await page.request.post('/api/projects', {
    data: { name: '同じ定義の別プロジェクト' },
  });
  expect(created.ok()).toBe(true);
  const { project: second } = await created.json();
  await page.goto(`/#/projects/${second.id}/modeler`);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'same-ids-and-content.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const fetchDefinition = async (id: string) =>
    (await (await page.request.get(`/api/projects/${id}/application`)).json()).definition;
  const secondBaseline = await fetchDefinition(second.id);
  expect(secondBaseline).toEqual(definition);
  expect(
    secondBaseline.documents.find((doc: { id: string }) => doc.id === design.id).tables[0].name,
  ).toBe('同一の東京');

  // A hash navigation (not page.goto) retains the SPA while the new project/application load is delayed.
  const loadedFirst = page.waitForResponse(
    (response) =>
      response.url().includes(`/${firstId}/application`) && response.request().method() === 'GET',
  );
  await page.evaluate((id) => {
    window.location.hash = `#/projects/${id}/modeler`;
  }, firstId);
  await loadedFirst;
  await page.getByRole('combobox', { name: '編集中の定義' }).selectOption(design.id);
  await preview(page, '東京', 'stale-replacement');
  await expect(panel(page).getByRole('listitem')).toHaveCount(1);
  let release!: () => void;
  let signal!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    signal = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'GET' || !route.request().url().includes(`/${second.id}/`))
      return route.continue();
    signal();
    await held;
    await route.continue();
  });
  try {
    await page.evaluate((id) => {
      window.location.hash = `#/projects/${id}/modeler`;
    }, second.id);
    await observed;
    // At the transition boundary the previous project preview must not offer a confirmation,
    // even though the destination contains identical bytes, IDs and matching query text.
    await expect(
      panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
    ).toHaveCount(0);
    expect(await fetchDefinition(firstId)).toEqual(definition);
    expect(await fetchDefinition(second.id)).toEqual(secondBaseline);
  } finally {
    release();
  }
  await expect(page.getByRole('heading', { name: '同じ定義の別プロジェクト' })).toBeVisible();
  await page.getByRole('combobox', { name: '編集中の定義' }).selectOption(design.id);
  await expect(
    panel(page).getByRole('button', { name: 'プレビューしたモデル名を下書きに反映' }),
  ).toHaveCount(0);
  await page.locator('.table-selector button').first().click();
  await expect(page.getByLabel('テーブル名')).toHaveValue('同一の東京');
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const returnedFirst = page.waitForResponse(
    (response) =>
      response.url().includes(`/${firstId}/application`) && response.request().method() === 'GET',
  );
  await page.evaluate((id) => {
    window.location.hash = `#/projects/${id}/modeler`;
  }, firstId);
  await returnedFirst;
  await page.getByRole('combobox', { name: '編集中の定義' }).selectOption(design.id);
  await page.locator('.table-selector button').first().click();
  await expect(page.getByLabel('テーブル名')).toHaveValue('同一の東京');
  expect(await fetchDefinition(firstId)).toEqual(definition);
  expect(await fetchDefinition(second.id)).toEqual(secondBaseline);
});
