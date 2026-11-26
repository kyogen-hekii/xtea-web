import { randomUUID } from 'node:crypto';
import { test as playwrightTest } from '@playwright/test';
import { expect, test, type Page } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { focusOn, pressKey, reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';
import { loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';

const workspaceTest = playwrightTest.extend<{
  workspaceHost: Awaited<ReturnType<typeof timerServer>>;
}>({
  workspaceHost: async ({ page }, use) => {
    const host = await timerServer({ workspaceRoots: true });
    try {
      const owner = timerOwner(host.origin);
      if (!owner) throw new Error('Workspace timer host has no owner.');
      await page.context().clearCookies();
      await page.context().setExtraHTTPHeaders({
        Origin: host.origin,
        'X-Xtea-Tab': randomUUID(),
      });
      await loginOwner(page.request, host.origin, owner.id, owner.password);
      await use(host);
    } finally {
      await host.close();
    }
  },
});

async function project(
  page: Page,
  mode: 'CONSOLE' | 'NOW',
  configured: boolean,
  script: string,
  message = '',
  childScript?: string,
  prepare?: (model: ReturnType<typeof executionFixture>) => void,
  origin?: string,
) {
  const url = (path: string) => (origin ? new URL(path, origin).toString() : path);
  const { project } = await (
    await page.request.post(url('/api/projects'), { data: { name: 'Immediate console' } })
  ).json();
  const base = url('/api/projects/' + project.id);
  const model = executionFixture(configured ? 'AutomaticConsole' : 'ManualConsole');
  prepare?.(model);
  const edit = model.document.functions.find((fn) => fn.type === 'XF200')!;
  model.root.attributes.TimerOption = mode;
  model.root.attributes.TimerMessage = message;
  model.root.scripts[0]!.text = script
    .replaceAll('$TABLE', model.table.id)
    .replaceAll('$CHILD', model.child.id)
    .replaceAll('$EDIT', edit.id);
  if (childScript !== undefined)
    model.child.scripts[0]!.text = childScript.replaceAll('$TABLE', model.table.id);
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
  await page.goto(url(`/#/projects/${project.id}/run`));
  if (!configured) {
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: model.root.id })
      .click();
  }
  const console = page.getByRole('region', { name: 'タイマー・コンソール', exact: true });
  await expect(console).toBeVisible();
  return { base, model, edit, console };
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
    const noRows = await readRecords(
      page,
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      { settle: true },
    );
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
    const rows = await readRecords(
      page,
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      { settle: true },
    );
    expect(rows.records).toHaveLength(1);
  });
}

for (const mode of ['NOW', 'CONSOLE'] as const) {
  test(`RV-R02-D-01: an ordinary parent opens a scheduled child followed by ${mode} siblings without carrying conditions or execution state`, async ({
    page,
  }) => {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: `Sequential ${mode} consoles` } })
    ).json();
    const base = '/api/projects/' + project.id;
    const m = executionFixture(`Sibling${mode}`);
    const second = structuredClone(m.child);
    second.id = `${m.root.id}_Second`;
    second.name = `Second ${mode} console`;
    second.attributes = { TimerOption: mode, TimerMessage: 'second-only initial' };
    second.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();instance.setStatusMessage('second-only completed');`;
    const third = structuredClone(second);
    third.id = `${m.root.id}_Third`;
    third.name = `Third ${mode} console`;
    third.attributes.TimerMessage = 'third-only initial';
    third.scripts[0]!.text = "instance.setStatusMessage('third executed');";
    m.document.functions.push(second, third);
    m.child.name = 'First scheduled console';
    m.child.attributes = {
      TimerOption: 'REPEAT(00:00,23:59,60)',
      TimerMessage: 'first-only initial',
    };
    m.child.scripts[0]!.text = "throw Error('first child must not run');";
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.callFunction('${second.id}');instance.callFunction('${third.id}');instance.returnMap.put('PARENT_FINISHED','yes');`;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`/#/projects/${project.id}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const panel = page.getByRole('region', { name: 'タイマー・コンソール', exact: true });
    await expect(panel.getByRole('heading')).toHaveText(m.child.name);
    const first = (await (await page.request.get(base + '/execute')).json()).execution;
    expect(first.functionId).toBe(m.root.id);
    expect(first.console.mode).toBe('schedule');
    // Assert the exact React panel survives both child switches; remounts would hide the original bug.
    await panel.evaluate((node) => node.setAttribute('data-rv-r02-d-01', 'same-panel'));
    await panel.getByLabel('コンソール時刻').fill('15:20');
    await expect(panel.getByLabel('繰り返す')).toBeChecked();
    await expect(panel.getByLabel('今すぐ実行')).not.toBeChecked();
    await panel.getByLabel('休日も実行').check();
    await panel.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'タイマー停止', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: 'タイマー停止', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'タイマー停止', exact: true })).toBeDisabled();
    await expect(panel.getByLabel('コンソール時刻')).toHaveValue('15:20');
    await expect(panel.getByLabel('繰り返す')).toBeChecked();
    await expect(panel.getByLabel('休日も実行')).toBeChecked();
    await panel.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(panel.getByRole('heading')).toHaveText(second.name);
    expect(await panel.getAttribute('data-rv-r02-d-01')).toBe('same-panel');
    const next = (await (await page.request.get(base + '/execute')).json()).execution;
    expect(next.id).toBe(first.id);
    expect(next.pending.stepId).not.toBe(first.pending.stepId);
    expect(next.console).toMatchObject({ mode: mode.toLowerCase(), executed: false, omitted: 0 });
    await expect(panel.getByLabel('今すぐ実行')).toBeChecked();
    await expect(panel.getByLabel('繰り返す')).not.toBeChecked();
    await expect(panel.getByLabel('休日も実行')).not.toBeChecked();
    await expect(panel.getByLabel('コンソール時刻')).toHaveValue('');
    for (const label of ['今すぐ実行', '繰り返す', '休日も実行', 'コンソール時刻'])
      await expect(panel.getByLabel(label)).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'タイマー停止', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('log')).toContainText('second-only initial');
    await expect(panel.getByRole('log')).not.toContainText('first-only initial');
    await expect(panel.getByRole('button', { name: 'コンソール開始', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(panel.getByRole('log')).toContainText('second-only completed');
    await expect(panel.getByRole('button', { name: 'コンソール開始', exact: true })).toBeDisabled();
    const ran = (await (await page.request.get(base + '/execute')).json()).execution;
    expect(ran.id).toBe(first.id);
    expect(ran.console.executed).toBe(true);
    expect(ran.commits).toBe(1);
    await panel.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(panel.getByRole('heading')).toHaveText(third.name);
    expect(await panel.getAttribute('data-rv-r02-d-01')).toBe('same-panel');
    const last = (await (await page.request.get(base + '/execute')).json()).execution;
    expect(last.id).toBe(first.id);
    expect(last.pending.stepId).not.toBe(ran.pending.stepId);
    expect(last.console).toMatchObject({ mode: mode.toLowerCase(), executed: false, omitted: 0 });
    await expect(panel.getByLabel('今すぐ実行')).toBeChecked();
    await expect(panel.getByLabel('繰り返す')).not.toBeChecked();
    await expect(panel.getByLabel('休日も実行')).not.toBeChecked();
    await expect(panel.getByLabel('コンソール時刻')).toHaveValue('');
    await expect(panel.getByRole('log')).toContainText('third-only initial');
    await expect(panel.getByRole('log')).not.toContainText('second-only completed');
    await expect(panel.getByRole('button', { name: 'コンソール開始', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(
      mode === 'CONSOLE' ? '処理は取り消されました。' : '処理は正常に完了しました。',
    );
    const done = await (await page.request.get(`${base}/execute/runs/${first.id}`)).json();
    expect(done.commits).toBe(1);
    expect(done.result).toMatchObject({
      PARENT_FINISHED: 'yes',
      RETURN_CODE: mode === 'CONSOLE' ? '01' : '00',
    });
    const rowsResponse = await page.request.get(
      `${base}/execute/${m.root.id.replace('_Start', '_List')}/records`,
    );
    expect(rowsResponse.ok(), await rowsResponse.text()).toBe(true);
    const rows = await rowsResponse.json();
    expect(rows.records).toHaveLength(1);
  });
}

test('RV-R02-D-01 audit: a late failed Stop for an exited sibling cannot put its error on the new console', async ({
  page,
}) => {
  let release = () => {};
  try {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Stale Stop sibling' } })
    ).json();
    const base = '/api/projects/' + project.id;
    const m = executionFixture('SiblingStopError');
    const second = structuredClone(m.child);
    second.id = `${m.root.id}_Second`;
    second.name = 'Stop error sibling';
    second.attributes = { TimerOption: 'NOW', TimerMessage: 'second ready' };
    second.scripts[0]!.text = "instance.setStatusMessage('second ran');";
    m.document.functions.push(second);
    m.child.attributes = { TimerOption: 'REPEAT(00:00,23:59,60)' };
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.callFunction('${second.id}');`;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`/#/projects/${project.id}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const panel = page.getByRole('region', { name: 'タイマー・コンソール', exact: true });
    await panel.getByLabel('休日も実行').check();
    await panel.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'タイマー停止', exact: true })).toBeEnabled();
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    await page.route('**/execute/runs/*/timer/stop', async (route) => {
      calls++;
      if (calls === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Stop service unavailable' }),
        });
      } else {
        reached();
        await held;
        await route.continue();
      }
    });
    await panel.getByRole('button', { name: 'タイマー停止', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('Stop service unavailable');
    // Retrying Stop is held until after Exit returns control to the same owner's next child.
    await panel.getByRole('button', { name: 'タイマー停止', exact: true }).click();
    await arrived;
    await panel.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(panel.getByRole('heading')).toHaveText(second.name);
    const rejected = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.status() === 409,
    );
    release();
    await rejected;
    await settled(page);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('log')).toContainText('second ready');
    await panel.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(panel.getByRole('log')).toContainText('second ran');
    await panel.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('処理は正常に完了しました。');
  } finally {
    release();
  }
});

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

test('R02 C4.2: cancelWithMessage continues the immediate tick, permits commit and consumes its business message', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
    instance.cancelWithMessage('stop now');instance.commit();
    instance.returnMap.put('AFTER',1);instance.setStatusMessage('AFTER reached');
    instance.returnMap.put('RETURN_MESSAGE','business notice');
  `,
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('log')).toContainText('stop now');
  await expect(f.console.getByRole('log')).toContainText('AFTER reached');
  await expect(f.console.getByRole('log')).toContainText('business notice');
  await expect(
    f.console.getByRole('button', { name: 'コンソール終了', exact: true }),
  ).toBeEnabled();
  const current = (await (await page.request.get(f.base + '/execute')).json()).execution;
  expect(current.status).toBe('waiting');
  expect(current.commits).toBe(1);
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  await expect(f.console.getByText('コンソールを終了しました。')).toBeVisible();
  const done = await (await page.request.get(`${f.base}/execute/runs/${current.id}`)).json();
  expect(done.result).toMatchObject({ RETURN_CODE: '99', AFTER: 1 });
  expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
  expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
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
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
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
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
  expect(rows.records).toEqual([]);
});

workspaceTest(
  'R02 C4.3/C5.3: a dirty scheduled child makes its NOW parent roll back',
  async ({ page, workspaceHost }) => {
    const f = await project(
      page,
      'NOW',
      true,
      `instance.callFunction('$CHILD');instance.setStatusMessage('parent resumed');`,
      '',
      `var insert=instance.createTableOperator('Insert','$TABLE');insert.setValueOf('ID',2);insert.setValueOf('COUNT',2);insert.execute();`,
      (model) => {
        model.child.attributes = {
          TimerOption: 'REPEAT(00:00,23:59,60)',
          TimerMessage: 'scheduled child',
        };
      },
      workspaceHost.origin,
    );
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(f.console.getByRole('heading')).toHaveText(f.model.child.name);
    const opening = (await (await page.request.get(f.base + '/execute')).json()).execution;
    expect(opening.console).toMatchObject({ mode: 'schedule', executed: false });
    await expect(f.console.getByLabel('今すぐ実行')).toBeEnabled();
    await f.console.getByLabel('今すぐ実行').check();
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    await expect(f.console.getByRole('log')).toContainText('処理は正常に完了しました。');
    const waiting = (await (await page.request.get(f.base + '/execute')).json()).execution;
    expect(waiting.status).toBe('waiting');
    expect(waiting.console).toMatchObject({ mode: 'schedule', executed: true });
    expect(waiting.commits).toBe(0);

    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    await expect(f.console.getByRole('alert')).toContainText('未確定');
    const rows = await readRecords(
      page,
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      { settle: true },
    );
    expect(rows.records).toEqual([]);
  },
);

test('R02 C4.3: zero-row UPDATE and DELETE do not dirty an immediate tick', async ({ page }) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var update=instance.createTableOperator('Update','$TABLE');update.addKeyValue('ID',999);update.setValueOf('COUNT',2);update.execute();
    var remove=instance.createTableOperator('Delete','$TABLE');remove.addKeyValue('ID',999);remove.execute();
    instance.setStatusMessage('zero-row operations completed');
  `,
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toBeHidden();
  await expect(f.console.getByRole('log')).toContainText('zero-row operations completed');
  await expect(
    f.console.getByRole('button', { name: 'コンソール終了', exact: true }),
  ).toBeEnabled();
  const current = (await (await page.request.get(f.base + '/execute')).json()).execution;
  expect(current.status).toBe('waiting');
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
  expect(rows.records).toEqual([]);
});

test('R02 C4.3: a child checkpoint clears its parent tick pending writes', async ({ page }) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var insert=instance.createTableOperator('Insert','$TABLE');insert.setValueOf('ID',1);insert.setValueOf('COUNT',1);insert.execute();
    instance.callFunction('$CHILD');
    instance.setStatusMessage('child checkpoint completed');
  `,
    '',
    'instance.commit();',
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toBeHidden();
  await expect(f.console.getByRole('log')).toContainText('child checkpoint completed');
  await expect(
    f.console.getByRole('button', { name: 'コンソール終了', exact: true }),
  ).toBeEnabled();
  const current = (await (await page.request.get(f.base + '/execute')).json()).execution;
  expect(current.status).toBe('waiting');
  expect(current.commits).toBe(1);
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
  expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
});

test('R02 C4.3: a child shared rewind clears parent tick writes but preserves the committed prefix', async ({
  page,
}) => {
  const f = await project(
    page,
    'NOW',
    true,
    `
    var committed=instance.createTableOperator('Insert','$TABLE');committed.setValueOf('ID',1);committed.setValueOf('COUNT',1);committed.execute();instance.commit();
    var pending=instance.createTableOperator('Insert','$TABLE');pending.setValueOf('ID',2);pending.setValueOf('COUNT',2);pending.execute();
    session.executeFunction('$CHILD');instance.returnMap.put('RETURN_CODE','00');instance.setStatusMessage('shared rewind completed');
  `,
    '',
    'instance.rollback();',
  );
  await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await expect(f.console.getByRole('alert')).toBeHidden();
  await expect(f.console.getByRole('log')).toContainText('shared rewind completed');
  await expect(
    f.console.getByRole('button', { name: 'コンソール終了', exact: true }),
  ).toBeEnabled();
  await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  const rows = await readRecords(
    page,
    `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
    { settle: true },
  );
  expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
});

workspaceTest(
  'R02 C5.3: cancelling a record child discards its scope writes without dirtying a committed parent tick',
  async ({ page, workspaceHost }) => {
    const f = await project(
      page,
      'NOW',
      true,
      `
    var seed=instance.createTableOperator('Insert','$TABLE');seed.setValueOf('ID',1);seed.setValueOf('COUNT',1);seed.execute();instance.commit();
    instance.parmMap.put('ID',1);instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('$EDIT');instance.returnMap.put('RETURN_CODE','00');
    instance.setStatusMessage('record child cancelled');
  `,
      '',
      `var child=instance.createTableOperator('Insert','$TABLE');child.setValueOf('ID',2);child.setValueOf('COUNT',2);child.execute();instance.returnMap.put('RETURN_MESSAGE','child write attempted');`,
      (model) => {
        model.child.table = model.table.id;
        const edit = model.document.functions.find((fn) => fn.type === 'XF200')!;
        edit.buttons = [
          { caption: 'Run child', action: `CALL(${model.child.id})`, number: '8', position: 0 },
        ];
      },
      workspaceHost.origin,
    );
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    const record = page.getByRole('dialog', { name: f.edit.name, exact: true });
    await expect(record).toBeVisible();
    const runChild = record.getByRole('button', { name: 'Run child', exact: true });
    await expect(runChild).toBeEnabled();
    await runChild.click();
    await expect(record).toContainText('child write attempted');
    await expect(record).toBeVisible();
    await record.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(f.console.getByRole('alert')).toBeHidden();
    await expect(f.console.getByRole('log')).toContainText('record child cancelled');
    await expect(f.console.getByRole('alert')).toBeHidden();
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    const rows = await readRecords(
      page,
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      { settle: true },
    );
    expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
  },
);

workspaceTest(
  'R02 C5.3: cancelling a record child preserves pending parent tick effects',
  async ({ page, workspaceHost }) => {
    const f = await project(
      page,
      'NOW',
      true,
      `
    var seed=instance.createTableOperator('Insert','$TABLE');seed.setValueOf('ID',1);seed.setValueOf('COUNT',1);seed.execute();
    instance.parmMap.put('ID',1);instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('$EDIT');instance.returnMap.put('RETURN_CODE','00');
    instance.commit();instance.setStatusMessage('pre-scope write committed after cancel');
  `,
      '',
      `var child=instance.createTableOperator('Insert','$TABLE');child.setValueOf('ID',2);child.setValueOf('COUNT',2);child.execute();instance.returnMap.put('RETURN_MESSAGE','child write attempted');`,
      (model) => {
        model.child.table = model.table.id;
        const edit = model.document.functions.find((fn) => fn.type === 'XF200')!;
        edit.buttons = [
          { caption: 'Run child', action: `CALL(${model.child.id})`, number: '8', position: 0 },
        ];
      },
      workspaceHost.origin,
    );
    await f.console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
    const record = page.getByRole('dialog', { name: f.edit.name, exact: true });
    await expect(record).toBeVisible();
    const runChild = record.getByRole('button', { name: 'Run child', exact: true });
    await expect(runChild).toBeEnabled();
    await runChild.click();
    await expect(record).toContainText('child write attempted');
    await record.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(f.console.getByRole('log')).toContainText(
      'pre-scope write committed after cancel',
    );
    await f.console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
    const rows = await readRecords(
      page,
      `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      { settle: true },
    );
    expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1']);
  },
);
