import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function create(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('職種と担当業務');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
}
async function classification(page: Page, kind: string, name: string) {
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByLabel('分類を選択').selectOption(kind);
  await page.getByRole('button', { name: `${name}を追加` }).click();
  await page.getByRole('button', { name: '分類を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
}

test('native: association, cancel, editing, ordering, deletion safety and reload', async ({
  page,
}) => {
  await create(page);
  await classification(page, 'Department', '部門');
  await classification(page, 'TaskType', '業務タイプ');
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('button', { name: '職種を追加' }).click();
  await page.getByLabel('職種業務Name').fill('取り消す職種');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('list', { name: '職種一覧' }).locator('li')).toHaveCount(0);
  await page.getByRole('button', { name: '職種を追加' }).click();
  await page.getByLabel('職種業務Name').fill('受付');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page.getByRole('button', { name: '担当業務を追加' }).click();
  await page.getByLabel('職種業務Name').fill('確認');
  await page.getByLabel('業務イベント').fill('依頼<EOL>受信');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await expect(page.getByRole('list', { name: '担当業務一覧' })).toContainText('確認');
  await page.getByRole('button', { name: '担当業務を追加' }).click();
  await page.getByLabel('職種業務Name').fill('完了');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page.getByRole('button', { name: '2 業務を上へ' }).click();
  await expect(
    page.getByRole('list', { name: '担当業務一覧' }).locator('li').first(),
  ).toContainText('完了');
  await page.getByRole('button', { name: '職種を削除' }).click();
  await expect(page.getByRole('alert')).toContainText('担当業務');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page
    .getByRole('list', { name: '職種一覧' })
    .getByRole('button', { name: /受付/ })
    .click();
  await expect(
    page.getByRole('list', { name: '担当業務一覧' }).locator('li').first(),
  ).toContainText('完了');
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /確認/ })
    .click();
  await expect(page.getByLabel('業務イベント')).toHaveValue('依頼<EOL>受信');
  await page.getByRole('button', { name: '担当業務を削除' }).first().click();
  await page.getByRole('button', { name: '担当業務を削除' }).click();
  await page.getByRole('button', { name: '職種を削除' }).click();
  await expect(page.getByRole('list', { name: '職種一覧' }).locator('li')).toHaveCount(0);
});

test('moving either selected owner then editing does not restore old SortKey after save/reload', async ({
  page,
}) => {
  await create(page);
  await classification(page, 'Department', '部門');
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  for (const name of ['First', 'Second']) {
    await page.getByRole('button', { name: '職種を追加' }).click();
    await page.getByLabel('職種業務Name').fill(name);
    await page.getByRole('button', { name: '職種業務を確定' }).click();
  }
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /First/ }).click();
  await page.getByRole('button', { name: '1 職種を下へ' }).click();
  await page.getByLabel('職種業務Name').fill('First updated');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await expect(page.getByRole('list', { name: '職種一覧' }).locator('li').first()).toContainText(
    'Second',
  );
  for (const name of ['Task A', 'Task B']) {
    await page.getByRole('button', { name: '担当業務を追加' }).click();
    await page.getByLabel('職種業務Name').fill(name);
    await page.getByRole('button', { name: '職種業務を確定' }).click();
  }
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /Task A/ })
    .click();
  await page.getByRole('button', { name: '1 業務を下へ' }).click();
  await page.getByLabel('職種業務Name').fill('Task A updated');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await expect(
    page.getByRole('list', { name: '担当業務一覧' }).locator('li').first(),
  ).toContainText('Task B');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await expect(page.getByRole('list', { name: '職種一覧' }).locator('li').first()).toContainText(
    'Second',
  );
  await page
    .getByRole('list', { name: '職種一覧' })
    .getByRole('button', { name: /First updated/ })
    .click();
  await expect(
    page.getByRole('list', { name: '担当業務一覧' }).locator('li').first(),
  ).toContainText('Task B');
  await expect(page.getByRole('list', { name: '担当業務一覧' }).locator('li').nth(1)).toContainText(
    'Task A updated',
  );
});

test('imported roles/tasks share editor; reference changes and protocol survive save', async ({
  page,
}) => {
  const xml =
    '<System Name="s"><Department ID="D"/><TaskType ID="T"/><Role ID="R" Name="original" DepartmentID="D" Descriptions="r1#EOL#r2" Custom="retained"/><Task ID="X" Name="imported" RoleID="R" TaskTypeID="T" Descriptions="t1#EOL#t2" Event="a&lt;EOL&gt;b"><TaskAction Label="act" IndentLevel="0" SortKey="0100"><TaskFunctionIO FunctionID="F" IOID="I" IOIDSeq="1" Operations="go"/></TaskAction></Task></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'roles.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('職種取り込み');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page
    .getByRole('list', { name: '職種一覧' })
    .getByRole('button', { name: /original/ })
    .click();
  await expect(page.getByLabel('職種業務の説明')).toHaveValue('r1\nr2');
  await page.getByLabel('職種業務の説明').fill('role new\nrole end');
  await page.getByLabel('職種業務ID').fill('NEW');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /imported/ })
    .click();
  await expect(page.getByLabel('業務イベント')).toHaveValue('a<EOL>b');
  await expect(page.getByLabel('職種業務の説明')).toHaveValue('t1\nt2');
  await page.getByLabel('職種業務の説明').fill('task new\ntask end');
  await page.getByLabel('職種業務Name').fill('updated');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '分類辞書' }).click();
  await page.getByRole('list', { name: '部門一覧' }).getByRole('button', { name: /\(D\)/ }).click();
  await page.getByLabel('分類ID').fill('DEPT_NEW');
  await page.getByRole('button', { name: '分類を確定' }).click();
  await page.getByLabel('分類を選択').selectOption('TaskType');
  await page
    .getByRole('list', { name: '業務タイプ一覧' })
    .getByRole('button', { name: /\(T\)/ })
    .click();
  await page.getByLabel('分類ID').fill('TYPE_NEW');
  await page.getByRole('button', { name: '分類を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page
    .getByRole('list', { name: '職種一覧' })
    .getByRole('button', { name: /original/ })
    .click();
  await expect(page.getByLabel('職種業務の関連先')).toHaveValue('DEPT_NEW');
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /updated/ })
    .click();
  await expect(page.getByLabel('職種業務の関連先')).toHaveValue('TYPE_NEW');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await expect(page.getByRole('list', { name: '職種一覧' })).toContainText('NEW');
  await page
    .getByRole('list', { name: '職種一覧' })
    .getByRole('button', { name: /original/ })
    .click();
  await expect(page.getByLabel('職種業務の説明')).toHaveValue('role new\nrole end');
  await expect(page.getByRole('list', { name: '担当業務一覧' })).toContainText('updated');
  await page
    .getByRole('list', { name: '担当業務一覧' })
    .getByRole('button', { name: /updated/ })
    .click();
  await expect(page.getByLabel('職種業務の説明')).toHaveValue('task new\ntask end');
  await expect(page.getByLabel('業務イベント')).toHaveValue('a<EOL>b');
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const entries = state.definition.documents[0].nativeDefinitions.entries;
  expect(entries.find((item: { kind: string }) => item.kind === 'Task').attributes.RoleID).toBe(
    'NEW',
  );
  expect(
    entries.find((item: { kind: string }) => item.kind === 'Role').attributes.Descriptions,
  ).toBe('role new#EOL#role end');
  expect(
    entries.find((item: { kind: string }) => item.kind === 'Task').attributes.Descriptions,
  ).toBe('task new#EOL#task end');
  expect(entries.some((item: { kind: string }) => item.kind === 'TaskFunctionIO')).toBe(true);
  expect(state.definition.documents[0].sourceTree).toContain('retained');
});

test('unknown imported association remains visible and cannot be silently saved over', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'missing.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<System Name="s"><Department ID="D"/><Role ID="R" Name="old" DepartmentID="GONE"/></System>',
    ),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('欠落した部門');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '職種別担当業務' }).click();
  await page.getByRole('list', { name: '職種一覧' }).getByRole('button', { name: /old/ }).click();
  await expect(page.getByLabel('職種業務の関連先')).toHaveValue('GONE');
  await expect(page.getByRole('option', { name: '不明: GONE' })).toBeAttached();
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await expect(page.getByRole('alert')).toContainText('参照先');
  await page.getByLabel('職種業務の関連先').selectOption('D');
  await page.getByRole('button', { name: '職種業務を確定' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
