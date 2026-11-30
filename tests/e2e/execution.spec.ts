import { expect, test } from './support/runtime-test';
import { executionFixture, selectionExecutionFixture } from '../fixtures/execution';
import { reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';

test('ScriptLauncher resumes Java-imported Map arguments; the same definition refuses an external dialog', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '外部実行と画面実行' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = executionFixture('BrowserScriptInterop');
  f.root.scripts[0]!.text = `
    var input;
    with (new JavaImporter(java.util)) { input=new HashMap(); }
    input.put('label',session.getTableName('${f.table.id}'));
    var caught=false;
    try { session.executeFunction('unknown-function',input); } catch (err) { caught=true; }
    if (!caught || !input.get('label')) throw Error('Missing function must not mutate caller parameters');
    if(session.executeFunction('${f.child.id}').get('empty')!==true ||
       session.executeFunction('${f.child.id}',null).get('empty')!==true) throw Error('empty arguments');
    var child=session.executeFunction('${f.child.id}',input);
    const bytes=child.get('binary'); bytes[1]=-1;
    instance.returnMap.put('RETURN_MESSAGE',child.get('message')+' '+session.encodeByteArrayToBase64String(bytes));
  `;
  f.child.scripts[0]!.text = `
    function message(label) ('完了: '+label);
    var label=instance.parmMap.get('label');
    if(label===null) instance.returnMap.put('empty',instance.parmMap.isEmpty());
    else {
    var parts, set;
    with (new JavaImporter(java.util)) { parts=new ArrayList(); set=new HashSet(); }
    parts.add(label);
    set.add(label); set.add(label);
    for each (var part in Java.from(set)) { if (!part.contains('記') || set.size()!==1) throw Error('collection projection'); }
    try { instance.parmMap.keySet().add('invalid'); }
    catch (e if e instanceof java.lang.UnsupportedOperationException) {}
    with (new JavaImporter(javax.swing)) {
      JOptionPane.showMessageDialog(null,'確認してください','Java Map の子処理');
    }
    instance.returnMap.put('message',new java.lang.StringBuilder(message(parts.get(0))).toString());
    instance.returnMap.put('binary',session.decodeBase64StringToByteArray('/wA='));
    }
  `;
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
  const external = await page.request.post(base + '/execute/external', {
    data: { FUNCTION: f.root.id, definitionRevision: 1, requestId: crypto.randomUUID() },
  });
  expect(external.status()).toBe(422);
  expect(await external.json()).toMatchObject({
    error: expect.stringContaining('対話'),
    commits: 0,
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Java Map の子処理' });
  await expect(dialog).toBeVisible();
  await reloadSettled(page);
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(page.getByText('完了: 記録 //8=', { exact: true }).first()).toBeVisible();
});

test('launcher resumes nested dialogs after reload, keeps invalid input and commits an Evaluator update once', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '対話処理の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('BrowserFlow');
  fixture.child.scripts[0]!.text = `
    var input=session.getInputDialog();
    var number=input.addField('数量','NUMERIC',0,'COUNT'); number.setSize(8); number.setValue(3);
    var note=input.addField('説明','KANJI',1,'NOTE'); note.setSize(100); note.setValue(instance.parmMap.get('GREETING'));
    if(input.request('更新内容') !== 0) instance.cancelWithMessage('入力を取り消しました。');
    var update=instance.createTableEvaluator('${fixture.table.id}'); update.addKeyValue('ID',1);
    if(!update.next()) throw new Error('更新する行がありません。');
    update.setValueOf('${fixture.table.id}_COUNT',number.getValue());
    update.setValueOf('${fixture.table.id}_NOTE',note.getValue());
    if(update.update()!==1) instance.cancelWithMessage('更新を保存できません。');
    instance.parmMap.put('CHANGED','子からの値');
  `;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: fixture.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: fixture.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '処理の選択' })
    .getByRole('button', { name: '入力へ進む' })
    .click();
  await settled(page);
  let dialog = page.getByRole('dialog', { name: '更新内容' });
  await expect(dialog.getByLabel('説明', { exact: true })).toHaveValue('引き継いだ説明');
  await dialog.getByLabel('数量', { exact: true }).fill('不正');
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('数量');
  await expect(dialog.getByLabel('数量', { exact: true })).toHaveValue('不正');
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '更新内容' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('数量', { exact: true }).fill('7');
  await dialog.getByLabel('説明', { exact: true }).fill('入力待ちから再開した内容');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.scratch/execution-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/execution-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('対話処理が完了しました');
  const result = await readRecords(page, base + '/execute/BrowserFlow_List/records', {
    settle: true,
  });
  expect(result.total).toBe(1);
  expect(result.records[0].values).toMatchObject({
    'BrowserFlow_Rows.COUNT': '7',
    'BrowserFlow_Rows.NOTE': '入力待ちから再開した内容',
  });
  const active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.Runs).toBe('1');
  expect(errors).toEqual([]);
});

test('a script opens a searchable function, resumes from the selected row and updates two tables', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索からの連続処理' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = selectionExecutionFixture('BrowserSelection');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: fixture.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: fixture.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '対象の選択' });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('row').filter({ hasText: '対象2' })).toHaveCount(1);
  await expect(dialog.getByRole('row').filter({ hasText: '対象1' })).toHaveCount(0);
  await expect(dialog).toContainText('それまでに行った変更が確定します');
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('行を選ばずに戻りました');
  const committedResponse = await page.request.get(base + '/execute/BrowserSelection_Edit/records');
  expect(committedResponse.ok(), await committedResponse.text()).toBe(true);
  const committed = await committedResponse.json();
  expect(committed.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1', '2']);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '対象の選択' });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('row').filter({ hasText: '対象2' })).toHaveCount(1);
  await dialog.getByLabel('候補を検索').fill('該当なし');
  await expect(dialog.getByText('候補がありません。')).toBeVisible();
  await dialog.getByLabel('候補を検索').fill('対象');
  await expect(dialog.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/execution-selection-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'この行を選択' }).click();
  const input = page.getByRole('dialog', { name: '選択した対象の更新' });
  await input.getByLabel('変更後の数量').fill('8');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('対象と処理結果を保存しました');
  const result = await readRecords(page, base + '/execute/BrowserSelection_Results/records', {
    settle: true,
  });
  expect(result.total).toBe(1);
  expect(result.records[0].values).toMatchObject({
    'BrowserSelection_Receipts.COUNT': '8',
    'BrowserSelection_Receipts.NOTE': '対象2',
  });
});

test('cancelling a launcher dialog leaves its provisional records unpublished', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '対話の取消' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('CancelFlow');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: fixture.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: fixture.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '処理の選択' })
    .getByRole('button', { name: 'キャンセル', exact: true })
    .click();
  // Native XF000 cancellation marks99 but continues into the child. Cancel
  // that input too; its rollback discards the unresolved work before root close.
  const child = page.getByRole('dialog', { name: '更新内容', exact: true });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(page.getByText('登録を取り消しました。', { exact: true })).toBeVisible();
  expect(
    (await readRecords(page, base + '/execute/CancelFlow_List/records', { settle: true })).total,
  ).toBe(0);
});
