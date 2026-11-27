import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function create(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('分類モデル');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
}
const kinds = [
  ['Department', '部門'],
  ['TaskType', '業務タイプ'],
  ['TableType', 'テーブルタイプ'],
  ['FunctionType', '設計機能タイプ'],
] as const;
const project = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;

test('new design: all four dictionaries, draft/cancel, order, invalid ID, delete, save/reload and narrow viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await create(page);
  for (const [kind, label] of kinds) {
    await page.getByLabel('分類を選択').selectOption(kind);
    await page.getByRole('button', { name: `${label}を追加` }).click();
    await page.getByLabel('分類Name').fill(`${label}のテスト`);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('list', { name: `${label}一覧` }).locator('li')).toHaveCount(0);
    await page.getByRole('button', { name: `${label}を追加` }).click();
    await page.getByLabel('分類Name').fill(label);
    await page.getByRole('button', { name: '分類を確定' }).click();
    await page.getByRole('button', { name: `${label}を追加` }).click();
    await page.getByLabel('分類ID').fill('2');
    await page.getByRole('button', { name: '分類を確定' }).click();
    await page.getByRole('button', { name: '2 を上へ' }).click();
    await expect(
      page
        .getByRole('list', { name: `${label}一覧` })
        .locator('li')
        .first(),
    ).toContainText('(2)');
    if (kind === 'Department') {
      await expect(page.getByLabel('分類SortKey')).toHaveValue('00000010');
      await page.getByLabel('分類Name').fill('移動後の部門');
      await page.getByRole('button', { name: '分類を確定' }).click();
      await expect(
        page
          .getByRole('list', { name: `${label}一覧` })
          .locator('li')
          .first(),
      ).toContainText('移動後の部門');
    }
    await page.getByLabel('分類ID').fill('1');
    await page.getByRole('button', { name: '分類を確定' }).click();
    await expect(page.getByRole('alert')).toContainText('同じID');
    await page.getByLabel('分類ID').fill('bad id');
    await page.getByRole('button', { name: '分類を確定' }).click();
    await expect(page.getByRole('alert')).toContainText('ID は');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    if (kind !== 'Department') {
      await page
        .getByRole('list', { name: `${label}一覧` })
        .getByRole('button', { name: '削除' })
        .first()
        .click();
      await expect(page.getByRole('list', { name: `${label}一覧` }).locator('li')).toHaveCount(1);
    }
  }
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const entries = state.definition.documents.find((doc: { kind: string }) => doc.kind === 'design')
    .nativeDefinitions.entries;
  for (const [kind] of kinds)
    expect(entries.filter((entry: { kind: string }) => entry.kind === kind)).toHaveLength(
      kind === 'Department' ? 2 : 1,
    );
  const departments = entries.filter((entry: { kind: string }) => entry.kind === 'Department');
  expect(
    departments.map((entry: { attributes: { ID: string; SortKey: string } }) => [
      entry.attributes.ID,
      entry.attributes.SortKey,
    ]),
  ).toEqual([
    ['2', '00000010'],
    ['1', '00000020'],
  ]);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '分類辞書' }).click();
  await expect(page.getByRole('list', { name: '部門一覧' }).locator('li').first()).toContainText(
    '移動後の部門 (2)',
  );
});

test('four imported descriptions display newlines and save native #EOL# across reload', async ({
  page,
}) => {
  const xml = `<System Name="Multiline"><Department ID="1" Name="Dept" Descriptions="前半#EOL#後半" Future="keep"/><TaskType ID="1" Name="Task" Descriptions="前半#EOL#後半"/><TableType ID="1" Name="Table" Descriptions="前半#EOL#後半"/><FunctionType ID="1" Name="Function" Descriptions="前半#EOL#後半"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'multiline.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('分類改行');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  for (const [kind, label] of kinds) {
    await page.getByLabel('分類を選択').selectOption(kind);
    await page
      .getByRole('list', { name: `${label}一覧` })
      .getByRole('button', { name: /\(1\)/ })
      .click();
    await expect(page.getByLabel('分類Descriptions')).toHaveValue('前半\n後半');
    await page.getByLabel('分類Descriptions').fill(`${label}\n中間\n末尾`);
    await page.getByRole('button', { name: '分類を確定' }).click();
  }
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const doc = state.definition.documents.find((entry: { kind: string }) => entry.kind === 'design');
  for (const [kind, label] of kinds) {
    const entry = doc.nativeDefinitions.entries.find(
      (item: { kind: string }) => item.kind === kind,
    );
    expect(entry.attributes.Descriptions).toBe(`${label}#EOL#中間#EOL#末尾`);
  }
  expect(doc.sourceTree).toContain('Future');
  await page.getByRole('button', { name: '分類辞書' }).click();
  for (const [kind, label] of kinds) {
    await page.getByLabel('分類を選択').selectOption(kind);
    await page
      .getByRole('list', { name: `${label}一覧` })
      .getByRole('button', { name: /\(1\)/ })
      .click();
    await expect(page.getByLabel('分類Descriptions')).toHaveValue(`${label}\n中間\n末尾`);
  }
});

test('where-used opens exact role, task and design function inspector; direct edits survive save/reload with duplicate business IDs', async ({
  page,
}) => {
  const xml = `<System Name="Navigation"><Department ID="1" Name="Dept A"/><Department ID="2" Name="Dept B"/><TaskType ID="1" Name="Task A"/><TaskType ID="2" Name="Task B"/><FunctionType ID="1" Name="Fn A"/><FunctionType ID="2" Name="Fn B"/><Role ID="R" Name="Role Left" DepartmentID="1"/><Role ID="R" Name="Role Right" DepartmentID="1"/><Role ID="P" Name="Parent" DepartmentID="2"/><Task ID="T" Name="Task Left" RoleID="P" TaskTypeID="1"/><Task ID="T" Name="Task Right" RoleID="P" TaskTypeID="1"/><Function ID="F" Name="Fn Left" FunctionTypeID="1"/><Function ID="F" Name="Fn Right" FunctionTypeID="1"/><Function ID="U" Name="Fn Unique" FunctionTypeID="1"/><Container><Role ID="S" Name="Source only" DepartmentID="1"/></Container></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'navigation.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('分類の移動');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page
    .getByRole('list', { name: '部門一覧' })
    .getByRole('button', { name: 'Dept A (1)' })
    .click();
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText('使用箇所 (3)');
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText(
    'Source only (元定義・読取専用)',
  );
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: 'Role Right (Role)' })
    .click();
  await expect(page.getByRole('dialog', { name: '職種別担当業務' })).toBeVisible();
  await expect(page.getByLabel('職種業務Name')).toHaveValue('Role Right');
  await page.getByLabel('職種業務の関連先').selectOption('2');
  await page.getByLabel('職種業務Name').fill('Role Right edited');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();

  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('TaskType');
  await page
    .getByRole('list', { name: '業務タイプ一覧' })
    .getByRole('button', { name: 'Task A (1)' })
    .click();
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: 'Task Right (Task)' })
    .click();
  await expect(page.getByRole('dialog', { name: '職種別担当業務' })).toBeVisible();
  await expect(page.getByLabel('職種業務Name')).toHaveValue('Task Right');
  await page.getByLabel('職種業務の関連先').selectOption('2');
  await page.getByLabel('職種業務Name').fill('Task Right edited');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();

  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('FunctionType');
  await page
    .getByRole('list', { name: '設計機能タイプ一覧' })
    .getByRole('button', { name: 'Fn A (1)' })
    .click();
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: 'Fn Right (Function)' })
    .click();
  await expect(page.getByRole('dialog', { name: '設計機能' })).toBeVisible();
  await expect(page.getByLabel('設計機能名')).toHaveValue('Fn Right');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('FunctionType');
  await page.getByLabel('分類の参照元').selectOption({ label: 'Fn Right (F)' });
  await page.getByLabel('分類の割当先').selectOption('2');
  await page
    .getByRole('list', { name: '設計機能タイプ一覧' })
    .getByRole('button', { name: 'Fn A (1)' })
    .click();
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: 'Fn Unique (Function)' })
    .click();
  await expect(page.getByLabel('設計機能名')).toHaveValue('Fn Unique');
  await page.getByLabel('設計機能タイプ').selectOption('2');
  await page.getByLabel('設計機能名').fill('Fn Unique edited');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const id = project(page);
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = state.definition.documents.find((entry: { kind: string }) => entry.kind === 'design');
  const owners = doc.nativeDefinitions.entries;
  expect(
    owners
      .filter((entry: { kind: string }) => entry.kind === 'Role')
      .map((entry: { attributes: { Name: string; DepartmentID: string } }) => [
        entry.attributes.Name,
        entry.attributes.DepartmentID,
      ]),
  ).toEqual([
    ['Role Left', '1'],
    ['Role Right edited', '2'],
    ['Parent', '2'],
  ]);
  expect(
    owners
      .filter((entry: { kind: string }) => entry.kind === 'Task')
      .map((entry: { attributes: { Name: string; TaskTypeID: string } }) => [
        entry.attributes.Name,
        entry.attributes.TaskTypeID,
      ]),
  ).toEqual([
    ['Task Left', '1'],
    ['Task Right edited', '2'],
  ]);
  expect(
    doc.functions.map((entry: { name: string; attributes: { FunctionTypeID: string } }) => [
      entry.name,
      entry.attributes.FunctionTypeID,
    ]),
  ).toEqual([
    ['Fn Left', '1'],
    ['Fn Right', '2'],
    ['Fn Unique edited', '2'],
  ]);
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page
    .getByRole('list', { name: '部門一覧' })
    .getByRole('button', { name: 'Dept A (1)' })
    .click();
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText(
    'Source only (元定義・読取専用)',
  );
  await expect(page.getByRole('region', { name: '分類の使用箇所' })).not.toContainText(
    'Role Right edited',
  );
});

test('import: each used entry and source metadata, rename propagation, usage navigation, delete safety, busy and stale saves', async ({
  page,
}) => {
  const xml = `<System Name="Classifications"><Department ID="1" Name="Dept" Other="keep"/><TaskType ID="1" Name="Task"/><TableType ID="1" Name="Table"/><FunctionType ID="1" Name="Function"/><Role ID="R" Name="role" DepartmentID="1"/><Task ID="K" Name="task" TaskTypeID="1"/><Table ID="T" Name="table" TableTypeID="1"/><Function ID="F" Name="function" FunctionTypeID="1"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'class.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('分類取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  for (const [kind, label] of kinds) {
    await page.getByLabel('分類を選択').selectOption(kind);
    await page
      .getByRole('list', { name: `${label}一覧` })
      .getByRole('button', { name: /\(1\)/ })
      .click();
    await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText(
      '使用箇所 (1)',
    );
    await expect(
      page.getByRole('list', { name: `${label}一覧` }).getByRole('button', { name: '削除' }),
    ).toBeDisabled();
    await page.getByLabel('分類ID').fill(kind + '_NEW');
    await page.getByRole('button', { name: '分類を確定' }).click();
    await expect(page.getByRole('region', { name: '分類の使用箇所' })).toContainText(
      '使用箇所 (1)',
    );
  }
  await page.getByLabel('分類を選択').selectOption('TableType');
  await page
    .getByRole('list', { name: 'テーブルタイプ一覧' })
    .getByRole('button', { name: 'Table (TableType_NEW)', exact: true })
    .click();
  await page
    .getByRole('region', { name: '分類の使用箇所' })
    .getByRole('button', { name: /table \(Table\)/ })
    .click();
  await expect(
    page.locator('.modeler-inspector').getByRole('textbox', { name: 'テーブル名' }),
  ).toHaveValue('table');
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('Department');
  await page.getByRole('list', { name: '部門一覧' }).getByRole('button', { name: /Dept/ }).click();
  await page.getByLabel('分類の参照元').selectOption({ index: 1 });
  await expect(page.getByLabel('分類の割当先')).toHaveValue('Department_NEW');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const id = project(page);
  await page.route(`**/api/projects/${id}/application`, async (route) => {
    if (route.request().method() === 'PUT')
      await new Promise((resolve) => setTimeout(resolve, 550));
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('button', { name: '分類辞書' })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = state.definition.documents[0];
  expect(
    doc.nativeDefinitions.entries.find((entry: { kind: string }) => entry.kind === 'Department')
      .attributes,
  ).toMatchObject({ ID: 'Department_NEW' });
  expect(doc.tables[0].attributes.TableTypeID).toBe('TableType_NEW');
  expect(doc.functions[0].attributes.FunctionTypeID).toBe('FunctionType_NEW');
  expect(doc.sourceTree).toContain('Other');
  const stale = await page.request.put(`/api/projects/${id}/application`, {
    data: { revision: state.revision - 1, definition: state.definition },
  });
  expect(stale.ok()).toBe(false);
  expect((await (await page.request.get(`/api/projects/${id}/application`)).json()).revision).toBe(
    state.revision,
  );
  await reloadSettled(page);
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption('Department');
  await expect(page.getByRole('list', { name: '部門一覧' })).toContainText('Department_NEW');
  expect(state.activeRevision).toBeNull();
});
