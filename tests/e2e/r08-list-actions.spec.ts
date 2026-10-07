import { test, expect } from '@playwright/test';
import { isRetainedQuery } from './retained-query';
import { newFunction, newField } from '@xtea/model';
import { headerDetailFixture } from '../fixtures/header-detail';
import { r08ReviewFixture } from '../fixtures/r08-review';

test('configured XF100 buttons and LINKED calls retain state, keyboard/reload, composite keys and narrow layout', async ({
  page,
}) => {
  const definition = headerDetailFixture('R08Browser');
  const doc = definition.documents[0]!,
    table = doc.tables[0]!,
    list = doc.functions[0]!,
    edit = doc.functions[2]!;
  table.fields.push({ ...newField('EXACT', '正確な整数'), type: 'BIGINT' });
  list.name = '一覧操作';
  list.attributes = { DetailFunction: edit.id, InitialListing: 'T' };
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
  await expect(listing.getByRole('button', { name: 'Excel出力（未対応）' })).toBeDisabled();
  await expect(listing.getByRole('button', { name: 'Excel出力（未対応）' })).toHaveAttribute(
    'title',
    /R32/,
  );
  await expect(listing.getByRole('button', { name: '新規詳細' })).toBeEnabled();
  const initialReads = reads;
  await listing.getByRole('button', { name: '新規詳細' }).focus();
  await page.keyboard.press('F6');
  let detail = page.getByRole('dialog', { name: edit.name, exact: true });
  await expect(detail.getByLabel('年度', { exact: true })).toHaveValue('');
  await expect(detail.getByLabel('コード', { exact: true })).toHaveValue('');
  await detail.getByRole('button', { name: 'キャンセル', exact: true }).click();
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
  await listing.getByRole('button', { name: '指定呼出' }).focus();
  await page.keyboard.press('F8');
  await expect(listing.getByRole('button', { name: '新規詳細' })).toBeDisabled();
  await expect(listing.getByLabel('候補を検索', { exact: true })).toBeDisabled();
  await page.keyboard.press('F6');
  await expect.poll(() => heldCalls).toBe(1);
  release();
  const callDialog = page.getByRole('dialog', { name: 'ボタンCALL', exact: true });
  await expect(callDialog.getByLabel('引数', { exact: true })).toHaveValue('explicit');
  await page.reload();
  await expect(callDialog.getByLabel('引数', { exact: true })).toHaveValue('explicit');
  expect(reads).toBe(postSaveReads);
  await callDialog.getByRole('button', { name: '確定', exact: true }).click();
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(3);
  const preLinkReads = reads;
  await page.setViewportSize({ width: 390, height: 844 });
  await listing
    .getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  const linkDialog = page.getByRole('dialog', { name: '列リンク', exact: true });
  await expect(linkDialog.getByLabel('送信値', { exact: true })).toHaveAttribute('maxlength', '64');
  await expect(linkDialog.getByLabel('送信値', { exact: true })).toHaveValue('9007199254740993:A');
  await linkDialog.getByRole('button', { name: '確定', exact: true }).click();
  listing = page.getByRole('dialog', { name: list.name, exact: true });
  await expect(listing.getByText('CALL完了', { exact: true })).toBeVisible();
  expect(reads).toBe(preLinkReads);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await expect(listing.getByRole('button', { name: '設定終了' })).toBeInViewport();
  await listing.getByRole('button', { name: '設定終了' }).click();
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
  await page.reload();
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
  await listing
    .getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true })
    .click();
  await link.getByRole('button', { name: '確定', exact: true }).click();
  await expect(b).toBeChecked();
  await page.reload();
  await expect(b).toBeChecked();
  expect(reads).toBe(0);
  await listing
    .getByRole('button', { name: 'リンク プロジェクト名 2026 / A', exact: true })
    .click();
  await link.getByLabel('リンク結果', { exact: true }).fill('fail');
  await link.getByRole('button', { name: '確定', exact: true }).click();
  await expect(listing.getByRole('alert')).toContainText('linked failure');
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
  // A fatal CALL exception closes the source list rather than restoring a checkbox screen.
  await a.check();
  await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).click();
  await call.getByLabel('結果コード', { exact: true }).fill('fail');
  await call.getByRole('button', { name: '確定', exact: true }).click();
  await expect(listing).toHaveCount(0);
  const failed = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('call failure');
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
        await listing.getByRole('button', { name: 'チェックを保持CALL', exact: true }).focus();
        await page.keyboard.press(key);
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
