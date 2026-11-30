import { randomUUID } from 'node:crypto';
import { headerTreeFixture } from '../fixtures/header-tree';
import { test, expect } from './support/runtime-test';
import { recordSeedHeaders } from './support/record-seed';
import { pressKey, reloadSettled, startAndSettle } from './support/settle';

test('XF300 structure attributes save and apply; expansion, reverse and header selection keep their state', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = headerTreeFixture('BrowserParts');
  f.document.menus = [{ id: 'TREE', name: '構成メニュー', functions: [f.root.id] }];
  f.header.attributes.StructureViewTitle = '';
  Object.assign(f.header.attributes, {
    StructureNodeDefaultIcon: 'node.png',
    StructureNodeIconsFieldID: 'CODE',
    StructureNodeIconsFieldValues: "' A ';'B'",
    StructureNodeIcons: 'unmatched.png;missing.png',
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
  await expect(
    page.getByRole('status').filter({ hasText: '保存した定義を実行に適用しました' }),
  ).toBeVisible();
  const seedTab = { 'X-Xtea-Tab': randomUUID() };
  const definitionRevision = (await (await page.request.get(base + '/application')).json())
    .revision;
  for (const [fn, rows] of [
    [f.edit, f.headers],
    [f.edgeEdit, f.edges],
  ] as const)
    for (const values of rows) {
      const seeded = await page.request.post(base + '/execute/' + fn.id + '/records', {
        headers: recordSeedHeaders(seedTab),
        data: { definitionRevision, values },
      });
      expect(seeded.ok(), await seeded.text()).toBe(true);
    }
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 2');
  await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.header.name, exact: true });
  const tree = dialog.getByRole('navigation', { name: '構成ツリー', exact: true });
  await expect(dialog.getByRole('heading', { name: 'ブラウザー構成' })).toBeVisible();
  await expect(
    tree.getByRole('button', { name: '起点: 部品A', exact: true }).locator('img'),
  ).toBeVisible();
  await expect(tree.getByText('アイコン利用不可', { exact: true }).first()).toBeVisible();
  const missing = tree.getByText('2026 / X — 見出しなし');
  await expect(missing).toBeVisible();
  await expect(missing.locator('[data-tree-default-icon]')).toHaveAttribute('aria-hidden', 'true');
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

  const password = 'scoped tree icon password';
  expect(
    (
      await page.request.post(base + '/users', {
        data: {
          id: 'reader',
          name: 'Reader',
          employeeNumber: '',
          email: '',
          enabled: true,
          validFrom: '2020-01-01T00:00:00.000Z',
          validUntil: null,
          menuGrant: 'TREE',
          password,
          confirmation: password,
        },
      })
    ).status(),
  ).toBe(201);
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: new URL(baseURL!).origin },
  });
  try {
    expect(
      (
        await context.request.post('/api/auth/runtime/login', {
          data: { project: project.id, id: 'reader', password },
        })
      ).status(),
    ).toBe(200);
    const reader = await context.newPage();
    await reader.goto('/');
    await startAndSettle(reader.getByRole('button', { name: new RegExp(f.root.id) }));
    const scoped = reader.getByRole('navigation', { name: '構成ツリー', exact: true });
    await expect(
      scoped.getByRole('button', { name: '起点: 部品A', exact: true }).locator('img'),
    ).toBeVisible();
    await expect(scoped.getByText('アイコン利用不可', { exact: true }).first()).toBeVisible();
    await scoped.getByRole('button', { name: '部品C: AC', exact: true }).click();
    await expect(scoped.getByRole('button', { name: '部品C: AC', exact: true })).toHaveAttribute(
      'aria-current',
      'true',
    );
  } finally {
    await context.close();
  }
});
