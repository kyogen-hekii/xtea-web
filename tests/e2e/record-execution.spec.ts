import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { reloadSettled, startAndSettle } from './support/settle';

test('a suspended record shows dynamic controls, keeps rejected input through reload and resumes its parent after save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const model = recordExecutionFixture('BrowserRecord');
  model.root.scripts[0]!.text += `
    var inspect=instance.createTableOperator('Select','${model.table.id}');inspect.addKeyValue('ID','A');inspect.next();
    instance.returnMap.put('SAVED_TITLE',inspect.getValueOf('TITLE'));
    instance.returnMap.put('SAVED_EXACT',inspect.getValueOf('EXACT'));
  `;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '単票の状態保持' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + model.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            ID: 'A',
            TITLE: 'before',
            LOCKED: 'old server',
            STATE: 'new',
            EXACT: '999999999999999999.99',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + model.root.id + '/start'),
  );
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const initial = await (await started).json();
  let dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByLabel('ルール管理値', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('ルール管理値', { exact: true })).toHaveValue('server');
  await expect(dialog.getByLabel('実行状態', { exact: true })).toHaveValue('read=1; checks=1');
  await expect(dialog.getByLabel('状態', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('登録できません');
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('reject');
  await expect(dialog.getByLabel('実行状態', { exact: true })).toHaveValue('read=1; checks=2');
  await dialog.getByLabel('件名', { exact: true }).fill('入力待ちから保存');
  await dialog.getByLabel('状態', { exact: true }).selectOption({ label: 'done' });
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog.locator('.success-notice')).toContainText('まだ保存していません');
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(
    '999999999999999999.99',
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.scratch/record-execution-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/record-execution-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '単票から戻りました' })).toBeVisible();
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.commits).toBe(1);
  expect(saved.result).toMatchObject({
    RETURN_CODE: '20',
    SAVED_TITLE: '入力待ちから保存',
    SAVED_EXACT: '999999999999999999.99',
  });
  expect(errors).toEqual([]);
});

test('O07 CHAR Unicode suffixes remain in keys and untouched values through record save and reload', async ({
  page,
}) => {
  const model = recordExecutionFixture('UnicodeChar');
  model.table.fields.find((field) => field.id === 'ID')!.type = 'CHAR';
  model.table.fields.find((field) => field.id === 'TITLE')!.type = 'CHAR';
  model.table.scripts = [];
  const key = 'K\u00a0\u3000';
  const title = '日本e\u0301\u{2000b}\u00a0\u3000';
  model.root.scripts[0]!.text = `instance.parmMap.put('ID',${JSON.stringify(key)}); instance.parmMap.put('INSTANCE_MODE','EDIT'); instance.callFunction('${model.form.id}'); instance.returnMap.put('RETURN_MESSAGE','Unicode saved');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'CHAR Unicode preservation' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + model.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { ID: key, TITLE: title, LOCKED: 'before', STATE: 'new', EXACT: '1.00' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByLabel('番号', { exact: true })).toHaveValue(key);
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue(title);
  await reloadSettled(page);
  await expect(dialog.getByLabel('番号', { exact: true })).toHaveValue(key);
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue(title);
  await dialog.getByLabel('ルール管理値', { exact: true }).fill('other field changed');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Unicode saved' })).toBeVisible();
  await reloadSettled(page);
  const record = await page.request.post(base + '/execute/' + model.form.id + '/record', {
    data: { ID: key },
  });
  expect(record.ok()).toBe(true);
  expect((await record.json()).values).toMatchObject({
    [model.table.id + '.ID']: key,
    [model.table.id + '.TITLE']: title,
    [model.table.id + '.LOCKED']: 'other field changed',
  });
});
