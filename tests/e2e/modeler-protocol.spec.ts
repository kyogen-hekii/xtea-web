import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function importProject(page: Page, xml: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'protocol.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('プロトコル試験');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '職種別担当業務' }).click();
}
async function importDesign(page: Page, xml: string) {
  await importProject(page, xml);
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /Role/ }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task/ })
    .click();
}
const xml =
  '<System><Role ID="R" Name="Role"/><Task ID="T" Name="Task" RoleID="R"><TaskAction SortKey="0030" IndentLevel="1" Label="child" ExecuteIf="condition" Descriptions="first#EOL#second"><TaskFunctionIO FunctionID="F" IOID="I" IOIDSeq="1" Operations="go" Custom="preserve"/></TaskAction><TaskAction SortKey="0010" IndentLevel="0" Label="root"/><TaskAction SortKey="0040" IndentLevel="0" Label="later"/></Task></System>';

test('imported ordered hierarchy edit, move, copy subtree, cancel, save and reload', async ({
  page,
}) => {
  await importDesign(page, xml);
  const protocol = page.getByRole('list', { name: 'プロトコル一覧' });
  await expect(protocol.locator('li')).toHaveCount(3);
  await expect(protocol.locator('li').first()).toContainText('root');
  await protocol.getByRole('button', { name: /child/ }).click();
  await expect(page.getByLabel('アクションDescriptions')).toHaveValue('first\nsecond');
  await expect(page.getByRole('status')).toContainText('機能・入出力関連');
  await page.getByLabel('アクションLabel').fill('discard');
  await page.getByRole('button', { name: 'アクションを取消' }).click();
  await expect(protocol).toContainText('child');
  await protocol.getByRole('button', { name: /child/ }).click();
  await page.getByLabel('アクションLabel').fill('updated child');
  await page.getByLabel('アクションExecuteIf').fill('when');
  await page.getByLabel('アクションDescriptions').fill('new\nlines');
  await page.getByRole('button', { name: 'アクションを確定' }).click();
  await protocol.getByRole('button', { name: /root/ }).click();
  await page.getByRole('button', { name: '下位もコピー' }).click();
  await page.getByRole('button', { name: /later/ }).click();
  await page.getByRole('button', { name: /選択アクションの子に貼り付け/ }).click();
  await expect(protocol.locator('li')).toHaveCount(5);
  await protocol
    .getByRole('button', { name: /updated child/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'アクションを左へ' }).click();
  await expect(protocol.locator('li').nth(1)).toContainText('updated child');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /Role/ }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task/ })
    .click();
  await expect(page.getByRole('list', { name: 'プロトコル一覧' }).locator('li')).toHaveCount(5);
  await page
    .getByRole('list', { name: 'プロトコル一覧' })
    .getByRole('button', { name: /updated child/ })
    .first()
    .click();
  await expect(page.getByLabel('アクションDescriptions')).toHaveValue('new\nlines');
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const application = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(application.definition.documents[0].sourceTree).toContain('Custom');
  expect(
    application.definition.documents[0].nativeDefinitions.entries.filter(
      (item: { kind: string }) => item.kind === 'TaskFunctionIO',
    ),
  ).toHaveLength(2);
});

test('single copy excludes descendants, retains IO and leaves source independent', async ({
  page,
}) => {
  await importDesign(page, xml);
  const list = page.getByRole('list', { name: 'プロトコル一覧' });
  await list.getByRole('button', { name: /child/ }).click();
  await page.getByRole('button', { name: '子を追加' }).click();
  await expect(list.locator('li')).toHaveCount(4);
  await list.getByRole('button', { name: /child/ }).click();
  await page.getByRole('button', { name: '単体をコピー' }).click();
  await page.getByRole('button', { name: 'アクションを取消' }).click();
  await page.getByRole('button', { name: /選択アクションの子に貼り付け/ }).click();
  await expect(list.locator('li')).toHaveCount(5);
  await expect(list.getByRole('button', { name: /child/ })).toHaveCount(2);
  await expect(list.getByRole('button', { name: /名称なし/ })).toHaveCount(1);
  await list.getByRole('button', { name: /child/ }).last().click();
  await expect(page.getByLabel('アクションDescriptions')).toHaveValue('first\nsecond');
  await expect(page.getByRole('status')).toContainText('機能・入出力関連 1 件');
  await page.getByLabel('アクションLabel').fill('copy only');
  await page.getByRole('button', { name: 'アクションを確定' }).click();
  await expect(list.getByRole('button', { name: /child/ })).toHaveCount(1);
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /Role/ }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task/ })
    .click();
  await expect(page.getByRole('list', { name: 'プロトコル一覧' }).locator('li')).toHaveCount(5);
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const application = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const entries = application.definition.documents[0].nativeDefinitions.entries;
  expect(entries.filter((item: { kind: string }) => item.kind === 'TaskFunctionIO')).toHaveLength(
    2,
  );
  expect(
    new Set(
      entries
        .filter((item: { kind: string }) => item.kind === 'TaskAction')
        .map((item: { id: string }) => item.id),
    ).size,
  ).toBe(5);
});

for (const { label, roles, reference, roleCount } of [
  { label: 'missing Role and RoleID', roles: '', reference: undefined, roleCount: 0 },
  {
    label: 'unresolved RoleID',
    roles: '<Role ID="R" Name="one"/>',
    reference: 'MISSING',
    roleCount: 1,
  },
  {
    label: 'ID-less Role and Task',
    roles: '<Role Name="ID-less"/>',
    reference: undefined,
    roleCount: 1,
  },
  {
    label: 'ambiguous Role ID',
    roles: '<Role ID="R" Name="one"/><Role ID="R" Name="two"/>',
    reference: 'R',
    roleCount: 2,
  },
]) {
  test(`protocol of ${label} remains selectable and editable by canonical Task without changing owner`, async ({
    page,
  }) => {
    await importProject(
      page,
      `<System>${roles}<Task ID="T" Name="Orphan"${reference === undefined ? '' : ` RoleID="${reference}"`}><TaskAction SortKey="0010" IndentLevel="0" Label="root"/></Task></System>`,
    );
    await expect(page.getByRole('status')).toContainText('参照先の職種が不明または曖昧');
    await page
      .getByRole('list', { name: '職種参照が不明・曖昧な担当業務一覧' })
      .getByRole('button', { name: /Orphan/ })
      .click();
    await expect(page.getByRole('list', { name: 'プロトコル一覧' })).toContainText('root');
    await expect(page.getByLabel('職種業務Name')).toHaveCount(0);
    await page
      .getByRole('list', { name: 'プロトコル一覧' })
      .getByRole('button', { name: /root/ })
      .click();
    await page.getByLabel('アクションLabel').fill('updated orphan');
    await page.getByRole('button', { name: 'アクションを確定' }).click();
    await page.getByRole('button', { name: '最上位アクションを追加' }).click();
    await expect(page.getByRole('list', { name: 'プロトコル一覧' }).locator('li')).toHaveCount(2);
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '設計を保存' }).click();
    await reloadSettled(page);
    await page.getByRole('button', { name: '職種別担当業務' }).click();
    await page
      .getByRole('list', { name: '職種参照が不明・曖昧な担当業務一覧' })
      .getByRole('button', { name: /Orphan/ })
      .click();
    await expect(page.getByRole('list', { name: 'プロトコル一覧' })).toContainText(
      'updated orphan',
    );
    const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
    const application = await (await page.request.get(`/api/projects/${id}/application`)).json();
    const entries = application.definition.documents[0].nativeDefinitions.entries;
    expect(entries.filter((entry: { kind: string }) => entry.kind === 'Role')).toHaveLength(
      roleCount,
    );
    expect(entries.find((entry: { kind: string }) => entry.kind === 'Task').attributes.RoleID).toBe(
      reference,
    );
  });
}

test('invalid indentation remains visible and operations blocked at narrow viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await importDesign(page, xml.replace('IndentLevel="1"', 'IndentLevel="4"'));
  await expect(page.getByRole('list', { name: 'プロトコル一覧' }).locator('li')).toHaveCount(3);
  await expect(page.getByRole('status')).toContainText('IndentLevel');
  await expect(page.getByRole('button', { name: '最上位アクションを追加' })).toBeDisabled();
  await page
    .getByRole('list', { name: 'プロトコル一覧' })
    .getByRole('button', { name: /root/ })
    .click();
  await expect(page.getByRole('button', { name: 'アクションを確定' })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: '職種別担当業務' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
