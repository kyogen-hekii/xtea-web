import { test, expect, type Page } from './support/owner-test';
import { scriptSyntaxFixture } from '../fixtures/script-syntax';
import { chooseFiles, pressKey, reloadSettled } from './support/settle';

async function setup(page: Page) {
  const fixture = scriptSyntaxFixture('Aid');
  const doc = fixture.document;
  doc.tables[0]!.scripts = [
    {
      id: 'TABLE_RULE',
      name: 'テーブル検査',
      event: 'BC',
      phase: 'BR()',
      text: 'const 日本語 = ;',
      attributes: {},
    },
  ];
  doc.scripts = ['LoginScript', 'ScriptFunctions'].map((id) => ({
    id,
    event: id,
    name: id,
    phase: '',
    text: 'const 日本語 = ;',
    attributes: {},
  }));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Script editing acceptance' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
  });
  return { base, id: project.id as string, fixture };
}
async function editor(page: Page, id: string, fn: string) {
  await page.goto('/#/projects/' + id + '/editor');
  await page.getByRole('button', { name: new RegExp(fn) }).click();
}
async function check(panel: ReturnType<Page['locator']>) {
  await panel.locator('summary').click();
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status').filter({ hasText: '構文エラー' })).toBeVisible();
}
test('function and detail: local editing aids, read-only names, check and save/reload ID code', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').nth(0);
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const original = `Aid_LOG_ID.value; // Aid_LOG_ID.value\nconst note = 'Aid_LOG_ID.value';\nconst emoji = '😀';\nconst wrong = ;`;
  await code.fill(original);
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(code).toHaveAttribute('readonly', '');
  await expect(code).toHaveValue(/ログ_番号.value; \/\/ Aid_LOG_ID.value/);
  await expect(code).toHaveValue(/'Aid_LOG_ID.value'/);
  await expect(panel.getByRole('button', { name: '構文を検査' })).toBeDisabled();
  await page.getByRole('button', { name: '設計を保存' }).click();
  let saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(original);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  await expect(code).toHaveValue(original);
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status').filter({ hasText: '構文エラー' })).toContainText(/行4 列/);
  await panel.getByRole('button', { name: /へ移動/ }).click();
  await expect(code).toBeFocused();
  await code.fill('var a = 1;\nvar b = 2;');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(
    panel.getByRole('status').filter({ hasText: '構文エラーは見つかりませんでした' }),
  ).toBeVisible();
  await code.evaluate((element: HTMLTextAreaElement) =>
    element.setSelectionRange(0, element.value.length),
  );
  await panel.getByRole('button', { name: 'コメント切替' }).click();
  await expect(code).toHaveValue('//var a = 1;\n//var b = 2;');
  await panel.getByRole('button', { name: 'コメント切替' }).click();
  await panel.getByRole('button', { name: 'インデント' }).click();
  await expect(code).toHaveValue('\tvar a = 1;\n\tvar b = 2;');
  await panel.getByRole('button', { name: '整形' }).click();
  await panel.getByRole('button', { name: '検索', exact: true }).click();
  await panel.getByRole('textbox', { name: 'スクリプト内を検索' }).fill('var b');
  await panel.getByRole('button', { name: '次を検索' }).click();
  await expect(code).toBeFocused();
  await panel.getByRole('combobox', { name: '項目を挿入' }).selectOption('Aid_LOG_ID.value');
  await panel.getByRole('combobox', { name: 'APIを挿入' }).selectOption('session.');
  await code.fill('session.getTo');
  await pressKey(code, 'Control+Space');
  await panel
    .getByRole('listbox', { name: '補完候補' })
    .getByRole('option', { name: 'session.getToday()' })
    .click();
  await expect(code).toHaveValue('session.getToday()');
  await panel.getByRole('combobox', { name: '項目を挿入' }).selectOption('Aid_LOG_ID.value');
  await panel.getByRole('button', { name: '全画面で編集' }).click();
  await expect(panel).toHaveClass(/script-fullscreen/);
  await panel.getByRole('button', { name: '全画面を閉じる' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  saved = await (await page.request.get(base + '/application')).json();
  const text = saved.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'Aid_START',
  ).scripts[0].text as string;
  expect(text).toContain('Aid_LOG_ID.value');
  expect(text).toContain('session.');
  await reloadSettled(page);
  await page.getByRole('button', { name: /Aid_START/ }).click();
  const reloaded = page.locator('.script-definition').first();
  await reloaded.locator('summary').click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    text,
  );
  await page.getByRole('button', { name: /Aid_HDR/ }).click();
  await check(page.locator('.script-definition').first());
});

test('toolbar caret restoration cannot overwrite a newer select-all before paste and completion', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  await code.fill('var a = 1;\nvar b = 2;');
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(11, 16));
  // Deterministically exercise a slow frame followed by newer user selection.
  // Do not change textarea content or completion behavior from test code.
  const frames = await page.evaluateHandle(() => {
    const original = window.requestAnimationFrame;
    const queued: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => {
      queued.push(callback);
      return -queued.length;
    };
    return () => {
      window.requestAnimationFrame = original;
      for (const callback of queued.splice(0)) callback(performance.now());
    };
  });
  try {
    await panel.getByRole('combobox', { name: '項目を挿入' }).selectOption('Aid_LOG_ID.value');
    await panel.getByRole('combobox', { name: 'APIを挿入' }).selectOption('session.');
    await code.selectText();
    await frames.evaluate((flush) => flush());
    expect(
      await code.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
    ).toEqual([0, (await code.inputValue()).length]);
    // raw-keys: replaces the selection asserted above, while the test holds animation frames.
    await page.keyboard.insertText('session.getTo');
    await pressKey(code, 'Control+Space');
    await panel
      .getByRole('listbox', { name: '補完候補' })
      .getByRole('option', { name: 'session.getToday()' })
      .click();
    await expect(code).toHaveValue('session.getToday()');
    await page.getByRole('button', { name: '設計を保存' }).click();
    const saved = await (await page.request.get(base + '/application')).json();
    expect(
      saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
        .scripts[0].text,
    ).toBe('session.getToday()');
  } finally {
    await frames.evaluate((flush) => flush());
    await frames.dispose();
  }
});

test('format preserves multiline literals and comments; Unicode local replace uses original caret offsets', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const source =
    'const text = `first\n  second  \n`;\nif (ok) {\n  /* {\n   } */\n  if (yes) {\n  run();\n  }\n  next();\n}';
  await code.fill(source);
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await panel.getByRole('button', { name: '整形' }).click();
  const formatted =
    'const text = `first\n  second  \n`;\nif (ok) {\n\t/* {\n   } */\n\tif (yes) {\n\t\trun();\n\t}\n\tnext();\n}';
  await expect(code).toHaveValue(formatted);
  await page.getByRole('button', { name: '設計を保存' }).click();
  let state = await (await page.request.get(base + '/application')).json();
  expect(
    state.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
  await code.fill('İX İX');
  await panel.getByRole('button', { name: '検索', exact: true }).click();
  await panel.getByRole('textbox', { name: 'スクリプト内を検索' }).fill('X');
  await panel.getByRole('textbox', { name: '置換する文字列' }).fill('Y');
  await panel.getByRole('button', { name: '次を検索' }).click();
  expect(
    await code.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([1, 2]);
  await panel.getByRole('button', { name: '次を置換' }).click();
  await expect(code).toHaveValue('İY İX');
  await panel.getByRole('button', { name: '以降をすべて置換' }).click();
  await expect(code).toHaveValue('İY İY');
  await page.getByRole('button', { name: '設計を保存' }).click();
  state = await (await page.request.get(base + '/application')).json();
  expect(
    state.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe('İY İY');
});

test('repeated local Replace Next skips inserted text and persists after reload', async ({
  page,
}) => {
  const { id } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  await code.fill('id = id;');
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, 0));
  await panel.getByRole('button', { name: '検索', exact: true }).click();
  await panel.getByRole('textbox', { name: 'スクリプト内を検索' }).fill('id');
  await panel.getByRole('textbox', { name: '置換する文字列' }).fill('identifier');
  await panel.getByRole('button', { name: '次を置換' }).click();
  await expect(code).toHaveValue('identifier = id;');
  await panel.getByRole('button', { name: '次を置換' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();

  await reloadSettled(page);
  await page.getByRole('button', { name: /Aid_START/ }).click();
  const reloadedPanel = page.locator('.script-definition').first();
  await reloadedPanel.locator('summary').click();
  await expect(reloadedPanel.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    'identifier = identifier;',
  );
});

test('nested templates, Greek search and scoped table operators roundtrip without changing saved ID code', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const nested = 'const text = `outer ${`inner\n  literal  \n`} end`;\n  const after = 1;';
  await code.fill(nested);
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await panel.getByRole('button', { name: '整形' }).click();
  const formatted = nested.replace('  const after', 'const after');
  await expect(code).toHaveValue(formatted);
  await page.getByRole('button', { name: '設計を保存' }).click();
  let saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
  await code.fill('ΟΣ ΟΣ');
  await panel.getByRole('button', { name: '検索', exact: true }).click();
  await panel.getByRole('textbox', { name: 'スクリプト内を検索' }).fill('ΟΣ');
  await panel.getByRole('textbox', { name: '置換する文字列' }).fill('N');
  await panel.getByRole('button', { name: '次を検索' }).click();
  expect(
    await code.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
  ).toEqual([0, 2]);
  await panel.getByRole('button', { name: '次を置換' }).click();
  await expect(code).toHaveValue('N ΟΣ');
  await panel.getByRole('button', { name: '以降をすべて置換' }).click();
  await expect(code).toHaveValue('N N');
  const operator =
    "const op = session.createTableOperator('Select', 'Aid_LOG'); while (op.next()) { value = op.getValueOf('ID'); }";
  await code.fill(operator);
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(code).toHaveValue(/op.getValueOf\('番号'\)/);
  await page.getByRole('button', { name: '設計を保存' }).click();
  saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(operator);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  await expect(code).toHaveValue(operator);
});

test('quoted interpolation cannot end a template during formatting, name display, save or reload', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const source =
    'const text = `outer ${"x"}\n"quoted\n  Aid_LOG_ID.value  \n`;\n  const after = Aid_LOG_ID.value;';
  const formatted = source.replace('  const after', 'const after');
  await code.fill(source);
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await panel.getByRole('button', { name: '整形' }).click();
  await expect(code).toHaveValue(formatted);
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(code).toHaveAttribute('readonly', '');
  await expect(code).toHaveValue(
    formatted.replace('const after = Aid_LOG_ID.value;', 'const after = ログ_番号.value;'),
  );
  await page.getByRole('button', { name: '設計を保存' }).click();
  let saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  await expect(code).toHaveValue(formatted);
  await reloadSettled(page);
  await page.getByRole('button', { name: /Aid_START/ }).click();
  const reloaded = page.locator('.script-definition').first();
  await reloaded.locator('summary').click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    formatted,
  );
  await reloaded.getByRole('button', { name: '名称モード' }).click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    formatted.replace('const after = Aid_LOG_ID.value;', 'const after = ログ_番号.value;'),
  );
  saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
});

test('regex delimiters, division and nested templates do not change literal content on format, name view or reload', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const source = [
    'const marker = /[`\\/]/g; // `',
    'const ratio = total / count / 2;',
    'const text = `first ${/`/.test(marker) ? ratio / 2 : 0}',
    '  Aid_LOG_ID.value  ',
    '`;',
    '  const after = Aid_LOG_ID.value;',
  ].join('\n');
  const formatted = source.replace('  const after', 'const after');
  await code.fill(source);
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await panel.getByRole('button', { name: '整形' }).click();
  await expect(code).toHaveValue(formatted);
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(code).toHaveValue(
    formatted.replace('const after = Aid_LOG_ID.value;', 'const after = ログ_番号.value;'),
  );
  await page.getByRole('button', { name: '設計を保存' }).click();
  let saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  await expect(code).toHaveValue(formatted);
  await reloadSettled(page);
  await page.getByRole('button', { name: /Aid_START/ }).click();
  const reloaded = page.locator('.script-definition').first();
  await reloaded.locator('summary').click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    formatted,
  );
  await reloaded.getByRole('button', { name: '名称モード' }).click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    formatted.replace('const after = Aid_LOG_ID.value;', 'const after = ログ_番号.value;'),
  );
  saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(formatted);
});

test('ASI before regex/backtick keeps literal bytes through format, name mode and save/reload', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  const source =
    'Aid_LOG_ID.value;\ndebugger\n/`/.test("");\nconst text = `first\n  Aid_LOG_ID.value  \n`;\n  const after = Aid_LOG_ID.value;';
  const display = source.replace('Aid_LOG_ID.value;', 'ログ_番号.value;');
  await code.fill(source);
  await code.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await panel.getByRole('button', { name: '整形' }).click();
  await expect(code).toHaveValue(source);
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(code).toHaveValue(display);
  await page.getByRole('button', { name: '設計を保存' }).click();
  let saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(source);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  await expect(code).toHaveValue(source);
  await reloadSettled(page);
  await page.getByRole('button', { name: /Aid_START/ }).click();
  const reloaded = page.locator('.script-definition').first();
  await reloaded.locator('summary').click();
  const reloadedCode = reloaded.getByRole('textbox', { name: 'スクリプト', exact: true });
  await expect(reloadedCode).toHaveValue(source);
  await reloaded.getByRole('button', { name: '名称モード' }).click();
  await expect(reloadedCode).toHaveValue(display);
  saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe(source);
});

test('discards completion across same-ID reimport and accepts only fresh choices', async ({
  page,
}) => {
  const { id, base, fixture } = await setup(page);
  page.on('dialog', (dialog) => void dialog.accept());
  await editor(page, id, 'Aid_START');
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const code = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  await code.fill('session.getTo');
  await pressKey(code, 'Control+Space');
  await expect(
    panel
      .getByRole('listbox', { name: '補完候補' })
      .getByRole('option', { name: 'session.getToday()' }),
  ).toBeVisible();
  fixture.valid.text = 'var imported = 7;';
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixture.definition)),
  });
  await expect(code).toHaveValue('var imported = 7;');
  await expect(panel.getByRole('listbox', { name: '補完候補' })).toHaveCount(0);
  await page.getByRole('button', { name: '設計を保存' }).click();
  const state = await (await page.request.get(base + '/application')).json();
  expect(
    state.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'Aid_START')
      .scripts[0].text,
  ).toBe('var imported = 7;');
  await code.fill('session.getTo');
  await pressKey(code, 'Control+Space');
  await panel
    .getByRole('listbox', { name: '補完候補' })
    .getByRole('option', { name: 'session.getToday()' })
    .click();
  await expect(code).toHaveValue('session.getToday()');
});

test('system login/shared and table surfaces check without executing and persist source', async ({
  page,
}) => {
  const { id, base } = await setup(page);
  await page.goto('/#/projects/' + id + '/modeler');
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  for (const kind of ['LoginScript', 'ScriptFunctions']) {
    const panel = page.getByRole('region', { name: kind }).locator('.script-definition');
    await check(panel);
    await panel
      .getByRole('textbox', { name: 'スクリプト', exact: true })
      .fill('var safe = "日本語";');
    await panel.getByRole('button', { name: '構文を検査' }).click();
    await expect(
      panel.getByRole('status').filter({ hasText: '構文エラーは見つかりませんでした' }),
    ).toBeVisible();
  }
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.definition.documents[0].scripts.map((s: { text: string }) => s.text)).toEqual([
    'var safe = "日本語";',
    'var safe = "日本語";',
  ]);
  await reloadSettled(page);
  await page.locator('.react-flow__node').first().click();
  const tablePanel = page.locator('.modeler-inspector .script-definition').first();
  await check(tablePanel);
  await tablePanel.getByRole('textbox', { name: 'スクリプト', exact: true }).fill('var table = 1;');
  await page.getByRole('button', { name: '設計を保存' }).click();
  const after = await (await page.request.get(base + '/application')).json();
  expect(after.definition.documents[0].tables[0].scripts[0].text).toBe('var table = 1;');
});

test('imported scripts use the same name display and LF-normalized editing coordinates', async ({
  page,
}) => {
  const initial = scriptSyntaxFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Imported script aids' } })
  ).json();
  const id = project.id as string;
  await page.request.put('/api/projects/' + id + '/application', {
    data: { revision: 0, definition: initial.definition },
  });
  await page.goto('/#/projects/' + id + '/editor');
  const imported = scriptSyntaxFixture('Imported');
  imported.valid.text =
    "// Imported_LOG_ID.value\r\nvar x = Imported_LOG_ID.value;\r\nvar text = 'Imported_LOG_ID.value';";
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported.definition)),
  });
  await page.getByRole('button', { name: /Imported_START/ }).click();
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  const textarea = panel.getByRole('textbox', { name: 'スクリプト', exact: true });
  await panel.getByRole('button', { name: '名称モード' }).click();
  await expect(textarea).toHaveValue(/ログ_番号.value/);
  await expect(textarea).toHaveValue(/\/\/ Imported_LOG_ID.value/);
  await expect(textarea).toHaveValue(/'Imported_LOG_ID.value'/);
  await panel.getByRole('button', { name: 'IDモードに戻す' }).click();
  // Browser textareas normalize CRLF to LF, but toggling names and saving must retain imported bytes.
  await expect(textarea).toHaveValue(imported.valid.text.replaceAll('\r\n', '\n'));
  await page.getByRole('button', { name: '設計を保存' }).click();
  const untouched = await (await page.request.get('/api/projects/' + id + '/application')).json();
  expect(
    untouched.definition.documents[0].functions.find(
      (fn: { id: string }) => fn.id === 'Imported_START',
    ).scripts[0].text,
  ).toBe(imported.valid.text);
  await textarea.evaluate((node: HTMLTextAreaElement) => {
    const at = node.value.indexOf('var x');
    node.setSelectionRange(at, at);
  });
  await panel.getByRole('combobox', { name: '項目を挿入' }).selectOption('Imported_LOG_ID.value');
  await expect(textarea).toHaveValue(/Imported_LOG_ID.valuevar x = Imported_LOG_ID.value/);
  await page.getByRole('button', { name: '設計を保存' }).click();
  const state = await (await page.request.get('/api/projects/' + id + '/application')).json();
  const text = state.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'Imported_START',
  ).scripts[0].text;
  expect(text).toContain('Imported_LOG_ID.valuevar x');
  expect(text).not.toContain('ログ_番号');
  await reloadSettled(page);
  await page.getByRole('button', { name: /Imported_START/ }).click();
  await page.locator('.script-definition').first().locator('summary').click();
  await expect(
    page
      .locator('.script-definition')
      .first()
      .getByRole('textbox', { name: 'スクリプト', exact: true }),
  ).toHaveValue(text);
});
