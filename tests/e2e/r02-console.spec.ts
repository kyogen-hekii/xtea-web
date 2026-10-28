import { expect, test, type Page } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { focusOn, pressKey, reloadSettled, settled } from './support/settle';

async function project(
  page: Page,
  mode: 'CONSOLE' | 'NOW',
  configured: boolean,
  script: string,
  message = '',
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Immediate console' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const model = executionFixture(configured ? 'AutomaticConsole' : 'ManualConsole');
  model.root.attributes.TimerOption = mode;
  model.root.attributes.TimerMessage = message;
  model.root.scripts[0]!.text = script.replaceAll('$TABLE', model.table.id);
  if (configured) model.document.attributes.WebStartFunction = model.root.id;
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
  await page.goto(`/#/projects/${project.id}/run`);
  if (!configured) {
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: model.root.id })
      .click();
  }
  const console = page.getByRole('region', { name: 'タイマー・コンソール', exact: true });
  await expect(console).toBeVisible();
  return { base, model, console };
}

for (const [mode, configured] of [
  ['CONSOLE', false],
  ['CONSOLE', true],
  ['NOW', true],
] as const) {
  test(`R02 C2.2/C2.3/C2.23: ${mode} ${configured ? 'configured' : 'menu'} waits for Start and handles pre-start Exit`, async ({
    page,
  }) => {
    const f = await project(
      page,
      mode,
      configured,
      `
      var insert=instance.createTableOperator('Insert','$TABLE');insert.setValueOf('ID',1);insert.setValueOf('COUNT',5);insert.execute();instance.commit();
      instance.setStatusMessage('complete status'); instance.returnMap.put('RETURN_MESSAGE','visible result');
    `,
      mode === 'CONSOLE' ? 'Custom notice' : '',
    );
    const current = await (await page.request.get(f.base + '/execute')).json();
    const runId = current.execution.id as string;
    expect(current.execution.console).toMatchObject({ executed: false, mode: mode.toLowerCase() });
    await expect(f.console).toContainText(
      'サーバーのタイムゾーン: ' + current.execution.console.timeZone,
    );
    await expect(f.console.getByRole('log')).toContainText(
      mode === 'CONSOLE' ? 'Custom notice' : '開始を押すと',
    );
    await expect(f.console.getByLabel('今すぐ実行')).toBeChecked();
    await expect(f.console.getByLabel('今すぐ実行')).toBeDisabled();
    await expect(f.console.getByLabel('繰り返す')).toBeDisabled();
    await expect(f.console.getByLabel('休日も実行')).toBeDisabled();
    await expect(f.console.getByLabel('コンソール時刻')).toBeDisabled();
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
    const exited = await (await page.request.get(`${f.base}/execute/runs/${runId}`)).json();
    expect(exited.result.RETURN_CODE).toBe(mode === 'CONSOLE' ? '01' : '00');
    const noRows = await (
      await page.request.get(
        `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      )
    ).json();
    expect(noRows.records).toEqual([]);
    await f.console.getByRole('button', { name: '新しいコンソールを開く', exact: true }).click();
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(
      f.console.getByRole('button', { name: 'コンソール開始', exact: true }),
    ).toBeDisabled();
    await expect(f.console.getByRole('log')).toContainText('complete status');
    await expect(f.console.getByRole('log')).toContainText('visible result');
    const executed = await (await page.request.get(f.base + '/execute')).json();
    const executedId = executed.execution.id as string;
    expect(executed.execution.console.executed).toBe(true);
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
    const done = await (await page.request.get(`${f.base}/execute/runs/${executedId}`)).json();
    expect(done.result.RETURN_CODE).toBe('00');
    expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
    const rows = await (
      await page.request.get(
        `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      )
    ).json();
    expect(rows.records).toHaveLength(1);
  });
}

test('R02 C2.20: reopening creates a fresh console owner rather than reusing variants or globals', async ({
  page,
}) => {
  const f = await project(
    page,
    'CONSOLE',
    false,
    `
    if(instance.getVariant('n')!=='' || typeof marker!=='undefined') throw Error('owner leaked');
    if(instance.returnMap.get('RETURN_CODE')!=='00') throw Error('wrong code');
    var marker='previous';instance.setVariant('n',1);instance.returnMap.put('FRESH','yes');
  `,
  );
  for (let i = 0; i < 2; i++) {
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(f.console.getByRole('log')).toContainText('正常に完了');
    const active = await (await page.request.get(f.base + '/execute')).json();
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
    const done = await (
      await page.request.get(`${f.base}/execute/runs/${active.execution.id}`)
    ).json();
    expect(done.result).toMatchObject({ RETURN_CODE: '00', FRESH: 'yes' });
    if (i === 0)
      await f.console.getByRole('button', { name: '新しいコンソールを開く', exact: true }).click();
  }
});

test('R02 C3.3/C3.4: live output survives an input wait and reload without mixing the process log', async ({
  page,
}) => {
  const f = await project(
    page,
    'CONSOLE',
    false,
    `
    instance.setStatusMessage('first'); instance.setStatusMessage('second'); instance.setStatusMessage('replacement',true);
    instance.setProcessLog('private audit');
    var input=session.getInputDialog(); input.addField('Name','KANJI'); input.request('Continue work');
    instance.returnMap.put('RETURN_MESSAGE','finished');
  `,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Continue work' });
  await expect(dialog).toBeVisible();
  await expect(f.console.getByRole('log')).toContainText('first');
  await expect(f.console.getByRole('log')).toContainText('replacement');
  await expect(f.console.getByRole('log')).toContainText(
    /replacement \(\d{2}-\d{2}:\d{2}:\d{2}\) - \(\d{2}-\d{2}:\d{2}:\d{2}\)/,
  );
  await expect(f.console.getByRole('log')).not.toContainText('second');
  await expect(f.console.getByRole('log')).not.toContainText('private audit');
  await expect(page.getByRole('log')).toHaveCount(1);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: 'Continue work' });
  await expect(dialog).toBeVisible();
  await expect(f.console.getByRole('log')).toContainText('replacement');
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(f.console.getByRole('log')).toContainText('finished');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  const active = await (await page.request.get(f.base + '/execute')).json();
  const runId = active.execution.id as string;
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  await settled(page);
  const done = await (await page.request.get(`${f.base}/execute/runs/${runId}`)).json();
  expect(done.logs.join('\n')).toContain('private audit');
  expect(done.logs.join('\n')).toContain('finished');
});

for (const [name, script, output, retained] of [
  [
    '99 with message',
    "instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE','bad result');",
    'bad result',
    false,
  ],
  ['99 without message', "instance.returnMap.put('RETURN_CODE','99');", '異常終了', false],
  ['zero', "instance.returnMap.put('RETURN_MESSAGE',0);", '0', false],
  ['empty', "instance.returnMap.put('RETURN_MESSAGE','');", '正常に完了', true],
  ['null', "instance.returnMap.put('RETURN_MESSAGE',null);", '正常に完了', true],
  ['absent', "instance.returnMap.put('OTHER','value');", '正常に完了', false],
] as const) {
  test(`R02 C3.6/C3.7: ${name} console output and exact returned-key presence`, async ({
    page,
  }) => {
    const f = await project(page, 'NOW', true, script);
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(
      f.console.getByRole('button', { name: 'コンソール開始', exact: true }),
    ).toBeDisabled();
    await expect(f.console.getByRole('log')).toContainText(output);
    const active = await (await page.request.get(f.base + '/execute')).json();
    const runId = active.execution.id;
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
    const done = await (await page.request.get(`${f.base}/execute/runs/${runId}`)).json();
    expect(Object.hasOwn(done.result, 'RETURN_MESSAGE')).toBe(retained);
  });
}

test('R02 C6.4 partial: an empty immediate-console Script is a no-op, without a fabricated result', async ({
  page,
}) => {
  const f = await project(page, 'NOW', true, '');
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(
    f.console.getByRole('button', { name: 'コンソール開始', exact: true }),
  ).toBeDisabled();
  await expect(f.console.getByRole('log')).toContainText('開始しました');
  await expect(f.console.getByRole('log')).not.toContainText('正常に完了');
  const active = await (await page.request.get(f.base + '/execute')).json();
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
  const done = await (
    await page.request.get(`${f.base}/execute/runs/${active.execution.id}`)
  ).json();
  expect(done.result).toEqual({ RETURN_CODE: '00' });
});

test('R02 C3.8: ordinary XF000 keeps its nonempty RETURN_MESSAGE in both log and return Map', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Ordinary return' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const model = executionFixture('OrdinaryReturn');
  model.root.scripts[0]!.text = "instance.returnMap.put('RETURN_MESSAGE','ordinary message');";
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
  await page.goto(`/#/projects/${project.id}/run`);
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith('/execute/' + model.root.id + '/start') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const done = await (await response).json();
  expect(done.result.RETURN_MESSAGE).toBe('ordinary message');
  expect(done.logs).toContain('ordinary message');
  await expect(page.getByRole('log')).toContainText('ordinary message');
});

test('R02 C3.12: console overflow is explicit in the visible output and closed process record', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    "for(var i=0;i<205;i++) { instance.setStatusMessage('line '+i); instance.setProcessLog('audit '+i); }",
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('log')).toContainText('lines omitted');
  await expect(f.console.getByRole('log')).toContainText('line 204');
  await expect(f.console.getByRole('log')).not.toContainText('audit 204');
  await expect(f.console.getByText('process log: 6 lines omitted')).toBeVisible();
  await reloadSettled(page);
  await expect(f.console.getByText('process log: 6 lines omitted')).toBeVisible();
  await expect(f.console.getByRole('log')).toContainText('lines omitted');
  await expect
    .poll(() =>
      f.console
        .getByRole('log')
        .evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1),
    )
    .toBe(true);
  const active = await (await page.request.get(f.base + '/execute')).json();
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
  const done = await (
    await page.request.get(`${f.base}/execute/runs/${active.execution.id}`)
  ).json();
  expect(done.logs[0]).toMatch(/^\d+ lines omitted$/);
});

test('R02 C3.11 partial: keyboard operation reaches immediate controls and output at narrow width', async ({
  page,
}) => {
  const f = await project(page, 'NOW', true, "instance.setStatusMessage('keyboard result');");
  await page.setViewportSize({ width: 390, height: 844 });
  const start = f.console.getByRole('button', { name: 'コンソール開始', exact: true });
  await focusOn(start);
  await pressKey(start, 'Enter');
  await expect(f.console.getByRole('log')).toContainText('keyboard result');
  await focusOn(f.console.getByRole('log'));
  await expect(f.console.getByRole('log')).toBeFocused();
  const exit = f.console.getByRole('button', { name: 'コンソール終了', exact: true });
  await focusOn(exit);
  await pressKey(exit, 'Enter');
  await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});

test('R02 C4.2 partial: cancelWithMessage aborts the immediate tick and prevents the following commit', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
    instance.cancelWithMessage('stop now');instance.commit();
  `,
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toContainText('stop now');
  const rows = await (
    await page.request.get(
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    )
  ).json();
  expect(rows.records).toEqual([]);
});

test('R02 C4.3 partial: a thrown immediate tick records the error and retains a committed prefix', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var a=instance.createTableOperator('Insert','$TABLE');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
    var b=instance.createTableOperator('Insert','$TABLE');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();throw new Error('visible tick error');
  `,
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toContainText('visible tick error');
  await expect(f.console.getByRole('log')).toContainText('visible tick error');
  const rows = await (
    await page.request.get(
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    )
  ).json();
  expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
});

test('R02 C4.3/C5.3: an uncommitted tick is rolled back and its error stays visible', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var insert=instance.createTableOperator('Insert','$TABLE');insert.setValueOf('ID',1);insert.setValueOf('COUNT',1);insert.execute();
  `,
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toContainText('未確定');
  await expect(f.console.getByRole('log')).toContainText('未確定');
  const rows = await (
    await page.request.get(
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    )
  ).json();
  expect(rows.records).toEqual([]);
});
