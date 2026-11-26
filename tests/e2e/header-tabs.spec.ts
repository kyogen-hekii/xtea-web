import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { newField } from '@xtea/model';
import {
  deferDetailListing,
  headerRule,
  headerTabsFixture,
  headerTabsManyFixture,
} from '../fixtures/header-tabs';
import { addSeedSteps, runSeedSteps } from './support/seed-steps';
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
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '20タブの親' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[0]! + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: '1', LABEL: 'row 0' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[19]! + '/records', {
    headers: recordSeedHeaders(),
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

for (const disabledFirst of [false, true])
  test(`RV01 empty partial tab ${disabledFirst ? 'with disabled first tab' : 'on non-first entry'} survives re-entry before/after continue and read-all`, async ({
    page,
  }) => {
    const m = headerTabsManyFixture('SparseBrowser' + Number(disabledFirst), 3),
      target = m.details[1]!;
    for (const detail of m.details.filter((d) => d !== target))
      deferDetailListing(detail, detail.table + '.LABEL', 'Deferred');
    const table = m.document.tables.find((t) => t.id === target.table)!;
    table.fields.push({
      ...newField('SCORE', 'Score'),
      type: 'INTEGER',
      size: 4,
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    });
    target.attributes.InitialReadCount = '0';
    target.filters = [
      { source: table.id + '.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
    ];
    target.scripts.push(
      headerRule(
        "instance.returnMap.put('QUERIES',Number(instance.returnMap.get('QUERIES')||0)+1);",
        'BR',
      ),
      {
        ...headerRule(
          "instance.returnMap.put('ROW_BR',Number(instance.returnMap.get('ROW_BR')||0)+1);",
          'BR',
        ),
        id: 'row-br',
        attributes: { ReadScope: 'ROW' },
      },
      {
        ...headerRule(
          `if(Number(instance.returnMap.get('ROW_BR'))!==Number(${table.id}_KEYB.value))throw Error('BR/AR order changed');instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+${table.id}_KEYB.value+',');${table.id}_SCORE.value=${table.id}_KEYB.value>1000&&${table.id}_KEYB.value%100===0?${table.id}_KEYB.value:0;`,
          'AR',
          'BR()',
        ),
        id: 'row-ar',
      },
    );
    m.header.scripts.push(
      headerRule(
        `var n=Number(instance.returnMap.get('SUMMARIES')||0)+1;instance.returnMap.put('SUMMARIES',n);instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+'AS,');${m.headerTableId}_TITLE.value='summary '+n;`,
        'AR',
        'AS()',
      ),
    );
    if (disabledFirst)
      m.header.scripts.push({
        ...headerRule("instance.parmMap.put('DISABLED_TAB_LIST','0');", 'BR'),
        id: 'disable-first',
      });
    const seedIds = addSeedSteps(
      m.document.functions,
      table,
      1,
      1203,
      (from, to) =>
        `for(var n=${from};n<=${to};n++){var op=instance.createTableOperator('INSERT','${table.id}');op.addValue('KEYA','A');op.addValue('KEYB',n);op.addValue('LABEL','row '+n);op.execute();}`,
    );
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Partial tab retention' } })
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
        await page.request.post(base + '/execute/' + m.projectEditId + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
        })
      ).ok(),
    ).toBe(true);
    await runSeedSteps(page.request, base, seedIds);
    await page.goto('/#/projects/' + project.id + '/run');
    await page
      .getByRole('button', { name: `${m.header.name} ${m.headerId} XF300`, exact: true })
      .click();
    await page.getByLabel('見出しキー TENANT', { exact: true }).fill('2026');
    await page.getByLabel('見出しキー CODE', { exact: true }).fill('A');
    const launch = page.waitForResponse((r) => r.url().endsWith('/start'));
    await startAndSettle(page.getByRole('button', { name: '見出しを開く', exact: true }));
    const header = page.getByRole('dialog', { name: m.header.name, exact: true });
    let state = await (await launch).json();
    const selectTarget = async () => {
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith('/reply') &&
          r.request().postDataJSON()?.action === 'headerTab' &&
          r.request().postDataJSON()?.source === target.id,
      );
      await header.getByRole('tab').nth(1).click();
      state = await (await response).json();
      await settled(page);
    };
    if (!disabledFirst) await selectTarget();
    const roundTrip = async () => {
      const prior = state.pending.dialog;
      await header.getByRole('tab').nth(2).click();
      await expect(
        header.getByText('検索条件を指定して「明細を再検索」を押してください。'),
      ).toBeVisible();
      await selectTarget();
      expect(state.pending.dialog.page).toEqual(prior.page);
      expect(state.pending.dialog.query).toEqual(prior.query);
    };
    const firstRead = state.pending.dialog.page.readCount;
    expect(firstRead).toBeGreaterThan(0);
    expect(firstRead).toBeLessThanOrEqual(500);
    await expect(header.getByRole('table')).toHaveAccessibleDescription(
      new RegExp(`読込済み 0件（走査 ${firstRead}行）.*未読の行`),
    );
    await roundTrip();
    const continued = page.waitForResponse(
      (r) =>
        r.url().endsWith('/reply') &&
        r.request().postDataJSON()?.action === 'headerQuery' &&
        r.request().postDataJSON()?.query?.more === true,
    );
    await header.getByRole('button', { name: '続きを読む', exact: true }).click();
    state = await (await continued).json();
    const nextRead = state.pending.dialog.page.readCount;
    expect(nextRead - firstRead).toBeGreaterThan(0);
    expect(nextRead - firstRead).toBeLessThanOrEqual(500);
    await expect(header.getByRole('table')).toHaveAccessibleDescription(
      new RegExp(`読込済み 0件（走査 ${nextRead}行）.*未読の行`),
    );
    await roundTrip();
    const completed = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.query?.readAll === true,
    );
    await header.getByRole('button', { name: '全件を読む', exact: true }).click();
    state = await (await completed).json();
    await expect(header.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 2件（走査 1203行）.*集計完了/,
    );
    await expect(header.getByRole('cell', { name: 'row 1100', exact: true })).toBeVisible();
    await expect(header.getByRole('cell', { name: 'row 1200', exact: true })).toBeVisible();
    await roundTrip();
    const closing = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.action === 'headerButton',
    );
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    const done = await (await closing).json();
    expect(done.result).toMatchObject({ QUERIES: 1, ROW_BR: 1203, SUMMARIES: 1 });
    expect(String(done.result.TRACE).split(',').filter(Boolean)).toEqual([
      ...Array.from({ length: 1203 }, (_, i) => String(i + 1)),
      'AS',
    ]);
    await expect(header).toHaveCount(0);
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
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '親の名前' } },
  });
  await page.request.post(base + '/execute/' + m.editIds[2]! + '/records', {
    headers: recordSeedHeaders(),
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
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '無効化の親' } },
  });
  for (const [index, label] of [
    [0, 'row 0'],
    [1, 'row 1'],
  ] as const) {
    await page.request.post(base + '/execute/' + m.editIds[index]! + '/records', {
      headers: recordSeedHeaders(),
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
