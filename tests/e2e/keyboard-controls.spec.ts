import { test, expect, type Page } from '@playwright/test';
import { buttonsFixture } from '../fixtures/buttons';
import { headerExecutionFixture } from '../fixtures/header-execution';
import { promptFixture } from '../fixtures/prompt';
import { batchFixture } from '../fixtures/batch-list';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { newFunction } from '@xtea/model';
import type { ApplicationDefinition } from '@xtea/model';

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
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  const copy = dialog.getByRole('button', { name: '複写する', exact: true });
  await expect(copy).toBeEnabled();
  let replies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply')) replies++;
  });
  await copy.focus();
  for (const key of ['F2', 'F8', 'Shift+F3', 'Control+F3', 'Alt+F3', 'Meta+F3'])
    await page.keyboard.press(key);
  await copy.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', repeat: true, bubbles: true }));
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F3', isComposing: true, bubbles: true }),
    );
  });
  expect(replies).toBe(0);
  await copy.focus();
  await page.keyboard.press('F3'); // Position 1 is Number 3, not F1/F2.
  const number = dialog.getByLabel('番号', { exact: true });
  await expect(number).toBeEnabled();
  await expect(number).toBeFocused();
  await number.fill('2');
  await page.keyboard.press('F2');
  await expect(dialog.getByRole('button', { name: '登録する', exact: true })).toBeDisabled();
  const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await number.press('Enter');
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
  await page.reload();
  await expect(number).toBeDisabled();
  await dialog.evaluate((element) => {
    for (const key of ['F10', 'Escape'])
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  expect(replies).toBe(beforeReloadReplies);
  releaseRecovery();
  await expect(number).toHaveValue('2');
  await expect(number).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await number.press('Escape'); // independent of disabled EDIT/save
  await expect(dialog).toHaveCount(0);
  const rows = await (
    await page.request.get(
      base + '/execute/' + f.document.functions.find((fn) => fn.type === 'XF100')!.id + '/records',
    )
  ).json();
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
  await header.getByRole('button', { name: '閉じる', exact: true }).focus();
  await page.keyboard.press('F1');
  await expect(header.locator('[data-runtime-help]')).toBeFocused();
  await search.focus();
  await page.keyboard.press('Control+t');
  await expect(tab).toBeFocused();
  await tab.press('ArrowRight');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('F3');
  await expect(header.getByRole('button', { name: '子の追加処理', exact: true })).toBeDisabled();
  // Child remounts the parent screen. Focus returns to its triggering Number control.
  const edit = header.getByRole('button', { name: '見出しを編集', exact: true });
  await edit.focus();
  await page.keyboard.press('F2');
  const child = page.getByRole('dialog', { name: f.edit.name, exact: true });
  await expect(child).toBeVisible();
  await page.keyboard.press('Escape');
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
  await edit.focus();
  await page.keyboard.press('F2');
  await expect(edit).toBeDisabled();
  await page.keyboard.press('F2');
  await page.keyboard.press('Escape');
  expect(requests).toBe(1);
  release();
  await expect(child).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await page.reload();
  await expect(search).toHaveValue('missing');
  await expect(header.getByRole('tab').nth(1)).toBeDisabled();
  const stale = await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
    data: { stepId: run.pending.stepId, action: 'headerButton', source: '0', values: {} },
  });
  expect(stale.ok()).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await search.focus();
  await page.keyboard.press('F10');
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
  await owner.focus();
  await page.keyboard.press('Shift+Enter');
  const prompt = page.getByRole('dialog', { name: lookup.name, exact: true });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByLabel('候補を検索', { exact: true })).toBeFocused();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  const rows = prompt.getByRole('button', { name: 'この行を選択' });
  await expect(rows).toHaveCount(2);
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(prompt).toHaveCount(0);
  await expect(owner).toHaveValue('A');
  await expect(owner).toBeFocused();
  await owner.press('Shift+Enter');
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('button', { name: '出力（未対応）' })).toBeDisabled();
  await page.keyboard.press('F8');
  await expect(prompt).toBeVisible();
  await page.keyboard.press('F2'); // alias of overwritten Position 4, not a stale action
  await expect(prompt).toHaveCount(0);
  await expect(owner).toBeFocused();
  await owner.press('Escape');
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
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name, exact: true });
  const filter = dialog.getByLabel('検索条件 分類名', { exact: true });
  const next = dialog.getByRole('button', { name: '対象を編集', exact: true });
  await expect(next).toBeDisabled();
  await filter.press('F4');
  await expect(dialog.getByRole('heading', { name: '編集する対象を選択' })).toBeVisible();
  const rows = dialog.getByRole('checkbox', { name: /\d行を選択/ });
  await expect(rows).toHaveCount(3);
  await rows.first().focus();
  await rows.first().press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await rows.nth(1).press('ArrowUp');
  await expect(rows.first()).toBeFocused();
  await rows.first().press('ArrowUp');
  await expect(filter).toBeFocused();
  await rows.first().focus();
  await page.keyboard.press('Enter');
  await expect(rows.first()).toBeChecked();
  await expect(rows.first()).toBeFocused();
  await expect(next).toBeEnabled();
  await page.keyboard.press('F10'); // Earlier key follows final NEXT Position, not EXIT.
  const note = dialog.getByLabel('1行 説明', { exact: true });
  await expect(note).toBeEnabled();
  await expect(dialog.getByLabel('1行 分類', { exact: true })).toBeFocused();
  await note.press('Shift+Enter');
  const childPrompt = page.getByRole('dialog', { name: '一括項目の候補', exact: true });
  await expect(childPrompt).toBeVisible();
  await page.keyboard.press('F5');
  await expect(childPrompt).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(childPrompt).toHaveCount(0);
  await expect(note).toBeFocused();
  await note.fill('keyboard draft');
  await dialog.getByLabel('1行 数量', { exact: true }).fill('9');
  const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await dialog.getByLabel('1行 数量', { exact: true }).press('Enter');
  expect((await checked).request().postDataJSON().action).toBe('batchCheck');
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toBeFocused();
  await page.reload();
  await expect(note).toHaveValue('edit-ready'); // The fixture's BU rule calculates NOTE on CHECK.
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toHaveValue('9');
  await expect(dialog.getByLabel('1行 分類', { exact: true })).toBeFocused();
  await page.keyboard.press('F8');
  await expect(dialog.getByRole('button', { name: '出力', exact: true })).toBeDisabled();
  await page.keyboard.press('F5');
  await expect(filter).toBeFocused();
  await filter.fill('Alpha');
  await filter.press('Control+l');
  await expect(rows).toHaveCount(2);
  await expect(filter).toBeFocused();
  await filter.press('Control+Shift+l');
  await expect(dialog.locator('tbody tr').first().locator('td').nth(2)).toHaveText('1');
  await expect(filter).toBeFocused();
  await filter.press('Control+l');
  await expect(dialog.locator('tbody tr').first().locator('td').nth(2)).toHaveText('2');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await filter.press('Escape');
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
      await title.press(key);
    expect(requests).toBe(0);
    const trigger = editor.getByRole('button', { name: '候補呼出', exact: true });
    await trigger.focus();
    await page.keyboard.press('F5');
    const child = page.getByRole('dialog', { name: '子の候補確認', exact: true });
    await expect(child).toBeVisible();
    const before = requests;
    await page.keyboard.press('F3'); // No background aggregate ADD_ROW.
    expect(requests).toBe(before);
    await page.keyboard.press('Escape');
    await expect(child).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.keyboard.press('F5');
    await expect(child).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
    await expect(trigger).toBeFocused();
    const checked = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await title.press('Enter'); // CHECK independent of disabled UPDATE, also for authorized CALL rows.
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
    await page.reload();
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
    await page.keyboard.press('F6'); // Overwritten CALL slot aliases EXIT, not the old child.
    await expect(child).toHaveCount(0);
    await expect(editor).toHaveCount(0);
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
        data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const values of f.candidates)
    expect(
      (
        await page.request.post(base + '/execute/' + f.source.id + '_CRUD/records', {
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
    await title.press(key);
  await title.evaluate((element) => {
    for (const properties of [{ repeat: true }, { isComposing: true }])
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...properties }),
      );
  });
  expect(replies).toBe(0);
  await editor.getByRole('button', { name: '候補から行を追加', exact: true }).click();
  const child = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(child.getByRole('checkbox')).toHaveCount(3);
  const search = child.getByLabel('候補を検索', { exact: true });
  await search.fill('no matching candidate');
  const before = replies;
  await search.press('Enter');
  await expect(child.getByRole('checkbox')).toHaveCount(0);
  expect(replies).toBe(before + 1);
  await expect(child).toBeVisible();
  await expect(search).toBeFocused();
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
  await title.press('F2');
  const child = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(child).toHaveCount(0);
  await enabled.focus();
  await page.keyboard.press('F6');
  await expect(child).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(child).toHaveCount(0);
  await expect(enabled).toBeFocused();
  await enabled.click();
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
  await editor.getByLabel('見出し名', { exact: true }).press('F5');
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
  await page.reload();
  await expect(close).toBeEnabled();
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
});
