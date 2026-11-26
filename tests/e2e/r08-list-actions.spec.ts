import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { readFile } from 'node:fs/promises';
import { readXlsx } from '../fixtures/read-xlsx';
import { isRetainedQuery } from './retained-query';
import { newFunction, newField } from '@xtea/model';
import { headerDetailFixture } from '../fixtures/header-detail';
import { r08ReviewFixture } from '../fixtures/r08-review';
import { focusOn, pressFocused, pressKey, reloadSettled, settled } from './support/settle';

test('configured XF100 buttons and LINKED calls retain state, keyboard/reload, composite keys and narrow layout', async ({
  page,
  playwright,
  baseURL,
}) => {
  const definition = headerDetailFixture('R08Browser');
  const doc = definition.documents[0]!,
    table = doc.tables[0]!,
    list = doc.functions[0]!,
    edit = doc.functions[2]!;
  table.fields.push({ ...newField('EXACT', '正確な整数'), type: 'BIGINT' });
  list.name = '一覧操作';
  list.attributes = { DetailFunction: edit.id, InitialListing: 'T' };
  list.filters = [
    { source: table.id + '.TITLE', caption: '名前の条件', options: 'SCAN', visible: true },
  ];
  list.columns.push({
    source: table.id + '.EXACT',
    caption: '正確な整数',
    options: '',
    visible: false,
  });
  edit.fields.push({
    source: table.id + '.EXACT',
    caption: '正確な整数',
    options: '',
    visible: true,
  });
  const call = newFunction('R08Explicit', table, 'XF000');
  call.table = '';
  call.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.size()!==1 || instance.parmMap.get('TEXT')!=='explicit') throw Error('parent parameter leak');
    var dialog=session.getInputDialog();var field=dialog.addField('引数','KANJI',0,'TEXT');field.setValue(instance.parmMap.get('TEXT'));
    dialog.request('ボタンCALL');instance.returnMap.put('RETURN_MESSAGE','CALL完了');instance.returnMap.put('RETURN_CODE','20');`,
    },
  ];
  const linked = newFunction('R08Linked', table, 'XF000');
  linked.table = '';
  linked.scripts = [
    {
      id: 'link',
      name: 'link',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.size()!==4 || instance.parmMap.get('target.YEAR')!==2026 || instance.parmMap.get('.YEAR')!==2026 || String(instance.parmMap.get('EXACT'))!=='9007199254740993') throw Error('typed mapping lost');
    var dialog=session.getInputDialog();var field=dialog.addField('送信値','KANJI',0,'TEXT');field.setSize(64);field.setValue(String(instance.parmMap.get('EXACT'))+':'+instance.parmMap.get('TAG'));
    dialog.request('列リンク');instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','表示してはいけない');`,
    },
  ];
  list.columns.find((column) =>
    column.source.endsWith('.TITLE'),
  )!.options = `LINKED_CALL(${linked.id}),LINKED_CALL_TO_PUT(${table.id}.TENANT;${table.id}.EXACT;${table.id}.CODE),LINKED_CALL_TO_PUT_TO(target.YEAR;EXACT;TAG)`;
  list.buttons = [
    { caption: '設定終了', action: 'EXIT', number: '2', position: 6 },
    { caption: '新規詳細', action: 'ADD', number: '6', position: 0 },
    { caption: '指定呼出', action: `CALL(${call.id},TEXT:explicit)`, number: '8', position: 1 },
    { caption: 'Excel出力', action: 'OUTPUT', number: '5', position: 2 },
    { caption: '未定義操作', action: 'UNKNOWN', number: '9', position: 3 },
  ];
  doc.functions.push(call, linked);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R08 list actions' } })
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
        await page.request.post(base + '/execute/' + edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              TENANT: '2026',
              CODE: code,
              TITLE: 'タイトル' + code,
              EXACT: '9007199254740993',
            },
          },
        })
      ).ok(),
    ).toBe(true);
  let reads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads++;
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Direct start with parent controls proves ADD/CALL do not leak them, and XF100 ignores disabled-number hints.
  const run = await (
    await page.request.post(base + '/execute/' + list.id + '/start', {
      data: {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: { LEAK: 'private', DISABLED_BUTTON_LIST: '6,8,2' },
      },
    })
  ).json();
  await page.goto('/#/projects/' + project.id + '/run');
  let listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await expect(listing.getByRole('button', { name: 'Excel出力', exact: true })).toBeEnabled();
  await expect(listing.getByRole('button', { name: '新規詳細' })).toBeEnabled();
  await expect(listing.getByRole('button', { name: '未定義操作' })).toBeDisabled();
  const initialReads = reads;
  await focusOn(listing.getByRole('button', { name: '新規詳細' }));
  await pressFocused(page, 'F6');
  let detail = page.getByRole('dialog', { name: edit.name, exact: true });
  await expect(detail.getByLabel('年度', { exact: true })).toHaveValue('');
  await expect(detail.getByLabel('コード', { exact: true })).toHaveValue('');
  await detail.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await settled(page);
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  expect(reads).toBe(initialReads);
  await listing.getByRole('button', { name: '新規詳細' }).click();
  detail = page.getByRole('dialog', { name: edit.name, exact: true });
  await detail.getByLabel('年度', { exact: true }).fill('2026');
  await detail.getByLabel('コード', { exact: true }).fill('C');
  await detail.getByLabel('プロジェクト名', { exact: true }).fill('新しい行');
  await detail.getByLabel('正確な整数', { exact: true }).fill('9007199254740993');
  await detail.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(3);
  const postSaveReads = reads;
  // Interactive CALL is retained across reload; code20 causes one relist, unlike LINKED code20.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let heldCalls = 0;
  await page.route('**/execute/runs/' + run.id + '/reply', async (route) => {
    const input = route.request().postDataJSON();
    if (input.action === 'selectionButton' && input.source === '2') {
      heldCalls++;
      await held;
    }
    await route.continue();
  });
  await focusOn(listing.getByRole('button', { name: '指定呼出' }));
  await pressFocused(page, 'F8');
  await expect(listing.getByRole('button', { name: '新規詳細' })).toBeDisabled();
  await expect(listing.getByLabel('候補を検索', { exact: true })).toBeDisabled();
  // raw-keys: the held CALL keeps the app pending; the second key must not send another.
  await page.keyboard.press('F6');
  await expect.poll(() => heldCalls).toBe(1);
  release();
  const callDialog = page.getByRole('dialog', { name: 'ボタンCALL', exact: true });
  await expect(callDialog.getByLabel('引数', { exact: true })).toHaveValue('explicit');
  await reloadSettled(page);
  await expect(callDialog.getByLabel('引数', { exact: true })).toHaveValue('explicit');
  expect(reads).toBe(postSaveReads);
  await callDialog.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(3);
  const preLinkReads = reads;
  await page.setViewportSize({ width: 390, height: 844 });
  await focusOn(
    listing.getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true }),
  );
  await pressFocused(page, 'Enter');
  const linkDialog = page.getByRole('dialog', { name: '列リンク', exact: true });
  await expect(linkDialog.getByLabel('送信値', { exact: true })).toHaveAttribute('maxlength', '64');
  await expect(linkDialog.getByLabel('送信値', { exact: true })).toHaveValue('9007199254740993:A');
  await linkDialog.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  expect(reads).toBe(preLinkReads);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  // RV-R08-03: the live metadata control uses an index key, not its DataSource.
  const conditions = page.waitForResponse((response) => isRetainedQuery(response.request()));
  await listing.getByLabel('検索条件 名前の条件', { exact: true }).fill('タイトル');
  expect((await conditions).ok()).toBe(true);
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  // OUTPUT is a file read of this retained page, not a reply, child launch or relist.
  const filtered = page.waitForResponse((response) => isRetainedQuery(response.request()));
  await listing.getByLabel('候補を検索', { exact: true }).fill('タイトル');
  expect((await filtered).ok()).toBe(true);
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  const ascending = page.waitForResponse((response) => isRetainedQuery(response.request()));
  await listing.getByRole('button', { name: 'プロジェクト名', exact: true }).click();
  expect((await ascending).ok()).toBe(true);
  await expect(listing.getByRole('button', { name: 'Excel出力', exact: true })).toBeEnabled();
  const descending = page.waitForResponse((response) => isRetainedQuery(response.request()));
  await listing.getByRole('button', { name: 'プロジェクト名 ↑', exact: true }).click();
  expect((await descending).ok()).toBe(true);
  await expect(
    listing.getByRole('button', { name: 'リンク プロジェクト名 2026 / B', exact: true }),
  ).toBeVisible();
  await expect(listing.getByRole('button', { name: 'Excel出力', exact: true })).toBeEnabled();
  const outputUrl = base + '/execute/runs/' + run.id + '/output/excel';
  const beforeOutput = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  const outputReads = reads;
  await page.route('**/output/excel', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: '一覧出力の失敗' }),
    }),
  );
  await listing.getByRole('button', { name: 'Excel出力', exact: true }).click();
  await expect(listing.getByRole('alert')).toContainText('一覧出力の失敗');
  await expect(listing.getByLabel('候補を検索', { exact: true })).toHaveValue('タイトル');
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  expect(await (await page.request.get(base + '/execute/runs/' + run.id)).json()).toEqual(
    beforeOutput,
  );
  await page.unroute('**/output/excel');
  let releaseOutput!: () => void;
  const outputHeld = new Promise<void>((resolve) => {
    releaseOutput = resolve;
  });
  let outputCalls = 0;
  await page.route('**/output/excel', async (route) => {
    outputCalls++;
    await outputHeld;
    await route.continue();
  });
  const outputRequest = page.waitForRequest((request) => request.url().endsWith('/output/excel'));
  const outputResponse = page.waitForResponse((response) =>
    response.url().endsWith('/output/excel'),
  );
  const download = page.waitForEvent('download');
  await pressKey(listing.getByRole('button', { name: 'Excel出力', exact: true }), 'F5');
  await expect(listing.getByRole('button', { name: 'Excel出力', exact: true })).toBeDisabled();
  await expect(listing.getByRole('button', { name: '新規詳細' })).toBeDisabled();
  await expect(listing.getByLabel('候補を検索', { exact: true })).toBeDisabled();
  // raw-keys: the held output keeps the app pending; repeated keys must not send another.
  await page.keyboard.press('F5');
  // raw-keys: the held output keeps the app pending; F6 must not start a duplicate output.
  await page.keyboard.press('F6');
  expect(outputCalls).toBe(1);
  releaseOutput();
  const file = await download;
  expect(file.suggestedFilename()).toBe(list.name + '.xlsx');
  const bytes = await readFile((await file.path())!);
  const sheet = readXlsx(bytes)['xl/worksheets/sheet1.xml']!;
  expect(sheet).toContain('プロジェクト名');
  expect(sheet).toContain('名前の条件: タイトル');
  expect(sheet.indexOf('タイトルB')).toBeLessThan(sheet.indexOf('タイトルA'));
  expect(sheet).not.toContain('新しい行');
  expect(sheet).not.toContain('正確な整数');
  expect(sheet).not.toContain('9007199254740993');
  expect((await outputResponse).headers()['cache-control']).toBe('no-store');
  const outputInput = (await outputRequest).postDataJSON();
  expect(outputInput.source).toBe('3');
  expect(outputInput.values).toMatchObject({ '0': 'タイトル' });
  expect((await page.request.post(outputUrl, { data: outputInput })).status()).toBe(200);
  expect(await (await page.request.post(outputUrl, { data: outputInput })).body()).toEqual(bytes);
  const foreign = await playwright.request.newContext({ baseURL });
  try {
    expect((await foreign.post(outputUrl, { data: outputInput })).status()).toBe(404);
  } finally {
    await foreign.dispose();
  }
  const other = await (
    await page.request.post('/api/projects', { data: { name: 'Other output owner' } })
  ).json();
  expect(
    (
      await page.request.post(outputUrl.replace(project.id, other.project.id), {
        data: outputInput,
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await page.request.post(outputUrl, { data: { ...outputInput, stepId: crypto.randomUUID() } })
    ).status(),
  ).toBe(409);
  expect(
    (await page.request.post(outputUrl, { data: { ...outputInput, source: '1' } })).status(),
  ).toBe(409);
  expect(
    (
      await page.request.post(outputUrl, { data: { ...outputInput, columns: ['forged.column'] } })
    ).status(),
  ).toBe(409);
  expect(
    (
      await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
        data: {
          stepId: outputInput.stepId,
          action: 'selectionButton',
          source: '3',
          values: {},
          cancel: false,
        },
      })
    ).status(),
  ).toBe(422);
  expect(await (await page.request.get(base + '/execute/runs/' + run.id)).json()).toEqual(
    beforeOutput,
  );
  expect(reads).toBe(outputReads);
  await expect(listing.getByRole('button', { name: 'Excel出力', exact: true })).toBeEnabled();
  await reloadSettled(page);
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByLabel('候補を検索', { exact: true })).toHaveValue('タイトル');
  await expect(listing.getByLabel('検索条件 名前の条件', { exact: true })).toHaveValue('タイトル');
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  await expect(
    listing.getByRole('button', { name: 'プロジェクト名 ↓', exact: true }),
  ).toBeVisible();
  expect(reads).toBe(outputReads);
  await expect(listing.getByRole('button', { name: '設定終了' })).toBeInViewport();
  await listing.getByRole('button', { name: '設定終了' }).click();
  expect((await page.request.post(outputUrl, { data: outputInput })).status()).toBe(409);
  await expect(listing).toHaveCount(0);
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '00', LEAK: 'private' });
  expect(done.result).not.toHaveProperty('TEXT');
  expect(errors).toEqual([]);
});

test('RV-01: checked offered rows survive CALL cancel/00, LINKED20 and recoverable exception, but relists clear them', async ({
  page,
}) => {
  const { list, base, run } = await r08ReviewFixture(page);
  const listing = page.getByRole('dialog', { name: list.name, exact: true });
  const a = listing.getByRole('checkbox', { name: '行を選択 2026 / A', exact: true });
  const b = listing.getByRole('checkbox', { name: '行を選択 2026 / B', exact: true });
  const call = page.getByRole('dialog', { name: 'チェック子CALL', exact: true });
  const link = page.getByRole('dialog', { name: 'チェック子LINKED', exact: true });
  let reads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads++;
  });
  await a.check();
  await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).click();
  await expect(call.getByLabel('結果コード', { exact: true })).toHaveValue('00');
  await reloadSettled(page);
  await expect(call.getByLabel('結果コード', { exact: true })).toHaveValue('00');
  await call.getByRole('button', { name: '確定', exact: true }).click();
  await expect(a).toBeChecked();
  await expect(b).not.toBeChecked();
  expect(reads).toBe(0);
  // Replace (not merely add to) the old checked set, then cancel the child normally.
  await a.uncheck();
  await b.check();
  await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).click();
  await call.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(a).not.toBeChecked();
  await expect(b).toBeChecked();
  expect(reads).toBe(0);
  const download = page.waitForEvent('download');
  await listing.getByRole('button', { name: 'Excel出力', exact: true }).click();
  expect(
    readXlsx(await readFile((await (await download).path())!))['xl/worksheets/sheet1.xml'],
  ).toContain('プロジェクト名');
  await expect(a).not.toBeChecked();
  await expect(b).toBeChecked();
  await reloadSettled(page);
  await expect(b).toBeChecked();
  expect(reads).toBe(0);
  await listing
    .getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true })
    .click();
  await link.getByRole('button', { name: '確定', exact: true }).click();
  await expect(b).toBeChecked();
  await reloadSettled(page);
  await expect(b).toBeChecked();
  expect(reads).toBe(0);
  await listing
    .getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true })
    .click();
  await link.getByLabel('リンク結果', { exact: true }).fill('fail');
  await link.getByRole('button', { name: '確定', exact: true }).click();
  // XF000.java:349–357,579–627 returns99; LINKED does not invent an alert.
  await settled(page);
  const linked99 = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(linked99.status).toBe('waiting');
  expect(linked99.logs.join(' ')).toContain('linked failure');
  await expect(a).not.toBeChecked();
  await expect(b).toBeChecked();
  expect(reads).toBe(0);
  for (const code of ['10', '20', '30']) {
    await a.check();
    await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).click();
    await call.getByLabel('結果コード', { exact: true }).fill(code);
    await call.getByRole('button', { name: '確定', exact: true }).click();
    await expect(a).not.toBeChecked();
    await expect(b).not.toBeChecked();
  }
  expect(reads).toBe(3);
  // XF000 exceptions return99 (XF000.java:349–357,579–627); XF100 keeps
  // its checkbox screen and offers, just as for an ordinary CALL code99.
  await a.check();
  await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).click();
  await call.getByLabel('結果コード', { exact: true }).fill('fail');
  await call.getByRole('button', { name: '確定', exact: true }).click();
  await expect(listing).toBeVisible();
  await expect(a).toBeChecked();
  await expect(b).not.toBeChecked();
  await settled(page);
  const returned99 = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(returned99.status).toBe('waiting');
  expect(returned99.logs.join(' ')).toContain('call failure');
  expect(reads).toBe(3);
  await listing.getByRole('button', { name: '設定終了', exact: true }).click();
  await expect(listing).toHaveCount(0);
});

test('configured RETURN_ROWS and NULL retain authoritative source return semantics in the browser', async ({
  page,
}) => {
  const { list, table, base, run } = await r08ReviewFixture(page);
  const listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByRole('button', { name: 'チェックを返信', exact: true })).toBeDisabled();
  await listing.getByRole('checkbox', { name: '行を選択 2026 / B', exact: true }).check();
  await listing.getByRole('checkbox', { name: '行を選択 2026 / A', exact: true }).check();
  await pressKey(listing.getByRole('button', { name: 'チェックを返信', exact: true }), 'F4');
  await expect(listing.getByRole('button', { name: '空値を返信', exact: true })).toBeEnabled();
  await expect(
    listing.getByRole('checkbox', { name: '行を選択 2026 / B', exact: true }),
  ).toBeChecked();
  await pressKey(listing.getByRole('button', { name: '空値を返信', exact: true }), 'F3');
  await expect(listing).toHaveCount(0);
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status).toBe('completed');
  expect(done.result).toMatchObject({
    RETURN_CODE: '10',
    TENANT: 0,
    CODE: '',
    [table.id + '.CODE']: 'A<ListSeparator>B',
  });
});

for (const nested of [false, true])
  for (const route of ['MENU', 'self'])
    test(`RV-R08-05: shared row-return values survive refresh/reload before ${route} routing (nested=${nested})`, async ({
      page,
    }) => {
      const definition = headerDetailFixture('Shared' + nested + route);
      const document = definition.documents[0]!,
        table = document.tables[0]!,
        list = document.functions[0]!,
        edit = document.functions[2]!;
      const child = newFunction('SharedChild', table, 'XF000');
      child.table = '';
      child.scripts = [
        {
          id: 'child',
          name: 'child',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
          var box=instance.parmMap.get('BOX');box.childOnly={value:0};
          instance.returnMap.put('CHILD_ONLY',box.childOnly);
          instance.returnMap.put('RETURN_CODE','20');
          instance.returnMap.put('RETURN_TO','${route === 'self' ? list.id : route}');`,
        },
      ];
      list.name = '共有参照一覧';
      list.attributes = { DetailFunction: child.id, InitialListing: 'T' };
      list.buttons = [{ caption: '共有終了', action: 'EXIT', position: 6, number: '2' }];
      list.scripts = [
        {
          id: 'read',
          name: 'read',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `
          var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
          if(n===1) var held=instance.parmMap.get('BOX');
          if(n===3) {
            held.value=1;held.childOnly.value=2;
            session.getInputDialog().request('共有値の再読取');
          }`,
        },
      ];
      const root = newFunction('SharedRoot', table, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'root',
          name: 'root',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
          var held=instance.parmMap.get('BOX');instance.callFunction('${list.id}');
          if(instance.returnMap.get('BOX')!==held || instance.returnMap.get('CHILD_ONLY')!==held.childOnly) throw Error('shared aliases lost');
          instance.returnMap.put('ALIASES_OK',true);`,
        },
      ];
      document.functions.push(child, root);
      const { project } = await (
        await page.request.post('/api/projects', {
          data: { name: 'R08 shared refresh' },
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
            data: { revision: 1, documentId: document.id },
          })
        ).ok(),
      ).toBe(true);
      for (const code of ['A', 'B'])
        expect(
          (
            await page.request.post(base + '/execute/' + edit.id + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: { TENANT: '2026', CODE: code, TITLE: code } },
            })
          ).ok(),
        ).toBe(true);
      const run = await (
        await page.request.post(base + '/execute/' + (nested ? root.id : list.id) + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: 1,
            parameters: { BOX: { value: 0 } },
          },
        })
      ).json();
      await page.goto('/#/projects/' + project.id + '/run');
      const listing = page.getByRole('dialog', { name: list.name, exact: true });
      await expect(listing.getByRole('button', { name: 'この行を選択', exact: true })).toHaveCount(
        2,
      );
      await listing.getByRole('button', { name: 'この行を選択', exact: true }).first().click();
      await settled(page);
      const refresh = page.getByRole('dialog', { name: '共有値の再読取', exact: true });
      await expect(refresh).toBeVisible();
      await reloadSettled(page);
      await expect(refresh).toBeVisible();
      await refresh.getByRole('button', { name: '確定', exact: true }).click();
      if (route === 'self') {
        await expect(
          listing.getByRole('button', { name: 'この行を選択', exact: true }),
        ).toHaveCount(2);
        await listing.getByRole('button', { name: '共有終了', exact: true }).click();
      }
      await expect(listing).toHaveCount(0);
      const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({
        BOX: { value: 1, childOnly: { value: 2 } },
        CHILD_ONLY: { value: 2 },
        RETURN_CODE: '20',
      });
      expect(done.result.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
      if (nested) expect(done.result.ALIASES_OK).toBe(true);
    });

for (const keys of ['position', 'number'] as const) {
  test(
    'RV-02: keyboard resolves duplicate ' + keys + ' definitions through the final Position action',
    async ({ page }) => {
      const { list } = await r08ReviewFixture(page, keys);
      const listing = page.getByRole('dialog', { name: list.name, exact: true });
      const call = page.getByRole('dialog', { name: 'チェック子CALL', exact: true });
      await expect(listing.getByRole('button', { name: '上書きされるADD' })).toHaveCount(0);
      await expect(
        listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }),
      ).toHaveAttribute('aria-keyshortcuts', keys === 'position' ? 'F6 F8' : 'F6');
      for (const key of ['F6', 'F8']) {
        await focusOn(listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }));
        await pressFocused(page, key);
        await expect(call.getByLabel('結果コード', { exact: true })).toHaveValue(
          keys === 'number' && key === 'F8' ? '20' : '00',
        );
        await call.getByRole('button', { name: '閉じる', exact: true }).click();
        await expect(listing).toBeVisible();
      }
      await listing.getByRole('button', { name: '設定終了', exact: true }).click();
    },
  );
}
