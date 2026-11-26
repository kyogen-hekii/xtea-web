import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { dateEditCodes, newDocument, newTable, newField, newFunction } from '@xtea/model';
import { chooseFiles, focusOn, reloadSettled, settled } from './support/settle';

test('shared EditCodes display, editor selection/diagnostic, raw API values and reload', async ({
  page,
}) => {
  const document = newDocument('runtime', 'FormatsCustom', '様式の検証');
  document.attributes.DateFormat = 'jp51';
  const table = newTable('ArbitraryRows', '行');
  table.fields = [
    { ...newField('ID', '識別子'), size: 20, nullable: false },
    { ...newField('DAY', '対象日'), type: 'DATE' },
    {
      ...newField('RATE', '比率'),
      type: 'DECIMAL',
      size: 24,
      scale: 2,
      attributes: { TypeOptions: 'PERCENT,ACCEPT_MINUS' },
    },
    { ...newField('EXACT', '正確な金額'), type: 'DECIMAL', size: 24, scale: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('CustomForm', table, 'XF200');
  form.name = '様式を編集';
  const run = newFunction('CustomRule', table, 'XF000');
  run.name = '様式を計算';
  run.scripts = [
    {
      id: 'format',
      name: 'format',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `session.setAttribute('Display', session.formatDate('2010-06-17', 'en11') + '|' + session.formatDate('2019-05-01'));`,
    },
  ];
  document.tables = [table];
  document.functions = [form, run];
  document.menus = [{ id: 'main', name: '様式', functions: [form.id, run.id] }];
  const definition = { formatVersion: 2, documents: [document], mappings: [] };
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '共有様式' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const save = await page.request.put(base + '/application', { data: { revision: 0, definition } });
  expect(save.ok(), await save.text()).toBe(true);
  const apply = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: document.id },
  });
  expect(apply.ok(), await apply.text()).toBe(true);
  const values = {
    ID: 'A',
    DAY: '2019-05-01',
    RATE: '-1234567.80',
    EXACT: '999999999999999999.99',
  };
  const create = await page.request.post(base + '/execute/' + form.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values },
  });
  expect(create.ok(), await create.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /CustomForm/ }).click();
  await settled(page);
  await expect(page.getByRole('cell', { name: '令和01年05月01日(水)', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '-1,234,567.80%', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: values.EXACT, exact: true })).toBeVisible();
  await page
    .getByRole('row')
    .filter({ hasText: values.EXACT })
    .getByRole('button', { name: '編集', exact: true })
    .click();
  await expect(page.getByLabel('対象日', { exact: true })).toHaveValue('2019-05-01');
  await focusOn(page.getByLabel('比率', { exact: true }));
  await expect(page.getByLabel('比率', { exact: true })).toHaveValue(values.RATE);
  await expect(page.getByLabel('正確な金額', { exact: true })).toHaveValue(values.EXACT);
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/editor');
  // An unsupported imported code is retained/visible, but inspector changes cannot apply it.
  const imported = structuredClone(definition);
  imported.documents[0]!.attributes.DateFormat = 'jp99';
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'format.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported)),
  });
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  await inspector.getByText('起動・日付・フォント・ハッシュ').click();
  const selection = inspector.getByLabel('日付形式', { exact: true });
  await expect(selection).toHaveValue('jp99');
  await inspector.getByLabel('システム名', { exact: true }).fill('変更した様式');
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await expect(inspector.getByRole('status')).toContainText('DateFormat');
  for (const code of dateEditCodes) {
    await selection.selectOption(code);
    await expect(selection).toHaveValue(code);
    await expect(selection.locator('option:checked')).toContainText('17');
  }
  await selection.selectOption('en11');
  await expect(selection.locator('option:checked')).toHaveText('en11 — Thur,Jun17,2010');
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await inspector.getByText('起動・日付・フォント・ハッシュ').click();
  await expect(selection).toHaveValue('en11');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /CustomForm/ }).click();
  await settled(page);
  await expect(page.getByRole('cell', { name: 'Wed,May01,2019', exact: true })).toBeVisible();
  const raw = await (
    await page.request.post(base + '/execute/' + form.id + '/record', { data: { ID: 'A' } })
  ).json();
  expect(raw.values[table.id + '.DAY']).toBe(values.DAY);
  expect(raw.values[table.id + '.RATE']).toBe(values.RATE);
  expect(raw.values[table.id + '.EXACT']).toBe(values.EXACT);
  await page.getByRole('button', { name: /CustomRule/ }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.Display,
    )
    .toBe('Thur,Jun17,2010|Wed,May01,2019');
});

test('RV-03 oversized PERCENT paste/blur stays local, preserves other drafts through rejection/reload, then saves exact correction', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const document = newDocument('runtime', 'PercentDrafts', '表示エラーからの回復');
  const table = newTable('DraftRows', '行');
  table.fields = [
    { ...newField('ID', '識別子'), size: 20, nullable: false },
    {
      ...newField('RATE', '比率'),
      type: 'DECIMAL',
      size: 24,
      scale: 3,
      attributes: { TypeOptions: 'PERCENT,ACCEPT_MINUS' },
    },
    { ...newField('NOTE', 'メモ'), size: 100 },
    { ...newField('EXACT', '正確な金額'), type: 'DECIMAL', size: 24, scale: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('DraftForm', table, 'XF200');
  form.name = '比率を修正';
  const run = newFunction('OpenDraft', table, 'XF000');
  run.scripts = [
    {
      id: 'open',
      name: 'open',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('ID','A'); instance.parmMap.put('INSTANCE_MODE','EDIT'); instance.callFunction('${form.id}');`,
    },
  ];
  document.tables = [table];
  document.functions = [run, form];
  document.menus = [{ id: 'main', name: '入力', functions: [run.id, form.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '表示エラーの局所化' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: {
          revision: 0,
          definition: { formatVersion: 2, documents: [document], mappings: [] },
        },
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
  const original = { ID: 'A', RATE: '1.230', NOTE: '保存済み', EXACT: '999999999999999999.99' };
  expect(
    (
      await page.request.post(base + '/execute/' + form.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: original },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: form.name, exact: true });
  const rate = dialog.getByLabel('比率', { exact: true });
  const note = dialog.getByLabel('メモ', { exact: true });
  const otherDraft = '未保存の日本語入力を保持';
  await note.fill(otherDraft);
  const oversized = '9'.repeat(10001);
  await focusOn(rate);
  await expect(rate).toHaveValue(original.RATE);
  await rate.fill(oversized);
  await rate.blur();
  await expect(rate).toHaveValue(oversized);
  await expect(rate).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert').filter({ hasText: '10000' })).toBeVisible();
  await expect(note).toHaveValue(otherDraft);
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(original.EXACT);
  const rejected = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.action === 'save',
  );
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  expect((await (await rejected).json()).status).toBe('waiting');
  await expect(rate).toHaveValue(oversized);
  await expect(note).toHaveValue(otherDraft);
  const readRaw = async () =>
    (
      await (
        await page.request.post(base + '/execute/' + form.id + '/record', { data: { ID: 'A' } })
      ).json()
    ).values;
  await reloadSettled(page);
  await expect(dialog).toBeVisible();
  await expect(rate).toHaveValue(oversized);
  await expect(dialog.getByRole('alert').filter({ hasText: '10000' })).toBeVisible();
  await expect(note).toHaveValue(otherDraft);
  // Stateless record reads are intentionally blocked while the retained run waits.
  // Explicitly cancel only after proving draft survival, then inspect unchanged storage.
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const rejectedRaw = await readRaw();
  expect(rejectedRaw[table.id + '.RATE']).toBe(original.RATE);
  expect(rejectedRaw[table.id + '.NOTE']).toBe(original.NOTE);
  expect(rejectedRaw[table.id + '.EXACT']).toBe(original.EXACT);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await note.fill(otherDraft);
  await focusOn(rate);
  await expect(rate).toHaveValue(original.RATE);
  await rate.fill('2.675');
  await rate.blur();
  await expect(rate).toHaveValue('2.675%');
  await expect(dialog.getByRole('alert').filter({ hasText: '10000' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const savedRaw = await readRaw();
  expect(savedRaw[table.id + '.RATE']).toBe('2.675');
  expect(savedRaw[table.id + '.NOTE']).toBe(otherDraft);
  expect(savedRaw[table.id + '.EXACT']).toBe(original.EXACT);
  expect(errors).toEqual([]);
});
