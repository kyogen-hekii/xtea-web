import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { newField, newFunction } from '@xtea/model';
import { initialListingFixture } from '../fixtures/initial-listing';
import { reloadSettled, startAndSettle } from './support/settle';

async function create(
  page: import('@playwright/test').Page,
  f: ReturnType<typeof initialListingFixture>,
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: f.document.id } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  return { project, base };
}

test('direct zero-count pagination retains all read effects until an explicit refresh', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserDirectAll', 52);
  f.observer.scripts = [
    {
      id: 'count',
      name: 'count',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `if (Number(${f.table.id}_ID.value) === 1)
      session.setAttribute('ReadTimes',String(Number(session.getAttribute('ReadTimes')||0)+1));`,
    },
  ];
  const { project, base } = await create(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: f.selection.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await page.getByRole('button', { name: new RegExp(f.observer.id) }).click();
  let direct = page.getByRole('dialog', { name: f.observer.name });
  await direct.getByRole('button', { name: '検索', exact: true }).click();
  await expect(direct.getByRole('cell', { name: 'row1', exact: true })).toBeVisible();
  await direct.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(direct.getByRole('cell', { name: 'row52' })).toBeVisible();
  // The retained read VM is uncommitted until this XF100 closes; pagination is only a slice.
  expect(
    (await (await page.request.get(base + '/execute')).json()).session.attributes.ReadTimes,
  ).toBeUndefined();
  await reloadSettled(page);
  direct = page.getByRole('dialog', { name: f.observer.name });
  await expect(direct.getByRole('cell', { name: 'row52' })).toBeVisible();
  await direct.getByRole('button', { name: '再検索' }).click();
  await expect(direct.getByRole('cell', { name: 'row1', exact: true })).toBeVisible();
  await direct.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  expect(
    (await (await page.request.get(base + '/execute')).json()).session.attributes.ReadTimes,
  ).toBe('2');
});

test('direct read blocks retain one VM and globally sort evaluated rows', async ({ page }) => {
  const f = initialListingFixture('BrowserGlobalSort', 3);
  f.table.fields.push({ ...newField('RANK', 'rule rank'), type: 'INTEGER', virtual: true });
  f.selection.columns.push({
    source: f.table.id + '.RANK',
    caption: 'rank',
    options: '',
    visible: true,
  });
  f.selection.filters = [];
  f.selection.attributes.InitialReadCount = '1';
  f.selection.attributes.OrderBy = f.table.id + '.RANK(A)';
  f.selection.scripts = [
    {
      id: 'state',
      name: 'state',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `globalThis.xteaReads=(globalThis.xteaReads||0)+1;
      ${f.table.id}_RANK.value=({1:30,2:10,3:20})[Number(${f.table.id}_ID.value)];
      if(globalThis.xteaReads===2) ${f.table.id}_LABEL.value='VM-2';`,
    },
  ];
  const { project } = await create(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: f.selection.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.selection.id) }));
  const listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByRole('cell', { name: 'row1' })).toBeVisible();
  page.once('dialog', (prompt) => void prompt.accept());
  await listing.getByRole('button', { name: '続きを読む' }).click();
  await expect(listing.getByRole('cell', { name: 'VM-2' })).toBeVisible();
  page.once('dialog', (prompt) => void prompt.accept());
  await listing.getByRole('button', { name: '続きを読む' }).click();
  await expect(listing.locator('tbody tr')).toHaveCount(3);
  const rows = await listing.locator('tbody tr').allTextContents();
  expect(rows.map((row) => row.match(/VM-2|row[13]/)?.[0])).toEqual(['VM-2', 'row3', 'row1']);
});

test('normal one-row CALL returns to its existing page without an automatic requery or second child', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserCallStable', 1);
  f.selection.buttons = [];
  f.selection.attributes.InitialListing = 'T';
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const child = newFunction('BrowserCallStable_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var calls=Number(session.getAttribute('ChildCalls')||0)+1;
      session.setAttribute('ChildCalls',String(calls));
      instance.returnMap.put('RETURN_MESSAGE','child ' + calls);`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  const { project, base } = await create(page, f);
  let queries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) queries++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByText('child 1')).toBeVisible();
  await expect(listing.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(queries).toBe(1);
  await reloadSettled(page);
  listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByText('child 1')).toBeVisible();
  expect(queries).toBe(1);
  await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.ChildCalls,
    )
    .toBe('1');
});

test('read-rule-updated row stays selectable after the row-280 automatic detail return', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserReadUpdateAuto', 1);
  f.selection.buttons = [];
  f.selection.attributes.InitialListing = 'T';
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  f.selection.scripts[0]!.text = f.selection.scripts[0]!.text.replace(
    'op.execute();',
    "op.execute(); session.setAttribute('ReadRuleUpdated','yes');",
  );
  const child = newFunction('BrowserReadUpdateAuto_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var calls=Number(session.getAttribute('ChildCalls')||0)+1;
      session.setAttribute('ChildCalls',String(calls));
      instance.returnMap.put('RETURN_MESSAGE','child ' + calls);`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  const { project, base } = await create(page, f);
  let queries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) queries++;
  });

  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByText('child 1')).toBeVisible();
  await expect(listing.getByRole('cell', { name: 'row1', exact: true })).toBeVisible();
  expect(queries).toBe(1);

  const responsePromise = page.waitForResponse((response) => {
    if (response.request().method() !== 'POST' || !response.url().endsWith('/reply')) return false;
    try {
      const body = response.request().postDataJSON();
      return !!body && typeof body === 'object' && 'selection' in body;
    } catch {
      return false;
    }
  });
  await listing
    .getByRole('row')
    .filter({ hasText: 'row1' })
    .getByRole('button', { name: 'この行を選択', exact: true })
    .click();
  const selectionResponse = await responsePromise;
  const responseBody = await selectionResponse.text();
  const child2Visible = await listing
    .getByText('child 2')
    .isVisible()
    .catch(() => false);
  await expect(listing.getByRole('cell', { name: 'row1', exact: true })).toBeVisible();
  expect(queries).toBe(1);
  await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const after = (await (await page.request.get(base + '/execute')).json()) as {
    session: { attributes: Record<string, unknown> };
  };
  if (
    after.session.attributes.ReadRuleUpdated !== 'yes' ||
    after.session.attributes.ChildCalls !== '2' ||
    !child2Visible
  )
    throw new Error(
      JSON.stringify({
        status: selectionResponse.status(),
        responseBody,
        child2Visible,
        selection: selectionResponse.request().postDataJSON(),
        attributes: after.session.attributes,
      }),
    );
  expect(selectionResponse.status()).toBe(200);
});

test('post-write auto-CALL relists once with retained deferred filters and does not recurse', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserSaveRelist', 1);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.selection.scripts = [];
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const child = newFunction('BrowserSaveRelist_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'save',
      name: 'save',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `session.setAttribute('ChildCalls',String(Number(session.getAttribute('ChildCalls')||0)+1));
      var change=instance.createTableOperator('Update','${f.table.id}');
      change.addKeyValue('ID',1);change.setValueOf('LABEL','row1 updated');change.execute();
      instance.commit();instance.returnMap.put('RETURN_CODE','20');`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  const { project, base } = await create(page, f);
  let queries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) queries++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const listing = page.getByRole('dialog', { name: f.selection.name });
  await listing.getByRole('textbox', { name: '検索条件 対象名' }).fill('row1');
  await listing.getByRole('button', { name: '検索', exact: true }).click();
  await expect(listing.getByRole('cell', { name: 'row1 updated' })).toBeVisible();
  expect(queries).toBe(2);
  await reloadSettled(page);
  await expect(
    page
      .getByRole('dialog', { name: f.selection.name })
      .getByRole('cell', { name: 'row1 updated' }),
  ).toBeVisible();
  expect(queries).toBe(2);
  await page
    .getByRole('dialog', { name: f.selection.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.ChildCalls,
    )
    .toBe('1');
});

test('zero/all reads past the old page limit; explicit same-filter refresh reruns read effects, reload does not', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserAllRefresh', 52);
  f.selection.attributes.InitialReadCount = '0';
  f.selection.attributes.InitialListing = 'T';
  f.selection.scripts[0]!.text += `
    if (Number(${f.table.id}_ID.value) === 1)
      session.setAttribute('ListReads',String(Number(session.getAttribute('ListReads')||0)+1));
    if (Number(${f.table.id}_ID.value) === 52) session.setAttribute('LastVisited','row52');`;
  const { project, base } = await create(page, f);
  let queries = 0;
  let starts = 0;
  const rootPath = base + '/execute/' + f.root.id + '/start';
  const isRootStart = (request: import('@playwright/test').Request) =>
    request.method() === 'POST' && new URL(request.url()).pathname === rootPath;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) queries++;
    if (isRootStart(request)) starts++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  const initial = page.waitForResponse((response) => isRootStart(response.request()));
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const response = await initial;
  expect(response.ok(), await response.text()).toBe(true);
  const started = (await response.json()) as import('@xtea/model').ExecutionState;
  expect(started).toMatchObject({
    status: 'waiting',
    pending: { dialog: { kind: 'selection', functionId: f.selection.id } },
  });
  const dialog = started.pending!.dialog;
  if (dialog.kind !== 'selection') throw new Error('Expected the exact initial selection');
  // XF100.java:433–469 reads before display. Credit the start only when
  // it actually delivered the exact inline page; otherwise require /query.
  const inlineRead = dialog.page !== undefined;
  if (inlineRead) {
    expect(dialog.page).toMatchObject({ offset: 0, loadedCount: 50, readCount: 50, hasMore: true });
    expect(dialog.page!.records.map(({ key }) => key.ID)).toEqual(
      Array.from({ length: 50 }, (_, index) => String(index + 1)),
    );
  }
  const reads = () => queries + Number(inlineRead);
  let listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByRole('cell', { name: 'row1', exact: true })).toBeVisible();
  await expect(listing.getByRole('cell', { name: 'row52' })).toHaveCount(0);
  expect(reads()).toBe(1);
  expect(starts).toBe(1);
  await listing.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(listing.getByRole('cell', { name: 'row52' })).toBeVisible();
  expect(reads()).toBe(2);
  const queriesBeforeReload = queries;
  await reloadSettled(page);
  listing = page.getByRole('dialog', { name: f.selection.name });
  await expect(listing.getByRole('cell', { name: 'row52' })).toBeVisible();
  expect(starts).toBe(1);
  expect(queries).toBe(queriesBeforeReload);
  expect(reads()).toBe(2);
  await listing.getByRole('button', { name: '再検索' }).click();
  await expect(listing.getByRole('cell', { name: 'read' })).toBeVisible();
  expect(reads()).toBe(3);
  await listing.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(listing.getByRole('cell', { name: 'row52' })).toBeVisible();
  expect(reads()).toBe(4);
  await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const session = (await (await page.request.get(base + '/execute')).json()).session.attributes;
  expect(session.ListReads).toBe('2');
  expect(session.LastVisited).toBe('row52');
});
