import { test, expect, type Page } from '@playwright/test';
import { buttonsFixture } from '../fixtures/buttons';
import { headerExecutionFixture } from '../fixtures/header-execution';
import { promptFixture } from '../fixtures/prompt';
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
