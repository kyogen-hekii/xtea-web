import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function create(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('設計機能');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
}
const project = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;

test('design-only native creation, cancel/invalid, document safety and persistence', async ({
  page,
}) => {
  await create(page);
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByRole('button', { name: '機能を追加' }).click();
  await page.getByLabel('設計機能 ID').fill('CANCEL');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.getByLabel('設計機能を選択').locator('option')).toHaveCount(1);
  await page.getByRole('button', { name: '機能を追加' }).click();
  await page.getByLabel('設計機能 ID').fill('bad id');
  await page.getByLabel('設計機能名').fill('資料を参照');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ID');
  await page.getByLabel('設計機能 ID').fill('DESIGN');
  await page.getByLabel('設計機能の説明').fill('仕様書');
  await page.getByLabel('設計機能の外部資料').fill('javascript:alert(1)');
  await expect(page.getByRole('link', { name: '資料を開く' })).toHaveCount(0);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByLabel('設計機能の外部資料').fill('https://example.org/doc.pdf');
  await expect(page.getByRole('link', { name: '資料を開く' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'design');
  expect(doc.functions).toMatchObject([
    {
      id: 'DESIGN',
      type: '',
      description: '仕様書',
      attributes: { DocFile: 'https://example.org/doc.pdf' },
    },
  ]);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('設計機能の外部資料')).toHaveValue('https://example.org/doc.pdf');
  await page.getByLabel('設計機能のコピー先 ID').fill('DESIGN_COPY');
  await page.getByRole('button', { name: 'コピー' }).click();
  await expect(page.getByLabel('設計機能を選択').locator('option')).toHaveCount(3);
});

test('imported functions retain unknown type, IO and call/task data; referenced delete blocked', async ({
  page,
}) => {
  const xml = `<System Name="Design"><FunctionType ID="1" Name="Design"/><Function ID="F" Name="Imported" FunctionTypeID="unknown" DocFile="https://example.org/a;&lt;CURRENT&gt;/doc.pdf;javascript:alert(1);https://example.org/b" Descriptions="old#EOL#second" Custom="keep"><IOPanel ID="P" Name="Panel"/><FunctionUsedByThis FunctionID="G" LaunchEvent="open"/></Function><Function ID="G" Name="Target"/><Task ID="T"><TaskAction Label="launch"><TaskFunctionIO FunctionID="F" IOID="P"/></TaskAction></Task></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'design.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('取込機能');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('設計機能タイプ')).toHaveValue('unknown');
  await expect(page.getByLabel('設計機能の説明')).toHaveValue('old\nsecond');
  await expect(page.getByRole('link', { name: /^資料を開く/ })).toHaveCount(2);
  await expect(page.getByRole('link', { name: '資料を開く 1/4' })).toHaveAttribute(
    'href',
    'https://example.org/a',
  );
  await expect(page.getByRole('link', { name: '資料を開く 4/4' })).toHaveAttribute(
    'href',
    'https://example.org/b',
  );
  await expect(page.getByRole('link', { name: /^資料を開く/ }).first()).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(page.getByText('javascript:alert(1)', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '削除' }).click();
  await expect(page.getByRole('alert')).toContainText('参照');
  await page.getByLabel('設計機能の説明').fill('edited\nmore');
  await page.getByLabel('設計機能タイプ').selectOption('1');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const doc = state.definition.documents[0];
  expect(doc.functions[0]).toMatchObject({
    description: 'edited\nmore',
    attributes: { FunctionTypeID: '1', Custom: 'keep' },
  });
  expect(
    doc.nativeDefinitions.entries.filter((entry: { kind: string }) =>
      ['IOPanel', 'FunctionUsedByThis', 'TaskFunctionIO'].includes(entry.kind),
    ),
  ).toHaveLength(3);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: 'Design / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await expect(page.getByLabel('設計機能タイプ')).toHaveValue('1');
  await expect(page.getByLabel('設計機能の説明')).toHaveValue('edited\nmore');
});
