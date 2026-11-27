import { expect, test, type Page } from './support/owner-test';
import { applicationSchema, newDocument, newField, newTable } from '@xtea/model';
import { exportNativeDefinitionsXml, exportNativeDefinitionTree } from '@xtea/legacy-import';
import { chooseFiles, reloadSettled, settled } from './support/settle';

async function link(page: Page, from: string, to: string, title = 'テーブルの関連を追加') {
  const start = page.locator(`.react-flow__node[data-id="${from}"] .react-flow__handle-right`);
  const end = page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle-left`);
  await expect(start).toBeVisible();
  await start.dragTo(end);
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
}
async function state(page: Page, kind: 'design' | 'runtime' = 'design') {
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  return (
    await (await page.request.get(`/api/projects/${projectId}/application`)).json()
  ).definition.documents.find((doc: { kind: string }) => doc.kind === kind);
}
test('runtime model: PK drag creates reference fields, cancel does not mutate and saved draft reloads', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('実行定義の参照');
  await page.getByRole('button', { name: '作成する' }).click();
  for (let i = 0; i < 2; i++)
    await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('button', { name: 'Fit View' }).click();
  const child = page.locator('.react-flow__node[data-id="TABLE_2"]');
  await link(page, 'TABLE_1', 'TABLE_2', 'テーブルの参照を追加');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await link(page, 'TABLE_1', 'TABLE_2', 'テーブルの参照を追加');
  await page.getByRole('button', { name: '参照と項目を追加' }).click();
  await expect(page.locator('.react-flow__edge')).toContainText('参照・削除制約');
  await expect(child).toContainText('新しいテーブル・識別子');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await expect(page.locator('.react-flow__edge')).toContainText('参照・削除制約');
  const doc = await state(page, 'runtime');
  expect(doc.tables[1].fields).toMatchObject([{ id: 'ID' }, { id: 'TABLE_1_ID', nullable: true }]);
  expect(doc.tables[1].references).toMatchObject([
    { target: 'TABLE_1', fields: ['TABLE_1_ID'], targetFields: ['ID'], enforce: true },
  ]);
  expect(doc.relationships).toEqual([]);
});

test('new design: graph drag, explicit keys, cancel and save/reload on narrow viewport without DB apply', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('関連設計');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプ名').fill('識別型');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'テーブルを追加' }).click();
    await page.locator('.table-editor .field-definition > summary').first().click();
    await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  }
  await page.getByRole('button', { name: 'Fit View' }).click();
  await link(page, 'TABLE_1', 'TABLE_2');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await link(page, 'TABLE_1', 'TABLE_2');
  await page.getByLabel('起点キー').selectOption('1');
  await page.getByLabel('関連先キー').selectOption('1');
  await expect(page.getByRole('status')).toContainText('派生');
  await page.getByRole('button', { name: '関連を追加' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.react-flow__edge')).toContainText('派生');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.setViewportSize({ width: 820, height: 720 });
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await expect(page.locator('.react-flow__edge')).toContainText('派生');
  expect((await state(page)).relationships).toMatchObject([
    {
      type: 'SUBTYPE',
      attributes: { TableKey1ID: '1', TableKey2ID: '1' },
      mapping: { format: 1, pairs: [{ from: 'ID', to: 'ID', domainId: 'DOMAIN_1' }] },
    },
  ]);
});

test('imported design: existing conditional relationship and unknown source attributes survive unrelated edits', async ({
  page,
}) => {
  const xml = `<System Name="関係図"><DataType ID="D" Name="型" BasicType="String" Length="010"/><Table ID="A" Name="原本"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="先"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableKey ID="1" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table><Table ID="C" Name="第三"><TableField ID="Z" Name="Z" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="Z"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="1" ExistWhen1="conditional" Extra="retained"/><Subsystem ID="G" Name="Diagram"><SubsystemTable TableID="A" BoxPosition="0,0"/><SubsystemTable TableID="B" BoxPosition="660,0"/><SubsystemTable TableID="C" BoxPosition="0,200"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="20" TerminalIndex2="23"/></Subsystem></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'relations.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('関連取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: '関連取込', level: 1 })).toBeVisible();
  const before = (await state(page)).relationships;
  expect(before[0].attributes).toMatchObject({ ExistWhen1: 'conditional', Extra: 'retained' });
  await expect(page.locator('.model-relation-terminal.source')).toHaveAttribute(
    'data-cardinality',
    '0..1',
  );
  await expect(page.locator('.model-relation-terminal.source > g')).toHaveAttribute(
    'transform',
    /rotate\(180\)/,
  );
  await expect(page.locator('.model-relation-terminal.target > g')).toHaveAttribute(
    'transform',
    /rotate\(-90\)/,
  );
  await page.getByRole('button', { name: 'Fit View' }).click();
  await link(page, 'A', 'C');
  await page.getByLabel('起点キー').selectOption('1');
  await page.getByLabel('関連先キー').selectOption('1');
  await expect(page.getByRole('status')).toContainText('派生');
  await page.getByRole('button', { name: '関連を追加' }).click();
  await page.locator('.react-flow__node[data-id="A"]').click();
  await page.getByLabel('テーブル名').fill('変更済');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const after = (await state(page)).relationships;
  expect(after[0]).toEqual(before[0]);
  expect(after[1]).toMatchObject({
    from: 'A',
    to: 'C',
    type: 'SUBTYPE',
    mapping: { format: 1, pairs: [{ from: 'X', to: 'Z', domainId: 'D' }] },
  });
});

test('composite design: reverse drags draw all semantic terminals; invalid/duplicate keys do not mutate; edit/remove persists on narrow screen', async ({
  page,
}) => {
  const field = (id: string, domain: string) =>
    `<TableField ID="${id}" Name="name-${id}" DataTypeID="${domain}" NotNull="true"/>`;
  const key = (id: string, type: string, ids: string[]) =>
    `<TableKey ID="${id}" Type="${type}">${ids.map((id) => `<TableKeyField FieldID="${id}"/>`).join('')}</TableKey>`;
  const xml = `<System Name="Composite"><DataType ID="D" Name="D" BasicType="String" Length="10"/><DataType ID="E" Name="E" BasicType="String" Length="10"/><DataType ID="F" Name="F" BasicType="String" Length="10"/>
    <Table ID="P" Name="Parent">${field('A', 'D')}${field('B', 'E')}${key('p', 'PK', ['A', 'B'])}</Table>
    <Table ID="C" Name="Child">${field('X', 'D')}${field('Y', 'E')}${field('Z', 'F')}${key('f', 'PK', ['Z', 'Y', 'X'])}${key('s', 'SK', ['Y', 'X'])}${key('bad', 'FK', ['Z', 'X'])}</Table>
    <Table ID="R" Name="Ref">${field('I', 'D')}${field('J', 'E')}${key('r', 'FK', ['J', 'I'])}</Table>
    <Table ID="S" Name="Subtype">${field('K', 'D')}${field('L', 'E')}${key('s', 'SK', ['L', 'K'])}</Table>
    </System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'composite.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('複合関連');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: '複合関連', level: 1 })).toBeVisible();
  const originalTables = (await state(page)).tables;
  await page.getByRole('button', { name: 'Fit View' }).click();
  await link(page, 'C', 'P');
  await page.getByLabel('起点キー').selectOption('bad');
  await page.getByLabel('関連先キー').selectOption('p');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('データタイプ');
  await expect(page.getByRole('button', { name: '関連を追加', exact: true })).toBeDisabled();
  await page.getByLabel('起点キー').selectOption('f');
  await expect(page.getByRole('status')).toContainText('親子 (FAMILY): P → C: A → X, B → Y');
  await page.getByRole('button', { name: '関連を追加', exact: true }).click();
  await expect(page.locator('.model-relation-terminal.target[data-shape="many"]')).toHaveCount(1);
  const midpoint = await page
    .locator('.react-flow__edge-interaction')
    .first()
    .evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path.getPointAtLength(path.getTotalLength() / 2);
      const screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM()!);
      return { x: screen.x, y: screen.y };
    });
  await page.mouse.click(midpoint.x, midpoint.y);
  await expect(page.getByRole('region', { name: '選択した関連' })).toContainText('親子 (FAMILY)');
  await link(page, 'R', 'P');
  await page.getByLabel('起点キー').selectOption('r');
  await page.getByLabel('関連先キー').selectOption('p');
  await expect(page.getByRole('status')).toContainText('参照 (REFFER): P → R: A → I, B → J');
  await page.getByRole('button', { name: '関連を追加', exact: true }).click();
  await expect(page.locator('.model-relation-terminal.target[data-shape="broken"]')).toHaveCount(1);
  await link(page, 'P', 'S');
  await page.getByLabel('起点キー').selectOption('p');
  await page.getByLabel('関連先キー').selectOption('s');
  await page.getByRole('button', { name: '関連を追加', exact: true }).click();
  await expect(
    page.locator('.model-relation-terminal.target[data-shape="one"][data-cardinality="1"]'),
  ).toHaveCount(1);
  await expect(page.locator('.model-relation-terminal.source[data-cardinality="1"]')).toHaveCount(
    3,
  );
  await link(page, 'P', 'C');
  await page.getByLabel('起点キー').selectOption('p');
  await page.getByLabel('関連先キー').selectOption('f');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('既に存在');
  await expect(page.getByRole('button', { name: '関連を追加', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const saved = await state(page);
  expect(saved.relationships.map((relation: { type: string }) => relation.type)).toEqual([
    'FAMILY',
    'REFFER',
    'SUBTYPE',
  ]);
  expect(saved.tables).toEqual(originalTables);
  await reloadSettled(page);
  await page.setViewportSize({ width: 480, height: 720 });
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await page.getByLabel('関連定義を選ぶ').selectOption({ index: 1 });
  await expect(page.getByRole('region', { name: '選択した関連' })).toContainText(
    '始点 1 / 終点 多',
  );
  await page.getByRole('button', { name: '関連の端点を編集' }).click();
  await page.getByLabel('関連先キー').selectOption('s');
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('派生');
  await page.getByRole('button', { name: '関連の端点を確定' }).click();
  await expect(page.locator('.model-relation-terminal.target[data-shape="many"]')).toHaveCount(0);
  await expect(page.locator('.model-relation-terminal.target[data-shape="one"]')).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '関連を削除', exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  expect(
    (await state(page)).relationships.map((relation: { type: string }) => relation.type),
  ).toEqual(['REFFER', 'SUBTYPE']);
  await expect(page.getByRole('button', { name: '業務DBへ反映' })).toHaveCount(0);
});

test('inconsistent and incomplete native relationships stay visible and unchanged until explicit removal', async ({
  page,
}) => {
  const xml = `<System Name="Incomplete"><DataType ID="D" Name="D" BasicType="String" Length="10"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableKey ID="1" Type="SK"><TableKeyField FieldID="Y"/></TableKey></Table><Relationship ID="bad-type" Type="FAMILY" Table1ID="A" Table2ID="B" TableKey1ID="1" TableKey2ID="1" Extra="keep"/><Relationship ID="incomplete" Type="REFFER" Extra="unknown"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'incomplete.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('不完全な関連');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: '不完全な関連', level: 1 })).toBeVisible();
  const before = (await state(page)).relationships;
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.react-flow__edge')).toContainText('親子');
  await expect(page.locator('.model-relation-terminal.target')).toHaveAttribute(
    'data-cardinality',
    '?',
  );
  await page.getByLabel('関連定義を選ぶ').selectOption({ index: 1 });
  await expect(page.getByRole('region', { name: '選択した関連' }).getByRole('alert')).toContainText(
    '関連種別・方向',
  );
  await page.getByLabel('関連定義を選ぶ').selectOption({ index: 2 });
  await expect(page.getByRole('region', { name: '選択した関連' }).getByRole('alert')).toContainText(
    '未設定',
  );
  await page.locator('.react-flow__node[data-id="A"]').click();
  await page.getByLabel('テーブル名').fill('unrelated metadata');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  expect((await state(page)).relationships).toEqual(before);
  await page.getByLabel('関連定義を選ぶ').selectOption({ index: 2 });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '関連を削除', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  expect((await state(page)).relationships).toEqual([before[0]]);
});

test('M10-RV-03: native XML to Web JSON to a fresh project saves, reloads and exports all relationship types', async ({
  page,
}) => {
  const xml = `<System Name="JSON transfer"><DataType ID="D" Name="Identity" BasicType="String" Length="10"/><DataType ID="E" Name="Part" BasicType="String" Length="10"/>
    <Table ID="P" Name="Parent"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="p" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table>
    <Table ID="C" Name="Child"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableField ID="Z" Name="Z" DataTypeID="E"/><TableKey ID="s" Type="SK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="f" Type="PK"><TableKeyField FieldID="Z"/><TableKeyField FieldID="Y"/></TableKey><TableKey ID="r" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table>
    <Relationship ID="S" Type="SUBTYPE" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="s" Extra="keep"><Unknown Value="retained"/></Relationship>
    <Relationship ID="F" Type="FAMILY" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="f"/>
    <Relationship ID="R" Type="REFFER" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="r"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'transfer.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('M10 JSON source');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: 'M10 JSON source', level: 1 })).toBeVisible();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
  const stream = await (await pending).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const buffer = Buffer.concat(chunks);
  const exported = applicationSchema.parse(JSON.parse(buffer.toString()));
  const original = exported.documents[0]!;

  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('M10 JSON destination');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'M10 JSON destination', level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const api = `/api/projects/${projectId}/application`;
  const before = await (await page.request.get(api)).json();
  // A real tree proves only owner binding: it must not revive RV-01/RV-02 bypasses.
  for (const variant of ['wrong type', 'forged owner', 'duplicate owner']) {
    const candidate = structuredClone(exported);
    const doc = candidate.documents[0]!;
    if (variant === 'wrong type') doc.relationships[0]!.type = 'FAMILY';
    if (variant === 'forged owner') doc.relationships[0]!.sourceNodeId = 'forged-owner';
    if (variant === 'duplicate owner')
      doc.relationships.push({ ...structuredClone(doc.relationships[0]!), id: 'COPY' });
    const rejected = await page.request.put(api, {
      data: { revision: before.revision, definition: candidate },
    });
    expect(rejected.status()).toBe(422);
    expect(await (await page.request.get(api)).json()).toEqual(before);
  }
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'xtea-definition.json',
    mimeType: 'application/json',
    buffer,
  });
  await expect(page.getByRole('status')).toContainText('定義を読み込みました');
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  const reloaded = await state(page);
  expect(reloaded.relationships).toEqual(original.relationships);
  expect(reloaded.relationships.map((relation: { type: string }) => relation.type)).toEqual([
    'SUBTYPE',
    'FAMILY',
    'REFFER',
  ]);
  expect(reloaded.sourceTree).toBe(original.sourceTree);
  expect(exportNativeDefinitionsXml(reloaded)).toBe(exportNativeDefinitionsXml(original));
  const native = exportNativeDefinitionTree(reloaded).children.find(
    (node) => node.name === 'Relationship' && node.attributes.ID === 'S',
  )!;
  expect(native.attributes.Extra).toBe('keep');
  expect(native.children[0]!.attributes.Value).toBe('retained');
  expect((await (await page.request.get(api)).json()).activeDocument).toBeNull();
});

test('M10-RV-01 API: first normal PUT cannot bypass semantics with no mapping or claimed provenance', async ({
  request,
}) => {
  const created = await request.post('/api/projects', { data: { name: 'M10-RV-01 normal PUT' } });
  expect(created.status()).toBe(201);
  const { project } = await created.json();
  const api = `/api/projects/${project.id}/application`;
  const before = await (await request.get(api)).json();
  const doc = newDocument('design', 'REVIEW', 'New design');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D',
        name: 'Shared',
        type: 'VARCHAR',
        size: 10,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  doc.tables = ['A', 'B'].map((id) => ({
    ...newTable(id, id),
    fields: [{ ...newField('K', 'Key'), domainId: 'D', size: 10 }],
    keys: [{ type: 'PK', id: '1', fields: ['K'] }],
  }));
  for (const variant of [
    { type: 'FAMILY' },
    { type: 'FAMILY', sourceNodeId: 'forged-owner' },
    { type: 'SUBTYPE', sourceNodeId: 'forged-owner' },
  ]) {
    doc.relationships = [
      {
        id: 'R',
        from: 'A',
        to: 'B',
        attributes: { TableKey1ID: '1', TableKey2ID: '1' },
        ...variant,
      },
    ];
    const rejected = await request.put(api, {
      data: {
        revision: before.revision,
        definition: { ...before.definition, documents: [...before.definition.documents, doc] },
      },
    });
    expect(rejected.status()).toBe(422);
    expect(await (await request.get(api)).json()).toEqual(before);
  }
  doc.relationships = [
    {
      id: 'R',
      type: 'SUBTYPE',
      from: 'A',
      to: 'B',
      attributes: { TableKey1ID: '1', TableKey2ID: '1' },
    },
  ];
  const accepted = await request.put(api, {
    data: {
      revision: before.revision,
      definition: { ...before.definition, documents: [...before.definition.documents, doc] },
    },
  });
  expect(accepted.status()).toBe(200);
  expect((await accepted.json()).revision).toBe(before.revision + 1);
});

test('M10-RV-02 API: cloning a stored native owner rejects atomically, then the original endpoint remains editable', async ({
  request,
}) => {
  const xml = `<System Name="Native"><DataType ID="D" Name="Shared" BasicType="String" Length="10"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="2" Type="SK"><TableKeyField FieldID="Y"/></TableKey></Table><Relationship ID="R" Type="SUBTYPE" Table1ID="A" Table2ID="B" TableKey1ID="1" TableKey2ID="1" Extra="keep"/></System>`;
  const imported = await request.post('/api/imports', {
    data: {
      name: 'M10-RV-02 native owner',
      files: [{ name: 'native.xead', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(imported.status()).toBe(201);
  const { project } = await imported.json();
  const api = `/api/projects/${project.id}/application`;
  const initial = await (await request.get(api)).json();
  const persisted = await request.put(api, {
    data: { revision: initial.revision, definition: initial.definition },
  });
  expect(persisted.status()).toBe(200);
  const before = await (await request.get(api)).json();
  for (const key of ['1', '2']) {
    const duplicate = structuredClone(before.definition);
    const copy = structuredClone(duplicate.documents[0].relationships[0]);
    copy.id = 'COPY';
    copy.attributes.TableKey2ID = key;
    duplicate.documents[0].relationships.push(copy);
    const rejected = await request.put(api, {
      data: { revision: before.revision, definition: duplicate },
    });
    expect(rejected.status()).toBe(422);
    expect(await rejected.text()).toContain('識別情報');
    expect(await (await request.get(api)).json()).toEqual(before);
  }
  const edited = structuredClone(before.definition);
  edited.documents[0].relationships[0].attributes.TableKey2ID = '2';
  const accepted = await request.put(api, {
    data: { revision: before.revision, definition: edited },
  });
  expect(accepted.status()).toBe(200);
  const after = await (await request.get(api)).json();
  expect(after.revision).toBe(before.revision + 1);
  expect(after.definition.documents[0].relationships).toHaveLength(1);
  expect(after.definition.documents[0].relationships[0]).toMatchObject({
    sourceNodeId: before.definition.documents[0].relationships[0].sourceNodeId,
    attributes: { TableKey2ID: '2', Extra: 'keep' },
  });
});
