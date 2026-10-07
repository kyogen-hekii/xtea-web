import { expect, test, type APIRequestContext } from '@playwright/test';
import { argumentContractsFixture } from '../fixtures/argument-contracts';
import { headerRule } from '../fixtures/header-execution';

async function install(
  request: APIRequestContext,
  prefix: string,
  configure?: (m: ReturnType<typeof argumentContractsFixture>) => void,
) {
  const m = argumentContractsFixture(prefix);
  configure?.(m);
  const { project } = await (
    await request.post('/api/projects', { data: { name: prefix } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: m.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/execute/' + m.edit.id + '/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
      })
    ).ok(),
  ).toBe(true);
  return { ...m, base, project };
}

test('live Map state survives header ADD, reload and reply replay without changing parent data', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = await install(page.request, 'ArgumentBrowser');
  await page.goto('/#/projects/' + f.project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: f.header.name, exact: true });
  await expect(header.getByText('Argument contract message', { exact: true })).toBeVisible();
  await page.reload();
  await expect(header.getByText('Argument contract message', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '子の追加処理', exact: true }).click();
  await expect(header.getByText('child message', { exact: true })).toBeVisible();
  const active = await (await page.request.get(f.base + '/execute')).json();
  const run = active.execution;
  expect(run.status).toBe('waiting');
  await page.reload();
  await expect(header.getByText('child message', { exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/reply') && r.request().postDataJSON().cancel,
  );
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const reply = await response;
  const state = await reply.json();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({
    PARENT_STATE: 'retained',
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
    OBJECT: { value: 2 },
    RETURN_MESSAGE: 'argument contracts completed',
    INITIAL_MESSAGE: 'Argument contract message',
  });
  expect(state.commits).toBe(1);
  const replay = await page.request.post(f.base + '/execute/runs/' + run.id + '/reply', {
    data: reply.request().postDataJSON(),
  });
  expect(await replay.json()).toEqual(state);
  const rows = await (await page.request.get(f.base + '/execute/' + f.list.id + '/records')).json();
  expect(rows.records).toHaveLength(1);
  expect(rows.records[0].values[f.table.id + '.TITLE']).toBe('parent');
  expect(errors).toEqual([]);
});

test('XF100 consumes a nonempty-list message from both maps; XF200 retains its return copy', async ({
  page,
}) => {
  const f = await install(page.request, 'ArgumentTypes');
  const parms = {
    TENANT: 2026,
    CODE: 'A',
    INITIAL_MESSAGE: 'typed argument message',
    INSTANCE_MODE: 'INQ',
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
    DISABLED_BUTTON_LIST: '8',
  };
  for (const fn of [f.list, f.edit]) {
    const started = await page.request.post(f.base + '/execute/' + fn.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: parms },
    });
    let state = await started.json();
    expect(state.status, state.error).toBe('waiting');
    if (fn.type === 'XF100') {
      const query = await page.request.post(f.base + '/execute/runs/' + state.id + '/query', {
        data: { stepId: state.pending.stepId, query: {} },
      });
      expect(query.ok(), await query.text()).toBe(true);
      state = await (await page.request.get(f.base + '/execute/runs/' + state.id)).json();
    }
    expect(state.pending.dialog.message).toBe('typed argument message');
    await page.goto('/#/projects/' + f.project.id + '/run');
    await page.reload();
    const dialog = page.getByRole('dialog', { name: fn.name, exact: true });
    await expect(dialog).toBeVisible();
    const finished = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: { stepId: state.pending.stepId, cancel: true, values: {} },
    });
    const result = await finished.json();
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toMatchObject({
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      DISABLED_BUTTON_LIST: '8',
    });
    expect(Object.hasOwn(result.result, 'INITIAL_MESSAGE')).toBe(fn.type === 'XF200');
  }
});

test('XF200 CALL copies arguments, preserves explicit empty message, rereads child writes and rolls them back on close', async ({
  page,
}) => {
  const f = await install(page.request, 'ArgumentCall', (m) => {
    m.edit.buttons = [
      {
        caption: 'Call mapped child',
        action: `CALL(${m.child.id},INSTANCE_MODE:EDIT)`,
        number: '4',
        position: 1,
      },
    ];
    m.child.scripts[0]!.text = `
      if(instance.parmMap.get('INSTANCE_MODE')!=='EDIT') throw Error('mode cleanup order');
      instance.parmMap.remove('PARENT_ONLY');
      var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','child pending update');op.execute();
      instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','');instance.returnMap.put('LEAK','not copied');
    `;
  });
  const started = await page.request.post(f.base + '/execute/' + f.edit.id + '/start', {
    data: {
      requestId: crypto.randomUUID(),
      definitionRevision: 1,
      parameters: {
        TENANT: 2026,
        CODE: 'A',
        INSTANCE_MODE: 'INQ',
        INITIAL_MESSAGE: 'record initial',
        PARENT_ONLY: 0,
      },
    },
  });
  const initial = await started.json();
  expect(initial.status, initial.error).toBe('waiting');
  await page.goto('/#/projects/' + f.project.id + '/run');
  const record = page.getByRole('dialog', { name: f.edit.name, exact: true });
  await expect(record.getByText('record initial', { exact: true })).toBeVisible();
  const called = page.waitForResponse(
    (r) => r.url().endsWith('/reply') && r.request().postDataJSON().action === 'call',
  );
  await record.getByRole('button', { name: 'Call mapped child', exact: true }).click();
  const response = await called;
  const child = await response.json();
  expect(child.status, child.error).toBe('waiting');
  expect(child.pending.dialog.message).toBe('');
  await expect(record.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
    'child pending update',
  );
  await page.reload();
  await expect(record.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
    'child pending update',
  );
  const finished = await page.request.post(f.base + '/execute/runs/' + initial.id + '/reply', {
    data: { stepId: child.pending.stepId, cancel: true, values: {} },
  });
  const state = await finished.json();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toEqual({
    TENANT: 2026,
    CODE: 'A',
    INSTANCE_MODE: 'INQ',
    INITIAL_MESSAGE: 'record initial',
    PARENT_ONLY: 0,
    RETURN_CODE: '20',
  });
  expect(state.commits).toBe(0);
  const rows = await (await page.request.get(f.base + '/execute/' + f.list.id + '/records')).json();
  expect(rows.records[0].values[f.table.id + '.TITLE']).toBe('parent');
});

for (const type of ['XF100', 'XF300'] as const)
  test(`RV-01 ${type} malformed close rolls back parent/read writes after reload and reply replay`, async ({
    page,
  }) => {
    const f = await install(page.request, 'BadClose' + type, (m) => {
      const screen = type === 'XF100' ? m.list : m.header;
      const write = (title: string) =>
        `var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','${title}');op.execute();`;
      m.root.scripts = [
        headerRule(
          `session.setAttribute('parent-pending','discard');${write('pending parent')}instance.parmMap.put('TENANT',2026);instance.parmMap.put('CODE','A');instance.callFunction('${screen.id}');`,
          'execute',
        ),
      ];
      screen.scripts = [
        headerRule(
          `session.setAttribute('read-pending','discard');${write('pending read')}instance.returnMap.put('RETURN_CODE',null);`,
          type === 'XF100' ? 'BR' : 'AR',
        ),
      ];
    });
    // Use an unaffected list for the durable row/version observation, not the malformed
    // read-rule screen (which would itself execute another write on a normal records GET).
    // The same table's XF200 list API is a rule-free reader.
    const durableUrl = f.base + '/execute/' + f.edit.id + '/records';
    const before = await (await page.request.get(durableUrl)).json();
    expect(before.records).toHaveLength(1);
    const beforeSession = (await (await page.request.get(f.base + '/execute')).json()).session
      .attributes;
    await page.goto('/#/projects/' + f.project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const screen = page.getByRole('dialog', {
      name: (type === 'XF100' ? f.list : f.header).name,
      exact: true,
    });
    await expect(screen).toBeVisible();
    if (type === 'XF100') {
      const active = await (await page.request.get(f.base + '/execute')).json();
      await page.request.post(f.base + '/execute/runs/' + active.execution.id + '/query', {
        data: { stepId: active.execution.pending.stepId, query: {} },
      });
    }
    await page.reload();
    await expect(screen).toBeVisible();
    const closing = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON().cancel,
    );
    await screen.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    const response = await closing;
    const state = await response.json();
    expect(state.status).toBe('failed');
    expect(state.error).toContain('RETURN_CODE');
    expect(state.commits).toBe(0);
    await expect(page.getByText(state.error, { exact: true })).toBeVisible();
    const replay = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: response.request().postDataJSON(),
    });
    expect(await replay.json()).toEqual(state);
    const after = await (await page.request.get(durableUrl)).json();
    expect(after.records).toEqual(before.records);
    expect((await (await page.request.get(f.base + '/execute')).json()).session.attributes).toEqual(
      beforeSession,
    );
  });
