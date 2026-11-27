import { expect, test, type Page } from './support/owner-test';
import { compositeConditionRepairXml } from '../fixtures/modeler-condition-repair';
import { chooseFiles, reloadSettled, settled } from './support/settle';

const xml = `<System Name="Conditions"><DataType ID="D" Name="Shared" BasicType="String" Length="10"/><DataType ID="E" Name="Sequence" BasicType="Integer" Length="5"/><Table ID="A" Name="Origin"><TableField ID="X" Name="X" DataTypeID="D" NotNull="true"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="Destination"><TableField ID="Y" Name="Y" DataTypeID="D" NotNull="false"/><TableField ID="Z" Name="Z" DataTypeID="E" NotNull="true"/><TableKey ID="1" Type="SK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="2" Type="FK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="3" Type="PK"><TableKeyField FieldID="Y"/><TableKeyField FieldID="Z"/></TableKey></Table><Relationship ID="S" Type="SUBTYPE" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="1" ExistWhen1="original-1" ExistWhen2="original-2" Extra="keep"/><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="2" ExistWhen1="" ExistWhen2="" Extra="keep"/><Relationship ID="F" Type="FAMILY" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="3" ExistWhen1="" ExistWhen2="" Extra="keep"/></System>`;
async function importModel(page: Page, content = xml) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'conditions.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(content),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('条件の設計');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: '条件の設計', level: 1 })).toBeVisible();
}
async function state(page: Page) {
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  return await (await page.request.get(`/api/projects/${id}/application`)).json();
}
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}

test('imported types: both endpoints, nullability, opaque text, cancel/save/reload and narrow condition UI', async ({
  page,
}) => {
  await importModel(page);
  const before = await state(page);
  await expect(page.locator('.react-flow__edge').filter({ hasText: '条件あり' })).toHaveCount(1);
  await page.setViewportSize({ width: 620, height: 760 });
  await page.getByRole('button', { name: '関連の存在条件', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '関連の存在条件' });
  await expect(dialog.getByLabel('ExistWhen1', { exact: true })).toHaveValue('original-1');
  await expect(dialog.getByLabel('ExistWhen2', { exact: true })).toHaveValue('original-2');
  await dialog.getByLabel('ExistWhen1', { exact: true }).fill('discard');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  expect((await state(page)).definition).toEqual(before.definition);
  for (const [index, type] of ['SUBTYPE', 'REFFER', 'FAMILY'].entries()) {
    await page.getByRole('button', { name: '関連の存在条件', exact: true }).click();
    await dialog.getByLabel('条件を編集する関連').selectOption(String(index));
    await expect(dialog).toContainText(type);
    const opaque = `条件-${type} <script>window.conditionExecuted=true</script>`;
    await dialog.getByLabel('ExistWhen1', { exact: true }).fill(opaque);
    await dialog.getByLabel('ExistWhen2', { exact: true }).fill(`reverse-${type}`);
    const endpoints = dialog.getByRole('list', { name: '端点の存在状態' });
    await expect(endpoints).toContainText('端点1 (A): 任意・条件あり / 相手キーNULL可: はい');
    await expect(endpoints).toContainText('端点2 (B): 任意・条件あり / 相手キーNULL可: いいえ');
    const bounds = await dialog.boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(620);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await dialog.getByRole('button', { name: '条件を適用' }).click();
    await expect(page.locator('.react-flow__edge').filter({ hasText: '条件あり' })).toHaveCount(
      index + 1,
    );
    await save(page);
  }
  expect(
    await page.evaluate(
      () => (window as unknown as { conditionExecuted?: boolean }).conditionExecuted,
    ),
  ).toBeUndefined();
  await reloadSettled(page);
  const after = await state(page);
  const doc = after.definition.documents[0];
  expect(
    doc.relationships.map(
      (relation: { attributes: Record<string, string> }) => relation.attributes,
    ),
  ).toEqual(
    ['SUBTYPE', 'REFFER', 'FAMILY'].map((type, index) => ({
      ...before.definition.documents[0].relationships[index].attributes,
      ExistWhen1: `条件-${type} <script>window.conditionExecuted=true</script>`,
      ExistWhen2: `reverse-${type}`,
    })),
  );
  await page.getByRole('button', { name: '関連の存在条件', exact: true }).click();
  await dialog.getByLabel('ExistWhen1', { exact: true }).fill('');
  await dialog.getByLabel('ExistWhen2', { exact: true }).fill('');
  await expect(dialog.getByRole('list', { name: '端点の存在状態' })).toContainText(
    '端点1 (A): 任意・条件なし',
  );
  await expect(dialog.getByRole('list', { name: '端点の存在状態' })).toContainText(
    '端点2 (B): 必須・条件なし',
  );
  await dialog.getByRole('button', { name: '条件を適用' }).click();
  await save(page);
  await reloadSettled(page);
  expect((await state(page)).definition.documents[0].relationships[0].attributes).toMatchObject({
    ExistWhen1: '',
    ExistWhen2: '',
    Extra: 'keep',
  });
});

test('invalid import diagnostics are actionable, retained and failed API save is atomic', async ({
  page,
}) => {
  await importModel(
    page,
    xml.replace(
      'TableKey2ID="1" ExistWhen1="original-1"',
      'TableKey2ID="missing" ExistWhen1="original-1"',
    ),
  );
  const before = await state(page);
  await page.getByRole('button', { name: '関連の存在条件', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '関連の存在条件' });
  await expect(dialog.getByRole('alert')).toContainText('端点キー');
  await expect(dialog.getByRole('list', { name: '端点の存在状態' })).toContainText(
    '相手キーNULL可: 未解決',
  );
  await dialog.getByLabel('ExistWhen1', { exact: true }).fill('retained-invalid');
  await dialog.getByRole('button', { name: '条件を適用' }).click();
  await save(page);
  const saved = await state(page);
  expect(saved.definition.documents[0].relationships[0].attributes.TableKey2ID).toBe('missing');
  const invalid = structuredClone(saved.definition);
  invalid.documents[0].relationships[1].type = 'FAMILY';
  invalid.documents[0].relationships[1].attributes.ExistWhen1 = 'failed';
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const response = await page.request.put(`/api/projects/${id}/application`, {
    data: { revision: saved.revision, definition: invalid },
  });
  expect(response.status()).toBe(422);
  expect((await state(page)).definition).toEqual(saved.definition);
  expect(saved.definition.documents[0].tables).toEqual(before.definition.documents[0].tables);
});

test('RV-M11-01: field selector repairs composite import in stages and refuses defect transfer', async ({
  page,
}) => {
  await importModel(page, compositeConditionRepairXml);
  const initial = await state(page);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const swapped = structuredClone(initial.definition);
  swapped.documents[0].tables[1].fields[0].domainId = 'E2';
  swapped.documents[0].tables[1].fields[1].domainId = 'E1';
  expect(
    (
      await page.request.put(`/api/projects/${projectId}/application`, {
        data: { revision: initial.revision, definition: swapped },
      })
    ).status(),
  ).toBe(422);
  expect(await state(page)).toEqual(initial);
  await page.locator('.table-selector button').filter({ hasText: 'Child' }).click();
  for (const id of ['Y', 'W']) {
    const field = page
      .locator('.table-editor .field-definition')
      .filter({ has: page.locator('summary strong', { hasText: new RegExp(`^${id}$`) }) });
    await field.locator('summary').click();
  }
  await page.getByLabel('Y の共有データタイプ').selectOption('D1');
  await expect(page.getByLabel('Y の共有データタイプ')).toHaveValue('D1');
  await save(page);
  await reloadSettled(page);
  const partial = await state(page);
  expect(
    partial.definition.documents[0].tables[1].fields.map(
      (field: { domainId: string }) => field.domainId,
    ),
  ).toEqual(['D1', 'E2']);
  expect(
    partial.issues.some(
      (issue: { target: string; severity: string }) =>
        issue.target === 'R' && issue.severity === 'error',
    ),
  ).toBe(true);
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const transferred = structuredClone(partial.definition);
  transferred.documents[0].tables[1].fields[0].domainId = 'E1';
  transferred.documents[0].tables[1].fields[1].domainId = 'D2';
  expect(
    (
      await page.request.put(`/api/projects/${id}/application`, {
        data: { revision: partial.revision, definition: transferred },
      })
    ).status(),
  ).toBe(422);
  expect(await state(page)).toEqual(partial);
  await page.locator('.table-selector button').filter({ hasText: 'Child' }).click();
  const w = page
    .locator('.table-editor .field-definition')
    .filter({ has: page.locator('summary strong', { hasText: /^W$/ }) });
  await w.locator('summary').click();
  await page.getByLabel('W の共有データタイプ').selectOption('D2');
  await expect(page.getByLabel('W の共有データタイプ')).toHaveValue('D2');
  await save(page);
  await reloadSettled(page);
  const repaired = await state(page);
  expect(
    repaired.issues.filter((issue: { severity: string }) => issue.severity === 'error'),
  ).toEqual([]);
  expect(repaired.definition.documents[0].relationships).toEqual(
    partial.definition.documents[0].relationships,
  );
});

for (const mode of ['existing', 'creation'])
  test(`RV-M11-02: 128-character ASCII IDs fit narrow ${mode} condition form`, async ({ page }) => {
    const from = 'A'.repeat(128),
      to = 'B'.repeat(128);
    let content = xml.replaceAll('ID="A"', `ID="${from}"`).replaceAll('ID="B"', `ID="${to}"`);
    if (mode === 'creation') content = content.replace(/<Relationship[^>]*\/>/g, '');
    await page.setViewportSize({ width: 1280, height: 820 });
    await importModel(page, content);
    if (mode === 'existing')
      await page.getByRole('button', { name: '関連の存在条件', exact: true }).click();
    else {
      await page.getByRole('button', { name: 'Fit View' }).click();
      await page
        .locator(`.react-flow__node[data-id="${from}"] .react-flow__handle-right`)
        .dragTo(page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle-left`));
      await page.getByLabel('起点キー').selectOption('1');
      await page.getByLabel('関連先キー').selectOption('1');
    }
    await page.setViewportSize({ width: 620, height: 760 });
    const dialog = page.getByRole('dialog', {
      name: mode === 'existing' ? '関連の存在条件' : 'テーブルの関連を追加',
    });
    await expect(dialog.getByLabel('ExistWhen1', { exact: true })).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const dialogBox = (await dialog.boundingBox())!;
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(620);
    for (const input of await dialog.locator('textarea').all()) {
      const box = (await input.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(dialogBox.x);
      expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
    }
    await dialog.getByLabel('ExistWhen1', { exact: true }).fill('fits-1');
    await dialog.getByLabel('ExistWhen2', { exact: true }).fill('fits-2');
    await dialog
      .getByRole('button', { name: mode === 'existing' ? '条件を適用' : '関連を追加', exact: true })
      .click();
    await save(page);
    expect((await state(page)).definition.documents[0].relationships[0].attributes).toMatchObject({
      ExistWhen1: 'fits-1',
      ExistWhen2: 'fits-2',
    });
  });

test('new design relationships use the same two native condition fields at creation', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('新規存在条件');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプ名').fill('共有識別型');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'テーブルを追加' }).click();
    await page.locator('.table-editor .field-definition > summary').first().click();
    await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  }
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page
    .locator('.react-flow__node[data-id="TABLE_1"] .react-flow__handle-right')
    .dragTo(page.locator('.react-flow__node[data-id="TABLE_2"] .react-flow__handle-left'));
  const dialog = page.getByRole('dialog', { name: 'テーブルの関連を追加' });
  await dialog.getByLabel('起点キー').selectOption('1');
  await dialog.getByLabel('関連先キー').selectOption('1');
  await dialog.getByLabel('ExistWhen1', { exact: true }).fill('new-forward');
  await dialog.getByLabel('ExistWhen2', { exact: true }).fill('new-reverse');
  await dialog.getByRole('button', { name: '関連を追加' }).click();
  await save(page);
  await reloadSettled(page);
  const document = (await state(page)).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  expect(document.relationships[0].attributes).toMatchObject({
    ExistWhen1: 'new-forward',
    ExistWhen2: 'new-reverse',
  });
});
