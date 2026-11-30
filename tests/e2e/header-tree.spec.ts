import { headerTreeFixture } from '../fixtures/header-tree';
import { test, expect } from './support/runtime-test';
import { recordSeedHeaders } from './support/record-seed';
import { pressKey, reloadSettled, startAndSettle } from './support/settle';

test('XF300 structure attributes save and apply; expansion, reverse and header selection keep their state', async ({
  page,
}) => {
  const f = headerTreeFixture('BrowserParts');
  f.header.attributes.StructureViewTitle = '';
  Object.assign(f.header.attributes, {
    StructureNodeDefaultIcon: 'node.png',
    StructureNodeIconsFieldID: 'CODE',
    StructureNodeIconsFieldValues: "'B'",
    StructureNodeIcons: 'missing.png',
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '構成ツリー' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/assets', {
        data: {
          revision: 0,
          asset: {
            path: 'node.png',
            name: 'node.png',
            kind: 'image',
            mime: 'image/png',
            metadata: {},
            base64:
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.header.id) }).click();
  const caption = page.getByLabel('機能属性 StructureViewTitle', { exact: true });
  await caption.fill('ブラウザー構成');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.header.id) }).click();
  await expect(caption).toHaveValue('ブラウザー構成');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  const definitionRevision = (await (await page.request.get(base + '/application')).json())
    .revision;
  for (const [fn, rows] of [
    [f.edit, f.headers],
    [f.edgeEdit, f.edges],
  ] as const)
    for (const values of rows) {
      const seeded = await page.request.post(base + '/execute/' + fn.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision, values },
      });
      expect(seeded.ok(), await seeded.text()).toBe(true);
    }
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.root.id) }));
  const dialog = page.getByRole('dialog', { name: f.header.name, exact: true });
  const tree = dialog.getByRole('navigation', { name: '構成ツリー', exact: true });
  await expect(dialog.getByRole('heading', { name: 'ブラウザー構成' })).toBeVisible();
  await expect(
    tree.getByRole('button', { name: '起点: 部品A', exact: true }).locator('img'),
  ).toBeVisible();
  await expect(tree.getByText('アイコン利用不可', { exact: true }).first()).toBeVisible();
  await expect(tree.getByText('2026 / X — 見出しなし')).toBeVisible();
  await pressKey(tree.getByRole('button', { name: '展開: 部品B: AB', exact: true }), 'Enter');
  await expect(
    tree.getByRole('button', { name: '折りたたむ: 部品B: AB', exact: true }),
  ).toBeFocused();
  await expect(tree.getByText(/部品B: AB: 子項目 \d+ 件/)).toBeVisible();
  await tree.getByRole('button', { name: '展開: 部品D: BD', exact: true }).click();
  await expect(tree.getByText('部品A: DA — 循環')).toBeVisible();
  await tree.getByRole('button', { name: '部品D: BD', exact: true }).click();
  await expect(dialog.locator('.record-summary').getByText('部品D', { exact: true })).toBeVisible();
  const reverse = tree.getByRole('button', { name: '逆展開', exact: true });
  await pressKey(reverse, 'Enter');
  await expect(reverse).toHaveAttribute('aria-pressed', 'true');
  await expect(reverse).toBeFocused();
  await expect(tree.getByRole('button', { name: '起点: 部品D', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await reloadSettled(page);
  await tree.getByRole('button', { name: '展開: 部品C: CD', exact: true }).click();
  await tree.getByRole('button', { name: '部品A: AC', exact: true }).click();
  await expect(dialog.locator('.record-summary').getByText('部品A', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});
