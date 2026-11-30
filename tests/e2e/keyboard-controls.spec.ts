import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect, type Page, type Request } from './support/runtime-test';
import { readFile } from 'node:fs/promises';
import { readXlsx } from '../fixtures/read-xlsx';
import { buttonsFixture } from '../fixtures/buttons';
import { headerExecutionFixture } from '../fixtures/header-execution';
import { promptFixture } from '../fixtures/prompt';
import { batchFixture } from '../fixtures/batch-list';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { aggregateNumberingDeleteFixture } from '../fixtures/aggregate-numbering-delete';
import { excelOutputFixture } from '../fixtures/excel-output';
import { certificateReportFixture } from '../fixtures/certificate-report';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { reportKeyboardFixture } from './support/report-keyboard';
import { readRecords } from './support/read-records';
import { newFunction } from '@xtea/model';
import type { ApplicationDefinition } from '@xtea/model';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import {
  focusOn,
  pressFocused,
  pressKey,
  reloadHeld,
  reloadSettled,
  settled,
  startAndSettle,
} from './support/settle';

async function install(page: Page, definition: ApplicationDefinition) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Definition keyboard controls' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  return { base, project };
}

test('XF200 exact definition keys, disabled operations, modifier/repeat/IME guards, check and reload focus', async ({
  page,
}) => {
  const f = buttonsFixture('KeyboardRecord');
  const { base, project } = await install(page, f.definition);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  const copy = dialog.getByRole('button', { name: '複写する', exact: true });
  await expect(copy).toBeEnabled();
  let replies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply')) replies++;
  });
  await focusOn(copy);
  for (const key of ['F2', 'F8', 'Shift+F3', 'Control+F3', 'Alt+F3', 'Meta+F3'])
    await pressFocused(page, key);
  await copy.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', repeat: true, bubbles: true }));
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F3', isComposing: true, bubbles: true }),
    );
  });
  expect(replies).toBe(0);
  await focusOn(copy);
  await pressFocused(page, 'F3'); // Position 1 is Number 3, not F1/F2.
  const number = dialog.getByLabel('番号', { exact: true });
  await expect(number).toBeEnabled();
  await expect(number).toBeFocused();
  await number.fill('2');
  await pressFocused(page, 'F2');
  await expect(dialog.getByRole('button', { name: '登録する', exact: true })).toBeDisabled();
  const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await pressKey(number, 'Enter');
  expect((await checked).request().postDataJSON().action).toBe('check');
  await expect(number).toBeFocused();
  let releaseRecovery!: () => void;
  const recovery = new Promise<void>((resolve) => {
    releaseRecovery = resolve;
  });
  await page.route('**/execute/runs/*', async (route) => {
    if (route.request().method() === 'GET') await recovery;
    await route.continue();
  });
  const beforeReloadReplies = replies;
  await reloadHeld(page);
  await expect(number).toBeDisabled();
  await dialog.evaluate((element) => {
    for (const key of ['F10', 'Escape'])
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  expect(replies).toBe(beforeReloadReplies);
  releaseRecovery();
  await settled(page);
  await expect(number).toHaveValue('2');
  await expect(number).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await pressKey(number, 'Escape'); // independent of disabled EDIT/save
  await expect(dialog).toHaveCount(0);
  const rows = await readRecords(
    page,
    base + '/execute/' + f.document.functions.find((fn) => fn.type === 'XF100')!.id + '/records',
    { settle: true },
  );
  expect(rows.total).toBe(1);
});

test('ordinary XF300: disabled tabs/keys, nested child focus, tab arrows, search, pending/stale and reload', async ({
  page,
}) => {
  const f = headerExecutionFixture('KeyboardHeader');
  const { base, project } = await install(page, f.definition);
  expect(
    (
      await page.request.post(base + '/execute/' + f.edit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Header' } },
      })
    ).ok(),
  ).toBe(true);
  // Ordinary entry uses the same retained control engine as script calls.
  const run = await (
    await page.request.post(base + '/execute/' + f.header.id + '/start', {
      data: {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: {
          TENANT: '2026',
          CODE: 'A',
          DISABLED_BUTTON_LIST: '3',
          DISABLED_TAB_LIST: '1',
        },
      },
    })
  ).json();
  await page.goto('/#/projects/' + project.id + '/run');
  const header = page.getByRole('dialog', { name: f.header.name, exact: true });
  const tab = header.getByRole('tab').first();
  await expect(header.getByRole('tab').nth(1)).toBeDisabled();
  const search = header.getByLabel('明細を検索', { exact: true });
  await focusOn(header.getByRole('button', { name: '閉じる', exact: true }));
  await pressFocused(page, 'F1');
  await expect(header.locator('[data-runtime-help]')).toBeFocused();
  await focusOn(search);
  await pressFocused(page, 'Control+t');
  await expect(tab).toBeFocused();
  await pressKey(tab, 'ArrowRight');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toBeEnabled();
  await pressFocused(page, 'F3');
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeDisabled();
  // Child remounts the parent screen. Focus returns to its triggering Number control.
  const edit = header.getByRole('button', { name: '見出しを編集', exact: true });
  await expect(edit).toBeEnabled();
  await focusOn(edit);
  await expect(edit).toBeFocused();
  await pressFocused(page, 'F2');
  const child = page.getByRole('dialog', { name: f.edit.name, exact: true });
  await expect(child).toBeVisible();
  await pressFocused(page, 'Escape');
  await expect(header).toBeVisible();
  await expect(edit).toBeFocused();
  await search.fill('missing');
  await expect(search).toBeFocused();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute/runs/' + run.id)).json()).pending.dialog
          .query.search,
    )
    .toBe('missing');
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route('**/execute/runs/' + run.id + '/reply', async (route) => {
    if (route.request().postDataJSON().action === 'headerButton') {
      requests++;
      await held;
    }
    await route.continue();
  });
  await focusOn(edit);
  await pressFocused(page, 'F2');
  await expect(edit).toBeDisabled();
  // raw-keys: the held reply keeps the app pending; repeated keys must be ignored meanwhile.
  await page.keyboard.press('F2');
  // raw-keys: the held reply keeps the app pending; Escape must not close the caller meanwhile.
  await page.keyboard.press('Escape');
  expect(requests).toBe(1);
  release();
  await expect(child).toBeVisible();
  await pressFocused(page, 'Escape');
  await expect(edit).toBeFocused();
  await reloadSettled(page);
  await expect(search).toHaveValue('missing');
  await expect(header.getByRole('tab').nth(1)).toBeDisabled();
  const stale = await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
    data: { stepId: run.pending.stepId, action: 'headerButton', source: '0', values: {} },
  });
  expect(stale.ok()).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await focusOn(search);
  await pressFocused(page, 'F10');
  await expect(header).toHaveCount(0);
});

test('ordinary prompt Shift+Enter, scoped child keys, row navigation/selection and caller focus', async ({
  page,
}) => {
  const definition = promptFixture('KeyboardPrompt');
  const doc = definition.documents[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'KeyboardPrompt_SELECT')!;
  lookup.buttons = [
    { caption: '終了', action: 'EXIT', number: '2', position: 4 },
    // The final slot owns both F2 and F10, like the original InputMap.
    { caption: '候補を閉じる', action: 'EXIT', number: '10', position: 4 },
    { caption: '出力', action: 'OUTPUT', number: '8', position: 0 },
  ];
  const { base, project } = await install(page, definition);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/KeyboardPrompt_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /KeyboardPrompt_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const record = page.getByRole('dialog', { name: '作業編集を登録', exact: true });
  await record.getByLabel('所属年度', { exact: true }).fill('2026');
  const owner = record.getByLabel('所属コード', { exact: true });
  await focusOn(owner);
  await pressFocused(page, 'Shift+Enter');
  const prompt = page.getByRole('dialog', { name: lookup.name, exact: true });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByLabel('候補を検索', { exact: true })).toBeFocused();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  const rows = prompt.getByRole('button', { name: 'この行を選択' });
  await expect(rows).toHaveCount(2);
  await settled(page);
  await focusOn(rows.first());
  await pressFocused(page, 'ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await pressFocused(page, 'ArrowUp');
  await expect(rows.first()).toBeFocused();
  await pressFocused(page, 'Enter');
  await expect(prompt).toHaveCount(0);
  await expect(owner).toHaveValue('A');
  await expect(owner).toBeFocused();
  await settled(page);
  await pressKey(owner, 'Shift+Enter');
  await expect(prompt).toBeVisible();
  // R32 makes definition-owned OUTPUT executable without closing the prompt.
  await expect(prompt.getByRole('button', { name: '出力', exact: true })).toBeEnabled();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await settled(page);
  const exported = page.waitForEvent('download');
  await pressFocused(page, 'F8');
  const workbook = readXlsx(await readFile((await (await exported).path())!));
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('A計画');
  await expect(prompt).toBeVisible();
  await settled(page);
  await pressFocused(page, 'F2'); // alias of overwritten Position 4, not a stale action
  await expect(prompt).toHaveCount(0);
  await expect(owner).toHaveValue('A');
  await expect(owner).toBeFocused();
  await settled(page);
  await pressKey(owner, 'Escape');
  await expect(record).toHaveCount(0);
});

test('XF110 Number/Position aliases, checkbox Enter/arrows, search, edit CHECK and recovery focus', async ({
  page,
}) => {
  const f = batchFixture('KeyboardBatch');
  f.batch.attributes.InitialListing = 'T';
  const prompt = newFunction(f.table.id + '_Prompt', f.table, 'XF000');
  prompt.table = '';
  prompt.scripts = [
    {
      id: 'choice',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var d=session.getOptionDialog(); d.addOption('候補'); d.request('一括項目の候補'); instance.returnMap.put('OUTPUT','選択値');`,
    },
  ];
  f.document.functions.push(prompt);
  f.batch.columns.find((column) => column.source === f.table.id + '.NOTE')!.options =
    `PROMPT_CALL(${prompt.id}),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.table.id}.NOTE)`;
  f.batch.buttons = [
    { caption: '旧終了', action: 'EXIT', number: '10', position: 4 },
    { caption: '対象を編集', action: 'NEXT', number: '4', position: 4 },
    { caption: '検索に戻る', action: 'PREV', number: '5', position: 1 },
    { caption: '更新', action: 'UPDATE', number: '2', position: 2 },
    { caption: '出力', action: 'OUTPUT', number: '8', position: 6 },
  ];
  const { base, project } = await install(page, f.definition);
  await page.request.post(base + '/execute/' + f.seed.id + '/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.batch.id) }));
  const dialog = page.getByRole('dialog', { name: f.batch.name, exact: true });
  const filter = dialog.getByLabel('検索条件 分類名', { exact: true });
  const next = dialog.getByRole('button', { name: '対象を編集', exact: true });
  await expect(next).toBeDisabled();
  await pressKey(filter, 'F4');
  await expect(dialog.getByRole('heading', { name: '編集する対象を選択' })).toBeVisible();
  const rows = dialog.getByRole('checkbox', { name: /\d行を選択/ });
  await expect(rows).toHaveCount(3);
  await focusOn(rows.first());
  await pressKey(rows.first(), 'ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await pressKey(rows.nth(1), 'ArrowUp');
  await expect(rows.first()).toBeFocused();
  await pressKey(rows.first(), 'ArrowUp');
  await expect(filter).toBeFocused();
  await focusOn(rows.first());
  await pressFocused(page, 'Enter');
  await expect(rows.first()).toBeChecked();
  await expect(rows.first()).toBeFocused();
  await expect(next).toBeEnabled();
  await pressFocused(page, 'F10'); // Earlier key follows final NEXT Position, not EXIT.
  const note = dialog.getByLabel('1行 説明', { exact: true });
  await expect(note).toBeEnabled();
  await expect(dialog.getByLabel('1行 分類', { exact: true })).toBeFocused();
  await pressKey(note, 'Shift+Enter');
  const childPrompt = page.getByRole('dialog', { name: '一括項目の候補', exact: true });
  await expect(childPrompt).toBeVisible();
  await pressFocused(page, 'F5');
  await expect(childPrompt).toBeVisible();
  await pressFocused(page, 'Escape');
  await expect(childPrompt).toHaveCount(0);
  await expect(note).toBeFocused();
  await note.fill('keyboard draft');
  await dialog.getByLabel('1行 数量', { exact: true }).fill('9');
  const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await pressKey(dialog.getByLabel('1行 数量', { exact: true }), 'Enter');
  expect((await checked).request().postDataJSON().action).toBe('batchCheck');
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toBeFocused();
  await reloadSettled(page);
  await expect(note).toHaveValue('edit-ready'); // The fixture's BU rule calculates NOTE on CHECK.
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toHaveValue('9');
  await expect(dialog.getByLabel('1行 分類', { exact: true })).toBeFocused();
  await expect(dialog.getByRole('button', { name: '出力', exact: true })).toBeEnabled();
  const exported = page.waitForEvent('download');
  await pressFocused(page, 'F8');
  const workbook = readXlsx(await readFile((await (await exported).path())!));
  expect(workbook['xl/worksheets/sheet1.xml']).toContain('edit-ready');
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toHaveValue('9');
  await expect(dialog).toBeVisible();
  await pressFocused(page, 'F5');
  await expect(filter).toBeFocused();
  await filter.fill('Alpha');
  await pressKey(filter, 'Control+l');
  await expect(rows).toHaveCount(2);
  await expect(filter).toBeFocused();
  await pressKey(filter, 'Control+Shift+l');
  await expect(dialog.locator('tbody tr').first().locator('td').nth(2)).toHaveText('1');
  await expect(filter).toBeFocused();
  await pressKey(filter, 'Control+l');
  await expect(dialog.locator('tbody tr').first().locator('td').nth(2)).toHaveText('2');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await pressKey(filter, 'Escape');
  await expect(dialog).toHaveCount(0);
});

for (const nested of [false, true])
  test(`XF310 ${nested ? 'retained' : 'ordinary'} definition keys, disabled CALL/UPDATE, child scope/focus and reload`, async ({
    page,
  }) => {
    const f = rowAdditionFixture('KeyboardAggregate' + (nested ? 'Child' : 'Entry'));
    const call = f.edit.buttons[0]!;
    call.number = '4';
    call.position = 2;
    f.edit.buttons.push(
      { caption: '保存', action: 'UPDATE', number: '7', position: 0 },
      { caption: '新規行', action: 'ADD_ROW', number: '3', position: 1 },
      { caption: '候補呼出', action: call.action, number: '5', position: 3 },
      { caption: '旧呼出', action: call.action, number: '6', position: 4 },
      { caption: '終了', action: 'EXIT', number: '10', position: 4 },
    );
    f.child.scripts[0]!.text = `var opt=session.getOptionDialog(); opt.addOption('候補を返す');
    if(opt.request('子の候補確認')===0) { ${f.child.scripts[0]!.text} }
    else instance.returnMap.put('RETURN_CODE','21');`;
    const root = newFunction(f.edit.id + '_ROOT', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.edit.id}');`,
      },
    ];
    f.document.functions.push(root);
    const { base, project } = await install(page, f.definition);
    await page.request.post(base + '/execute/' + f.header.id + '_CRUD/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
    });
    const state = await (
      await page.request.post(base + '/execute/' + (nested ? root.id : f.edit.id) + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: { ...f.key, DISABLED_BUTTON_LIST: '3,4,7', DISABLED_TAB_LIST: '0' },
        },
      })
    ).json();
    await page.goto('/#/projects/' + project.id + '/run');
    const editor = nested
      ? page.getByRole('dialog', { name: f.edit.name, exact: true })
      : page.locator('.aggregate-editor');
    const title = editor.getByLabel('見出し名', { exact: true });
    await expect(title).toBeEnabled(); // XF310 has no disabled-tab contract.
    await expect(title).toBeFocused();
    const blocked = editor.getByRole('button', { name: '外部から行を追加', exact: true });
    await expect(blocked).toBeDisabled();
    let requests = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/reply')) requests++;
    });
    for (const key of ['F3', 'F4', 'F7', 'Shift+F5', 'Control+F5', 'Alt+F5', 'Meta+F5'])
      await pressKey(title, key);
    expect(requests).toBe(0);
    const trigger = editor.getByRole('button', { name: '候補呼出', exact: true });
    await focusOn(trigger);
    await pressFocused(page, 'F5');
    const child = page.getByRole('dialog', { name: '子の候補確認', exact: true });
    await expect(child).toBeVisible();
    const before = requests;
    await pressFocused(page, 'F3'); // No background aggregate ADD_ROW.
    expect(requests).toBe(before);
    await pressFocused(page, 'Escape');
    await expect(child).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await pressFocused(page, 'F5');
    await expect(child).toBeVisible();
    await pressFocused(page, 'Enter');
    await expect(editor.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
    await expect(trigger).toBeFocused();
    const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await pressKey(title, 'Enter'); // CHECK independent of disabled UPDATE, also for authorized CALL rows.
    expect((await checked).request().postDataJSON().action).toBe('check');
    await expect(title).toBeFocused();
    let releaseRecovery!: () => void;
    const recovery = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    await page.route('**/execute/runs/*', async (route) => {
      if (route.request().method() === 'GET') await recovery;
      await route.continue();
    });
    const beforeReload = requests;
    await reloadHeld(page);
    await expect(title).toBeDisabled();
    await editor.evaluate((element) => {
      for (const key of ['F5', 'Escape'])
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    expect(requests).toBe(beforeReload);
    releaseRecovery();
    await expect(title).toBeFocused();
    await expect(blocked).toBeDisabled();
    await expect(editor.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
    const stale = await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
      data: { stepId: state.pending.stepId, action: 'check', values: {} },
    });
    expect(stale.status()).toBe(409);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await pressFocused(page, 'F6'); // Overwritten CALL slot aliases EXIT, not the old child.
    await expect(child).toHaveCount(0);
    await expect(editor).toHaveCount(0);
  });

for (const nested of [false, true])
  test(`R22 ${nested ? 'nested date-key' : 'ordinary composite-key'}: DELETE aliases, dynamic guards, numbering waits and focus`, async ({
    page,
  }) => {
    const f = aggregateNumberingDeleteFixture(nested);
    f.aggregate.buttons = [
      { caption: '保存', action: 'UPDATE', number: '7', position: 0 },
      { caption: '採番行追加', action: 'ADD_ROW', number: '4', position: 1 },
      { caption: '旧削除', action: 'DELETE', number: '2', position: 5 },
      { caption: '見出し削除', action: 'DELETE', number: '9', position: 5 },
      { caption: '終了', action: 'EXIT', number: '10', position: 6 },
      { caption: '選択行を削除', action: 'REMOVE_ROW', number: '6', position: 3 },
    ];
    f.aggregate.scripts = [
      {
        id: 'controls',
        name: '',
        event: 'BU',
        phase: 'AS()',
        attributes: {},
        text: `instance.parmMap.put('DISABLED_BUTTON_LIST', ${f.header.id}_TITLE.value==='blocked' ? '4,9' : '');`,
      },
      {
        id: 'delete-wait',
        name: '',
        event: 'BD',
        phase: '',
        attributes: {},
        text: `var d=session.getOptionDialog();d.addOption('続行');
        if(d.request('削除ルールの待機')!==0) ${f.header.id}_TITLE.setError('待機を取り消しました');`,
      },
    ];
    f.aggregate.details[0]!.scripts = [
      {
        id: 'number-wait',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `${f.line.id}_TEXT.value='番号'+${f.line.id}_${f.number}.value;
        var d=session.getOptionDialog();d.addOption('続行');d.request('採番ルールの待機');`,
      },
    ];
    const root = newFunction('KeyboardDeleteRoot', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.aggregate.id}');instance.returnMap.put('CHILD_CODE',instance.returnMap.get('RETURN_CODE'));`,
      },
    ];
    f.document.functions.push(root);
    const { base, project } = await install(page, f.definition);
    expect(
      (
        await page.request.post(base + '/execute/HeaderEdit/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
        })
      ).ok(),
    ).toBe(true);
    const state = await (
      await page.request.post(base + '/execute/' + (nested ? root.id : f.aggregate.id) + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: f.key },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    await page.goto('/#/projects/' + project.id + '/run');
    const editor = nested
      ? page.getByRole('dialog', { name: f.aggregate.name, exact: true })
      : page.locator('.aggregate-editor');
    const title = editor.getByLabel('見出し名', { exact: true });
    const remove = editor.getByRole('button', { name: '見出し削除（定義操作）', exact: true });
    const add = editor.getByRole('button', { name: '採番行追加（定義操作）', exact: true });
    const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
    const nativeRemove = editor.getByRole('button', {
      name: '選択行を削除（定義操作）',
      exact: true,
    });
    await expect(nativeRemove).toBeDisabled();
    await expect(nativeRemove).toHaveAttribute('aria-keyshortcuts', 'F6');
    await expect(nativeRemove).not.toHaveAttribute('title', /未実装/); // Disabled only until a row is selected.
    await expect(remove).toHaveAttribute('aria-keyshortcuts', 'F2 F9');
    await expect(
      editor.getByRole('button', { name: '旧削除（定義操作）', exact: true }),
    ).toHaveCount(0);
    await title.fill('blocked');
    await pressKey(title, 'Enter');
    await expect(remove).toBeDisabled();
    await expect(add).toBeDisabled();
    await expect(title).toBeFocused();
    let replies = 0;
    const deleteSources: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/reply')) {
        replies++;
        const data = request.postDataJSON();
        if (data.action === 'delete') deleteSources.push(data.source);
      }
    });
    for (const key of ['F2', 'F9', 'F4']) await pressKey(title, key);
    expect(replies).toBe(0);
    await expect(confirmation).toHaveCount(0);
    const guarded = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    const forged = await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
      data: {
        stepId: guarded.pending.stepId,
        action: 'delete',
        aggregate: guarded.pending.dialog.input,
        values: {},
      },
    });
    expect(forged.status()).toBe(422);
    expect(
      (await (await page.request.get(base + '/execute/runs/' + state.id)).json()).pending.stepId,
    ).toBe(guarded.pending.stepId);
    await title.fill('allowed');
    await pressKey(title, 'Enter');
    await expect(remove).toBeEnabled();
    await focusOn(add);
    await pressFocused(page, 'F4');
    const numberWait = page.getByRole('dialog', { name: '採番ルールの待機', exact: true });
    await expect(numberWait).toBeVisible();
    const beforeWait = replies;
    await pressFocused(page, 'F9');
    expect(replies).toBe(beforeWait);
    await pressFocused(page, 'Enter');
    const row = editor.getByRole('region', { name: '明細行 1', exact: true });
    await expect(row.getByLabel('明細名', { exact: true })).toHaveValue('番号1');
    await expect(add).toBeFocused();
    // Header DELETE excludes pending new rows. Remove it without claiming native REMOVE_ROW.
    await row.getByRole('button', { name: '行を削除', exact: true }).click();
    await focusOn(remove);
    for (const key of ['Shift+F9', 'Control+F9', 'Alt+F9', 'Meta+F9', 'F6'])
      await pressFocused(page, key);
    await remove.evaluate((element) => {
      for (const properties of [{ repeat: true }, { isComposing: true }])
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'F9', bubbles: true, ...properties }),
        );
    });
    await expect(confirmation).toHaveCount(0);
    await pressFocused(page, 'F2'); // Earlier Number dispatches the final Position's DELETE.
    await expect(confirmation).toBeVisible();
    await pressFocused(page, 'F4');
    await expect(numberWait).toHaveCount(0);
    await pressFocused(page, 'Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click(); // Pointer and shortcut take the same confirmation path.
    await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
    await expect(remove).toBeFocused();
    await pressFocused(page, 'F9');
    await reloadSettled(page); // Recover the confirmation, not an actionable background editor.
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    await settled(page);
    const deleteWait = page.getByRole('dialog', { name: '削除ルールの待機', exact: true });
    await expect(deleteWait).toBeVisible();
    const beforeDeleteWait = replies;
    await pressFocused(page, 'F2');
    expect(replies).toBe(beforeDeleteWait);
    await pressFocused(page, 'Escape');
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toBeFocused();
    await expect(editor.locator('.notice[role="alert"]')).toContainText('待機を取り消しました');
    // The nested owner holds its transaction; inspect its retained offer, not a competing CRUD read.
    const refused = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    expect(refused.pending.dialog.snapshot.header.values[f.header.id + '.TITLE']).toBe('allowed');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await focusOn(remove);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let deletes = 0;
    await page.route('**/execute/runs/' + state.id + '/reply', async (route) => {
      if (route.request().postDataJSON().action === 'delete') {
        deletes++;
        await held;
      }
      await route.continue();
    });
    await pressFocused(page, 'F9');
    await expect(remove).toBeDisabled();
    // raw-keys: the held delete keeps the app pending; repeated keys must be ignored meanwhile.
    await page.keyboard.press('F2');
    // raw-keys: the held delete keeps the app pending; Escape must not close the caller meanwhile.
    await page.keyboard.press('Escape');
    expect(deletes).toBe(1);
    release();
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    await expect(deleteWait).toBeVisible();
    await pressFocused(page, 'Enter');
    await expect(editor).toHaveCount(0);
    const completed = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    expect(completed.status, completed.error).toBe('completed');
    expect(nested ? completed.result.CHILD_CODE : completed.result.RETURN_CODE).toBe('30');
    expect(deleteSources).toEqual(['3', '3', '3', '3']); // Click, aliases and reload all send the final slot.
    expect(
      (await readRecords(page, base + '/execute/HeaderEdit/records', { settle: true })).total,
    ).toBe(0);
    expect(
      (
        await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
          data: {
            stepId: guarded.pending.stepId,
            action: 'delete',
            aggregate: guarded.pending.dialog.input,
            values: {},
          },
        })
      ).ok(),
    ).toBe(false);
  });

for (const nested of [false, true])
  test(`RV-R31-04 ${nested ? 'nested date-key' : 'ordinary composite-key'}: REMOVE_ROW selected target, slots, cancel/focus, BD veto and DB effects`, async ({
    page,
  }) => {
    const f = aggregateNumberingDeleteFixture(nested);
    f.aggregate.buttons = [
      { caption: '保存', action: 'UPDATE', number: '7', position: 0 },
      { caption: '行追加', action: 'ADD_ROW', number: '4', position: 1 },
      { caption: '無効行削除', action: 'REMOVE_ROW', number: '3', position: 2 },
      { caption: '旧行削除', action: 'REMOVE_ROW', number: '5', position: 3 },
      { caption: '選択行削除', action: 'REMOVE_ROW', number: '6', position: 3 },
      { caption: '終了', action: 'EXIT', number: '10', position: 6 },
    ];
    f.aggregate.scripts = [
      {
        id: 'controls',
        name: '',
        event: 'BU',
        phase: 'AS()',
        attributes: {},
        text: `instance.parmMap.put('DISABLED_BUTTON_LIST', ${f.header.id}_TITLE.value==='blocked' ? '3,6' : '3');`,
      },
    ];
    f.aggregate.details[0]!.scripts = [
      {
        id: 'protect',
        name: '',
        event: 'BD',
        phase: 'BR()',
        attributes: {},
        text: `if(${f.line.id}_TEXT.value==='protected') ${f.line.id}_TEXT.setError('削除禁止の明細');`,
      },
    ];
    const root = newFunction('KeyboardRemoveRoot', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `var pending=instance.createTableOperator('Update','${f.header.id}');
          ${Object.entries(f.otherKey)
            .map(([key, value]) => `pending.addKeyValue('${key}','${value}');`)
            .join('')}
          pending.setValueOf('TITLE','retained transaction');pending.execute();
          instance.callFunction('${f.aggregate.id}');instance.returnMap.put('CHILD_CODE',instance.returnMap.get('RETURN_CODE'));`,
      },
    ];
    f.document.functions.push(root);
    const { base, project } = await install(page, f.definition);
    for (const key of [f.key, f.otherKey]) {
      expect(
        (
          await page.request.post(base + '/execute/HeaderEdit/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { ...key, TITLE: 'before' } },
          })
        ).ok(),
      ).toBe(true);
      for (const text of ['first', 'protected'])
        expect(
          (
            await page.request.post(base + '/execute/LineEdit/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: { ...f.rowLinks(key), TEXT: text } },
            })
          ).ok(),
        ).toBe(true);
    }
    const raw = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          headers: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
            .all(),
          rows: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.line.id)))
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const initial = raw();
    let afterCheck = initial;
    const isKeyHeader = (row: Record<string, unknown>) =>
      Object.entries(f.key).every(([key, value]) => row[key] === value);
    const isOtherHeader = (row: Record<string, unknown>) =>
      Object.entries(f.otherKey).every(([key, value]) => row[key] === value);
    const links = f.rowLinks(f.key);
    const belongs = (row: Record<string, unknown>) =>
      Object.entries(links).every(([key, value]) => row[key] === value);
    const headerPkFields = f.header.keys[0]!.fields;
    const linePkFields = f.line.keys[0]!.fields;
    const recordKey = (fields: string[], values: Record<string, string>) =>
      JSON.stringify(fields.map((id) => values[id]));
    const keyHeaderKey = recordKey(headerPkFields, f.key);
    const otherHeaderKey = recordKey(headerPkFields, f.otherKey);
    const keyRow1Key = recordKey(linePkFields, { ...links, [f.number]: '1' });
    const keyRow2Key = recordKey(linePkFields, { ...links, [f.number]: '2' });
    const expectVersionDelta = (
      previous: ReturnType<typeof raw>['versions'],
      current: ReturnType<typeof raw>['versions'],
      expectedChanged: { tableId: string; key: string }[],
    ) => {
      const matchesTarget = (row: Record<string, unknown>) =>
        expectedChanged.some(
          (target) =>
            row.document === f.document.id &&
            row.table_id === target.tableId &&
            row.record_key === target.key,
        );
      expect(current).toHaveLength(previous.length);
      expect(previous.filter(matchesTarget)).toHaveLength(expectedChanged.length);
      expect(current.filter(matchesTarget)).toHaveLength(expectedChanged.length);
      for (const target of expectedChanged) {
        const match = (row: Record<string, unknown>) =>
          row.document === f.document.id &&
          row.table_id === target.tableId &&
          row.record_key === target.key;
        const oldRow = previous.find(match)!;
        const newRow = current.find(match)!;
        expect(typeof newRow.token).toBe('string');
        expect(String(newRow.token).length).toBeGreaterThan(0);
        expect(newRow.token).not.toBe(oldRow.token);
      }
      expect(
        current.map((row, index) =>
          matchesTarget(row) ? { ...row, token: previous[index]!.token } : row,
        ),
      ).toEqual(previous);
    };
    const state = await (
      await page.request.post(base + '/execute/' + (nested ? root.id : f.aggregate.id) + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: f.key },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    await page.goto('/#/projects/' + project.id + '/run');
    const editor = nested
      ? page.getByRole('dialog', { name: f.aggregate.name, exact: true })
      : page.locator('.aggregate-editor');
    const first = editor.getByRole('region', { name: '明細行 1', exact: true });
    const second = editor.getByRole('region', { name: '明細行 2', exact: true });
    const value = second.getByLabel('明細名', { exact: true });
    const title = editor.getByLabel('見出し名', { exact: true });
    const remove = editor.getByRole('button', { name: '選択行削除（定義操作）', exact: true });
    const disabled = editor.getByRole('button', { name: '無効行削除（定義操作）', exact: true });
    const confirmation = page.getByRole('dialog', { name: '明細行削除の確認', exact: true });
    await expect(remove).toBeDisabled(); // No active detail, not an unavailable adapter.
    await expect(
      editor.getByRole('button', { name: '旧行削除（定義操作）', exact: true }),
    ).toHaveCount(0);
    await expect(remove).toHaveAttribute('aria-keyshortcuts', 'F5 F6');
    await focusOn(value);
    await expect(second).toHaveAttribute('aria-current', 'true');
    await expect(remove).toBeEnabled();
    await expect(disabled).toBeDisabled();
    for (const key of ['F3', 'Shift+F6', 'Control+F6', 'Alt+F6', 'Meta+F6'])
      await pressKey(value, key);
    await value.evaluate((element) => {
      for (const properties of [{ repeat: true }, { isComposing: true }])
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'F6', bubbles: true, ...properties }),
        );
    });
    await expect(confirmation).toHaveCount(0);
    // XF310.java:2161–2198 validates BD before asking. Use the unprotected
    // row for cancellation; exercise the protected row independently below.
    const safeValue = first.getByLabel('明細名', { exact: true });
    await focusOn(safeValue);
    if (nested) await title.fill('unsent header before Editor');
    await pressKey(safeValue, 'F5'); // Earlier Number aliases the final REMOVE_ROW Position.
    await expect(confirmation).toContainText('明細行 1');
    const approval = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    if (nested) {
      // RV-E22-04: restoring child-first layout effects must not promote the
      // aggregate over its still-mounted REMOVE_ROW confirmation.
      const mutations: string[] = [];
      const recordMutation = (request: Request) => {
        if (request.url().includes('/execute/') && request.method() !== 'GET')
          mutations.push(request.url());
      };
      page.on('request', recordMutation);
      await confirmation.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
      await expect(page.getByLabel('Driver起動機能', { exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // Retaining studio navigation is safe, but actually leaving still warns.
      const warning = page.waitForEvent('dialog');
      const leave = page.getByRole('link', { name: 'プロジェクト一覧', exact: true }).click();
      const discard = await warning;
      expect(discard.message()).toBe('保存していない一括編集があります。破棄して移動しますか？');
      await discard.dismiss();
      await leave;
      await expect(page).toHaveURL(/\/editor$/);
      await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
      await expect(confirmation).toBeVisible();
      const confirm = confirmation.getByRole('button', { name: '行を削除する', exact: true });
      expect(
        await confirm.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return (
            document
              .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
              ?.closest('dialog') === button.closest('dialog')
          );
        }),
      ).toBe(true);
      await expect
        .poll(() =>
          confirmation.evaluate((dialog) => dialog === document.activeElement?.closest('dialog')),
        )
        .toBe(true);
      await pressFocused(page, 'F4');
      await pressFocused(page, 'F7'); // Background ADD/SAVE must still be inert.
      const retained = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
      expect(retained).toMatchObject({
        id: state.id,
        status: 'waiting',
        commits: 0,
        pending: { stepId: approval.pending.stepId },
      });
      expect(raw()).toEqual(initial);
      expect(mutations).toEqual([]);
      page.off('request', recordMutation);
    }
    await pressFocused(page, 'Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(safeValue).toBeFocused();
    await expect(value).toHaveValue('protected');
    if (nested) {
      await expect(title).toHaveValue('unsent header before Editor');
      await expect(editor.getByRole('region')).toHaveCount(2);
      const retained = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
      expect(retained).toMatchObject({
        id: state.id,
        status: 'waiting',
        commits: 0,
      });
      expect(retained.pending.dialog.kind).toBe('aggregate');
      expect(retained.pending.stepId).not.toBe(approval.pending.stepId);
    }
    expect(raw()).toEqual(initial);
    await remove.click(); // Top control retains the last row, not whichever button has focus.
    await expect(confirmation).toContainText('明細行 1');
    await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
    await expect(remove).toBeFocused();
    expect(raw()).toEqual(initial);
    await title.fill('blocked');
    await pressKey(title, 'Enter');
    await expect(remove).toBeDisabled();
    await expect(title).toBeEnabled(); // Busy clears only after the CHECK reply completes.
    await settled(page);
    if (nested) {
      // XF310.java:1764-1769 (FIX-1118d New57): a normally ended CHECK-only also commits the shared
      // transaction, so the caller's pending Days write publishes with its history and version right here.
      const firstCheck = raw();
      expect(initial.headers.filter(isOtherHeader)).toHaveLength(1);
      expect(firstCheck.headers).toEqual(
        initial.headers.map((row) =>
          isOtherHeader(row) ? { ...row, TITLE: 'retained transaction' } : row,
        ),
      );
      expect(firstCheck.rows).toEqual(initial.rows);
      expect(firstCheck.history.slice(0, initial.history.length)).toEqual(initial.history);
      expect(firstCheck.history).toHaveLength(initial.history.length + 1);
      const published = firstCheck.history.at(-1)!;
      expect(published).toMatchObject({
        document: f.document.id,
        function_id: root.id,
        operation: 'operator-update',
      });
      expect(typeof published.id).toBe('string');
      expect(String(published.id).length).toBeGreaterThan(0);
      expect(typeof published.at).toBe('string');
      expect(String(published.at).length).toBeGreaterThan(0);
      expect(JSON.parse(String(published.before_json))).toEqual({
        table: f.header.id,
        rows: [{ ...f.otherKey, TITLE: 'before', UPDCOUNTER: '0' }],
      });
      expect(JSON.parse(String(published.after_json))).toEqual({
        table: f.header.id,
        rows: [{ ...f.otherKey, TITLE: 'retained transaction', UPDCOUNTER: '0' }],
      });
      expectVersionDelta(initial.versions, firstCheck.versions, [
        { tableId: f.header.id, key: otherHeaderKey },
      ]);
      afterCheck = firstCheck;
    } else {
      expect(raw()).toEqual(initial);
    }
    await focusOn(value);
    await pressKey(value, 'F6');
    await expect(confirmation).toHaveCount(0);
    await expect(second.getByRole('button', { name: '行を削除', exact: true })).toBeDisabled();
    const guarded = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    const forged = {
      ...guarded.pending.dialog.input,
      rows: guarded.pending.dialog.input.rows.map((row: object, index: number) =>
        index === 1 ? { ...row, operation: 'delete' } : row,
      ),
    };
    expect(
      (
        await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
          data: { stepId: guarded.pending.stepId, action: 'check', aggregate: forged, values: {} },
        })
      ).status(),
    ).toBe(422);
    expect(
      (await (await page.request.get(base + '/execute/runs/' + state.id)).json()).pending.stepId,
    ).toBe(guarded.pending.stepId);
    expect(raw()).toEqual(afterCheck);
    await title.fill('allowed');
    await pressKey(title, 'Enter');
    await expect(first.getByRole('button', { name: '行を削除', exact: true })).toBeEnabled();
    await focusOn(first); // A focusable row also selects a target when its fields are read-only.
    await expect(first).toHaveAttribute('aria-current', 'true');
    await remove.click();
    await expect(confirmation).toContainText('明細行 1');
    await pressFocused(page, 'Escape');
    await expect(remove).toBeFocused();
    await focusOn(value);
    await expect(remove).toBeEnabled();
    await pressKey(value, 'F6');
    await expect(editor.locator('.notice[role="alert"]')).toHaveText('削除禁止の明細');
    await expect(second.getByRole('alert')).toHaveText('削除禁止の明細');
    await expect(confirmation).toHaveCount(0);
    await expect(value).toBeFocused();
    await expect(value).toHaveValue('protected');
    expect(raw()).toEqual(afterCheck); // BD veto leaves rows, audit and versions intact.
    await value.fill('allowed detail');
    // A newly previewed row uses the same confirmation but is dropped, not queued for DB deletion.
    await pressKey(title, 'F4');
    const fresh = editor.getByRole('region', { name: '明細行 3', exact: true });
    const freshValue = fresh.getByLabel('明細名', { exact: true });
    await expect(freshValue).toBeEnabled();
    await focusOn(freshValue);
    await expect(remove).toBeEnabled();
    await pressFocused(page, 'F6');
    await confirmation.getByRole('button', { name: '行を削除する', exact: true }).click();
    await expect(editor.getByRole('region')).toHaveCount(2);
    await expect(second.getByRole('button', { name: '行を削除', exact: true })).toBeFocused();
    expect(raw()).toEqual(afterCheck);
    await focusOn(value);
    await remove.click();
    await expect(confirmation).toContainText('明細行 2');
    await pressFocused(page, 'F4');
    await pressFocused(page, 'F7'); // Approval owns the screen, no background add/save.
    await expect(editor.getByRole('region')).toHaveCount(2);
    await confirmation.getByRole('button', { name: '行を削除する', exact: true }).click();
    await expect(second).toHaveCount(0);
    await expect(safeValue).toHaveValue('first');
    expect(raw()).toEqual(afterCheck); // Native approval CHECK has no generated DML.
    await pressKey(title, 'F7');
    if (nested) await expect(editor).toHaveCount(0); // Native child SAVE returns 20 to the caller.
    else await expect(editor.getByRole('region')).toHaveCount(1);
    await settled(page);
    const saved = raw();
    expect(afterCheck.headers.filter(isKeyHeader)).toHaveLength(1);
    // SAVE persists only f.key's header and detail set. In the nested variant, f.otherKey's
    // pre-navigation write was already published by the first CHECK above and must stay untouched.
    expect(saved.headers).toEqual(
      afterCheck.headers.map((row) =>
        isKeyHeader(row)
          ? { ...row, TITLE: 'allowed', UPDCOUNTER: Number(row.UPDCOUNTER) + 1 }
          : row,
      ),
    );
    expect(saved.rows).toHaveLength(3);
    expect(saved.rows.filter(belongs)).toHaveLength(1);
    expect(saved.rows.filter(belongs)[0]![f.number]).toBe(1);
    expect(saved.rows.filter((row) => !belongs(row))).toEqual(
      initial.rows.filter((row) => !belongs(row)),
    );
    expect(saved.rows).toEqual(
      afterCheck.rows
        .filter((row) => !(belongs(row) && row[f.number] === 2))
        .map((row) => (belongs(row) ? { ...row, UPDCOUNTER: Number(row.UPDCOUNTER) + 1 } : row)),
    );
    expect(saved.history.slice(0, afterCheck.history.length)).toEqual(afterCheck.history);
    const saveHistory = saved.history.slice(afterCheck.history.length);
    expect(saveHistory).toHaveLength(3);
    for (const entry of saveHistory) {
      expect(typeof entry.id).toBe('string');
      expect(String(entry.id).length).toBeGreaterThan(0);
      expect(typeof entry.at).toBe('string');
      expect(String(entry.at).length).toBeGreaterThan(0);
    }
    const parsedSaveHistory = saveHistory.map((entry) => ({
      document: entry.document,
      function_id: entry.function_id,
      operation: entry.operation,
      before: entry.before_json ? JSON.parse(String(entry.before_json)) : null,
      after: entry.after_json ? JSON.parse(String(entry.after_json)) : null,
    }));
    expect(parsedSaveHistory).toEqual([
      {
        document: f.document.id,
        function_id: f.aggregate.id,
        operation: 'update',
        before: {
          key: f.key,
          revision: expect.any(String),
          values: { ...f.key, TITLE: 'before' },
        },
        after: {
          key: f.key,
          revision: expect.any(String),
          values: { ...f.key, TITLE: 'allowed' },
        },
      },
      {
        document: f.document.id,
        function_id: f.aggregate.id,
        operation: 'delete',
        before: {
          key: { ...links, [f.number]: '2' },
          revision: expect.any(String),
          values: { ...links, [f.number]: '2', TEXT: 'protected' },
        },
        after: null,
      },
      {
        document: f.document.id,
        function_id: f.aggregate.id,
        operation: 'update',
        before: {
          key: { ...links, [f.number]: '1' },
          revision: expect.any(String),
          values: { ...links, [f.number]: '1', TEXT: 'first' },
        },
        after: {
          key: { ...links, [f.number]: '1' },
          revision: expect.any(String),
          values: { ...links, [f.number]: '1', TEXT: 'first' },
        },
      },
    ]);
    expect(parsedSaveHistory[0]!.after.revision).not.toBe(parsedSaveHistory[0]!.before.revision);
    expect(parsedSaveHistory[2]!.after.revision).not.toBe(parsedSaveHistory[2]!.before.revision);
    expect(saved.history.filter((row) => row.operation === 'delete')).toHaveLength(1);
    expect(saved.history.filter((row) => row.operation === 'operator-update')).toHaveLength(
      nested ? 1 : 0,
    );
    expectVersionDelta(afterCheck.versions, saved.versions, [
      { tableId: f.header.id, key: keyHeaderKey },
      { tableId: f.line.id, key: keyRow1Key },
      { tableId: f.line.id, key: keyRow2Key },
    ]);
    const completed = await (await page.request.get(base + '/execute/runs/' + state.id)).json();
    expect(completed.status, completed.error).toBe('completed');
    expect(nested ? completed.result.CHILD_CODE : completed.result.RETURN_CODE).toBe('20');
    if (!nested) {
      await pressFocused(page, 'F10');
      await expect(editor).toHaveCount(0);
    }
  });

async function reviewAggregate(
  page: Page,
  configure: (fixture: ReturnType<typeof rowAdditionFixture>) => void = () => {},
  disabled = '',
) {
  const f = rowAdditionFixture('KeyboardReview');
  configure(f);
  const { base, project } = await install(page, f.definition);
  expect(
    (
      await page.request.post(base + '/execute/' + f.header.id + '_CRUD/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const values of f.candidates)
    expect(
      (
        await page.request.post(base + '/execute/' + f.source.id + '_CRUD/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  const state = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/start', {
      data: {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: { ...f.key, DISABLED_BUTTON_LIST: disabled },
      },
    })
  ).json();
  expect(state.status, state.error).toBe('waiting');
  await page.goto('/#/projects/' + project.id + '/run');
  const editor = page.locator('.aggregate-editor');
  await expect(editor.getByLabel('見出し名', { exact: true })).toBeVisible();
  return { f, base, state, editor };
}

test('RV-R31-01: portalled candidate search Enter belongs to the child; guarded parent Enter never saves', async ({
  page,
}) => {
  const { editor } = await reviewAggregate(page);
  const title = editor.getByLabel('見出し名', { exact: true });
  await title.fill('unsaved');
  let replies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply')) replies++;
  });
  for (const key of ['Shift+Enter', 'Control+Enter', 'Alt+Enter', 'Meta+Enter'])
    await pressKey(title, key);
  await title.evaluate((element) => {
    for (const properties of [{ repeat: true }, { isComposing: true }])
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...properties }),
      );
  });
  await settled(page);
  expect(replies).toBe(0);
  await editor.getByRole('button', { name: '候補から行を追加', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(child.getByRole('checkbox')).toHaveCount(3);
  const search = child.getByLabel('候補を検索', { exact: true });
  await search.fill('no matching candidate');
  const before = replies;
  await pressKey(search, 'Enter');
  await expect(child.getByRole('checkbox')).toHaveCount(0);
  expect(replies).toBe(before + 1);
  await expect(child).toBeVisible();
  await expect(search).toBeFocused();
  for (const key of ['Shift+Enter', 'Control+Enter', 'Alt+Enter', 'Meta+Enter'])
    await pressKey(search, key);
  await settled(page);
  expect(replies).toBe(before + 1);
  await pressKey(search, 'Escape');
  await expect(child).toHaveCount(0);
  await expect(editor.getByRole('button', { name: '候補から行を追加', exact: true })).toBeFocused();
  await expect(title).toHaveValue('unsaved');
});

test('RV-R31-02: every final ADD_SELECTED slot retains its ID, disabled state and aliases', async ({
  page,
}) => {
  const { editor } = await reviewAggregate(
    page,
    (f) => {
      f.edit.buttons = [
        { caption: '無効候補', action: 'ADD_SELECTED', number: '2', position: 0 },
        { caption: '旧候補', action: 'ADD_SELECTED', number: '6', position: 4 },
        { caption: '有効候補', action: 'ADD_SELECTED', number: '5', position: 4 },
      ];
    },
    '2',
  );
  const disabled = editor.getByRole('button', { name: '無効候補', exact: true });
  const enabled = editor.getByRole('button', { name: '有効候補', exact: true });
  await expect(disabled).toBeDisabled();
  await expect(enabled).toBeEnabled();
  await expect(disabled).toHaveAttribute('data-function-button', 'definition-0');
  await expect(enabled).toHaveAttribute('data-function-button', 'definition-2');
  await expect(enabled).toHaveAttribute('aria-keyshortcuts', 'F6 F5');
  await expect(editor.getByRole('button', { name: '旧候補', exact: true })).toHaveCount(0);
  const title = editor.getByLabel('見出し名', { exact: true });
  await pressKey(title, 'F2');
  const child = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(child).toHaveCount(0);
  await focusOn(enabled);
  await pressFocused(page, 'F6');
  await expect(child).toBeVisible();
  await pressFocused(page, 'Escape');
  await expect(child).toHaveCount(0);
  await expect(enabled).toBeFocused();
  await enabled.click();
  await settled(page);
  await expect(child).toBeVisible();
});

test('RV-R31-02: an imported ADD_SELECTED without a candidate owner remains visible with its dependency', async ({
  page,
}) => {
  const { editor } = await reviewAggregate(page, (f) => {
    f.edit.sourceNodeId = 'imported-function';
    f.edit.addRowList = undefined;
    f.edit.buttons = [{ caption: '候補を追加', action: 'ADD_SELECTED', number: '5', position: 3 }];
  });
  const missing = editor.getByRole('button', { name: '候補を追加（定義操作）', exact: true });
  await expect(missing).toBeVisible();
  await expect(missing).toBeDisabled();
  await expect(missing).toHaveAttribute('data-function-button', 'definition-0');
  await expect(missing).toHaveAttribute('aria-keyshortcuts', 'F5');
  await expect(editor.getByText(/R21:.*候補/)).toBeVisible();
  await pressKey(editor.getByLabel('見出し名', { exact: true }), 'F5');
  await expect(page.getByRole('dialog', { name: '行追加候補', exact: true })).toHaveCount(0);
});

test('RV-R31-03: read-only ordinary XF310 focuses an available operation on opening and reload', async ({
  page,
}) => {
  const { editor } = await reviewAggregate(page, (f) => {
    for (const field of f.edit.fields) field.options = 'NO_EDIT';
  });
  const close = editor.getByRole('button', { name: '画面を閉じる', exact: true });
  await expect(
    editor.locator('input:not(:disabled),select:not(:disabled),textarea:not(:disabled)'),
  ).toHaveCount(0);
  await expect(close).toBeFocused();
  await reloadSettled(page);
  await expect(close).toBeEnabled();
  await expect(close).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(editor).toHaveCount(0);
});

for (const type of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'])
  test(`${type}: OUTPUT final-slot aliases, click/key parity, pending guards and focus`, async ({
    page,
  }) => {
    const f = excelOutputFixture('KeyboardOutput' + type, type);
    const buttons = type === 'XF300' ? f.target.details[0]!.buttons : f.target.buttons;
    buttons.splice(
      0,
      buttons.length,
      { caption: 'Old exit', action: 'EXIT', number: '2', position: 4 },
      { caption: 'Keyboard export', action: 'OUTPUT', number: '6', position: 4 },
      { caption: 'Restricted export', action: 'OUTPUT', number: '8', position: 1 },
    );
    const restricted = ['XF200', 'XF300', 'XF310'].includes(type);
    f.root.scripts[0]!.text =
      "instance.parmMap.put('DISABLED_BUTTON_LIST','8');" + f.root.scripts[0]!.text;
    if (type === 'XF310')
      f.target.scripts = [
        {
          id: 'restrict-output',
          name: '',
          event: 'BU',
          phase: 'AS()',
          attributes: {},
          text: `if(${f.header.id}_TITLE.value==='blocked') instance.parmMap.put('DISABLED_BUTTON_LIST','6,8');`,
        },
      ];
    const { base, project } = await install(page, f.definition);
    for (const [fn, rows] of [
      [f.form, f.headers],
      [f.lineForm, f.lines],
    ] as const)
      for (const values of rows)
        expect(
          (
            await page.request.post(base + '/execute/' + fn.id + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((r) => r.url().endsWith('/' + f.root.id + '/start'));
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const run = await (await started).json();
    const dialog = page.getByRole('dialog', { name: f.target.name, exact: true });
    const output = dialog.getByRole('button', {
      name: type === 'XF310' ? 'Keyboard export（定義操作）' : 'Keyboard export',
      exact: true,
    });
    await expect(output).toBeEnabled();
    if (['XF100', 'XF110'].includes(type))
      await expect(dialog.getByText('002', { exact: true })).toBeVisible();
    if (restricted)
      await expect(
        dialog.getByRole('button', {
          name: type === 'XF310' ? 'Restricted export（定義操作）' : 'Restricted export',
          exact: true,
        }),
      ).toBeDisabled();
    const focus = ['XF200', 'XF310'].includes(type)
      ? dialog.getByLabel('日本語の名前', { exact: true })
      : output;
    if (['XF200', 'XF310'].includes(type)) await focus.fill('current keyboard draft');
    await focusOn(focus);
    let requests = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/output/excel')) requests++;
    });
    for (const key of [
      'Shift+F6',
      'Control+F6',
      'Alt+F6',
      'Meta+F6',
      ...(restricted ? ['F8'] : []),
    ])
      await pressKey(focus, key);
    await focus.evaluate((element) => {
      for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true, ...extra }));
    });
    expect(requests).toBe(0);
    if (['XF100', 'XF300'].includes(type)) {
      const opener = dialog.locator('table button').first();
      await focusOn(opener);
      await pressKey(opener, 'Shift+F10');
      const menu = dialog.getByRole('menu', { name: '出力メニュー', exact: true });
      await expect(menu).toBeVisible();
      if (restricted)
        await expect(
          menu.getByRole('menuitem', { name: 'Restricted export', exact: true }),
        ).toBeDisabled();
      await menu.evaluate((element) =>
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }),
        ),
      );
      await expect(menu).toBeVisible();
      await pressFocused(page, 'Escape');
      await expect(menu).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(dialog).toBeVisible();
      await focusOn(focus);
    }
    const before = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/output/excel', async (route) => {
      await held;
      await route.continue();
    });
    const downloaded = page.waitForEvent('download');
    await pressKey(focus, 'F2'); // Earlier Number is an alias of final Position OUTPUT, not EXIT.
    await expect(output).toBeDisabled();
    await focus.evaluate((element) => {
      for (const key of ['F6', 'Escape'])
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    expect(requests).toBe(1);
    release();
    const first = await readFile((await (await downloaded).path())!);
    await expect(output).toBeEnabled();
    await expect(focus).toBeFocused();
    expect(readXlsx(first)['xl/worksheets/sheet1.xml']).toContain(
      ['XF200', 'XF310'].includes(type) ? 'current keyboard draft' : '日本語',
    );
    await page.unrouteAll({ behavior: 'wait' });
    const clicked = page.waitForEvent('download');
    await output.click();
    expect((await readFile((await (await clicked).path())!)).equals(first)).toBe(true);
    await expect(output).toBeEnabled();
    const after = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
    expect(after.pending).toEqual(before.pending);
    expect(after.commits).toBe(0);
    const prefix = type === 'XF200' ? 'definition-' : '';
    for (const source of [prefix + '0', ...(restricted ? [prefix + '2'] : [])])
      expect(
        (
          await page.request.post(base + '/execute/runs/' + run.id + '/output/excel', {
            data: { stepId: before.pending.stepId, source, values: {} },
          })
        ).status(),
      ).toBe(409);
    expect(
      (
        await page.request.post(base + '/execute/runs/' + run.id + '/output/excel', {
          data: { stepId: crypto.randomUUID(), source: prefix + '1', values: {} },
        })
      ).status(),
    ).toBe(409);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    if (type === 'XF310') {
      // A disabled OUTPUT may mean the CHECK request is still pending, not that
      // its returned definition disabled the button. Hold the response to exercise
      // both states deterministically, including a correctly ignored busy Escape.
      let releaseCheck!: () => void;
      const checkHeld = new Promise<void>((resolve) => {
        releaseCheck = resolve;
      });
      let checkFetched!: () => void;
      const serverChecked = new Promise<void>((resolve) => {
        checkFetched = resolve;
      });
      const replies: unknown[] = [];
      page.on('request', (request) => {
        if (request.url().endsWith('/reply')) replies.push(request.postDataJSON());
      });
      await page.route('**/reply', async (route) => {
        if (route.request().postDataJSON().action !== 'check') return route.continue();
        const response = await route.fetch();
        checkFetched();
        await checkHeld;
        await route.fulfill({ response });
      });
      await focus.fill('blocked');
      const checkButton = dialog.getByRole('button', { name: '入力を確認', exact: true });
      await checkButton.click();
      await serverChecked;
      await expect(checkButton).toBeDisabled();
      await expect(output).toBeDisabled();
      const prior = requests;
      // raw-keys: the held CHECK keeps the app pending; these keys must be ignored meanwhile.
      for (const key of ['F2', 'F6', 'Escape']) await focus.press(key);
      expect(requests).toBe(prior);
      expect(replies).toHaveLength(1);
      await expect(dialog).toBeVisible();
      const checked = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
      expect(
        (
          await page.request.post(base + '/execute/runs/' + run.id + '/output/excel', {
            data: { stepId: checked.pending.stepId, source: '1', values: {} },
          })
        ).status(),
      ).toBe(409);
      releaseCheck();
      // Wait for actual browser readiness; server state and disabled OUTPUT alone
      // do not acknowledge that the browser consumed the CHECK result.
      await expect(checkButton).toBeEnabled();
      await expect(dialog.getByRole('alert')).toContainText('入力内容を確認しました');
      await expect(output).toBeDisabled();
      for (const key of ['F2', 'F6']) await pressKey(focus, key);
      expect(requests).toBe(prior);
      expect(replies).toHaveLength(1);
      await page.unrouteAll({ behavior: 'wait' });
    }
    const closing = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') && response.request().postDataJSON().cancel === true,
    );
    await pressKey(focus, 'Escape');
    const closed = await closing;
    expect(closed.ok()).toBe(true);
    if (type === 'XF310')
      expect(closed.request().postDataJSON()).toMatchObject({ cancel: true, source: 'MENU' });
    await expect(dialog).toHaveCount(0);
  });

test('selected-menu F1 and click view and download only authorized relative help; unsafe/missing references remain visible', async ({
  page,
}) => {
  const f = excelOutputFixture('KeyboardHelp', 'XF200');
  f.document.menus[0]!.helpUrl = '<CURRENT>\\help\\guide.html';
  const { base, project } = await install(page, f.definition);
  const html = '<h1>Local guide</h1><script>throw new Error("must never execute")</script>';
  expect(
    (
      await page.request.put(base + '/assets', {
        data: {
          revision: 0,
          asset: {
            path: 'help/guide.html',
            name: 'guide.html',
            kind: 'attachment',
            mime: 'text/html',
            metadata: {},
            base64: Buffer.from(html).toString('base64'),
          },
        },
      })
    ).ok(),
  ).toBe(true);
  for (const values of f.headers)
    await page.request.post(base + '/execute/' + f.form.id + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
  const menuLink = page.getByRole('link', {
    name: 'Main のヘルプ',
    exact: true,
  });
  await expect(menuLink).toBeVisible();
  await menuLink.click();
  const viewer = page.getByRole('dialog', { name: 'Main のヘルプビューアー', exact: true });
  await expect(viewer.getByRole('button', { name: 'ヘルプを閉じる' })).toBeFocused();
  await expect(viewer.locator('iframe')).toHaveAttribute('sandbox', '');
  await expect(
    viewer.frameLocator('iframe').getByRole('heading', { name: 'Local guide' }),
  ).toBeVisible();
  const click = page.waitForEvent('download');
  await viewer.getByRole('link', { name: '資料をダウンロード', exact: true }).click();
  expect(await readFile((await (await click).path())!, 'utf8')).toBe(html);
  await pressKey(viewer.getByRole('button', { name: 'ヘルプを閉じる' }), 'Escape');
  await expect(menuLink).toBeFocused();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.target.name, exact: true });
  const title = dialog.getByLabel('日本語の名前', { exact: true });
  await pressKey(title, 'F1');
  await expect(viewer.getByRole('button', { name: 'ヘルプを閉じる' })).toBeFocused();
  await expect(
    viewer.frameLocator('iframe').getByRole('heading', { name: 'Local guide' }),
  ).toBeVisible();
  await pressKey(viewer.getByRole('button', { name: 'ヘルプを閉じる' }), 'Escape');
  await expect(title).toBeFocused();
  await pressKey(title, 'Escape');
  expect(
    (
      await page.request.delete(base + '/assets', {
        data: { revision: 1, path: 'help/guide.html' },
      })
    ).ok(),
  ).toBe(true);
  await reloadSettled(page);
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
  await expect(
    page.getByText('ヘルプ: プロジェクトにファイルがありません', { exact: true }),
  ).toBeVisible();
  expect(
    (
      await page.request.get(base + '/assets/resolve?reference=' + encodeURIComponent('../private'))
    ).ok(),
  ).toBe(true);
  expect(
    await (
      await page.request.get(
        base + '/assets/resolve?reference=' + encodeURIComponent('file:///C:/private'),
      )
    ).json(),
  ).toMatchObject({ status: 'blocked' });
});

test('XF290 rejects an unsupported button draft without inventing a screen; active PDF retains native keyboard activation', async ({
  page,
}) => {
  const f = certificateReportFixture();
  const { base, project } = await install(page, f.definition);
  f.report.buttons = [
    { caption: 'Not a report control', action: 'OUTPUT', number: '6', position: 2 },
  ];
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 1, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const rejected = await page.request.post(base + '/application/apply', {
    data: { revision: 2, documentId: f.document.id },
  });
  expect(rejected.status()).toBe(422);
  expect((await rejected.json()).error).toContain('buttons');
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(page.getByRole('dialog', { name: f.report.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Not a report control', exact: true })).toHaveCount(
    0,
  );
  const pdf = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(pdf).toBeVisible();
  await focusOn(pdf);
  const downloaded = page.waitForEvent('download');
  await pressFocused(page, 'Enter');
  expect((await readFile((await (await downloaded).path())!)).subarray(0, 5).toString()).toBe(
    '%PDF-',
  );
  await expect(pdf).toBeFocused();
});

for (const form of ['web', 'modern', 'legacy'] as const)
  test(`XF390 ${form} ${form === 'modern' ? 'retained' : 'ordinary'} caller: report key/click parity, nested scope, cancel, recovery and focus`, async ({
    page,
  }) => {
    const f = reportKeyboardFixture(form);
    const { base, project } = await install(page, f.definition);
    const seeded = await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    });
    expect((await seeded.json()).status).toBe('completed');
    const start = await page.request.post(
      base + '/execute/' + (form === 'modern' ? f.retained.id : f.edit.id) + '/start',
      {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: { KEY: 'one', INSTANCE_MODE: 'EDIT', DISABLED_BUTTON_LIST: '8' },
        },
      },
    );
    const run = await start.json();
    expect(run.status, run.error).toBe('waiting');
    await page.goto('/#/projects/' + project.id + '/run');
    const caller = page.getByRole('dialog', { name: /^Report caller(?:を編集)?$/ });
    const title = caller.getByLabel('Title', { exact: true });
    const launch = caller.getByRole('button', { name: 'Launch report', exact: true });
    const restricted = caller.getByRole('button', { name: 'Restricted report', exact: true });
    const header = page.getByRole('dialog', { name: 'Report header gate', exact: true });
    const child = page.getByRole('dialog', { name: 'Report child gate', exact: true });
    const detail = page.getByRole('dialog', { name: 'Report detail gate', exact: true });
    const snapshot = async () =>
      await (await page.request.get(base + '/execute/runs/' + run.id)).json();
    await expect(title).toBeEnabled();
    await expect(restricted).toBeDisabled();
    await title.fill('accepted caller draft');
    const replies: { action?: string; source?: string }[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/reply')) replies.push(request.postDataJSON());
    });
    for (const key of ['F8', 'Shift+F6', 'Control+F6', 'Alt+F6', 'Meta+F6'])
      await pressKey(title, key);
    await title.evaluate((element) => {
      for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true, ...extra }));
    });
    expect(replies).toHaveLength(0);
    const initial = await snapshot();
    for (const source of ['definition-1', 'definition-3']) {
      expect(
        (
          await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
            data: { stepId: initial.pending.stepId, action: 'call', source, values: {} },
          })
        ).status(),
      ).toBe(422);
      expect((await snapshot()).pending.stepId).toBe(initial.pending.stepId);
    }
    await focusOn(launch);
    await pressFocused(page, 'F3'); // Earlier Number aliases final Position's report CALL.
    await expect(header).toBeVisible();
    await expect(page.getByRole('dialog', { name: f.report.name, exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Old report', exact: true })).toHaveCount(0);
    const headerState = await snapshot();
    const count = replies.length;
    for (const key of ['F2', 'F3', 'F6', 'F8', 'F10']) await pressFocused(page, key);
    expect(replies).toHaveLength(count);
    await pressFocused(page, 'Escape'); // Source headless report cancellation belongs to the active wait.
    await expect(launch).toBeEnabled();
    await expect(launch).toBeFocused();
    await expect(title).toHaveValue('accepted caller draft');
    expect((await snapshot()).outputs ?? []).toHaveLength(0);
    expect(
      (
        await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
          data: { stepId: headerState.pending.stepId, values: {}, choice: 0 },
        })
      ).status(),
    ).toBe(409);

    // Click enters the identical report wait; nested cancel restores the caller too.
    await launch.click();
    await expect(
      header.getByRole('button', { name: 'Continue header', exact: true }),
    ).toBeFocused();
    await pressFocused(page, 'Enter');
    await expect(child.getByRole('button', { name: 'Continue child', exact: true })).toBeFocused();
    const beforeCancel = replies.length;
    for (const key of ['F3', 'F6', 'F10']) await pressFocused(page, key);
    expect(replies).toHaveLength(beforeCancel);
    await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(launch).toBeEnabled();
    await expect(launch).toBeFocused();
    expect((await snapshot()).outputs ?? []).toHaveLength(0);

    // Pending launch cannot send a second CALL or cancel the parent.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/execute/runs/' + run.id + '/reply', async (route) => {
      if (route.request().postDataJSON().action === 'call') await held;
      await route.continue();
    });
    const beforePending = replies.length;
    await pressFocused(page, 'F6');
    await expect(launch).toBeDisabled();
    await caller.evaluate((element) => {
      for (const key of ['F3', 'F6', 'Escape'])
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    expect(replies).toHaveLength(beforePending + 1);
    release();
    await expect(header).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
    await pressFocused(page, 'Enter');
    await expect(child).toBeVisible();
    await focusOn(child.getByRole('button', { name: 'Other choice', exact: true }));

    let recover!: () => void;
    const recovering = new Promise<void>((resolve) => {
      recover = resolve;
    });
    await page.route('**/execute/runs/*', async (route) => {
      if (route.request().method() === 'GET') await recovering;
      await route.continue();
    });
    const beforeRecovery = replies.length;
    await reloadHeld(page);
    await expect(child.getByRole('button', { name: 'Continue child', exact: true })).toBeDisabled();
    await child.evaluate((element) => {
      for (const key of ['F6', 'Enter', 'Escape'])
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    expect(replies).toHaveLength(beforeRecovery);
    recover();
    const choice = child.getByRole('button', { name: 'Continue child', exact: true });
    await expect(choice).toBeEnabled();
    await expect(choice).toBeFocused(); // Reload starts at a sensible active-child choice.
    await pressKey(choice, 'ArrowDown');
    const other = child.getByRole('button', { name: 'Other choice', exact: true });
    await expect(other).toBeFocused();
    let resumeChild!: () => void;
    const childHeld = new Promise<void>((resolve) => {
      resumeChild = resolve;
    });
    await page.route('**/execute/runs/' + run.id + '/reply', async (route) => {
      if (route.request().postDataJSON().choice === 1) await childHeld;
      await route.continue();
    });
    const beforeChildReply = replies.length;
    await pressFocused(page, 'Enter');
    await expect(other).toBeDisabled();
    await child.evaluate((element) => {
      for (const key of ['Enter', 'Escape', 'F6'])
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    expect(replies).toHaveLength(beforeChildReply + 1);
    resumeChild();
    await expect(detail.getByRole('button', { name: 'Finish report', exact: true })).toBeFocused();
    await page.unrouteAll({ behavior: 'wait' });
    const beforeFinish = replies.length;
    for (const key of ['F3', 'F6', 'F10']) await pressFocused(page, key);
    expect(replies).toHaveLength(beforeFinish);
    await pressFocused(page, 'Enter');
    await expect(launch).toBeEnabled();
    // The in-memory opener cannot survive page reload: choose a sensible caller field.
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('accepted caller draft');
    // Output bytes remain private until the enclosing caller finishes.
    expect((await snapshot()).outputs ?? []).toHaveLength(0);

    // Complete a pointer launch and compare its output to the keyboard launch.
    await launch.click();
    await header.getByRole('button', { name: 'Continue header', exact: true }).click();
    await child.getByRole('button', { name: 'Continue child', exact: true }).click();
    await detail.getByRole('button', { name: 'Finish report', exact: true }).click();
    await expect(launch).toBeEnabled();
    await expect(launch).toBeFocused();
    expect(replies.filter((reply) => reply.action === 'call').map((reply) => reply.source)).toEqual(
      Array(4).fill('definition-2'),
    );
    await page.unrouteAll({ behavior: 'wait' });
    await reloadSettled(page);
    await expect(title).toBeEnabled();
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('accepted caller draft');
    await expect(restricted).toBeDisabled();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await caller.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await pressKey(title, 'Escape');
    await expect(caller).toHaveCount(0);
    const completed = await snapshot();
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.outputs).toHaveLength(2); // Exactly the two accepted, non-cancelled launches.
    const pdfBytes = async (output: { id: string }) =>
      Buffer.from(
        await (
          await page.request.get(base + '/execute/runs/' + run.id + '/outputs/' + output.id)
        ).body(),
      );
    const bytes = await pdfBytes(completed.outputs[0]);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const firstPdf = await inspectPdf(bytes);
    const secondPdf = await inspectPdf(await pdfBytes(completed.outputs[1]));
    expect(secondPdf.text).toBe(firstPdf.text); // Ignore PDF creation timestamps, not content/layout.
    expect(secondPdf.operators).toEqual(firstPdf.operators);
    expect(firstPdf.text).toContain('Item 1');
    const pdf = page.getByRole('link', { name: 'PDFをダウンロード (1)', exact: true });
    await expect(pdf).toBeVisible();
    await focusOn(pdf);
    const downloaded = page.waitForEvent('download');
    await pressFocused(page, 'Enter');
    expect((await readFile((await (await downloaded).path())!)).equals(bytes)).toBe(true);
    await expect(pdf).toBeFocused();
  });
