import { expect, test } from './support/owner-test';
import { newFunction, newTable } from '@xtea/model';
import { chooseFiles, reloadSettled } from './support/settle';

async function importDesign(page: import('@playwright/test').Page, xml: string, name: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'links.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
}
test('runtime definition retains read-only subsystem metrics and hierarchy in the shared Modeler screen', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const created = await page.request.post('/api/projects', { data: { name: '実行定義の構成' } });
  const { project } = await created.json();
  const route = `/api/projects/${project.id}/application`;
  const state = await (await page.request.get(route)).json();
  const runtime = state.definition.documents.find(
    (item: { kind: string }) => item.kind === 'runtime',
  );
  const table = newTable('T', 'Table');
  runtime.tables.push(table);
  runtime.groups.push({ id: 'A', name: 'Alpha' }, { id: 'B', name: 'Beta' });
  runtime.functions.push(
    { ...newFunction('F', table, 'XF100'), group: 'A' },
    { ...newFunction('G', table, 'XF100'), group: 'B' },
  );
  runtime.nativeDefinitions = {
    format: 1,
    entries: [
      {
        id: 'runtime-link',
        kind: 'FunctionUsedByThis',
        parentId: 'function:F',
        attributes: { FunctionID: 'G', LaunchEvent: 'open', SortKey: '0010' },
      },
    ],
  };
  const saved = await page.request.put(route, {
    data: { revision: state.revision, definition: state.definition },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(`/#/projects/${project.id}/modeler`);
  await page.getByLabel('編集中の定義').selectOption({ label: `${runtime.name} / 実行定義` });
  await page.getByRole('button', { name: 'アプリケーション構成' }).click();
  const alpha = page
    .getByRole('table', { name: 'サブシステム一覧' })
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'A', exact: true }) });
  await expect(alpha.getByRole('cell').nth(9)).toHaveText('1');
  await page.getByRole('button', { name: '機能階層ビュー' }).click();
  await expect(page.getByLabel('機能階層ビュー')).toContainText('open');
  await expect(page.getByLabel('機能階層ビュー')).toContainText('G');
  expect(errors).toEqual([]);
});

const xml = `<System Name="Call design"><Subsystem ID="S" Name="Main"/><Subsystem ID="X" Name="External"/><Function ID="A" Name="Caller" SubsystemID="S"><IOPanel ID="P"/><FunctionUsedByThis FunctionID="B" LaunchEvent="open" SortKey="0010"/><FunctionUsedByThis FunctionID="LOST" SortKey="0020"/></Function><Function ID="B" Name="Called" SubsystemID="X"><FunctionUsedByThis FunctionID="A" LaunchEvent="return"/></Function><Role ID="R" Name="Role"/><Task ID="T" Name="Task" RoleID="R"><TaskAction Label="start"><TaskFunctionIO FunctionID="A" IOID="P"/></TaskAction></Task></System>`;
test('imported links, nested hierarchy, callers/tasks, safe navigation, editing and reload at narrow width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 430, height: 800 });
  await importDesign(page, xml, '呼出設計');
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('呼出先一覧')).toContainText('参照先が不明');
  await expect(page.getByLabel('外部機能一覧')).toContainText('Called');
  await expect(page.getByLabel('設計機能の階層')).toContainText('再帰');
  await expect(page.getByLabel('利用業務一覧')).toContainText('IOPanel (P)');
  await page.getByLabel('起動イベント 1').fill('click');
  await page.getByLabel('呼出先 2 を解除').click();
  await page.getByLabel('呼出先を選択').selectOption('A');
  await page.getByLabel('新しい起動イベント').fill('self');
  await page.getByRole('button', { name: '呼出先を追加' }).click();
  await page.getByLabel('呼出先 2 を上へ').click();
  await page.getByRole('button', { name: 'Called (B)' }).first().click();
  await expect(page.getByLabel('呼出元一覧')).toContainText('Caller');
  await page.getByLabel('呼出元一覧').getByRole('button', { name: 'Caller (A)' }).click();
  await page.getByLabel('利用業務一覧').getByRole('button', { name: 'Task (T)' }).click();
  await expect(page.getByLabel('職種・担当業務の編集')).toContainText('担当業務');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: 'Call design / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('起動イベント 1')).toHaveValue('self');
  await expect(page.getByLabel('起動イベント 2')).toHaveValue('click');
  await expect(page.getByLabel('呼出先一覧')).not.toContainText('LOST');
});

test('duplicate target ID is not navigated; Web-created calls share save, reload and delete protections', async ({
  page,
}) => {
  await importDesign(
    page,
    '<System Name="Duplicate"><Function ID="FROM" Name="From"><FunctionUsedByThis FunctionID="SAME"/></Function><Function ID="SAME" Name="First"/><Function ID="SAME" Name="Second"/></System>',
    '重複',
  );
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('呼出先一覧')).toContainText('参照先が曖昧');
  await expect(
    page.getByLabel('呼出先一覧').getByRole('button', { name: /First|Second/ }),
  ).toHaveCount(0);
  await expect(page.getByLabel('設計機能の階層')).toContainText('参照先が曖昧');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();

  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Web 呼出');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  for (const id of ['FROM', 'TO']) {
    await page.getByRole('button', { name: '機能を追加' }).click();
    await page.getByLabel('設計機能 ID').fill(id);
    await page.getByLabel('設計機能名').fill(id);
    await page.getByRole('button', { name: '保存', exact: true }).click();
  }
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('呼出先を選択').selectOption('TO');
  await page.getByLabel('新しい起動イベント').fill('next');
  await page.getByRole('button', { name: '呼出先を追加' }).click();
  await page.getByLabel('呼出先を選択').selectOption('TO');
  await page.getByRole('button', { name: '呼出先を追加' }).click();
  await expect(page.getByRole('alert')).toContainText('既に');
  await page.getByLabel('設計機能を選択').selectOption('1');
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('参照');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('起動イベント 1')).toHaveValue('next');
  await page.getByLabel('呼出先 1 を解除').click();
  await page.getByLabel('設計機能を選択').selectOption('1');
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await expect(page.getByLabel('設計機能を選択').locator('option')).toHaveCount(2);
});
