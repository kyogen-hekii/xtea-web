import { expect, test, type Locator, type Page, type Response } from './support/owner-test';
import { executionFixture } from '../fixtures/execution';
import { loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';
import {
  focusOn,
  pressFocused,
  reloadHeld,
  reloadSettled,
  settled,
  typeKeys,
} from './support/settle';

test.use({ timezoneId: 'America/New_York' });
const option = 'REPEAT(00:00,23:59,2)';
async function openTimer(
  page: Page,
  origin: string,
  suffix: string,
  script: string,
  change?: (model: ReturnType<typeof executionFixture>) => void,
) {
  // An isolated timer server has its own owner; requests to it must carry its own Origin.
  const owner = timerOwner(origin);
  if (owner) {
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: origin });
    await loginOwner(page.request, origin, owner.id, owner.password);
  }
  const headers = { Origin: origin };
  await page.goto(origin);
  const created = await page.request.post(origin + '/api/projects', {
    headers,
    data: { name: suffix },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const project = (await created.json()).project.id as string;
  const model = executionFixture(suffix);
  model.root.attributes.TimerOption = option;
  model.root.attributes.TimerMessage = 'scheduled output';
  model.root.scripts[0]!.text = script.replaceAll('$TABLE', model.table.id);
  change?.(model);
  const base = `${origin}/api/projects/${project}`;
  const saved = await page.request.put(base + '/application', {
    headers,
    data: { revision: 0, definition: model.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    headers,
    data: { revision: 1, documentId: model.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto(`${origin}/#/projects/${project}/run`);
  await page.getByLabel('実行メニュー').selectOption('MAIN');
  await page
    .locator('.runner-layout .function-browser > button')
    .filter({ hasText: model.root.id })
    .click();
  const console = page.getByRole('region', { name: 'タイマー・コンソール' });
  await expect(console).toBeVisible();
  return { console, base, model };
}
async function recover(page: Page, base: string, id: string) {
  const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  expect(tab).toBeTruthy();
  const result = await page.request.get(`${base}/execute/runs/${id}`, {
    headers: { 'X-Xtea-Tab': tab!, Origin: new URL(base).origin },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return result.json();
}
function reply(page: Page, choice: number): Promise<Response> {
  return page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === 'POST' &&
      response.url().endsWith('/reply') &&
      request.postDataJSON()?.choice === choice &&
      response.ok()
    );
  });
}

test('R02 packaged server: an armed reservation heartbeats, stops and runs now through the built API', async ({
  page,
  baseURL,
}) => {
  const { console } = await openTimer(
    page,
    baseURL!,
    'PackagedTimer',
    "instance.setStatusMessage('packaged tick');",
  );
  await console.getByRole('checkbox', { name: '休日も実行' }).check();
  const zone = (await console.locator('p').first().textContent())!.split(': ').at(-1)!;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(Date.now() + 10 * 60000);
  const time =
    parts.find((part) => part.type === 'hour')!.value +
    ':' +
    parts.find((part) => part.type === 'minute')!.value;
  await console.getByLabel('コンソール時刻').fill(time);
  const heartbeat = page.waitForResponse(
    (response) => response.url().endsWith('/timer/heartbeat') && response.ok(),
  );
  const armed = reply(page, 0);
  await console.getByRole('button', { name: 'コンソール開始' }).click();
  const reservation = await (await armed).json();
  expect(
    reservation.console.schedule.target - reservation.console.schedule.serverNow,
  ).toBeGreaterThan(300000);
  await heartbeat;
  await console.getByRole('button', { name: 'タイマー停止' }).click();
  await console.getByRole('checkbox', { name: '今すぐ実行' }).check();
  await console.getByRole('button', { name: 'コンソール開始' }).click();
  await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText('packaged tick');
  await console.getByRole('button', { name: 'コンソール終了' }).click();
  await expect(console.getByRole('status')).toContainText('コンソールを終了');
});

test('R02 C1.9/C2.4/C2.13: editable validation, tab wake, Stop and restart retain the VM', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const { console } = await openTimer(
      page,
      server.origin,
      'ScheduleBrowser',
      `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      if(n===1){var marker='retained';instance.parmMap.put('held',instance.returnMap);}
      else if(marker!=='retained'||instance.parmMap.get('held')!==instance.returnMap) throw Error('lost timer state');
      let fresh=1;instance.setStatusMessage('tick '+n);instance.returnMap.put('COUNT',n);
    `,
    );
    const output = console.getByRole('log', { name: 'コンソール出力' });
    await expect(output).toContainText('scheduled output');
    await expect(console.getByLabel('コンソール時刻')).toHaveValue(option);
    await expect(console.getByRole('checkbox', { name: '繰り返す' })).toBeChecked();
    await expect(console.getByRole('checkbox', { name: '今すぐ実行' })).not.toBeChecked();
    await expect(console.getByRole('checkbox', { name: '休日も実行' })).not.toBeChecked();
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await expect(output).not.toContainText('tick 1');
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    await console.getByLabel('コンソール時刻').fill('LIST(12:00,09:00)');
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    await expect(console.getByRole('alert')).toContainText('TimerOption');
    await expect(console.getByLabel('コンソール時刻')).toHaveValue('LIST(12:00,09:00)');
    await console.getByLabel('コンソール時刻').fill(option);
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    expect(armed.console.schedule.armed).toBe(true);
    server.setNow(armed.console.schedule.target + 1);
    const firstTick = reply(page, 2);
    await expect(output).toContainText('tick 1', { timeout: 15_000 });
    await firstTick;
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await expect(output).toContainText('タイマーを停止しました');
    await console.getByLabel('コンソール時刻').fill('REPEAT(00:00,23:59,1)');
    await console.getByRole('checkbox', { name: '繰り返す' }).uncheck();
    const restart = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const restarted = await (await restart).json();
    expect(restarted.console.schedule.generation).toBeGreaterThan(
      armed.console.schedule.generation,
    );
    expect(restarted.console.schedule.repeat).toBe(false);
    server.setNow(restarted.console.schedule.target + 1);
    const secondTick = reply(page, 2);
    await expect(output).toContainText('tick 2', { timeout: 15_000 });
    await expect(output).toContainText('tick 1');
    await secondTick;
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await expect(console.getByRole('button', { name: 'コンソール終了' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
    await console.getByRole('button', { name: '新しいコンソールを開く' }).click();
    await expect(console.getByLabel('コンソール時刻')).toHaveValue(option);
    await expect(console.getByRole('checkbox', { name: '繰り返す' })).toBeChecked();
    await expect(console.getByRole('checkbox', { name: '休日も実行' })).not.toBeChecked();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    await server.close();
  }
});

test('FIX-1118a scheduled cancel permits explicit and next-tick commits, rearms and consumes business messages', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const f = await openTimer(
      page,
      server.origin,
      'CancelRearm',
      `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      if(n===1){var a=instance.createTableOperator('Insert','$TABLE');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();}
      var b=instance.createTableOperator('Insert','$TABLE');b.setValueOf('ID',n+1);b.setValueOf('COUNT',n+1);b.execute();
      if(n===1)instance.cancelWithMessage('scheduled bad');
      instance.parmMap.put('AFTER',1);instance.commit();
      instance.returnMap.put('AFTER',instance.parmMap.get('AFTER'));instance.setStatusMessage('AFTER reached');
      instance.returnMap.put('RETURN_MESSAGE','business notice '+n);
    `,
    );
    await f.console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await f.console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    const tick = reply(page, 2);
    server.setNow(armed.console.schedule.target + 1);
    await expect(f.console.getByRole('log')).toContainText('AFTER reached');
    const after = await (await tick).json();
    expect(after.status).toBe('waiting');
    expect(after.commits).toBe(2);
    expect(after.console.schedule.armed).toBe(true);
    expect(after.console.schedule.target).toBeGreaterThan(armed.console.schedule.target);
    const nextTick = reply(page, 2);
    server.setNow(after.console.schedule.target + 1);
    await expect(f.console.getByRole('log')).toContainText('business notice 2');
    const next = await (await nextTick).json();
    expect(next.status).toBe('waiting');
    expect(next.commits).toBe(3);
    expect(next.console.schedule.armed).toBe(true);
    await expect(f.console.getByRole('log')).toContainText('scheduled bad');
    await expect(f.console.getByRole('button', { name: 'タイマー停止' })).toBeEnabled();
    await f.console.getByRole('button', { name: 'タイマー停止' }).click();
    await expect(f.console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await f.console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(f.console.getByRole('status')).toContainText('コンソールを終了');
    const done = await recover(page, f.base, armed.id);
    expect(done.result).toMatchObject({ RETURN_CODE: '99', AFTER: 1 });
    expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(done.commits).toBe(3);
    const rows = await (
      await page.request.get(
        `${f.base}/execute/${f.model.root.id.replace('_Start', '_List')}/records`,
      )
    ).json();
    expect(rows.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1', '2', '3']);
  } finally {
    await server.close();
  }
});

test('R02 C2.11/C2.12: one scheduled firing returns to idle, then Run Now starts explicitly only once', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const { console } = await openTimer(
      page,
      server.origin,
      'SingleBrowser',
      `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);instance.setStatusMessage('run '+n);
    `,
    );
    const output = console.getByRole('log', { name: 'コンソール出力' });
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    await console.getByRole('checkbox', { name: '繰り返す' }).uncheck();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    server.setNow(armed.console.schedule.target + 1);
    const tick = reply(page, 2);
    await expect(output).toContainText('run 1', { timeout: 15_000 });
    await tick;
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await console.getByRole('checkbox', { name: '今すぐ実行' }).check();
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    await expect(output).toContainText('run 2');
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeDisabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    await server.close();
  }
});

test('R02 C4.9/C4.13: a long reservation renews on open and exposes an interrupted heartbeat after reload', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const { console, base } = await openTimer(
      page,
      server.origin,
      'HeartbeatBrowser',
      "instance.setStatusMessage('late');",
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    await console.getByLabel('コンソール時刻').fill('09:00');
    await expect(console).toContainText('サーバーのタイムゾーン: UTC');
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
      'America/New_York',
    );
    const heartbeat = page.waitForResponse(
      (response) => response.url().endsWith('/timer/heartbeat') && response.ok(),
    );
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    expect(armed.console.schedule.target - armed.console.schedule.serverNow).toBeGreaterThan(
      300000,
    );
    expect(new Date(armed.console.schedule.target).toISOString()).toBe('2028-07-16T09:00:00.000Z');
    expect((await (await heartbeat).json()).console.schedule.generation).toBe(
      armed.console.schedule.generation,
    );
    await page.route('**/timer/heartbeat', (route) => route.abort('failed'));
    await reloadSettled(page);
    await expect(console).toBeVisible();
    const reloaded = await recover(page, base, armed.id);
    expect(reloaded.pending.stepId).toBe(armed.pending.stepId);
    expect(reloaded.console.schedule).toMatchObject({
      generation: armed.console.schedule.generation,
      target: armed.console.schedule.target,
      armed: true,
    });
    expect(reloaded.console.lines).toEqual(armed.console.lines);
    await expect(console.getByRole('alert')).toContainText('タイマーの接続を維持できませんでした');
    await page.unroute('**/timer/heartbeat');
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    await server.close();
  }
});

for (const width of [390, 1280])
  test(`R02 C3.11: scheduled controls and output are keyboard reachable without overflow at ${width}px`, async ({
    page,
  }) => {
    const server = await timerServer();
    try {
      await page.setViewportSize({ width, height: 844 });
      const { console } = await openTimer(
        page,
        server.origin,
        'KeyboardTimer',
        "instance.setStatusMessage('unused');",
        (model) => {
          model.root.attributes.TimerMessage = Array.from(
            { length: 60 },
            (_, i) => 'output ' + i,
          ).join('\n');
        },
      );
      const tabTo = async (target: Locator) => {
        for (let i = 0; i < 80; i++) {
          if (await target.evaluate((element) => element === document.activeElement)) return;
          await pressFocused(page, 'Tab');
        }
        throw Error('Keyboard could not reach ' + (await target.getAttribute('aria-label')));
      };
      const now = console.getByRole('checkbox', { name: '今すぐ実行' });
      const repeat = console.getByRole('checkbox', { name: '繰り返す' });
      const offDays = console.getByRole('checkbox', { name: '休日も実行' });
      const time = console.getByLabel('コンソール時刻');
      await tabTo(now);
      await pressFocused(page, 'Space');
      await expect(now).toBeChecked();
      await expect(repeat).toBeDisabled();
      await expect(offDays).toBeDisabled();
      await expect(time).toBeDisabled();
      await pressFocused(page, 'Space');
      await pressFocused(page, 'Tab');
      await expect(repeat).toBeFocused();
      await pressFocused(page, 'Space');
      await expect(repeat).not.toBeChecked();
      await pressFocused(page, 'Space');
      await pressFocused(page, 'Tab');
      await expect(offDays).toBeFocused();
      await pressFocused(page, 'Space');
      await expect(offDays).toBeChecked();
      await pressFocused(page, 'Tab');
      await expect(time).toBeFocused();
      await pressFocused(page, 'Control+A');
      await typeKeys(time, 'REPEAT(00:00,23:59,3600)');
      await pressFocused(page, 'Tab');
      const output = console.getByRole('log', { name: 'コンソール出力' });
      await expect(output).toBeFocused();
      const bottom = await output.evaluate((element) => element.scrollTop);
      expect(await output.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
        true,
      );
      await pressFocused(page, 'PageUp');
      await expect.poll(() => output.evaluate((element) => element.scrollTop)).toBeLessThan(bottom);
      await pressFocused(page, 'Tab');
      const start = console.getByRole('button', { name: 'コンソール開始' });
      await expect(start).toBeFocused();
      const armed = reply(page, 0);
      await pressFocused(page, 'Enter');
      await armed;
      const stop = console.getByRole('button', { name: 'タイマー停止' });
      await expect(stop).toBeEnabled();
      await tabTo(stop);
      await pressFocused(page, 'Enter');
      await expect(start).toBeEnabled();
      const exit = console.getByRole('button', { name: 'コンソール終了' });
      await tabTo(exit);
      await pressFocused(page, 'Enter');
      await expect(console.getByRole('status')).toContainText('コンソールを終了');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(await console.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    } finally {
      await server.close();
    }
  });

test('R02 C4.8/C4.11: reload during a suspended tick recovers the same child without repeating the committed effect', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const { console, base } = await openTimer(
      page,
      server.origin,
      'ReloadTick',
      `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();instance.commit();
      instance.setStatusMessage('before reload '+n);var d=session.getOptionDialog();d.addOption('Continue');d.request('Reload child');
      instance.returnMap.put('COUNT',n);instance.setStatusMessage('after reload '+n);
    `,
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    const wake = reply(page, 2);
    server.setNow(armed.console.schedule.target + 1);
    const dialog = page.getByRole('dialog', { name: 'Reload child' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const waiting = await (await wake).json();
    expect(waiting.commits).toBe(1);
    await reloadSettled(page);
    await expect(dialog).toBeVisible();
    const restored = await recover(page, base, armed.id);
    expect(restored.pending.stepId).toBe(waiting.pending.stepId);
    expect(restored.commits).toBe(1);
    expect(restored.console.schedule).toMatchObject({
      generation: waiting.console.schedule.generation,
      target: waiting.console.schedule.target,
      armed: true,
    });
    expect(restored.console.lines.join('\n').match(/before reload 1/g)).toHaveLength(1);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText(
      'after reload 1',
    );
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
    const done = await recover(page, base, armed.id);
    expect(done.commits).toBe(1);
    expect(done.result.COUNT).toBe(1);
  } finally {
    await server.close();
  }
});

for (const held of ['tick', 'child'] as const)
  test(`RV-R02-C-01: Stop arriving before a delayed ${held} response preserves the new input step`, async ({
    page,
  }) => {
    const server = await timerServer();
    let release = () => {};
    try {
      const { console } = await openTimer(
        page,
        server.origin,
        `StopFirst_${held}`,
        `
        var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
        ${held === 'child' ? "var d=session.getOptionDialog();d.addOption('Continue');d.request('Held child');" : ''}
        instance.setStatusMessage('finished '+n);
      `,
      );
      await console.getByRole('checkbox', { name: '休日も実行' }).check();
      const arm = reply(page, 0);
      await console.getByRole('button', { name: 'コンソール開始' }).click();
      const armed = await (await arm).json();
      const dialog = page.getByRole('dialog', { name: 'Held child' });
      if (held === 'child') {
        server.setNow(armed.console.schedule.target + 1);
        await expect(dialog).toBeVisible({ timeout: 15_000 });
      }
      let reached!: () => void;
      const intercepted = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/execute/runs/*/reply', async (route) => {
        const data = route.request().postDataJSON();
        if (data.choice !== (held === 'tick' ? 2 : 0)) {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        const completed = await response.json();
        expect(completed.pending.dialog.kind).toBe('timerConsole');
        reached();
        await hold;
        await route.fulfill({ response });
      });
      if (held === 'tick') server.setNow(armed.console.schedule.target + 1);
      else await dialog.getByRole('button', { name: 'Continue' }).click();
      await intercepted;
      const stop = page.waitForResponse(
        (response) => response.url().endsWith('/timer/stop') && response.ok(),
      );
      const stopButton =
        held === 'child'
          ? dialog.getByRole('button', { name: 'タイマー停止' })
          : console.getByRole('button', { name: 'タイマー停止' });
      await stopButton.click();
      const stopped = await (await stop).json();
      expect(stopped.pending.dialog.kind).toBe('timerConsole');
      expect(stopped.console.schedule.armed).toBe(false);
      if (held === 'child') await expect(dialog).not.toBeVisible();
      release();
      await settled(page);
      await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText(
        'finished 1',
      );
      await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
      await console.getByLabel('コンソール時刻').fill('REPEAT(00:00,23:59,3600)');
      const restart = reply(page, 0);
      await console.getByRole('button', { name: 'コンソール開始' }).click();
      const restarted = await (await restart).json();
      expect(restarted.console.schedule.armed).toBe(true);
      await console.getByRole('button', { name: 'タイマー停止' }).click();
      await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
      await console.getByRole('button', { name: 'コンソール終了' }).click();
      await expect(console.getByRole('status')).toContainText('コンソールを終了');
    } finally {
      release();
      await server.close();
    }
  });

test('RV-R02-C-01 audit: Stop-first adopts a newly reached child input rather than the old timer step', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const { console, base } = await openTimer(
      page,
      server.origin,
      'StopFirstNewChild',
      `
      var d=session.getInputDialog();var field=d.addField('Name','ALPHA');field.setSize(40);
      d.request('New child');instance.returnMap.put('VALUE',field.getValue());instance.setStatusMessage('new child completed');
    `,
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    let reached!: () => void;
    const intercepted = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/execute/runs/*/reply', async (route) => {
      if (route.request().postDataJSON().choice !== 2) {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      expect((await response.json()).pending.dialog.kind).toBe('input');
      reached();
      await hold;
      await route.fulfill({ response });
    });
    server.setNow(armed.console.schedule.target + 1);
    await intercepted;
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    const stopped = await (await stop).json();
    expect(stopped.pending.dialog.kind).toBe('input');
    const dialog = page.getByRole('dialog', { name: 'New child' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-busy', 'true');
    release();
    await settled(page);
    await expect(dialog).toHaveAttribute('aria-busy', 'false');
    await dialog.getByLabel('Name', { exact: true }).fill('new step');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText(
      'new child completed',
    );
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
    expect((await recover(page, base, armed.id)).result.VALUE).toBe('new step');
  } finally {
    release();
    await server.close();
  }
});

for (const late of ['success', 'failure', 'failure-before-stop'] as const)
  test(`RV-R02-C-01 audit: Stop during a held ${late} recovery GET restores the same-step draft`, async ({
    page,
  }) => {
    const server = await timerServer();
    let release = () => {};
    let releaseStop = () => {};
    try {
      const { console, base } = await openTimer(
        page,
        server.origin,
        `StopRecovery_${late}`,
        `
        var d=session.getInputDialog();var field=d.addField('Name','ALPHA');field.setSize(40);
        d.request('Recovery draft');instance.returnMap.put('VALUE',field.getValue());instance.setStatusMessage('recovered draft');
      `,
      );
      await console.getByRole('checkbox', { name: '休日も実行' }).check();
      const arm = reply(page, 0);
      await console.getByRole('button', { name: 'コンソール開始' }).click();
      const armed = await (await arm).json();
      server.setNow(armed.console.schedule.target + 1);
      const dialog = page.getByRole('dialog', { name: 'Recovery draft' });
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await dialog.getByLabel('Name', { exact: true }).fill('saved before reload');
      await settled(page);
      const before = await recover(page, base, armed.id);
      let reached!: () => void;
      const intercepted = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/execute/runs/*', async (route) => {
        if (route.request().method() !== 'GET') {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        reached();
        await hold;
        if (late !== 'success')
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'late recovery failure' }),
          });
        else await route.fulfill({ response });
      });
      await reloadHeld(page);
      await intercepted;
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute('aria-busy', 'true');
      let stopReached!: () => void;
      const stopIntercepted = new Promise<void>((resolve) => {
        stopReached = resolve;
      });
      const stopHold = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
      if (late === 'failure-before-stop')
        await page.route('**/timer/stop', async (route) => {
          const response = await route.fetch();
          stopReached();
          await stopHold;
          await route.fulfill({ response });
        });
      const stop = page.waitForResponse(
        (response) => response.url().endsWith('/timer/stop') && response.ok(),
      );
      await dialog.getByRole('button', { name: 'タイマー停止' }).click();
      if (late === 'failure-before-stop') {
        await stopIntercepted;
        release();
        await expect(page.getByRole('dialog', { name: '実行の復元' })).toBeVisible();
        releaseStop();
      }
      const stopped = await (await stop).json();
      expect(stopped.pending.stepId).toBe(before.pending.stepId);
      release();
      await settled(page);
      await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('saved before reload');
      await expect(page.getByRole('dialog', { name: '実行の復元' })).toHaveCount(0);
      await dialog.getByRole('button', { name: '確定', exact: true }).click();
      await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText(
        'recovered draft',
      );
      await console.getByRole('button', { name: 'コンソール終了' }).click();
      await expect(console.getByRole('status')).toContainText('コンソールを終了');
      expect((await recover(page, base, armed.id)).result.VALUE).toBe('saved before reload');
    } finally {
      release();
      releaseStop();
      await server.close();
    }
  });

test('RV-R02-C-01 audit: Stop on the same suspended input preserves its unsent draft', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const { console, base } = await openTimer(
      page,
      server.origin,
      'StopDraft',
      `
      var d=session.getInputDialog();var field=d.addField('Name','ALPHA');field.setSize(40);
      d.request('Draft input');instance.returnMap.put('VALUE',field.getValue());instance.setStatusMessage('draft completed');
    `,
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    server.setNow(armed.console.schedule.target + 1);
    const dialog = page.getByRole('dialog', { name: 'Draft input' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await dialog.getByLabel('Name', { exact: true }).fill('unsent draft');
    const before = await recover(page, base, armed.id);
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await dialog.getByRole('button', { name: 'タイマー停止' }).click();
    const stopped = await (await stop).json();
    expect(stopped.pending.stepId).toBe(before.pending.stepId);
    await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('unsent draft');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText(
      'draft completed',
    );
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
    expect((await recover(page, base, armed.id)).result.VALUE).toBe('unsent draft');
  } finally {
    await server.close();
  }
});

test('R02 C2.14: a delayed Stop response cannot overwrite a newer finished tick or output', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const { console } = await openTimer(
      page,
      server.origin,
      'DelayedStop',
      `
      var d=session.getOptionDialog();d.addOption('Finish tick');d.request('Delayed stop');
      instance.setStatusMessage('newer finished output');
    `,
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    server.setNow(armed.console.schedule.target + 1);
    const dialog = page.getByRole('dialog', { name: 'Delayed stop' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    let reached!: () => void;
    const intercepted = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/timer/stop', async (route) => {
      const response = await route.fetch();
      reached();
      await held;
      await route.fulfill({ response });
    });
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await dialog.getByRole('button', { name: 'タイマー停止' }).click();
    await intercepted;
    await dialog.getByRole('button', { name: 'Finish tick' }).click();
    const output = console.getByRole('log', { name: 'コンソール出力' });
    await expect(output).toContainText('newer finished output');
    release();
    await stop;
    await settled(page);
    await expect(output).toContainText('newer finished output');
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    release();
    await server.close();
  }
});

test('R02 C2.14: Stop from a busy child dialog does not close or reset the current tick', async ({
  page,
}) => {
  const server = await timerServer();
  let releaseReply = () => {};
  try {
    const { console } = await openTimer(
      page,
      server.origin,
      'ChildBrowser',
      `
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      instance.setStatusMessage('begun '+n);
      if(n===1){var d=session.getOptionDialog();d.addOption('Continue tick');d.request('Tick input');}
      instance.setStatusMessage('finished '+n);
    `,
    );
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = reply(page, 0);
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    server.setNow(armed.console.schedule.target + 1);
    const dialog = page.getByRole('dialog', { name: 'Tick input' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(console.locator('.execution-log')).toContainText('begun 1');
    let reached!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    await page.route('**/execute/runs/*/reply', async (route) => {
      reached();
      await hold;
      await route.continue();
    });
    await dialog.getByRole('button', { name: 'Continue tick' }).click();
    await inFlight;
    await expect(dialog).toHaveAttribute('aria-busy', 'true');
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    const stopButton = dialog.getByRole('button', { name: 'タイマー停止' });
    await expect(stopButton).toBeEnabled();
    // raw-keys: this deliberately held child reply keeps the app unsettled.
    await stopButton.focus();
    await expect(stopButton).toBeFocused();
    // raw-keys: exercise native keyboard activation while that reply remains in flight.
    await page.keyboard.press('Enter');
    const stopped = await (await stop).json();
    expect(stopped.console.schedule.armed).toBe(false);
    await expect(dialog).toBeVisible();
    releaseReply();
    await expect(console.getByRole('log', { name: 'コンソール出力' })).toContainText('finished 1');
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    releaseReply();
    await server.close();
  }
});

for (const [label, invalid] of [
  ['missing', "instance.returnMap.remove('RETURN_CODE')"],
  ['null', "instance.returnMap.put('RETURN_CODE',null)"],
  ['object', "instance.returnMap.put('RETURN_CODE',{})"],
] as const) {
  for (const child99 of [false, true])
    test(`R02 C5.8${child99 ? '/RV-R02-E-01 child 99' : ''}: ${label} RETURN_CODE visibly stops a repeated timer and rolls back its tail`, async ({
      page,
    }) => {
      const server = await timerServer();
      try {
        const prefix = 'BadCode_' + label + (child99 ? '_Child99' : '');
        const { console, base, model } = await openTimer(
          page,
          server.origin,
          prefix,
          `
        var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
        if(n===1 || ${!child99}) {var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();}
        if(n===1){instance.commit();instance.setStatusMessage('checkpoint one');} else {${child99 ? `instance.callFunction('${prefix}_Child');` : ''}${invalid};}
      `,
          (m) => {
            m.child.scripts[0]!.text =
              "instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE','normal child 99');";
          },
        );
        await console.getByRole('checkbox', { name: '休日も実行' }).check();
        const arm = reply(page, 0);
        await console.getByRole('button', { name: 'コンソール開始' }).click();
        const armed = await (await arm).json();
        const first = reply(page, 2);
        server.setNow(armed.console.schedule.target + 1);
        const one = await (await first).json();
        await expect(console.getByRole('log')).toContainText('checkpoint one');
        const second = reply(page, 2);
        server.setNow(one.console.schedule.target + 1);
        const failed = await (await second).json();
        expect(failed.status).toBe('failed');
        expect(failed.console.schedule.armed).toBe(false);
        expect(failed.commits).toBe(1);
        await expect(console.getByRole('alert')).toContainText('RETURN_CODE');
        await expect(console.getByRole('log')).toContainText('RETURN_CODE');
        expect(failed.logs.join('\n')).toContain('RETURN_CODE');
        const rows = await page.request.get(
          `${base}/execute/${model.root.id.replace('_Start', '_List')}/records`,
          { headers: { Origin: server.origin } },
        );
        expect(rows.ok(), await rows.text()).toBe(true);
        expect(
          (await rows.json()).records.map((row: { key: { ID: string } }) => row.key.ID),
        ).toEqual(['1']);
        expect((await recover(page, base, armed.id)).status).toBe('failed');
      } finally {
        await server.close();
      }
    });
}

for (const way of ['exit', 'escape', 'switch'] as const) {
  test(`R02 C4.6: ${way} closes an armed timer once after a child checkpoint`, async ({ page }) => {
    const server = await timerServer();
    try {
      const { console, base, model } = await openTimer(
        page,
        server.origin,
        'Leave_' + way,
        `
        var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
        instance.parmMap.put('N',n);instance.callFunction('Leave_${way}_Child');instance.setStatusMessage('checkpoint '+n);
      `,
        (m) => {
          m.child.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',instance.parmMap.get('N'));op.setValueOf('COUNT',1);op.execute();instance.commit();`;
        },
      );
      await console.getByRole('checkbox', { name: '休日も実行' }).check();
      const arm = reply(page, 0);
      await console.getByRole('button', { name: 'コンソール開始' }).click();
      const armed = await (await arm).json();
      const firing = reply(page, 2);
      server.setNow(armed.console.schedule.target + 1);
      const one = await (await firing).json();
      await expect(console.getByRole('log')).toContainText('checkpoint 1');
      expect(one.commits).toBe(1);
      if (way === 'switch') {
        await page
          .locator('.runner-layout .function-browser > button')
          .filter({ hasText: model.child.id })
          .click();
        await expect
          .poll(async () => (await recover(page, base, armed.id)).status)
          .toBe('cancelled');
      } else {
        const closing = reply(page, way === 'escape' ? 4 : 1);
        if (way === 'escape') {
          await focusOn(console.getByRole('log'));
          await pressFocused(page, 'Escape');
        } else await console.getByRole('button', { name: 'コンソール終了' }).click();
        const done = await (await closing).json();
        expect(done.status, done.error).toBe('completed');
        expect(done.console.schedule.armed).toBe(false);
        if (way === 'escape') {
          expect(done.result.RETURN_TO).toBe('MENU');
          await expect(console).not.toBeVisible();
        }
      }
      server.setNow(one.console.schedule.target + 10000);
      const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
      const stale = await page.request.post(`${base}/execute/runs/${armed.id}/reply`, {
        headers: { Origin: server.origin, 'X-Xtea-Tab': tab! },
        data: {
          stepId: one.pending.stepId,
          choice: 2,
          values: {
            generation: one.console.schedule.generation,
            target: one.console.schedule.target,
          },
        },
      });
      expect(stale.status()).toBe(409);
      await settled(page);
      const final = await recover(page, base, armed.id);
      expect(final.commits).toBe(1);
      expect(final.console.schedule.armed).toBe(false);
      const rows = await page.request.get(
        `${base}/execute/${model.root.id.replace('_Start', '_List')}/records`,
        { headers: { Origin: server.origin } },
      );
      expect(rows.ok(), await rows.text()).toBe(true);
      expect((await rows.json()).records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(
        ['1'],
      );
    } finally {
      await server.close();
    }
  });
}
