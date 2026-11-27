import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type APIRequestContext } from './support/owner-test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { executionFixture } from '../fixtures/execution';
import { recordRuleCallFixture } from '../fixtures/record-rule-call';
import { newFunction } from '@xtea/model';
import { reportFixture } from '../fixtures/report-pdf';
import { localOwner, loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';
import { reloadSettled } from './support/settle';

const option = 'REPEAT(00:00,23:59,2)';

test('R02 C5.5: a scheduled child reloads in a suspended tick, exits and resumes its retained parent once', async ({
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
      data: { name: 'Nested timer browser' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('BrowserNested');
    m.root.scripts[0]!.text = `
      instance.setVariant('PARENT','kept');instance.parmMap.put('DRAFT','before');
      var input=session.getInputDialog();var field=input.addField('Parent value','ALPHA');field.setSize(40);input.request('Parent draft');
      instance.callFunction('${m.child.id}');
      if(instance.getVariant('PARENT')!=='kept'||instance.parmMap.get('DRAFT')!=='after'||instance.returnMap.get('CHILD')!=='yes'||field.getValue()!=='typed parent draft')throw Error('parent not restored');
      var d=session.getOptionDialog();d.addOption('Finish parent');d.request('Parent resumes');
      instance.returnMap.put('PARENT','resumed');instance.returnMap.put('DRAFT_VALUE',field.getValue());
    `;
    m.child.attributes.TimerOption = option;
    m.child.attributes.TimerMessage = 'child console only';
    m.child.scripts[0]!.text = `
      var n=Number(instance.getVariant('N')||0)+1;instance.setVariant('N',n);
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',n);op.setValueOf('COUNT',n);op.execute();instance.commit();
      instance.parmMap.put('DRAFT','after');instance.returnMap.put('CHILD','yes');
      var d=session.getOptionDialog();d.addOption('Continue child');d.request('Child tick waits');
      instance.setStatusMessage('child tick complete');
    `;
    const saved = await page.request.put(base + '/application', {
      headers,
      data: { revision: 0, definition: m.definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      headers,
      data: { revision: 1, documentId: m.document.id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('MAIN');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const draft = page.getByRole('dialog', { name: 'Parent draft' });
    await draft.getByLabel('Parent value').fill('typed parent draft');
    await draft.getByRole('button', { name: '確定', exact: true }).click();
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console).toBeVisible();
    await expect(console.getByRole('log')).toContainText('child console only');
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const armResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await armResponse).json();
    server.setNow(armed.console.schedule.target + 1);
    const tickResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 2 &&
        response.ok(),
    );
    await expect(page.getByRole('dialog', { name: 'Child tick waits' })).toBeVisible({
      timeout: 15_000,
    });
    const childWait = await (await tickResponse).json();
    const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
    const ownerHeaders = { ...headers, 'X-Xtea-Tab': tab! };
    await reloadSettled(page);
    await expect(page.getByRole('dialog', { name: 'Child tick waits' })).toBeVisible();
    const recoveredResponse = await page.request.get(`${base}/execute/runs/${childWait.id}`, {
      headers: ownerHeaders,
    });
    expect(recoveredResponse.ok(), await recoveredResponse.text()).toBe(true);
    expect((await recoveredResponse.json()).pending.stepId).toBe(childWait.pending.stepId);
    await page
      .getByRole('dialog', { name: 'Child tick waits' })
      .getByRole('button', { name: 'Continue child' })
      .click();
    await expect(console.getByRole('log')).toContainText('child tick complete');
    await console.getByRole('button', { name: 'タイマー停止' }).click();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(page.getByRole('dialog', { name: 'Parent resumes' })).toBeVisible();
    await expect(console).not.toBeVisible();
    await reloadSettled(page);
    await expect(page.getByRole('dialog', { name: 'Parent resumes' })).toBeVisible();
    await page
      .getByRole('dialog', { name: 'Parent resumes' })
      .getByRole('button', { name: 'Finish parent' })
      .click();
    await expect(page.getByRole('status')).toContainText('処理は正常に完了しました。');
    const finalResponse = await page.request.get(`${base}/execute/runs/${childWait.id}`, {
      headers: ownerHeaders,
    });
    expect(finalResponse.ok(), await finalResponse.text()).toBe(true);
    const done = await finalResponse.json();
    expect(done.result).toMatchObject({
      CHILD: 'yes',
      PARENT: 'resumed',
      DRAFT_VALUE: 'typed parent draft',
    });
    expect(done.commits).toBe(1);
    const records = await page.request.get(
      `${base}/execute/${m.root.id.replace('_Start', '_List')}/records`,
      { headers: ownerHeaders },
    );
    expect(records.ok(), await records.text()).toBe(true);
    expect((await records.json()).records).toHaveLength(1);
  } finally {
    await server.close();
  }
});

test('RV-R02-E-02: CHECK refuses a timer child without losing the record draft or preventing correction', async ({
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
      data: { name: 'Preview timer refusal' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = recordRuleCallFixture('BrowserPreviewTimer');
    m.child.type = 'XF000';
    m.child.fields = [];
    m.child.attributes.TimerOption = 'NOW';
    m.child.scripts = [m.script('execute', '', "throw Error('timer must not run');")];
    m.form.scripts = [
      m.script(
        'BU',
        'BR()',
        `if(${m.table.id}_LABEL.value==='blocked')instance.callFunction('${m.child.id}');`,
      ),
    ];
    const root = {
      ...newFunction('BrowserPreviewParent', m.table, 'XF000'),
      name: 'Preview parent',
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [
        m.script(
          'execute',
          '',
          `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${m.form.id}');instance.returnMap.put('RETURN_MESSAGE','corrected and saved');`,
        ),
      ],
    };
    m.document.functions.push(root);
    m.document.menus[0]!.functions.push(root.id);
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
    const seed = await page.request.post(`${base}/execute/${m.form.id}/records`, {
      headers: recordSeedHeaders(headers),
      data: { definitionRevision: 1, values: { ID: 'A', LABEL: 'before', AMOUNT: '12.00' } },
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    await page.goto(`${server.origin}/#/projects/${project}/run`);
    await page.getByLabel('実行メニュー').selectOption('main');
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: root.id })
      .click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: m.form.name, exact: true });
    await dialog.getByLabel('件名', { exact: true }).fill('blocked');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('子のタイマー・コンソールを開けません');
    await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('blocked');
    await expect(page.getByRole('region', { name: 'タイマー・コンソール' })).toHaveCount(0);
    await dialog.getByLabel('件名', { exact: true }).fill('corrected');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.locator('.success-notice')).toContainText('まだ保存していません');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('corrected and saved');
    const rows = await page.request.get(`${base}/execute/${m.form.id}/records`, { headers });
    expect(rows.ok(), await rows.text()).toBe(true);
    expect((await rows.json()).records[0].values[m.table.id + '.LABEL']).toBe('corrected');
  } finally {
    await server.close();
  }
});

test('R02 C4.9/C5.6: hiding Driver preserves an armed owner; a routed tick continues then returns to MENU', async ({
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
      data: { name: 'Hidden timer owner' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = executionFixture('HiddenTimer');
    m.root.attributes.TimerOption = 'REPEAT(00:00,23:59,10)';
    m.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();
      instance.callFunction('${m.child.id}');instance.returnMap.put('CONTINUED','yes');instance.setStatusMessage('continued after route');
    `;
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_TO','MENU');";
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
    await expect(console).toBeVisible();
    await console.getByRole('checkbox', { name: '休日も実行' }).check();
    const armResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 0 &&
        response.ok(),
    );
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    const armed = await (await armResponse).json();
    const firing = page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().postDataJSON()?.choice === 2 &&
        response.ok(),
    );
    server.setNow(armed.console.schedule.target + 1);
    await page.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
    await expect(page.getByLabel('Driver起動機能', { exact: true })).toBeVisible();
    const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
    const active = await page.request.get(base + '/execute', {
      headers: { ...headers, 'X-Xtea-Tab': tab! },
    });
    expect(active.ok(), await active.text()).toBe(true);
    const hidden = (await active.json()).execution;
    expect(hidden.id).toBe(armed.id);
    expect(hidden.pending.stepId).toBe(armed.pending.stepId);
    expect(hidden.console.schedule.armed).toBe(true);
    await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
    const done = await (await firing).json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_TO: 'MENU', CONTINUED: 'yes' });
    expect(done.commits).toBe(1);
    expect(done.logs.join('\n')).toContain('continued after route');
    await expect(console).not.toBeVisible();
  } finally {
    await server.close();
  }
});

test('R02 C4.10: forced restart loses the timer, preserves committed data and warns instead of configured auto-start', async ({
  page,
  playwright,
}) => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'r02-crash-'));
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No allocated test port.');
  const port = address.port;
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const password = randomBytes(32).toString('base64url');
  const launch = () =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  const kill = async (processChild: ChildProcess) => {
    if (processChild.exitCode !== null || processChild.signalCode !== null) return;
    const stopped = new Promise<void>((done) => processChild.once('exit', () => done()));
    processChild.kill('SIGKILL');
    await stopped;
  };
  const ready = async (api: APIRequestContext) => {
    await expect
      .poll(async () => {
        try {
          return (await api.get(origin + '/api/health')).status();
        } catch {
          return 0;
        }
      })
      .toBe(200);
  };
  let server: ChildProcess | undefined;
  let api: APIRequestContext | undefined;
  try {
    await localOwner(root, 'setup', 'restart-owner', password);
    server = launch();
    api = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    await ready(api);
    await loginOwner(api, origin, 'restart-owner', password);
    await page.context().clearCookies();
    await page.context().addCookies((await api.storageState()).cookies);
    await page.context().setExtraHTTPHeaders({ Origin: origin });
    const created = await api.post('/api/projects', { data: { name: 'Restart timer' } });
    expect(created.ok(), await created.text()).toBe(true);
    const project = (await created.json()).project.id as string;
    const base = '/api/projects/' + project;
    const m = executionFixture('RestartTimer');
    m.document.attributes.WebStartFunction = m.root.id;
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${m.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${m.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      var d=session.getOptionDialog();d.addOption('continue');d.request('Crash during tick');
    `;
    expect(
      (
        await api.put(base + '/application', { data: { revision: 0, definition: m.definition } })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await api.post(base + '/application/apply', {
          data: { revision: 1, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(`${origin}/#/projects/${project}/run`);
    const console = page.getByRole('region', { name: 'タイマー・コンソール' });
    await expect(console).toBeVisible();
    await console.getByRole('checkbox', { name: '今すぐ実行' }).check();
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    await expect(page.getByRole('dialog', { name: 'Crash during tick' })).toBeVisible();
    const marker = await page.evaluate(
      (id) => sessionStorage.getItem('xtea-live-run:' + id),
      project,
    );
    expect(marker).toBeTruthy();
    await api.dispose();
    api = undefined;
    await kill(server);
    server = launch();
    api = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    await ready(api);
    await loginOwner(api, origin, 'restart-owner', password);
    await page.context().addCookies((await api.storageState()).cookies);
    await reloadSettled(page);
    await expect(
      page.getByRole('alert').filter({ hasText: '前の処理は終了または期限切れ' }),
    ).toBeVisible();
    await expect(console).not.toBeVisible();
    const tab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
    const active = await api.get(base + '/execute', { headers: { 'X-Xtea-Tab': tab! } });
    expect(active.ok(), await active.text()).toBe(true);
    expect((await active.json()).execution).toBeUndefined();
    const rows = await api.get(base + `/execute/${m.root.id.replace('_Start', '_List')}/records`, {
      headers: { 'X-Xtea-Tab': tab! },
    });
    expect(rows.ok(), await rows.text()).toBe(true);
    expect(
      (await rows.json()).records.map((r: { key: { ID: string } }) => Number(r.key.ID)),
    ).toEqual([1]);
    await reloadSettled(page);
    await expect(
      page.getByRole('alert').filter({ hasText: '前の処理は終了または期限切れ' }),
    ).toBeVisible();
    await expect(console).not.toBeVisible();
    await page
      .locator('.runner-layout .function-browser > button')
      .filter({ hasText: m.root.id })
      .click();
    await expect(console).toBeVisible();
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    await expect(console.getByRole('status')).toContainText('コンソールを終了');
  } finally {
    await api?.dispose();
    if (server) await kill(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test('R02 C5.7: a timer tick publishes one owner-authorized PDF with repeatable downloads', async ({
  page,
  browser,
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
      data: { name: 'Timer output browser' },
    });
    const project = (await created.json()).project.id as string;
    const base = `${server.origin}/api/projects/${project}`;
    const m = reportFixture('BrowserTimerPDF');
    m.root.attributes.TimerOption = option;
    m.root.scripts[0]!.text = `
      var row=instance.createTableOperator('Insert','${m.table.id}');row.setValueOf('KEY','one');row.setValueOf('TITLE','Timer PDF');row.execute();instance.commit();
      instance.parmMap.put('KEY','one');instance.callFunction('${m.report.id}');instance.setStatusMessage('PDF tick done');
    `;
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
    await expect(console).toBeVisible();
    await console.getByRole('checkbox', { name: '今すぐ実行' }).check();
    await console.getByRole('button', { name: 'コンソール開始' }).click();
    await expect(console.getByRole('log')).toContainText('PDF tick done');
    await console.getByRole('button', { name: 'コンソール終了' }).click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toHaveCount(1);
    const firstDownload = page.waitForEvent('download');
    await link.click();
    const first = readFileSync((await (await firstDownload).path())!);
    const secondDownload = page.waitForEvent('download');
    await link.click();
    expect(readFileSync((await (await secondDownload).path())!)).toEqual(first);
    expect(first.subarray(0, 5).toString()).toBe('%PDF-');
    const foreign = await browser.newContext();
    try {
      await foreign.setExtraHTTPHeaders({ Origin: server.origin });
      await loginOwner(foreign.request, server.origin, owner.id, owner.password);
      const href = new URL((await link.getAttribute('href'))!, page.url()).href;
      expect((await foreign.request.get(href)).status()).toBe(404);
    } finally {
      await foreign.close();
    }
  } finally {
    await server.close();
  }
});
