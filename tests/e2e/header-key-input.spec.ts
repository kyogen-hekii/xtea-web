import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/runtime-test';
import { headerAddMapCase, headerExecutionFixture, headerRule } from '../fixtures/header-execution';
import { headerReadCountNativeXml } from '../fixtures/header-read-count';
import { applicationFromLegacy, importLegacyFiles } from '../../packages/legacy-import/src/index';
import { reloadSettled, settled, startAndSettle } from './support/settle';

import { test as workspaceTest } from '@playwright/test';
import { timerServer } from './support/timer-server';
import { seedWorkspaceRoot } from './support/workspace-root';

for (const imported of [false, true])
  workspaceTest(
    `W1a direct U2 route retains detail B after Map99 EXIT (imported=${imported})`,
    async ({ page }) => {
      const server = await timerServer({ workspaceRoots: true });
      try {
        const f = await seedWorkspaceRoot(page, server.origin, imported);
        expect(await f.start(f.writer)).toMatchObject({ status: 'completed', commits: 0 });
        expect((await f.start(f.read)).result?.TITLE).toBe('A');
        const waiting = await f.start(f.header.id, { TENANT: null, CODE: 'A' });
        const pending = waiting.pending!;
        expect(pending.dialog.kind).toBe('unloaded-after-catch');
        expect(pending.dialog).not.toHaveProperty('header');
        expect((await f.launch(f.read)).status()).toBe(409);
        expect((await f.start(f.read, {}, true)).result?.TITLE).toBe('seed');
        if (pending.dialog.kind !== 'unloaded-after-catch') throw new Error('Expected U2 wait');
        const source = pending.dialog.buttons.find(({ action }) => action === 'EXIT')!.id;
        const input = {
          stepId: pending.stepId,
          cancel: false,
          action: 'headerButton',
          source,
          values: {},
        } as const;
        expect((await f.reply(waiting.id, input, true)).status()).toBe(404);
        expect((await f.reply(waiting.id, { ...input, action: 'headerTab' })).status()).toBe(422);
        expect(
          (await f.reply(waiting.id, { ...input, stepId: crypto.randomUUID() })).status(),
        ).toBe(409);
        expect(await (await f.get(waiting.id)).json()).toEqual(waiting);
        await page.goto(`${server.origin}/#/projects/${f.project}/run`);
        await reloadSettled(page);
        const modal = page.getByRole('dialog', { name: pending.dialog.title, exact: true });
        await expect(modal).toBeVisible();
        await expect(modal.getByRole('tab')).toHaveCount(0);
        const response = page.waitForResponse((r) => r.url().endsWith(`/runs/${waiting.id}/reply`));
        await modal.getByRole('button', { name: '終了する', exact: true }).click();
        const exited = await response;
        expect(exited.ok(), await exited.text()).toBe(true);
        expect(await exited.json()).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '99' },
        });
        expect(await f.start(f.read, { MODE: 'commit' })).toMatchObject({
          commits: 1,
          result: { TITLE: 'B' },
        });
        expect((await f.start(f.read, { MODE: 'rewind' }, true)).result?.TITLE).toBe('B');
      } finally {
        await page.context().close();
        await server.close();
      }
    },
  );

for (const enabled of [false, true])
  workspaceTest(
    `W1a unloaded wait GET/cancel and peer commit (switch=${enabled})`,
    async ({ page }) => {
      const server = await timerServer({ workspaceRoots: enabled });
      try {
        const f = await seedWorkspaceRoot(page, server.origin, false);
        await f.start(f.writer);
        const state = await f.start(f.header.id, { TENANT: null, CODE: 'A' });
        if (!enabled) {
          expect(state).toMatchObject({ status: 'failed', commits: 0 });
          expect((await f.start(f.read)).result?.TITLE).toBe('seed');
          return;
        }
        expect(state.pending?.dialog.kind).toBe('unloaded-after-catch');
        const peer = await f.peerInsert();
        expect(peer.status(), await peer.text()).toBe(201);
        expect(await (await f.get(state.id)).json()).toEqual(state);
        const cancelled = await f.cancel(state.id);
        expect(cancelled.ok(), await cancelled.text()).toBe(true);
        expect(await cancelled.json()).toMatchObject({ status: 'cancelled', commits: 0 });
        expect((await f.start(f.read)).result?.TITLE).toBe('B');
        expect((await f.start(f.read, { MODE: 'rewind' })).result?.TITLE).toBe('seed');
      } finally {
        await page.context().close();
        await server.close();
      }
    },
  );

// Several cases intentionally traverse multiple invocations/reloads, all event-synchronized.
test.setTimeout(120_000);

type Fixture = ReturnType<typeof headerExecutionFixture>;
async function seed(page: Page, change: (m: Fixture) => void, native = false, key = '0') {
  const m = headerExecutionFixture('EntryBrowser');
  m.root.scripts[0]!.text = `instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.returnMap.put('RETURN_MESSAGE','Caller resumed');`;
  m.header.scripts.push(
    headerRule(
      "instance.returnMap.put('BR_READS',(instance.returnMap.get('BR_READS')||0)+1);",
      'BR',
    ),
  );
  change(m);
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'keys',
      files: [
        { name: 'keys.xeaf', base64: Buffer.from(headerReadCountNativeXml(m)).toString('base64') },
      ],
    });
    m.definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    m.document = m.definition.documents[0]!;
    m.header = m.document.functions.find((fn) => fn.type === 'XF300')!;
  }
  m.document.menus = [{ id: 'keys', name: 'キー入力', functions: [m.root.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Header key input' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  for (const [fn, values] of [
    [m.edit.id, { TENANT: key, CODE: 'A', TITLE: 'typed parent' }],
    ['EntryBrowser_TASK_EDIT', { YEAR: key, OWNER: 'A', SEQ: '1', LABEL: 'typed detail' }],
  ] as const) {
    const response = await page.request.post(base + '/execute/' + fn + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  return { ...m, project, base };
}
async function launch(page: Page, m: Awaited<ReturnType<typeof seed>>) {
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('keys');
  await page.locator('.function-browser button').filter({ hasText: m.root.id }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
}
function dialogs(page: Page, m: Fixture) {
  return {
    keys: page.getByRole('dialog', { name: m.header.name + '・見出しキー', exact: true }),
    header: page.getByRole('dialog', { name: m.header.name, exact: true }),
  };
}

for (const native of [false, true]) {
  test(`Web/imported=${native}: menu parent, composite key input, retry, reload, child edit and return share one invocation`, async ({
    page,
  }) => {
    const m = await seed(page, () => {}, native);
    await launch(page, m);
    const { keys, header } = dialogs(page, m);
    await expect(keys).toBeVisible();
    // Original dialog starts every key empty, even the supplied CODE part.
    await expect(keys.getByLabel('コード', { exact: true })).toHaveValue('');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toContainText('正しい値を指定してください。');
    await keys.getByLabel('年度', { exact: true }).fill('9');
    await keys.getByLabel('コード', { exact: true }).fill('absent');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toContainText('指定されたキー値を持つデータが存在しません');
    await expect(keys.getByLabel('年度', { exact: true })).toHaveValue('9');
    await keys.getByLabel('年度', { exact: true }).fill('');
    await keys.getByLabel('コード', { exact: true }).fill('A');
    await reloadSettled(page);
    await expect(keys.getByLabel('コード', { exact: true })).toHaveValue('A');
    await expect(keys.getByLabel('年度', { exact: true })).toHaveValue('');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await expect(keys).toHaveCount(0);
    await reloadSettled(page);
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
    const editor = page.getByRole('dialog', { name: m.edit.name, exact: true });
    await editor.getByRole('button', { name: '編集する', exact: true }).click();
    await editor.getByLabel('プロジェクト名', { exact: true }).fill('edited zero parent');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(header.getByText('edited zero parent', { exact: true }).first()).toBeVisible();
    await expect(keys).toHaveCount(0);
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Caller resumed' })).toBeVisible();
  });
}

test('guest zero expressions show input; integer array -0 remains negative before each call', async ({
  page,
}) => {
  const expressions = ['0', '0.0', 'Number(0)', "parseInt('0')", "parseFloat('0')", '3-3', 'a[1]'];
  const m = await seed(page, (m) => {
    m.root.scripts[0]!.text = `var a=[1];a[1]=-0;if(1/a[1]!==-Infinity)throw Error('D4 changed');var values=[${expressions.join(',')}];for(var i=0;i<values.length;i++){instance.parmMap.put('TENANT',values[i]);instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');if(1/a[1]!==-Infinity)throw Error('D4 changed after wait');}instance.returnMap.put('RETURN_MESSAGE','All expressions resumed');`;
  });
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  for (const expression of expressions) {
    await expect(keys, expression).toBeVisible();
    await keys.getByLabel('年度', { exact: true }).fill('0');
    await keys.getByLabel('コード', { exact: true }).fill('A');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await settled(page);
  }
  await expect(
    page.getByRole('status').filter({ hasText: 'All expressions resumed' }),
  ).toBeVisible();
});

for (const [type, value, size, scale] of [
  ['BIGINT', '9223372036854775807', 19, 0],
  ['DECIMAL', '9007199254740993.123456', 25, 6],
  ['VARCHAR', '0', 20, 0],
  ['DATE', '2026-11-05', 10, 0],
  ['BLOB', '', 32, 0],
] as const) {
  test(`${type}: missing key input and supplied exact string key load the same details`, async ({
    page,
  }) => {
    const m = await seed(
      page,
      (m) => {
        Object.assign(m.table.fields[0]!, { type, size, scale });
        Object.assign(m.rows.fields[0]!, { type, size, scale });
        m.root.scripts[0]!.text = `instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.parmMap.put('TENANT',${JSON.stringify(value)});instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.returnMap.put('RETURN_MESSAGE','Typed caller resumed');`;
      },
      false,
      value,
    );
    await launch(page, m);
    const { keys, header } = dialogs(page, m);
    await expect(keys).toBeVisible();
    await keys.getByLabel('年度', { exact: true }).fill(value);
    await keys.getByLabel('コード', { exact: true }).fill('A');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    for (let call = 0; call < 2; call++) {
      await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
      await expect(keys).toHaveCount(0);
      await header.getByRole('button', { name: '終了する', exact: true }).click();
      await settled(page);
    }
    await expect(
      page.getByRole('status').filter({ hasText: 'Typed caller resumed' }),
    ).toBeVisible();
  });
}

test('numeric decimal zero prompts, string zero and blank numeric skip; whitespace is supplied', async ({
  page,
}) => {
  const m = await seed(
    page,
    (m) => {
      Object.assign(m.table.fields[0]!, { type: 'DECIMAL', scale: 2, size: 20 });
      Object.assign(m.rows.fields[0]!, { type: 'DECIMAL', scale: 2, size: 20 });
      m.root.scripts[0]!.text = `var values=[0,'0','','  '];for(var i=0;i<values.length;i++){instance.parmMap.put('TENANT',values[i]);instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');}instance.returnMap.put('RETURN_MESSAGE','Decimal caller resumed');`;
    },
    false,
    '0.00',
  );
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  await expect(keys).toBeVisible();
  await keys.getByLabel('年度', { exact: true }).fill('0');
  await keys.getByLabel('コード', { exact: true }).fill('A');
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  // Numeric zero was corrected by input; string zero and empty numeric string are supplied.
  for (let call = 0; call < 3; call++) {
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await expect(keys).toHaveCount(0);
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await settled(page);
  }
  // Whitespace is supplied (not missing); the numeric SQL adapter rejects its syntax.
  await expect(keys).toHaveCount(0);
  await expect(page.getByRole('alert')).toBeVisible();
});

test('text empty and composite missing require input; whitespace skips and returns not-found 01', async ({
  page,
}) => {
  const m = await seed(page, (m) => {
    m.root.scripts[0]!.text = `var values=['',' ','0'];for(var i=0;i<values.length;i++){instance.parmMap.put('TENANT',values[i]);instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');}instance.returnMap.put('RETURN_MESSAGE','Text caller resumed');`;
    Object.assign(m.table.fields[0]!, { type: 'VARCHAR', size: 20 });
    Object.assign(m.rows.fields[0]!, { type: 'VARCHAR', size: 20 });
  });
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  await expect(keys).toBeVisible();
  await keys.getByLabel('年度', { exact: true }).fill('0');
  await keys.getByLabel('コード', { exact: true }).fill('A');
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await settled(page);
  // The intervening whitespace call closed 01 without opening input; next "0" loads.
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await expect(keys).toHaveCount(0);
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Text caller resumed' })).toBeVisible();
});

test('NULL remains an invocation error, while input cancellation returns normally to the caller', async ({
  page,
}) => {
  const m = await seed(page, (m) => {
    m.root.scripts[0]!.text = `instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.parmMap.put('TENANT',null);instance.callFunction('${m.header.id}');`;
  });
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  await expect(keys).toBeVisible();
  await keys.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(keys).toHaveCount(0);
  if (process.env.XTEA_S12_FORCE_HOST === '1') {
    await expect(header).toHaveCount(1);
    await expect(header.getByRole('tab')).toHaveCount(0);
    await expect(header.getByRole('alert')).toContainText('NULL');
  } else {
    await expect(header).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('NULL');
  }
});

test('child return rechecks a rule-changed numeric-zero key, then keeps corrected string zero on the next return', async ({
  page,
}) => {
  const m = await seed(page, (m) => {
    m.root.scripts[0]!.text = `instance.parmMap.put('TENANT','0');instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');`;
    m.header.scripts.push({
      ...headerRule(
        "if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.parmMap.put('TENANT',0);}",
        'AR',
        'AR()',
      ),
      id: 'mutate-key',
    });
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','20');";
  });
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await expect(keys).toBeVisible();
  await keys.getByLabel('年度', { exact: true }).fill('0');
  await keys.getByLabel('コード', { exact: true }).fill('A');
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await settled(page);
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await expect(keys).toHaveCount(0);
  await header.getByRole('button', { name: '終了する', exact: true }).click();
});

test('empty DATE and a composite key missing the text part both require input', async ({
  page,
}) => {
  const m = await seed(
    page,
    (m) => {
      Object.assign(m.table.fields[0]!, { type: 'DATE', size: 10 });
      Object.assign(m.rows.fields[0]!, { type: 'DATE', size: 10 });
      m.root.scripts[0]!.text = `instance.parmMap.put('TENANT','');instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.parmMap.put('TENANT','2026-11-05');instance.parmMap.remove('CODE');instance.callFunction('${m.header.id}');`;
    },
    false,
    '2026-11-05',
  );
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  for (let call = 0; call < 2; call++) {
    await expect(keys).toBeVisible();
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toContainText('正しい値を指定してください。');
    await keys.getByLabel('年度', { exact: true }).fill('2026-11-05');
    await keys.getByLabel('コード', { exact: true }).fill('A');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await settled(page);
  }
});

for (const mode of ['rebound', 'values', 'structure'] as const) {
  test(`RV-01 UI ADD ${mode}: child return preserves parent keys, aliases and iterator history`, async ({
    page,
  }) => {
    let addName = '';
    const m = await seed(page, (m) => {
      addName = headerAddMapCase(m, mode).name;
    });
    if (mode === 'rebound') {
      const response = await page.request.post(m.base + '/execute/EntryBrowser_NOTE_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { DAY: '2026-11-05', REF: 'child', TEXT: 'added note' },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
    await launch(page, m);
    const { header } = dialogs(page, m);
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '子の追加処理', exact: true }).click();
    if (mode === 'rebound') {
      const keys = page.getByRole('dialog', { name: addName + '・見出しキー', exact: true });
      await keys.getByLabel('日付', { exact: true }).fill('2026-11-05');
      await reloadSettled(page);
      await expect(keys.getByLabel('日付', { exact: true })).toHaveValue('2026-11-05');
      await keys.getByRole('button', { name: '確定', exact: true }).click();
      const child = page.getByRole('dialog', { name: addName, exact: true });
      await expect(child.getByRole('cell', { name: 'added note', exact: true })).toBeVisible();
      await child.getByRole('button', { name: '子照会を閉じる', exact: true }).click();
    }
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'ADD Map verified' })).toBeVisible();
  });
}

for (const invocation of ['instance', 'session', 'session-separate'] as const) {
  test(`RV-01 ${invocation}: caller retains its argument Map after key input, reload, retry and child return`, async ({
    page,
  }) => {
    const m = await seed(page, (m) => {
      m.root.scripts[0]!.text = `var owner=instance.parmMap,p=${invocation === 'session-separate' ? 'new owner.constructor()' : 'owner'},held={label:'same object'};p.put('KEEP','caller');p.put('HELD',held);${invocation === 'instance' ? `instance.callFunction('${m.header.id}');` : `session.executeFunction('${m.header.id}',p);`}if(owner!==instance.parmMap || ${invocation === 'session-separate' ? 'owner.size()!==0 ||' : ''} p.get('KEEP')!=='caller' || p.get('HELD')!==held || p.size()!==2 || p.containsKey('TENANT') || p.containsKey('CODE'))throw Error('caller Map overwritten');instance.returnMap.put('RETURN_MESSAGE','Caller Map preserved');`;
      m.header.scripts[0]!.text +=
        "if(instance.parmMap.containsKey('KEEP'))throw Error('key dialog did not rebind');";
    });
    await launch(page, m);
    const { keys, header } = dialogs(page, m);
    await keys.getByLabel('年度', { exact: true }).fill('9');
    await keys.getByLabel('コード', { exact: true }).fill('absent');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toContainText('存在しません');
    await reloadSettled(page);
    await expect(keys.getByLabel('年度', { exact: true })).toHaveValue('9');
    await keys.getByLabel('年度', { exact: true }).fill('0');
    await keys.getByLabel('コード', { exact: true }).fill('A');
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
    await header.getByRole('button', { name: '終了する', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Caller Map preserved' }),
    ).toBeVisible();
  });
}

test('RV-02 changed qualified key reaches BR, the selected row and the next callee with its number type', async ({
  page,
}) => {
  const m = await seed(page, (m) => {
    const source = m.table.id + '.TENANT';
    m.root.scripts[0]!.text = `instance.parmMap.put('TENANT','0');instance.parmMap.put('${source}','0');instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.returnMap.put('RETURN_MESSAGE','Qualified key checked');`;
    m.header.scripts[0]!.text += `if(instance.getVariant('changed')){if(instance.parmMap.get('TENANT')!==instance.parmMap.get('${source}') || typeof instance.parmMap.get('TENANT')!=='number')throw Error('BR stale/untyped bare key');instance.parmMap.put('CHECK_BARE',true);}`;
    m.header.scripts.push({
      ...headerRule(
        `if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.parmMap.put('${source}',2026);}`,
        'AR',
        'AR()',
      ),
      id: 'qualified-change',
    });
    m.child.scripts[0]!.text = `if(instance.parmMap.get('CHECK_BARE') && (instance.parmMap.get('TENANT')!==2026 || instance.parmMap.get('TENANT')!==instance.parmMap.get('${source}')))throw Error('callee stale bare key');instance.returnMap.put('RETURN_CODE','20');`;
  });
  for (const [fn, values] of [
    [m.edit.id, { TENANT: '2026', CODE: 'A', TITLE: 'other parent' }],
    ['EntryBrowser_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'other detail' }],
  ] as const) {
    const response = await page.request.post(m.base + '/execute/' + fn + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await launch(page, m);
  const { header } = dialogs(page, m);
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  for (let call = 0; call < 2; call++) {
    await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
    await expect(header.getByRole('cell', { name: 'other detail', exact: true })).toBeVisible();
  }
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Qualified key checked' })).toBeVisible();
});

test('RV-03 successfully entered key controls survive a later missing-key reread and reload', async ({
  page,
}) => {
  const m = await seed(page, (m) => {
    m.header.scripts.push({
      ...headerRule(
        "if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.parmMap.put('TENANT',0);}",
        'AR',
        'AR()',
      ),
      id: 'reshow-input',
    });
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','20');";
  });
  await launch(page, m);
  const { keys, header } = dialogs(page, m);
  await keys.getByLabel('年度', { exact: true }).fill('0');
  await keys.getByLabel('コード', { exact: true }).fill('A');
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await expect(keys.getByLabel('年度', { exact: true })).toHaveValue('0');
  await expect(keys.getByLabel('コード', { exact: true })).toHaveValue('A');
  await reloadSettled(page);
  await expect(keys.getByLabel('年度', { exact: true })).toHaveValue('0');
  await expect(keys.getByLabel('コード', { exact: true })).toHaveValue('A');
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
});

test('list row and ordinary picker supply string zero without opening a second key dialog', async ({
  page,
}) => {
  const m = await seed(page, () => {});
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.locator('.function-browser button').filter({ hasText: 'EntryBrowser_LIST' }).click();
  const list = page.getByRole('dialog', { name: 'プロジェクト一覧', exact: true });
  await list
    .getByRole('row')
    .filter({ hasText: 'typed parent' })
    .getByRole('button', { name: 'この行を選択', exact: true })
    .click();
  const { keys, header } = dialogs(page, m);
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await expect(keys).toHaveCount(0);
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await page.locator('.function-browser button').filter({ hasText: m.header.id }).click();
  await page.getByLabel('見出しキー TENANT', { exact: true }).fill('0');
  await page.getByLabel('見出しキー CODE', { exact: true }).fill('A');
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'typed detail', exact: true })).toBeVisible();
  await expect(keys).toHaveCount(0);
  await header.getByRole('button', { name: '終了する', exact: true }).click();
});
