import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { newFunction } from '@xtea/model';
import { multiRowFixture } from '../fixtures/multi-row';
import { promptFixture } from '../fixtures/prompt';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

test('a Web-created record prompt closes RETURN_ROWS to its caller without exchanging code-10 columns', async ({
  page,
}) => {
  const definition = promptFixture('Selected'),
    doc = definition.documents[0]!;
  const table = doc.tables[1]!,
    projectTable = doc.tables[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'Selected_SELECT')!;
  lookup.attributes.ParmType = 'KEYS';
  lookup.buttons = [
    { caption: '選択行を返す', action: 'RETURN_ROWS' },
    { caption: '空値を返す', action: 'NULL' },
  ];
  const form = doc.functions.find((fn) => fn.id === 'Selected_TASK_EDIT')!;
  form.fields.find((field) => field.source === table.id + '.OWNER')!.options =
    `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${table.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${projectTable.id}.TENANT),PROMPT_CALL_TO_GET(${projectTable.id}.TITLE),PROMPT_CALL_TO_GET_TO(${table.id}.LABEL)`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '複数プロンプト' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/Selected_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /Selected_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  let record = page.getByRole('dialog');
  await record.getByLabel('所属年度', { exact: true }).fill('2026');
  await record.getByLabel('作業番号', { exact: true }).fill('1');
  await record.getByLabel('作業名', { exact: true }).fill('draft');
  await record.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  let prompt = page.getByRole('dialog', { name: 'プロジェクトの選択' });
  let lookupQueries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) lookupQueries++;
  });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  // Search is debounced. Reload a known offered page rather than assuming
  // navigation cancelled the first search before the server accepted it.
  await expect(prompt.getByRole('checkbox', { name: /行を選択/ })).toHaveCount(2);
  expect(lookupQueries).toBe(1);
  await reloadSettled(page);
  prompt = page.getByRole('dialog', { name: 'プロジェクトの選択' });
  await expect(prompt.getByRole('checkbox', { name: /行を選択/ })).toHaveCount(2);
  await prompt
    .getByRole('checkbox', { name: /行を選択/ })
    .first()
    .check();
  await prompt
    .getByRole('checkbox', { name: /行を選択/ })
    .nth(1)
    .check();
  expect(lookupQueries).toBe(1); // Recovery keeps the offered page without rereading.
  await prompt.getByRole('button', { name: '選択行を返す' }).click();
  await settled(page);
  record = page.getByRole('dialog', { name: '作業編集', exact: true });
  await expect(record.getByLabel('作業名', { exact: true })).toHaveValue('draft');
  await record.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  prompt = page.getByRole('dialog', { name: 'プロジェクトの選択' });
  await prompt.getByRole('button', { name: '空値を返す' }).click();
  await expect(record.getByLabel('作業名', { exact: true })).toHaveValue('draft'); // KEYS NULL leaves TITLE alone
  await record.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const saved = await readRecords(page, base + '/execute/Selected_TASK_EDIT/records', {
    settle: true,
  });
  expect(saved.records).toHaveLength(0);
});

test('XF100 filter exchanges code 10 immediately; aggregate field prompt preserves its draft', async ({
  page,
}) => {
  const definition = promptFixture('LegacyRows'),
    doc = definition.documents[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'LegacyRows_SELECT')!;
  lookup.buttons = [
    { action: 'RETURN_ROWS', caption: '行を返す' },
    { action: 'NULL', caption: '空値を返す' },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '旧画面の診断' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/LegacyRows_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'A計画' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/LegacyRows_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'draft', COST: '1.0' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const root = page.getByRole('dialog', { name: 'プロジェクト一覧', exact: true });
  await root.getByRole('button', { name: '検索', exact: true }).click();
  await expect(root.getByRole('cell', { name: 'A計画', exact: true })).toBeVisible();
  let parentQueries = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request) && request.postDataJSON()?.query.parameters === '{}')
      parentQueries++;
  });
  await page.clock.pauseAt(new Date('2026-10-06T00:00:00Z'));
  await root.getByLabel('検索条件 選択コード').fill('draft');
  // Keep the real prompt reply pending beyond the parent's debounce. A prompt
  // claims that retained step; its unsent draft must not race a second query.
  let markFetched!: (status: number) => void;
  const fetched = new Promise<number>((resolve) => (markFetched = resolve));
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    '**' + base + '/execute/runs/*/reply',
    async (route) => {
      expect(route.request().postDataJSON().action).toBe('selectionPrompt');
      const response = await route.fetch();
      markFetched(response.status());
      await held;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await root.getByRole('button', { name: '選択コードを検索して選択' }).click();
    expect(await fetched).toBe(200);
    await page.clock.runFor(220);
  } finally {
    release();
  }
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await expect(prompt).toBeVisible();
  await page.clock.resume();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt.getByRole('checkbox', { name: /行を選択/ }).check();
  await prompt.getByRole('button', { name: '行を返す', exact: true }).click();
  await expect(prompt).toHaveCount(0); // XF100 filter supplies RETURN_TO=caller, including code10.
  await expect(root.getByLabel('検索条件 選択コード')).toHaveValue('A');
  await expect(root.getByRole('cell', { name: 'A計画', exact: true })).toBeVisible();
  await page.clock.pauseAt(new Date('2026-10-06T00:01:00Z'));
  await page.clock.runFor(220);
  await expect(root.getByRole('cell', { name: 'A計画', exact: true })).toBeVisible();
  expect(parentQueries).toBe(1); // Successful GET relists exactly once; no redundant child close.
  await page.clock.resume();
  await root.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(root).toHaveCount(0);
  await page.getByRole('button', { name: /LegacyRows_BATCH/ }).click();
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  const row = page.getByRole('region', { name: '明細行 1', exact: true });
  const aggregatePrompt = row.getByRole('button', { name: '作業名を検索して選択' });
  await expect(aggregatePrompt).toBeEnabled();
  await aggregatePrompt.click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt.getByRole('checkbox', { name: /行を選択/ }).check();
  await prompt.getByRole('button', { name: '行を返す', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('draft');
  const saved = await readRecords(page, base + '/execute/LegacyRows_TASK_EDIT/records', {
    settle: true,
    // This observes the durable row while the editor is still waiting, without
    // ending or borrowing the editor's Session.
    ...(process.env.XTEA_S12_FORCE_HOST === '1' && {
      headers: { 'X-Xtea-Tab': crypto.randomUUID() },
    }),
  });
  expect(saved.records[0].values['LegacyRows_TASK.LABEL']).toBe('draft');
});

test('root XF100 unsearched drafts survive prompt cancel, reload and mapping error without rereading its page or VM', async ({
  page,
}) => {
  const definition = promptFixture('BrowserDraft');
  const doc = definition.documents[0]!;
  const list = doc.functions[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'BrowserDraft_SELECT')!;
  list.scripts = [
    {
      id: 'retain',
      name: 'retain',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var n=(instance.getVariant('reads')||0)+1;
      if(n===1) {
        instance.executeScript("var parentBinding=17");
        BrowserDraft_PROJECT_TITLE.marker=17;
        instance.setVariant('field',BrowserDraft_PROJECT_TITLE);
      }
      if(parentBinding!==17 || instance.getVariant('field').marker!==17)
        throw Error('parent VM or field recreated');
      instance.setVariant('reads',n); BrowserDraft_PROJECT_TITLE.value='read '+n;`,
    },
  ];
  const child = newFunction('BrowserDraft_INVALID', doc.tables[0]!, 'XF000');
  child.scripts = [
    {
      id: 'invalid',
      name: 'invalid',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('RETURN_TO','${list.id}');
      instance.returnMap.put('BrowserDraft_PROJECT.CODE',{invalid:'value'});`,
    },
  ];
  lookup.attributes.DetailFunction = child.id;
  lookup.buttons.push({ action: 'RETURN_ROWS', caption: '行を返す' });
  doc.functions.push(child);
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: 'Root filter drafts' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/BrowserDraft_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'offered' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const root = page.getByRole('dialog', { name: list.name, exact: true });
  await root.getByRole('button', { name: '検索', exact: true }).click();
  await expect(root.getByRole('cell', { name: 'read 1', exact: true })).toBeVisible();
  let parentQueries = 0;
  const childSteps = new Set<string>();
  page.on('request', (request) => {
    if (!isRetainedQuery(request)) return;
    const body = request.postDataJSON();
    if (body?.query.parameters === '{}' && !childSteps.has(body.stepId)) parentQueries++;
  });
  await page.clock.pauseAt(new Date('2026-10-06T00:00:00Z'));
  const input = root.getByLabel('検索条件 選択コード');
  await input.fill('unsent before cancel');
  await root.getByRole('button', { name: '選択コードを検索して選択' }).click();
  const prompt = page.getByRole('dialog', { name: lookup.name, exact: true });
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('unsent before cancel');
  await page.clock.runFor(220);
  await expect(root.getByRole('cell', { name: 'read 1', exact: true })).toBeVisible();
  expect(parentQueries).toBe(0);
  await reloadSettled(page);
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('unsent before cancel');
  await expect(root.getByRole('cell', { name: 'read 1', exact: true })).toBeVisible();
  await input.fill('unsent before error');
  const opening = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON().action === 'selectionPrompt',
  );
  await root.getByRole('button', { name: '選択コードを検索して選択' }).click();
  const childOffer = await (await opening).json();
  expect(childOffer.pending.dialog.functionId).toBe(lookup.id);
  // Switched selection owns the child's query parameters on the host. Use the
  // offered step, not the client's empty parameter envelope, to classify it.
  childSteps.add(childOffer.pending.stepId);
  await page.clock.resume();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('checkbox', { name: /行を選択/ })).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: '行を返す', exact: true })).toBeDisabled();
  await prompt.getByRole('button', { name: 'この行を選択' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(
    root.getByRole('status').filter({ hasText: '候補の呼出を終了しました' }),
  ).toBeVisible();
  await expect(input).toHaveValue('unsent before error');
  await expect(root.getByRole('cell', { name: 'read 1', exact: true })).toBeVisible();
  await page.clock.pauseAt(new Date('2026-10-06T00:01:00Z'));
  await page.clock.runFor(220); // A restored unsent draft must not schedule a parent read.
  expect(parentQueries).toBe(0);
  await root.getByRole('button', { name: '初期条件に戻す' }).click();
  await root.getByRole('button', { name: '再検索', exact: true }).click();
  await page.clock.resume();
  await expect(root.getByRole('cell', { name: 'read 2', exact: true })).toBeVisible();
  expect(parentQueries).toBe(1); // Explicit search resumes the same retained field/variant/global.
  await root.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(root).toHaveCount(0);
});

test('an imported list returns selected rows across pages and resumes its caller after reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一覧の複数選択' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = multiRowFixture('BrowserRows', 65);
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
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await expect(dialog.getByRole('checkbox', { name: '行を選択 1', exact: true })).toBeVisible();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await dialog.getByRole('checkbox', { name: '行を選択 1', exact: true }).check();
  await dialog.getByRole('button', { name: '次へ', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '行を選択 52', exact: true }).check();
  await expect(dialog.getByText('2件を選択', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/multi-row-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('1、52');
  expect(errors).toEqual([]);
});

test('without a return target the confirmed row set survives a reload until the list closes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '複数返信後も一覧を保持' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = multiRowFixture('HeldRows', 3, 'none');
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
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await dialog.getByRole('checkbox', { name: '行を選択 1', exact: true }).check();
  await dialog.getByRole('checkbox', { name: '行を選択 3', exact: true }).check();
  await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: '選択内容を確定' })).toBeVisible();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await expect(dialog.getByRole('checkbox', { name: '行を選択 1', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '行を選択 3', exact: true })).toBeChecked();
  await dialog.getByRole('checkbox', { name: '行を選択 3', exact: true }).uncheck();
  // Closing returns the last confirmed set, not unsubmitted checkbox changes.
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('1、3');
});

test('NULL amounts stay empty in the list and return the original sentinel to the caller', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'NULLを含む複数返信' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = multiRowFixture('NullColumns', 2);
  f.selection.columns.find((column) => column.source.endsWith('.AMOUNT'))!.visible = true;
  f.root.scripts[0]!.text =
    f.root.scripts[0]!.text.replace("id===1?'999999999999999999.99':'0'", 'null') +
    `\ninstance.returnMap.put('RETURN_MESSAGE','金額の返信: '+instance.returnMap.get('${f.table.id}.AMOUNT'));`;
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
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await expect(dialog.getByRole('cell', { name: '—', exact: true })).toHaveCount(2);
  await dialog.getByRole('checkbox', { name: '行を選択 1', exact: true }).check();
  await dialog.getByRole('checkbox', { name: '行を選択 2', exact: true }).check();
  await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('金額の返信: 0.0<ListSeparator>0.0');
  // Opening the same imported function again still reads physical NULLs.
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(dialog.getByRole('cell', { name: '—', exact: true })).toHaveCount(2);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  expect(errors).toEqual([]);
});
