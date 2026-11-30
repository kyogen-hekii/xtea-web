import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, pressFocused, reloadSettled, settled } from './support/settle';

const xml = `<System Name="Orders"><Department ID="1" Name="Floor"/><Role ID="2" Name="Operator" DepartmentID="1"/><Task ID="3" Name="Dispatch" RoleID="2" Event="Order arrives"/>
<SubjectArea ID="4" Name="Warehouse" BoundarySetting="1" BoundaryPosition="0,0" BoundarySize="1400,850" SortKey="0010">
<DataflowNode ID="1" Type="Process" TaskID="3" EventPos="L" Position="200,140" SlideNumber="1"/>
<DataflowNode ID="2" Type="Drum" Name="Orders DB" Position="525,110" SlideNumber="2"/>
<DataflowLine ID="3" Name="Order sheet" NodeID1="1" NodeID2="2" ShowArrow1="false" ShowArrow2="true" TerminalPosIndex1="3" TerminalPosIndex2="8" ImageType="2" SlideNumber="2"/>
</SubjectArea></System>`;

async function loadFlow(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'business-flow.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  const name = 'Business flow ' + Date.now();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '業務フロー', exact: true }).click();
  return page.getByRole('dialog', { name: '業務フロー', exact: true });
}

test('edits imported boundary, creates a store, protects references and reloads with task navigation intact', async ({
  page,
}) => {
  const panel = await loadFlow(page);
  await panel.getByRole('button', { name: '境界・説明' }).click();
  await panel.getByLabel('境界の表題位置').selectOption('4');
  await panel.getByLabel('境界位置 (X,Y)').fill('20,30');
  await panel.getByLabel('境界サイズ (幅,高さ)').fill('1000,600');
  await panel.getByLabel('図の名称').fill('Outbound');
  await panel.getByLabel('図の説明').fill('Pack and dispatch\nKeep receipts');
  await panel.getByRole('button', { name: '図の編集を反映' }).click();
  await expect(panel.getByLabel('図を選択').locator('option:checked')).toHaveText('Outbound [4]');
  await panel.getByRole('button', { name: 'ノードを追加' }).click();
  await panel.getByLabel('ノード種別').selectOption('Basket');
  await panel.getByLabel('ノード名').fill('Receipts');
  await panel.getByLabel('ノード位置 (X,Y)').fill('720,250');
  await panel.getByRole('button', { name: '図の編集を反映' }).click();
  await panel.getByRole('button', { name: /Orders DB/ }).click();
  await panel.getByRole('button', { name: '要素を削除' }).click();
  await expect(panel.getByRole('alert')).toContainText('矢印から参照');
  await panel.getByRole('button', { name: /矢印: Order sheet/ }).click();
  await panel.getByLabel('端点 1 への矢印').check();
  await panel.getByLabel('物の種類').selectOption('20');
  await panel.getByRole('button', { name: '図の編集を反映' }).click();
  await expect(panel.locator('[data-flow-line] line[marker-start][marker-end]')).toHaveCount(1);
  await panel.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByRole('button', { name: '業務フロー', exact: true }).click();
  await expect(panel.locator('[data-flow-node]')).toHaveCount(3);
  await panel.getByRole('button', { name: '境界・説明' }).click();
  await expect(panel.getByLabel('境界の表題位置')).toHaveValue('4');
  await expect(panel.getByLabel('境界位置 (X,Y)')).toHaveValue('20,30');
  await expect(panel.getByLabel('境界サイズ (幅,高さ)')).toHaveValue('1000,600');
  await expect(panel.getByLabel('図の説明')).toHaveValue('Pack and dispatch\nKeep receipts');
  await panel.getByRole('button', { name: /プロセス: Dispatch/ }).click();
  await panel.getByRole('button', { name: '担当業務を開く' }).click();
  const tasks = page.getByRole('dialog', { name: '職種別担当業務' });
  await expect(tasks.getByLabel('職種業務Name')).toHaveValue('Dispatch');
  await tasks.getByRole('button', { name: '担当業務を削除' }).click();
  await expect(tasks.getByRole('alert')).toContainText('参照');
});

test('plays cumulatively, stops without changing the draft and previews real paper/slide pages', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const panel = await loadFlow(page);
  const play = panel.getByRole('button', { name: 'スライド再生' });
  await play.click();
  await expect(panel.getByRole('region', { name: '業務フロースライド' })).toBeFocused();
  await expect(panel.getByRole('status')).toHaveText('スライド 0 / 2');
  await expect(panel.locator('[data-flow-node]')).toHaveCount(0);
  await pressFocused(page, 'ArrowRight');
  await expect(panel.locator('[data-flow-node]')).toHaveCount(1);
  await expect(panel.locator('[data-flow-line]')).toHaveCount(0);
  await panel.getByRole('button', { name: '次のスライド' }).click();
  await expect(panel.locator('[data-flow-node]')).toHaveCount(2);
  await expect(panel.locator('[data-flow-line]')).toHaveCount(1);
  const text = panel.locator('summary', { hasText: 'このスライドのノードと矢印' });
  await text.click();
  await expect(text.locator('..')).toContainText('Order sheet');
  await pressFocused(page, 'Escape');
  await expect(play).toBeFocused();
  const print = panel.getByRole('button', { name: '印刷プレビュー' });
  await print.click();
  await expect(panel.getByRole('button', { name: '編集に戻る' })).toBeFocused();
  const preview = panel.getByRole('region', { name: '業務フロー印刷プレビュー' });
  await expect(preview.getByRole('article')).toHaveCount(1);
  await preview.getByLabel('ページ設定').selectOption('tile');
  await expect(preview.getByRole('article')).toHaveCount(4);
  await preview.getByLabel('ページ設定').selectOption('slides');
  await expect(preview.getByRole('article')).toHaveCount(2);
  await expect(preview.getByRole('article').first().locator('[data-flow-node]')).toHaveCount(1);
  await expect(preview.getByRole('article').last().locator('[data-flow-node]')).toHaveCount(2);
  await expect(preview.getByRole('button', { name: '印刷 / PDF を保存' })).toBeEnabled();
  await panel.getByRole('button', { name: '編集に戻る' }).click();
  await expect(print).toBeFocused();
  await expect(panel.getByRole('button', { name: '境界・説明' })).toBeVisible();
});

test('authors a diagram from scratch and moves a boundary corner on the canvas', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('New business flow');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '業務フロー', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '業務フロー', exact: true });
  await panel.getByRole('button', { name: '図を追加', exact: true }).click();
  await panel.getByLabel('図の名称').fill('Hand-off');
  await panel.getByRole('button', { name: '図の編集を反映' }).click();
  const corner = panel.locator('[data-flow-boundary="resize"]');
  const size = panel.getByRole('textbox', { name: '境界サイズ (幅,高さ)', exact: true });
  await expect(size).toHaveValue('700,500');
  await corner.scrollIntoViewIfNeeded();
  const point = (await corner.boundingBox())!;
  const x = point.x + point.width / 2;
  const y = point.y + point.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 30, y - 25, { steps: 5 });
  await page.mouse.up();
  await expect(size).not.toHaveValue('700,500');
  for (const name of ['Inbound', 'Outbound']) {
    await panel.getByRole('button', { name: 'ノードを追加' }).click();
    await panel.getByLabel('ノード名').fill(name);
    await panel.getByRole('button', { name: '図の編集を反映' }).click();
  }
  await panel.getByRole('button', { name: '矢印を追加' }).click();
  await panel.getByRole('combobox', { name: '端点 1', exact: true }).selectOption('1');
  await panel.getByRole('combobox', { name: '端点 2', exact: true }).selectOption('2');
  await panel.getByLabel('矢印名').fill('Handoff files');
  await panel.getByRole('button', { name: '図の編集を反映' }).click();
  await expect(panel.locator('[data-flow-line] line[marker-end]')).toHaveCount(1);
});
