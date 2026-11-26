import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { headerExecutionFixture, headerRule } from '../fixtures/header-execution';
import { pressKey, reloadHeld, reloadSettled, settled, startAndSettle } from './support/settle';

test('common XF300 retains search and tab through child save, browser recovery and mobile layout', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerExecutionFixture('HeaderBrowser');
  m.root.scripts[0]!.text =
    "instance.parmMap.put('DISABLED_BUTTON_LIST','3');" + m.root.scripts[0]!.text;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '共通呼出の見出し・明細' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: m.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + m.edit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '親の名前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.request.post(base + '/execute/HeaderBrowser_TASK_EDIT/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'visible task' },
    },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('visible task', { exact: true })).toBeVisible();
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeDisabled();
  const searched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery',
  );
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('visible');
  await searched;
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeFocused();
  await header.getByRole('tab').nth(1).click();
  await expect(header.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await header.getByRole('tab').nth(0).click();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
  const record = page.getByRole('dialog', { name: m.edit.name, exact: true });
  await record.getByRole('button', { name: '編集する', exact: true }).click();
  await record.getByLabel('プロジェクト名', { exact: true }).fill('子で保存');
  await record.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(header.getByRole('definition').filter({ hasText: '子で保存' })).toBeVisible();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/execute/runs/*', async (route) => {
    if (route.request().method() === 'GET') {
      await gate;
      await route.continue();
    } else await route.continue();
  });
  await reloadHeld(page);
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeDisabled();
  release();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeEnabled();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'visible',
  );
  await page.unrouteAll({ behavior: 'wait' });
  await page.screenshot({ path: '.scratch/header-execution-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: '.scratch/header-execution-mobile.png', fullPage: true });
  await pressKey(header.getByRole('textbox', { name: '明細を検索', exact: true }), 'Escape');
  await expect(header).toHaveCount(0);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  const detail = page.getByRole('region', { name: '明細定義 1', exact: true });
  const add = detail.getByRole('group', { name: 'ボタン 2', exact: true });
  await add.getByLabel('ボタン番号', { exact: true }).fill('13');
  await add.getByRole('combobox', { name: '配置位置', exact: true }).selectOption('0');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await expect(add.getByLabel('ボタン番号', { exact: true })).toHaveValue('13');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '実行への適用内容', exact: true })).toBeHidden();
  await page
    .locator('.runner-layout')
    .getByRole('button', { name: new RegExp(m.root.id) })
    .click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeEnabled();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('detail read input resumes the pending search instead of using a separate query connection', async ({
  page,
}) => {
  const m = headerExecutionFixture('HeaderInput');
  m.header.details[0]!.scripts.push(
    headerRule(
      `
    var count=(instance.getVariant('count') || 0) + 1; instance.setVariant('count',count);
    session.getInputDialog().request('読取確認 ' + count);
  `,
      'BR',
    ),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '明細読取の入力待ち' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.edit.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '入力待ちの親' } },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '読取確認 1', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('kept');
  await page
    .getByRole('dialog', { name: '読取確認 2', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'kept',
  );
  await reloadSettled(page);
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'kept',
  );
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
});

test('detail rows call their function and checked rows return to the caller', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerExecutionFixture('HeaderRows');
  delete m.header.details[1]!.attributes.DetailFunction;
  m.header.details[1]!.buttons = [
    { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
  ];
  // instance.callFunction replaces instance.returnMap; it does not return the child's map.
  m.root.scripts[0]!.text =
    "instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');\n" +
    "    instance.callFunction('" +
    m.header.id +
    "');\n" +
    "    instance.setProcessLog('返信: ' + String(instance.returnMap.get('HeaderRows_NOTE.TEXT') ?? ''));";
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '明細行の呼出と返信' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.edit.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '行の親' } },
  });
  await page.request.post(base + '/execute/HeaderRows_TASK_EDIT/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row task' },
    },
  });
  for (const [day, text] of [
    ['2026-09-20', 'memo1'],
    ['2026-09-21', 'memo2'],
  ] as const) {
    await page.request.post(base + '/execute/HeaderRows_NOTE_EDIT/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { DAY: day, REF: 'A', TEXT: text } },
    });
  }
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('row task', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).first().click();
  await settled(page);
  await expect(header.getByRole('status')).toHaveText('処理は正常に完了しました。');
  await header.getByRole('tab').nth(1).click();
  const boxes = header.getByRole('checkbox');
  const selectRow = async (index: number) => {
    const box = boxes.nth(index);
    await expect(box).toBeEnabled();
    const checkedReply = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'headerCheck',
    );
    // Selection is server-authoritative: click once, then wait for the reply-backed checked state.
    await box.click();
    expect((await checkedReply).ok()).toBe(true);
    await expect(box).toBeChecked();
    await expect(box).toBeEnabled();
  };
  await selectRow(0);
  await selectRow(1);
  // Switching tabs must not drop a pending selection; the original keeps per-tab row models.
  await header.getByRole('tab').nth(0).click();
  await header.getByRole('tab').nth(1).click();
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
  await header.getByRole('button', { name: '選択行を返す', exact: true }).click();
  await settled(page);
  await expect(header.getByRole('status')).toHaveText('選択行を返信しました。');
  await expect(boxes.nth(0)).toBeChecked();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  await expect(page.getByRole('log')).toContainText('返信: memo1<ListSeparator>memo2');
  expect(errors).toEqual([]);
});
