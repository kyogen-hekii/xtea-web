import { test, expect, type Page } from './support/runtime-test';
import { promptListFixture } from '../fixtures/prompt-list';
import { focusOn, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

async function install(page: Page, f: ReturnType<typeof promptListFixture>, seed = true) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索候補の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  if (seed) {
    const create = async (fn: string, values: Record<string, string | null>) => {
      const response = await page.request.post(base + '/execute/' + fn + '/records', {
        data: { definitionRevision: 1, values },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await create(f.document.id + '_CodesEdit', {
      IDUSERKUBUN: 'STATE',
      KBUSERKUBUN: 'Z',
      TXUSERKUBUN: '最後',
      SQLIST: '20',
    });
    await create(f.document.id + '_CodesEdit', {
      IDUSERKUBUN: 'STATE',
      KBUSERKUBUN: 'A',
      TXUSERKUBUN: '受付',
      SQLIST: '10',
    });
    await create(f.document.id + '_HeaderEdit', { ID: 'H' });
    for (const [ID, TITLE] of [
      ['11', 'Same'],
      ['12', 'Same'],
      ['13', 'Zulu'],
    ])
      await create(f.document.id + '_LookupEdit', { ID: ID!, TITLE: TITLE! });
    for (const [ID, TERM, STATE, CHANNEL, REF] of [
      ['1', 'Alpha', 'A', 'beta', '11'],
      ['2', 'Alpine', 'Z', 'alpha', '12'],
      ['3', 'Alpha', 'Z', 'beta', '13'],
    ])
      await create(f.document.id + '_Edit', {
        ID: ID!,
        OWNER: 'H',
        TERM: TERM!,
        STATE: STATE!,
        CHANNEL: CHANNEL!,
        REF: REF!,
      });
  }
  return { base, project };
}

test('O08 RV02: assist ignores IME and consumed keys without changing autocomplete state or learning entries', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = promptListFixture('ImeAssist');
  const { project } = await install(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  const assist = dialog.getByLabel('検索条件 自由入力', { exact: true });
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowDown');
  const active = await assist.getAttribute('aria-activedescendant');
  expect(active).toBeTruthy();
  let replies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply')) replies++;
  });
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowRight', 'Enter', 'Escape']) {
    for (const properties of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      await assist.dispatchEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...properties,
      });
      await expect(assist).toHaveValue('Al');
      await expect(assist).toHaveAttribute('aria-activedescendant', active!);
      await expect(assist).toHaveAttribute('aria-expanded', 'true');
    }
    await assist.evaluate((element, key) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      event.preventDefault();
      element.dispatchEvent(event);
    }, key);
    await expect(assist).toHaveValue('Al');
    await expect(assist).toHaveAttribute('aria-activedescendant', active!);
    await expect(assist).toHaveAttribute('aria-expanded', 'true');
  }
  await settled(page);
  expect(replies).toBe(0);
  for (const properties of [{ isComposing: true }, { keyCode: 229 }]) {
    await assist.fill('NewImeEntry');
    await settled(page);
    await assist.dispatchEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...properties,
    });
    await assist.fill('NewIme');
    await expect(dialog.getByRole('listbox')).toHaveCount(0);
  }
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowRight');
  await expect(assist).toHaveValue('Alpha');
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'Enter');
  await expect(assist).toHaveValue('Alpine');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
});

test('Editor persists all three modes; keyboard assistance and code/label selections survive search and reload', async ({
  page,
}) => {
  const f = promptListFixture('BrowserPrompt');
  f.list.attributes.DetailFunction = 'BrowserPrompt_Edit';
  f.list.filters.forEach((filter) => {
    filter.options = filter.source.endsWith('.TERM') ? 'GENERIC' : '';
  });
  const { base, project } = await install(page, f);
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  const filters = page.getByRole('region', { name: '検索項目', exact: true });
  const expected = ['PROMPT_LIST0,GENERIC', 'PROMPT_LIST1', 'PROMPT_LIST2', 'PROMPT_LIST1'];
  for (const [index, filter] of f.list.filters.entries())
    await filters
      .getByLabel(filter.source + ' のオプション', { exact: true })
      .fill(expected[index]!);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => {
      const app = await (await page.request.get(base + '/application')).json();
      return app.definition.documents[0].functions
        .find((fn: { id: string }) => fn.id === f.list.id)
        .filters.map((filter: { options: string }) => filter.options);
    })
    .toEqual(expected);
  await reloadSettled(page);
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  await expect(
    page
      .getByRole('region', { name: '検索項目', exact: true })
      .getByLabel(f.rows.id + '.CHANNEL のオプション', { exact: true }),
  ).toHaveValue('PROMPT_LIST2');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  const required = dialog.getByLabel('検索条件 必須選択', { exact: true });
  await expect(required.locator('option')).toHaveText(['beta', 'alpha', 'beta']);
  await expect(required.locator('option:checked')).toHaveText('beta');
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option')).toHaveText([
    '指定なし',
    '受付',
    '最後',
  ]);
  await expect(dialog.getByLabel('検索条件 参照名').locator('option')).toHaveText([
    '指定なし',
    'Same',
    'Same',
    'Zulu',
  ]);
  const assist = dialog.getByLabel('検索条件 自由入力', { exact: true });
  await assist.fill('Al');
  await expect(dialog.getByRole('listbox').getByRole('option')).toHaveText(['Alpha', 'Alpine']);
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'Enter');
  await expect(assist).toHaveValue('Alpine');
  await assist.fill('Al');
  await pressKey(assist, 'ArrowRight');
  await expect(assist).toHaveValue('Alpha');
  await assist.fill('Al');
  await pressKey(assist, 'Escape');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await assist.fill('al');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await assist.fill('free text');
  await expect(assist).toHaveValue('free text');
  await assist.fill('');
  await focusOn(dialog.getByLabel('検索条件 区分選択'));
  await pressKey(dialog.getByLabel('検索条件 区分選択'), 'End');
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await focusOn(required);
  await pressKey(required, 'Home');
  await pressKey(required, 'ArrowDown');
  await expect(required.locator('option:checked')).toHaveText('alpha');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '1', exact: true })).toHaveCount(0);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await expect(dialog.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText(
    'alpha',
  );
  await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await dialog.getByLabel('検索条件 必須選択').selectOption({ label: 'beta' });
  await dialog.getByLabel('検索条件 参照名').selectOption({ label: 'Zulu' });
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByLabel('検索条件 区分選択').selectOption({ label: '指定なし' });
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText(
    '指定なし',
  );
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'この行を選択', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '候補の記録編集', exact: true });
  await expect(child.getByLabel('自由入力', { exact: true })).toHaveValue('Alpha');
  await child
    .locator('.modal-actions')
    .getByRole('button', { name: '閉じる', exact: true })
    .click();
  await expect(dialog.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('beta');
  await expect(dialog.getByLabel('検索条件 参照名').locator('option:checked')).toHaveText('Zulu');
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const invalid = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"2":""}' },
  });
  expect(invalid.status()).toBe(422);
  const foreign = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"3":"foreign"}' },
  });
  expect(foreign.status()).toBe(422);
});

test('XF300 tab filters keep independent prompt selections across tab switches and reload', async ({
  page,
}) => {
  const f = promptListFixture('TabPrompt');
  const { project } = await install(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の明細.*TabPrompt_Inquiry/ }).click();
  await page.getByLabel('見出しキー ID').fill('H');
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  let panel = page.getByRole('tabpanel', { name: f.detail.name, exact: true });
  await expect(panel.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('beta');
  await panel.getByLabel('検索条件 必須選択').selectOption({ label: 'alpha' });
  await panel.getByLabel('検索条件 区分選択').selectOption({ label: '最後' });
  await expect(panel.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '別の候補タブ', exact: true }).click();
  await expect(
    page
      .getByRole('tabpanel', { name: '別の候補タブ', exact: true })
      .getByLabel('検索条件 必須選択')
      .locator('option:checked'),
  ).toHaveText('beta');
  await page.getByRole('tab', { name: f.detail.name, exact: true }).click();
  await expect(panel.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('alpha');
  await reloadSettled(page);
  panel = page.getByRole('tabpanel', { name: f.detail.name, exact: true });
  await expect(panel.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await expect(panel.getByRole('cell', { name: '2', exact: true })).toBeVisible();
});

test('empty required KUBUN is safe and disabled; optional blank remains available', async ({
  page,
}) => {
  const f = promptListFixture('EmptyPrompt');
  f.rows.fields.find((field) => field.id === 'STATE')!.attributes.TypeOptions = 'KUBUN(EMPTY)';
  f.list.filters = [
    { ...f.list.filters[1]!, options: 'PROMPT_LIST1', caption: '任意の空候補' },
    { ...f.list.filters[1]!, options: 'PROMPT_LIST2', caption: '必須の空候補' },
  ];
  const { base, project } = await install(page, f, false);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の一覧.*EmptyPrompt_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(dialog.getByLabel('検索条件 任意の空候補')).toBeEnabled();
  await expect(dialog.getByLabel('検索条件 任意の空候補').locator('option')).toHaveText([
    '指定なし',
  ]);
  await expect(dialog.getByLabel('検索条件 必須の空候補')).toBeDisabled();
  await expect(dialog.getByLabel('検索条件 必須の空候補').locator('option')).toHaveText([
    '候補がありません',
  ]);
  const queried = page.waitForResponse(
    (response) =>
      response.url().includes(base + '/execute/runs/') &&
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'selectionQuery',
  );
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  const state = await (await queried).json();
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending.dialog.kind).toBe('selection');
  expect(state.pending.dialog.page.total).toBe(0);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const rejected = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"1":"invented"}' },
  });
  expect(rejected.status()).toBe(422);
});
