import { expect, test } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, reloadSettled, settled } from './support/settle';

const xml = `<?xml version="1.0"?><System Name="Operations">
<Table ID="T" Name="First"><TableField ID="1" Name="ID"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table>
<Table ID="U" Name="Second"><TableField ID="1" Name="ID"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table>
<Relationship ID="R" Table1ID="T" Table2ID="U" Type="FAMILY" TableKey1ID="1" TableKey2ID="1"/>
<Subsystem ID="A" Name="East"><SubsystemTable TableID="T" BoxPosition="12,34" ExtDivLoc="600"/><SubsystemTable TableID="U" BoxPosition="300,100" ExtDivLoc="600"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="23" TerminalIndex2="8"/></Subsystem>
<Subsystem ID="B" Name="West"><SubsystemTable TableID="T" BoxPosition="80,90" ExtDivLoc="850"/><SubsystemTable TableID="U" BoxPosition="350,90" ExtDivLoc="850"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="0" TerminalIndex2="40"/></Subsystem>
<Subsystem ID="C" Name="Hidden by absence"><SubsystemTable TableID="T" BoxPosition="10,10"/><SubsystemTable TableID="U" BoxPosition="300,10"/></Subsystem>
</System>`;

test('diagram-local multi-move, undo, endpoints, hidden-edge restore and automatic layout persist on narrow screen', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'operations.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  const name = '図操作 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const url = '/api/projects/' + id + '/application';
  const state = async () => (await (await page.request.get(url)).json()).definition.documents[0];
  await page.getByRole('button', { name: '全テーブルを選択' }).click();
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
  const beforeDrag = await page
    .locator('.react-flow__node')
    .evaluateAll((items) => items.map((item) => (item as HTMLElement).style.transform));
  await page.locator('.react-flow__node').first().scrollIntoViewIfNeeded();
  const bounds = await page.locator('.react-flow__node').first().boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.move(bounds!.x + 90, bounds!.y + 20);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + 125, bounds!.y + 45, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () =>
      page
        .locator('.react-flow__node')
        .evaluateAll(
          (items, previous) =>
            items.map((item, index) => (item as HTMLElement).style.transform !== previous[index]),
          beforeDrag,
        ),
    )
    .toEqual([true, true]);
  await page.getByRole('button', { name: '図の操作を元に戻す' }).click();
  const pane = await page.locator('.react-flow__pane').boundingBox();
  const drawnNodes = await page.locator('.react-flow__node').all();
  const rects = await Promise.all(drawnNodes.map((node) => node.boundingBox()));
  await page.mouse.move(pane!.x + 4, pane!.y + 4);
  await page.mouse.down();
  await page.mouse.move(
    Math.min(
      pane!.x + pane!.width - 4,
      Math.max(...rects.map((rect) => rect!.x + rect!.width)) + 4,
    ),
    Math.min(
      pane!.y + pane!.height - 4,
      Math.max(...rects.map((rect) => rect!.y + rect!.height)) + 4,
    ),
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
  await page.getByRole('button', { name: '選択を右へ移動' }).click();
  await page.getByRole('button', { name: '図の操作を元に戻す' }).click();
  await page.getByRole('button', { name: '選択を右へ移動' }).click();
  await page.getByRole('button', { name: '位置と幅を自動調整' }).click();
  await expect(page.locator('.react-flow__node[data-id="T"] .model-table-node')).toHaveCSS(
    'width',
    '220px',
  );
  await expect(page.locator('.react-flow__node[data-id="U"] .model-table-node')).toHaveCSS(
    'width',
    '220px',
  );
  await expect(page.locator('.react-flow__node[data-id="T"]')).toHaveAttribute(
    'style',
    /translate\(40px, 72px\)/,
  );
  await expect(page.locator('.react-flow__node[data-id="U"]')).toHaveAttribute(
    'style',
    /translate\(472px, 200px\)/,
  );
  await page.getByRole('button', { name: '図の操作を元に戻す' }).click();
  await expect(page.locator('.react-flow__node[data-id="T"] .model-table-node')).toHaveCSS(
    'width',
    '600px',
  );
  await expect(page.locator('.react-flow__node[data-id="T"]')).toHaveAttribute(
    'style',
    /translate\(42px, 68px\)/,
  );
  await page.locator('.react-flow__edge').first().click({ force: true });
  await focusOn(page.getByRole('slider', { name: '始点をドラッグして移動' }));
  await pressFocused(page, 'End');
  await expect(page.getByRole('combobox', { name: '関連の始点位置' })).toHaveValue('40');
  await page.getByRole('combobox', { name: '関連の始点位置' }).selectOption('40');
  await page.getByRole('combobox', { name: '関連の終点位置' }).selectOption('0');
  await page.getByRole('button', { name: '選択した関連を非表示' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.setViewportSize({ width: 570, height: 820 });
  await page.getByRole('combobox', { name: '非表示の関連を復元' }).selectOption('R');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const doc = await state();
  expect(doc.diagrams[0].nodes.map((n: { x: number }) => n.x)).toEqual([42, 474]);
  expect(doc.diagrams[0].relations[0]).toMatchObject({
    visible: true,
    sourceIndex: 40,
    targetIndex: 0,
  });
  expect(doc.diagrams[1].nodes[0].x).toBe(120);
  expect(doc.diagrams[1].relations[0]).toMatchObject({ sourceIndex: 0, targetIndex: 40 });
  expect(doc.relationships).toHaveLength(1);
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('C');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.getByRole('combobox', { name: '非表示の関連を復元' }).selectOption('R');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  expect((await state()).diagrams[2].relations[0]).toMatchObject({
    relationship: 'R',
    visible: true,
  });
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('A');
  await page.getByRole('button', { name: '位置と幅を自動調整' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const adjusted = await state();
  expect(
    adjusted.diagrams[0].nodes.map(
      (node: { x: number; y: number; attributes: { ExtDivLoc: string } }) => [
        node.x,
        node.y,
        node.attributes.ExtDivLoc,
      ],
    ),
  ).toEqual([
    [40, 72, '220'],
    [472, 200, '220'],
  ]);
  expect(
    adjusted.diagrams[1].nodes.map((node: { x: number; attributes: { ExtDivLoc: string } }) => [
      node.x,
      node.attributes.ExtDivLoc,
    ]),
  ).toEqual([
    [120, '850'],
    [525, '850'],
  ]);
  await expect(page.locator('.react-flow__node[data-id="T"] .model-table-node')).toHaveCSS(
    'width',
    '220px',
  );
});

test('web-created empty and shared-table diagrams support undo, save, reload and busy switch safety', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  const name = '空の図 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: '図を追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('button', { name: '図を追加' }).click();
  await page.getByRole('combobox', { name: 'この図にテーブルを配置' }).selectOption('TABLE_1');
  await page.getByRole('button', { name: '位置と幅を自動調整' }).click();
  await page.getByRole('button', { name: '図の操作を元に戻す' }).click();
  await page.getByRole('button', { name: '全テーブルを選択' }).click();
  await page.getByRole('button', { name: '選択を下へ移動' }).click();
  let release!: () => void;
  let ready!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    ready = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    ready();
    await held;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reached;
  try {
    await expect(page.getByRole('combobox', { name: 'アプリケーションで絞り込む' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '図の操作を元に戻す' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '選択を下へ移動' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.unroute('**/api/projects/*/application');
  await reloadSettled(page);
  await page
    .getByRole('combobox', { name: 'アプリケーションで絞り込む' })
    .selectOption('DIAGRAM_2');
  const state = (await (await page.request.get('/api/projects/' + id + '/application')).json())
    .definition.documents[0];
  expect(state.diagrams).toHaveLength(2);
  expect(state.diagrams[0].nodes[0].y).toBe(0);
  expect(state.diagrams[1].nodes[0].y).toBe(72);
  expect(state.diagrams[1].nodes[0].attributes.BoxPosition).toBe('32,36');
  await page.getByRole('button', { name: '全テーブルを選択' }).click();
  await page.getByRole('button', { name: '選択を右へ移動' }).click();
  await page.route(
    '**/api/projects/*/application',
    async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: '図の保存が競合しました' }),
      });
    },
    { times: 1 },
  );
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('図の保存が競合しました')).toBeVisible();
  await expect(page.getByRole('button', { name: '図の操作を元に戻す' })).toBeEnabled();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const recovered = (await (await page.request.get('/api/projects/' + id + '/application')).json())
    .definition.documents[0];
  expect(recovered.diagrams[1].nodes[0].x).toBe(72);
});

const newRelationXml = `<System Name="New edges"><DataType ID="D" Name="Common" BasicType="String" Length="10"/>
<Table ID="T" Name="Source"><TableField ID="F" Name="Key" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="F"/></TableKey></Table>
<Table ID="U" Name="Target"><TableField ID="F" Name="Key" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="F"/></TableKey></Table>
<Subsystem ID="A" Name="Active"><SubsystemTable TableID="T" BoxPosition="12,34"/><SubsystemTable TableID="U" BoxPosition="400,34"/></Subsystem>
<Subsystem ID="B" Name="Unrelated"><SubsystemTable TableID="T" BoxPosition="10,10"/><SubsystemTable TableID="U" BoxPosition="500,10"/></Subsystem></System>`;

test('new M10 relationship appears only in the active imported diagram; editing one automatic terminal changes the drawn edge and reloads', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'new-edges.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(newRelationXml),
  });
  const name = '新規関連の図 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page
    .locator('.react-flow__node[data-id="T"] .react-flow__handle-right')
    .dragTo(page.locator('.react-flow__node[data-id="U"] .react-flow__handle-left'));
  await page.getByRole('combobox', { name: '起点キー' }).selectOption('1');
  await page.getByRole('combobox', { name: '関連先キー' }).selectOption('1');
  await page.getByRole('button', { name: '関連を追加', exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  const originalPath = await page.locator('.react-flow__edge-path').getAttribute('d');
  await page.locator('.react-flow__edge').dispatchEvent('click');
  await expect(page.getByRole('combobox', { name: '関連の始点位置' })).toBeVisible();
  await page.getByRole('combobox', { name: '関連の始点位置' }).selectOption('40');
  await expect
    .poll(() => page.locator('.react-flow__edge-path').getAttribute('d'))
    .not.toBe(originalPath);
  await expect(page.getByRole('combobox', { name: '関連の終点位置' })).toHaveValue('20');
  const modifiedPath = await page.locator('.react-flow__edge-path').getAttribute('d');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  const roundedPath = (path: string | null) =>
    path?.replace(/-?\d+(?:\.\d+)?/g, (value) => Number(value).toFixed(0));
  expect(roundedPath(await page.locator('.react-flow__edge-path').getAttribute('d'))).toBe(
    roundedPath(modifiedPath),
  );
  const doc = (await (await page.request.get('/api/projects/' + id + '/application')).json())
    .definition.documents[0];
  expect(doc.diagrams[0].relations).toMatchObject([
    { relationship: doc.relationships[0].id, sourceIndex: 40, targetIndex: 20, visible: true },
  ]);
  expect(doc.diagrams[1].relations).toEqual([]);
  await page.getByRole('combobox', { name: 'アプリケーションで絞り込む' }).selectOption('B');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
});

test('undo tracks later width edits and refuses to discard a table added after movement', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  const name = 'Undo の境界 ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: '図を追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: '全テーブルを選択' }).click();
  await page.getByRole('button', { name: '選択を右へ移動' }).click();
  await page.locator('.model-table-node').first().click();
  await page.getByRole('spinbutton', { name: 'この図のボックス幅 (px)' }).fill('560');
  await page.getByRole('button', { name: '幅を適用' }).click();
  await page.getByRole('button', { name: '図の操作を元に戻す' }).click();
  await expect(page.locator('.react-flow__node[data-id="TABLE_1"]')).toHaveAttribute(
    'style',
    /translate\(24px, 0px\)/,
  );
  await expect(page.locator('.model-table-node')).toHaveCSS('width', '420px');
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await expect(page.getByRole('button', { name: '図の操作を元に戻す' })).toBeDisabled();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const doc = (await (await page.request.get('/api/projects/' + id + '/application')).json())
    .definition.documents[0];
  expect(doc.tables).toHaveLength(2);
  expect(doc.diagrams[0].nodes).toHaveLength(2);
  expect(doc.diagrams[0].nodes[0].x).toBe(24);
  expect(doc.diagrams[0].nodes[0].attributes.ExtDivLoc).toBeUndefined();
});
