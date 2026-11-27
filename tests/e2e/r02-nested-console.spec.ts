import { expect, test } from './support/owner-test';
import { randomUUID } from 'node:crypto';
import type { ExecutionState, ScriptParameters } from '@xtea/model';
import { ProjectUsers } from '../../apps/server/src/project-users';
import { createStrongCredential } from '../../apps/server/src/owner-credentials';
import { workspaceTimerFixture } from '../fixtures/workspace-timer';
import { executionFixture } from '../fixtures/execution';
import { loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';
import { reloadSettled, settled } from './support/settle';

const option = 'REPEAT(00:00,23:59,2)';

test('W3 modal child returns its real Session, then hidden Repeat runs without a browser reply', async ({
  page,
}) => {
  const server = await timerServer({ workspaceRoots: true });
  const f = workspaceTimerFixture();
  const tab = randomUUID();
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin, 'X-Xtea-Tab': tab };
    const request = async (
      method: string,
      path: string,
      data?: object,
      requestHeaders = headers,
    ) => {
      const response = await page.request.fetch(server.origin + path, {
        method,
        headers: requestHeaders,
        ...(data && { data }),
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { project } = await request('POST', '/api/projects', { name: 'W3 timer' });
    const base = '/api/projects/' + project.id;
    await request('PUT', base + '/application', { revision: 0, definition: f.definition });
    await request('POST', base + '/application/apply', { revision: 1, documentId: f.document.id });
    for (const id of ['1', '2'])
      await request(
        'POST',
        base + '/execute/' + f.edit.id + '/records',
        {
          definitionRevision: 1,
          values: { ID: id, COUNT: id, NOTE: 'seed ' + id },
        },
        { ...headers, 'X-Xtea-Record-Attempt': randomUUID() } as typeof headers,
      );
    await page.addInitScript((id) => sessionStorage.setItem('xtea-runtime-tab', id), tab);
    await page.setExtraHTTPHeaders({ Origin: server.origin });
    await page.goto(server.origin + '/#/projects/' + project.id + '/run');
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: f.root.id })
      .click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console.getByRole('heading')).toHaveText(f.child.name);
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arming = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') && response.request().postDataJSON()?.choice === 0,
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed: ExecutionState = await (await arming).json();
    const schedule = armed.console!.schedule!;
    const modalResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') && response.request().postDataJSON()?.choice === 2,
    );
    server.setNow(schedule.target! + 1);
    const modal: ExecutionState = await (await modalResponse).json();
    expect(modal).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { CHILD: '99', MODAL: 'B' },
    });
    const start = (parameters: ScriptParameters, client = headers): Promise<ExecutionState> =>
      request(
        'POST',
        base + '/execute/' + f.probe.id + '/start',
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters,
        },
        client,
      );
    expect((await start({ MODE: 'next' })).result).toMatchObject({
      NOTE: 'B',
      SESSION: modal.result!.SESSION,
    });
    const peer = { ...headers, 'X-Xtea-Tab': randomUUID() };
    expect(await start({ MODE: 'peer' }, peer)).toMatchObject({
      commits: 1,
      result: { NOTE: 'seed 1' },
    });
    // There is no visible console and hence no browser due reply for this firing.
    await expect(console).toHaveCount(0);
    server.setNow(schedule.target! + 180_000);
    await expect
      .poll(async () => (await request('GET', base + '/execute')).session.attributes, {
        timeout: 7000,
      })
      .toMatchObject({
        TICKS: '2',
        HIDDEN: 'B',
        SEEN_ROOT: 'root',
        TIMER_SESSION: modal.result!.SESSION,
      });
    expect((await start({})).result).toMatchObject({ NOTE: 'Repeat' });
    const disposed = await request('DELETE', base + '/execute/runs/' + modal.id, {});
    expect(disposed).toMatchObject({ commits: 0, result: modal.result });
    expect((await start({})).result).toMatchObject({ NOTE: 'Repeat', TICKS: '2' });
    expect(await start({ MODE: 'rewind' })).toMatchObject({
      commits: 0,
      result: { NOTE: 'seed 1' },
    });
  } finally {
    await server.close();
  }
});

for (const role of ['owner', 'runtime'] as const) {
  test(`W3 real ${role} HTTP: heartbeat and Stop fence stale generations and replay the arm`, async ({
    page,
  }) => {
    const server = await timerServer({ workspaceRoots: true });
    const f = workspaceTimerFixture();
    try {
      const owner = timerOwner(server.origin)!;
      await page.context().clearCookies();
      await loginOwner(page.request, server.origin, owner.id, owner.password);
      const headers: Record<string, string> = { Origin: server.origin, 'X-Xtea-Tab': randomUUID() };
      const post = (path: string, data: unknown) =>
        page.request.post(server.origin + path, { headers, data });
      const json = async (r: Awaited<ReturnType<typeof post>>) => {
        expect(r.ok(), await r.text()).toBe(true);
        return r.json();
      };
      const { project } = await json(await post('/api/projects', { name: 'W3 timer controls' }));
      const base = '/api/projects/' + project.id;
      await json(
        await page.request.put(server.origin + base + '/application', {
          headers,
          data: { revision: 0, definition: f.definition },
        }),
      );
      await json(
        await post(base + '/application/apply', { revision: 1, documentId: f.document.id }),
      );
      if (role === 'runtime') {
        const password = 'Timer controls test secret';
        new ProjectUsers(server.root).create(
          project.id,
          {
            id: 'alice',
            name: 'Alice',
            employeeNumber: '',
            email: '',
            validFrom: '2020-01-01T00:00:00.000Z',
            validUntil: null,
            enabled: true,
            menuGrant: 'MAIN',
          },
          await createStrongCredential(password),
        );
        await page.context().clearCookies();
        const login = await json(
          await post('/api/auth/runtime/login', { project: project.id, id: 'alice', password }),
        );
        headers['X-Xtea-Runtime-Lifetime'] = login.runtimeLifetime;
      }
      const opened: ExecutionState = await json(
        await post(base + '/execute/' + f.root.id + '/start', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        }),
      );
      const run = base + '/execute/runs/' + opened.id;
      const arm = {
        stepId: opened.pending!.stepId,
        cancel: false,
        choice: 0,
        values: { repeat: true, runOnOffDays: true },
      };
      const armed: ExecutionState = await json(await post(run + '/reply', arm));
      expect(armed).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'timerConsole' } },
        console: { title: f.child.name, executed: true, schedule: { armed: true } },
      });
      expect(armed.pending!.stepId).not.toBe(arm.stepId);
      expect(await json(await post(run + '/reply', arm))).toEqual(armed);
      const generation = armed.console!.schedule!.generation;
      for (const operation of ['heartbeat', 'stop'])
        expect(
          (
            await post(run + '/timer/' + operation, {
              generation: opened.console!.schedule!.generation,
            })
          ).status(),
        ).toBe(409);
      const heartbeat = await json(await post(run + '/timer/heartbeat', { generation }));
      expect(heartbeat).toEqual(armed);
      const stopped: ExecutionState = await json(await post(run + '/timer/stop', { generation }));
      expect(stopped).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'timerConsole' } },
        console: { title: f.child.name, schedule: { armed: false } },
      });
      expect(stopped.pending!.stepId).not.toBe(armed.pending!.stepId);
      expect(stopped.console!.schedule!.generation).toBeGreaterThan(generation);
      expect(stopped.console!.schedule!.target).toBeUndefined();
      server.setNow(armed.console!.schedule!.target! + 180_000);
      for (const token of [generation, stopped.console!.schedule!.generation]) {
        for (const operation of ['heartbeat', 'stop'])
          expect((await post(run + '/timer/' + operation, { generation: token })).status()).toBe(
            409,
          );
      }
      expect(
        (
          await post(run + '/reply', {
            stepId: armed.pending!.stepId,
            cancel: false,
            choice: 2,
            values: { generation, target: armed.console!.schedule!.target },
          })
        ).status(),
      ).toBe(409);
      const view = await json(
        await page.request.get(server.origin + run + (role === 'runtime' ? '/presentation' : ''), {
          headers,
        }),
      );
      expect(role === 'runtime' ? view.execution : view).toMatchObject({
        sequence: stopped.sequence,
        commits: 0,
        pending: { stepId: stopped.pending!.stepId },
        console: stopped.console,
      });
      // W3 disposal fences the wake; it is not auth revocation or another
      // console action. Keep current-generation Stop output, with no new tick.
      const stoppedLines = stopped.console!.lines;
      expect(stoppedLines.at(-1)).toMatch(/^> タイマーを停止しました。/);
      const cancelled = await json(
        await page.request.delete(server.origin + run, { headers, data: {} }),
      );
      expect(cancelled).toMatchObject({
        status: 'cancelled',
        commits: 0,
        logs: [...stopped.logs, ...stoppedLines],
      });
      expect(cancelled.pending).toBeUndefined();
    } finally {
      await server.close();
    }
  });
}

test('R02 C3.9: a Stop overtaking a delayed parent tick adopts the immediate child, then reload and Exit restore the stopped parent', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Nested console race' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('NestedRace');
    m.root.attributes.TimerOption = option;
    m.root.attributes.TimerMessage = 'parent-only initial';
    m.root.scripts[0]!.text = `instance.setStatusMessage('parent-before');instance.callFunction('${m.child.id}');instance.setStatusMessage('parent-after');instance.returnMap.put('PARENT','yes');`;
    m.child.attributes.TimerOption = 'NOW';
    m.child.attributes.TimerMessage = 'child-only initial';
    m.child.scripts[0]!.text = `instance.setStatusMessage('child-only status');var d=session.getOptionDialog();d.addOption('Continue child');d.request('Nested console input');instance.returnMap.put('CHILD','yes');`;
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    let captured!: () => void;
    const reached = new Promise<void>((resolve) => {
      captured = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/execute/runs/*/reply', async (route) => {
      if (route.request().postDataJSON()?.choice !== 2) {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      captured();
      await held;
      await route.fulfill({ response });
    });
    server.setNow(armed.console.schedule.target + 1);
    await reached;
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    const stopped = await (await stop).json();
    expect(stopped.console.mode).toBe('now');
    expect(stopped.console.title).toBe(m.child.name);
    await expect(console.getByRole('heading')).toHaveText(m.child.name);
    await expect(console.getByRole('checkbox', { name: '今すぐ実行' })).toBeChecked();
    release();
    await settled(page);
    await expect(console.getByRole('heading')).toHaveText(m.child.name);
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nested console input' });
    await expect(dialog).toBeVisible();
    await expect(console.getByRole('log')).toContainText('child-only status');
    await expect(console.getByRole('log')).not.toContainText('parent-before');
    const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
    const ownerHeaders = { ...headers, 'X-Xtea-Tab': tab! };
    const beforeReload = await (
      await page.request.get(`${base}/execute/runs/${armed.id}`, { headers: ownerHeaders })
    ).json();
    await reloadSettled(page);
    await expect(dialog).toBeVisible();
    const afterReload = await (
      await page.request.get(`${base}/execute/runs/${armed.id}`, { headers: ownerHeaders })
    ).json();
    expect(afterReload.pending.stepId).toBe(beforeReload.pending.stepId);
    await dialog.getByRole('button', { name: 'Continue child' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('log')).toContainText('parent-before');
    await expect(console.getByRole('log')).toContainText('parent-after');
    await expect(console.getByRole('log')).not.toContainText('child-only status');
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
    const final = await (
      await page.request.get(`${base}/execute/runs/${armed.id}`, { headers: ownerHeaders })
    ).json();
    expect(final.result).toMatchObject({ CHILD: 'yes', PARENT: 'yes' });
    expect(final.logs.join('\n')).toContain('child-only status');
  } finally {
    release();
    await server.close();
  }
});

test('R02 C3.9: a delayed parent Stop response cannot replace a newer scheduled child console', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Nested delayed Stop' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('NestedStop');
    m.root.attributes.TimerOption = option;
    m.root.attributes.TimerMessage = 'parent message';
    m.root.scripts[0]!.text = `var d=session.getOptionDialog();d.addOption('Open child');d.request('Parent input');instance.callFunction('${m.child.id}');instance.setStatusMessage('parent continued');`;
    m.child.attributes.TimerOption = option;
    m.child.attributes.TimerMessage = 'scheduled child only';
    m.child.scripts[0]!.text = "instance.setStatusMessage('scheduled child tick');";
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await arm).json();
    server.setNow(armed.console.schedule.target + 1);
    const parentDialog = page.getByRole('dialog', { name: 'Parent input' });
    await expect(parentDialog).toBeVisible({ timeout: 15000 });
    let captured!: () => void;
    const reached = new Promise<void>((resolve) => {
      captured = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/timer/stop', async (route) => {
      const response = await route.fetch();
      captured();
      await held;
      await route.fulfill({ response });
    });
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await parentDialog.getByRole('button', { name: 'タイマー停止' }).click();
    await reached;
    await parentDialog.getByRole('button', { name: 'Open child' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.child.name);
    await expect(console.getByRole('log')).toContainText('scheduled child only');
    release();
    await stop;
    await settled(page);
    await expect(console.getByRole('heading')).toHaveText(m.child.name);
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const childArm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const childArmed = await (await childArm).json();
    server.setNow(childArmed.console.schedule.target + 1);
    await expect(console.getByRole('log')).toContainText('scheduled child tick', {
      timeout: 15000,
    });
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('log')).toContainText('parent continued');
    await expect(console.getByRole('log')).not.toContainText('scheduled child tick');
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    release();
    await server.close();
  }
});

test('R02 C3.9: a delayed child Stop cannot replace the restored armed parent console', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Delayed child Stop' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('NestedChildStop');
    m.root.attributes.TimerOption = option;
    m.root.attributes.TimerMessage = 'parent frame';
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent restored');`;
    m.child.attributes.TimerOption = option;
    m.child.attributes.TimerMessage = 'child frame';
    m.child.scripts[0]!.text =
      "var d=session.getOptionDialog();d.addOption('Finish child tick');d.request('Child tick input');instance.setStatusMessage('child complete');";
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    let arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const parent = await (await arm).json();
    server.setNow(parent.console.schedule.target + 1);
    await expect(console.getByRole('heading')).toHaveText(m.child.name, { timeout: 15000 });
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const child = await (await arm).json();
    server.setNow(child.console.schedule.target + 1);
    const dialog = page.getByRole('dialog', { name: 'Child tick input' });
    await expect(dialog).toBeVisible({ timeout: 15000 });
    let captured!: () => void;
    const reached = new Promise<void>((resolve) => {
      captured = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      '**/timer/stop',
      async (route) => {
        const response = await route.fetch();
        captured();
        await held;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await dialog.getByRole('button', { name: 'タイマー停止' }).click();
    await reached;
    await dialog.getByRole('button', { name: 'Finish child tick' }).click();
    await expect(console.getByRole('log')).toContainText('child complete');
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('log')).toContainText('parent restored');
    release();
    await stop;
    await settled(page);
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('log')).not.toContainText('child complete');
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeEnabled();
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    release();
    await server.close();
  }
});

test('R02 C3.9: a delayed ancestor Stop adopts a newer child input even when the child generation is unchanged', async ({
  page,
}) => {
  const server = await timerServer();
  let releaseWake = () => {},
    releaseStop = () => {},
    releaseInput = () => {};
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Ancestor stop and child input' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('NestedNewStep');
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent finished');`;
    m.child.attributes.TimerOption = option;
    m.child.scripts[0]!.text =
      "var a=session.getOptionDialog();a.addOption('Next');a.request('Child input A');var b=session.getOptionDialog();b.addOption('Finish');b.request('Child input B');instance.setStatusMessage('child finished');";
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    let arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const parent = await (await arm).json();
    let reachedWake!: () => void, reachedStop!: () => void, reachedInput!: () => void;
    const wakeReached = new Promise<void>((resolve) => {
      reachedWake = resolve;
    });
    const stopReached = new Promise<void>((resolve) => {
      reachedStop = resolve;
    });
    const inputReached = new Promise<void>((resolve) => {
      reachedInput = resolve;
    });
    const wakeHold = new Promise<void>((resolve) => {
      releaseWake = resolve;
    });
    const stopHold = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const inputHold = new Promise<void>((resolve) => {
      releaseInput = resolve;
    });
    let firstWake = true;
    let inputStep = '';
    await page.route('**/execute/runs/*/reply', async (route) => {
      const body = route.request().postDataJSON();
      if (body?.choice === 2 && firstWake) {
        firstWake = false;
        const response = await route.fetch();
        reachedWake();
        await wakeHold;
        await route.fulfill({ response });
      } else if (body?.stepId === inputStep && inputStep) {
        const response = await route.fetch();
        reachedInput();
        await inputHold;
        await route.fulfill({ response });
      } else await route.continue();
    });
    await page.route(
      '**/timer/stop',
      async (route) => {
        reachedStop();
        await stopHold;
        await route.continue();
      },
      { times: 1 },
    );
    server.setNow(parent.console.schedule.target + 1);
    await wakeReached;
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await stopReached;
    releaseWake();
    await expect(console.getByRole('heading')).toHaveText(m.child.name);
    await expect(console.getByRole('button', { name: 'コンソール開始' })).toBeEnabled();
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const child = await (await arm).json();
    server.setNow(child.console.schedule.target + 1);
    const first = page.getByRole('dialog', { name: 'Child input A' });
    await expect(first).toBeVisible({ timeout: 15000 });
    const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
    const active = await (
      await page.request.get(`${base}/execute/runs/${parent.id}`, {
        headers: { ...headers, 'X-Xtea-Tab': tab! },
      })
    ).json();
    inputStep = active.pending.stepId;
    await first.getByRole('button', { name: 'Next' }).click();
    await inputReached;
    releaseStop();
    const stopped = await (await stop).json();
    expect(stopped.pending.dialog.title).toBe('Child input B');
    const second = page.getByRole('dialog', { name: 'Child input B' });
    await expect(second).toBeVisible();
    releaseInput();
    await settled(page);
    await expect(second).toBeVisible();
    await second.getByRole('button', { name: 'Finish' }).click();
    await expect(console.getByRole('log')).toContainText('child finished');
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    releaseWake();
    releaseStop();
    releaseInput();
    await server.close();
  }
});

test('RV-R02-D-01 audit: a failed Stop remains visible when its armed parent is suspended under a child', async ({
  page,
}) => {
  const server = await timerServer();
  let release = () => {};
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Failed ancestor Stop' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('AncestorStopError');
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent continued');`;
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts[0]!.text = "instance.setStatusMessage('child completed');";
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const panel = page.getByRole('region', { name: 'タイマー・コンソール' });
    await panel.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await panel.getByRole('button', { name: 'コンソール開始' }).click();
    const parent = await (await arm).json();
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stopRoute = '**/execute/runs/*/timer/stop';
    await page.route(stopRoute, async (route) => {
      reached();
      await held;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Parent Stop failed' }),
      });
    });
    await panel.getByRole('button', { name: 'タイマー停止' }).click();
    await arrived;
    server.setNow(parent.console.schedule.target + 1);
    await expect(panel.getByRole('heading')).toHaveText(m.child.name, { timeout: 15_000 });
    await expect(
      panel.getByRole('button', { name: '親の予約を停止: ' + m.root.name }),
    ).toBeVisible();
    const failed = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.status() === 503,
    );
    release();
    await failed;
    await expect(panel.getByRole('alert')).toContainText('Parent Stop failed');
    await page.unroute(stopRoute);
    await panel.getByRole('button', { name: '親の予約を停止: ' + m.root.name }).click();
    await expect(panel.getByRole('button', { name: '親の予約を停止: ' + m.root.name })).toHaveCount(
      0,
    );
    await panel.getByRole('button', { name: 'コンソール開始' }).click();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('log')).toContainText('child completed');
    await panel.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(panel.getByRole('heading')).toHaveText(m.root.name);
    await expect(panel.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await expect(panel.getByRole('log')).toContainText('parent continued');
    await panel.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(panel.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    release();
    await server.close();
  }
});

test('R02 C3.9/C2.14: an armed parent can be stopped from an active child console and busy child dialog', async ({
  page,
}) => {
  const server = await timerServer();
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin };
    const created = await page.request.post(server.origin + '/api/projects', {
      headers,
      data: { name: 'Stop nested ancestor' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('NestedParentStop');
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `instance.callFunction('${m.child.id}');instance.setStatusMessage('parent done');`;
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts[0]!.text =
      "var d=session.getOptionDialog();d.addOption('Continue');d.request('Nested busy input');instance.setStatusMessage('child done');";
    expect(
      (
        await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: m.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const arm = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const parent = await (await arm).json();
    server.setNow(parent.console.schedule.target + 1);
    await expect(console.getByRole('heading')).toHaveText(m.child.name, { timeout: 15000 });
    await expect(
      console.getByRole('button', { name: '親の予約を停止: ' + m.root.name }),
    ).toBeVisible();
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nested busy input' });
    await expect(dialog).toBeVisible();
    const stop = page.waitForResponse(
      (response) => response.url().endsWith('/timer/stop') && response.ok(),
    );
    await dialog.getByRole('button', { name: '親の予約を停止: ' + m.root.name }).click();
    const stopped = await (await stop).json();
    expect(stopped.suspendedTimers ?? []).toEqual([]);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: '親の予約を停止: ' + m.root.name }),
    ).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(console.getByRole('log')).toContainText('child done');
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('heading')).toHaveText(m.root.name);
    await expect(console.getByRole('button', { name: 'タイマー停止' })).toBeDisabled();
    await expect(console.getByRole('log')).toContainText('parent done');
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    await server.close();
  }
});
