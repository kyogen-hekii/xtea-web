import { expect, test } from './support/runtime-test';
import {
  deferDetailListing,
  headerRule,
  headerTabsFixture,
  headerTabsManyFixture,
} from '../fixtures/header-tabs';
import { reloadSettled, settled, startAndSettle } from './support/settle';

test('the common frame reaches the 20th tab, keeps rows and query state, and survives a child and reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerTabsManyFixture('XManyBrowser', 20);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '20タブの見出し・明細' } })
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
  await page.request.post(base + '/execute/' + m.projectEditId + '/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '20タブの親' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[0]! + '/records', {
    data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: '1', LABEL: 'row 0' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[19]! + '/records', {
    data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: '20', LABEL: 'row 19' } },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('row 0', { exact: true })).toBeVisible();
  await expect(header.getByRole('tab')).toHaveCount(20);

  // The 20th tab is reachable and lists its own rows.
  await header.getByRole('tab').nth(19).click();
  await expect(header.getByRole('tab').nth(19)).toHaveAttribute('aria-selected', 'true');
  await expect(header.getByText('row 19', { exact: true })).toBeVisible();
  const searched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery',
  );
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('row 19');
  await searched;
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toBeFocused();

  // A child call keeps every tab's rows and the entered search values.
  await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await settled(page);
  await expect(header.getByRole('status')).toHaveText('処理は正常に完了しました。');
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'row 19',
  );
  await expect(header.getByText('row 19', { exact: true })).toBeVisible();

  // A browser reload restores the server-held frame with the same tab and query.
  await reloadSettled(page);
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'row 19',
  );
  await expect(header.getByText('row 19', { exact: true })).toBeVisible();

  // The same holds on a narrow screen: no horizontal overflow and the 20th tab stays reachable.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await header.getByRole('tab').nth(0).click();
  await expect(header.getByText('row 0', { exact: true })).toBeVisible();
  await header.getByRole('tab').nth(19).click();
  await expect(header.getByText('row 19', { exact: true })).toBeVisible();
  await page.screenshot({ path: '.scratch/header-tabs-mobile.png', fullPage: true });
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a deferred tab waits for the search press while HEADER-20 re-lists readable tabs and clears deferred ones', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerTabsFixture('XTabsBrowser');
  // An editable filter without InitialListing makes memo genuinely deferred under the original
  // eligibility rule. Pass 20 through the root/header frame so HEADER clears it after rereading.
  deferDetailListing(m.details[2]!, m.details[2]!.table + '.MEMO', 'メモ');
  m.header.attributes.HeaderFunction = m.childId;
  m.root.scripts[0]!.text =
    "instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');\n" +
    "    instance.parmMap.put('CHILD_CODE','20');\n" +
    "    instance.callFunction('" +
    m.headerId +
    "');";
  m.header.scripts.push(
    headerRule(`
    var op=instance.createTableOperator('UPDATE','${m.headerTableId}');
    op.addValue('TITLE','再読取後');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
  `),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'タブ読取のタイミング' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.projectEditId + '/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '親の名前' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[2]! + '/records', {
    data: {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', LINE: '1', MEMO: 'memorized' },
    },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('親の名前', { exact: true })).toBeVisible();

  // The deferred tab shows the search hint instead of listing behind the user's back.
  await header.getByRole('tab').nth(2).click();
  await expect(
    header.getByText('検索条件を指定して「明細を再検索」を押してください。'),
  ).toBeVisible();
  await header.getByRole('button', { name: '明細を再検索', exact: true }).click();
  await expect(header.getByText('memorized', { exact: true })).toBeVisible();

  // HEADER-20 re-reads the header (the first read's write becomes visible), re-lists the
  // readable tabs and clears the deferred tab again.
  await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
  await settled(page);
  await expect(header.getByRole('status')).toHaveText('child result');
  await expect(header.getByText('再読取後', { exact: true })).toBeVisible();
  await expect(header.getByText('memorized', { exact: true })).toBeHidden();
  await expect(
    header.getByText('検索条件を指定して「明細を再検索」を押してください。'),
  ).toBeVisible();

  // Pressing the search again re-lists the cleared tab.
  await header.getByRole('button', { name: '明細を再検索', exact: true }).click();
  await expect(header.getByText('memorized', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('an active tab disabled by a re-read keeps the frame usable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerTabsManyFixture('XManyDisabled', 3);
  // The second header read re-applies a disabled token for the active first tab, the way a
  // caller script re-sets consumed restrictions.
  m.header.scripts.push(
    headerRule(`
    var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
    if(n>=2) instance.parmMap.put('DISABLED_TAB_LIST','0');
  `),
  );
  m.root.scripts[0]!.text =
    "instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');\n" +
    "    instance.parmMap.put('CHILD_CODE','20');\n" +
    "    instance.callFunction('" +
    m.headerId +
    "');";
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '無効化されたタブの遷移' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.projectEditId + '/records', {
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '無効化の親' } },
  });
  for (const [index, label] of [
    [0, 'row 0'],
    [1, 'row 1'],
  ] as const) {
    await page.request.post(base + '/execute/' + m.editIds[index]! + '/records', {
      data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: String(index + 1), LABEL: label } },
    });
  }
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('row 0', { exact: true })).toBeVisible();

  // CALL-20 re-reads the header; the re-applied token disables the active first tab. The
  // frame survives, shows the explicit notice and the remaining tabs stay selectable.
  await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await settled(page);
  await expect(header.getByRole('status')).toHaveText('データは正常に更新されました。');
  await expect(header.getByText('選択できる明細タブがありません。')).toBeVisible();
  await header.getByRole('tab').nth(1).click();
  await expect(header.getByText('row 1', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});
