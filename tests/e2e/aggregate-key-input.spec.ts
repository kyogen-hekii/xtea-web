import { expect, test, type Page } from './support/runtime-test';
import { recordSeedHeaders } from './support/record-seed';
import {
  aggregateKeyInputFixture,
  aggregateUiAddFixture,
  keyOwnerCase,
  keyNestedCase,
  keyRule,
} from '../fixtures/aggregate-key-input';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { assetImageFixture } from '../fixtures/project-assets';

test.setTimeout(120_000);
async function seed(page: Page, f: ReturnType<typeof aggregateKeyInputFixture>, title = 'parent') {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'XF310 key Map' } })
  ).json();
  const base = '/api/projects/' + project.id;
  for (const response of [
    await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    }),
    await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: f.document.id },
    }),
    await page.request.post(base + '/execute/HeaderEdit/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ...f.key, TITLE: title } },
    }),
    await page.request.post(base + '/execute/LineEdit/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ...f.rowLinks(f.key), [f.number]: '1', TEXT: 'detail' },
      },
    }),
  ])
    expect(response.ok(), await response.text()).toBe(true);
  return { base, project };
}
async function launch(page: Page, project: { id: string }, rootId: string) {
  await page.goto('/#/projects/' + project.id + '/run');
  await page.locator('.function-browser button').filter({ hasText: rootId }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
}
async function fillKeys(
  page: Page,
  f: ReturnType<typeof aggregateKeyInputFixture>,
  values: Record<string, string>,
) {
  const keys = page.getByRole('dialog', { name: f.aggregate.name + '・見出しキー', exact: true });
  for (const [id, value] of Object.entries(values))
    await keys
      .getByLabel(f.header.fields.find((field) => field.id === id)!.name, { exact: true })
      .fill(value);
  await keys.getByRole('button', { name: '確定', exact: true }).click();
}

for (const native of [false, true]) {
  for (const invocation of ['instance', 'session', 'session-separate'] as const) {
    for (const ending of ['confirmed', 'cancel', 'retry-cancel', 'failure'] as const) {
      test(`R22 Web/imported=${native} ${invocation} ${ending}: input owns its Map across recovery and return`, async ({
        page,
      }) => {
        const f = aggregateKeyInputFixture(native);
        keyOwnerCase(f, invocation, ending);
        const { base, project } = await seed(page, f);
        await launch(page, project, f.root.id);
        const keys = page.getByRole('dialog', {
          name: f.aggregate.name + '・見出しキー',
          exact: true,
        });
        for (const id of Object.keys(f.key))
          await expect(
            keys.getByLabel(f.header.fields.find((field) => field.id === id)!.name, {
              exact: true,
            }),
          ).toHaveValue('');
        const original = (await (await page.request.get(base + '/execute')).json()).execution;
        await reloadSettled(page);
        await expect(keys).toBeVisible();
        expect((await (await page.request.get(base + '/execute')).json()).execution.id).toBe(
          original.id,
        );
        if (ending === 'cancel')
          await keys.getByRole('button', { name: 'キャンセル', exact: true }).click();
        else {
          await fillKeys(page, f, f.otherKey);
          if (ending !== 'failure') {
            // The workspace uses Driver's missing-key diagnostic. Both paths
            // must explain the rejected lookup before keeping the same dialog.
            await expect(keys).toContainText(
              /見つかりません|＊指定されたキー値を持つデータが存在しません。/,
            );
            await reloadSettled(page);
            for (const [id, value] of Object.entries(f.otherKey))
              await expect(
                keys.getByLabel(f.header.fields.find((field) => field.id === id)!.name, {
                  exact: true,
                }),
              ).toHaveValue(value);
            if (ending === 'retry-cancel')
              await keys.getByRole('button', { name: 'キャンセル', exact: true }).click();
            else {
              await fillKeys(page, f, f.key);
              const child = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
              await expect(
                child.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
              ).toHaveValue('parent');
              await reloadSettled(page);
              await expect(
                child.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
              ).toHaveValue('parent');
              await child.getByRole('button', { name: '画面を閉じる', exact: true }).click();
            }
          }
        }
        if (ending === 'failure') {
          await expect(page.getByRole('alert')).toContainText('key BR failed');
          await settled(page);
          const ended = await (
            await page.request.get(base + '/execute/runs/' + original.id)
          ).json();
          expect(ended.logs).toContain('FAILURE_MAP_OK');
          expect(ended.status).toBe('completed');
          expect(ended.result).toMatchObject({
            RETURN_CODE: invocation === 'instance' ? '99' : '00',
            MAP_OK: true,
          });
        } else
          await expect(
            page.getByRole('status').filter({ hasText: 'Caller Map preserved' }),
          ).toBeVisible();
      });
    }
  }
  test(`R22 Web/imported=${native}: rejected blank input then cancel keeps original RETURN arguments`, async ({
    page,
  }) => {
    const f = aggregateKeyInputFixture(native);
    keyOwnerCase(f, 'instance', 'cancel');
    const { project } = await seed(page, f);
    await launch(page, project, f.root.id);
    const keys = page.getByRole('dialog', { name: f.aggregate.name + '・見出しキー', exact: true });
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toBeVisible();
    await keys.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Caller Map preserved' }),
    ).toBeVisible();
  });
  test(`R22 Web/imported=${native}: fully supplied keys bypass input and preserve borrowed arguments`, async ({
    page,
  }) => {
    const f = aggregateKeyInputFixture(native);
    keyOwnerCase(f, 'instance', 'confirmed', true);
    const { project } = await seed(page, f);
    await launch(page, project, f.root.id);
    const child = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
    await expect(
      child.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
    ).toHaveValue('parent');
    await expect(
      page.getByRole('dialog', { name: f.aggregate.name + '・見出しキー', exact: true }),
    ).toHaveCount(0);
    await child.getByRole('button', { name: '画面を閉じる', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Caller Map preserved' }),
    ).toBeVisible();
  });
  test(`R22 Web/imported=${native}: ordinary restored key wait validates blanks and completes with its resolved key`, async ({
    page,
  }) => {
    const f = aggregateKeyInputFixture(native);
    const { base, project } = await seed(page, f);
    const started = await (
      await page.request.post(base + '/execute/' + f.aggregate.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: { KEEP: 'menu' },
        },
      })
    ).json();
    expect(started.pending.dialog.kind).toBe('input');
    await page.goto('/#/projects/' + project.id + '/run');
    const keys = page.getByRole('dialog', { name: f.aggregate.name + '・見出しキー', exact: true });
    await keys.getByRole('button', { name: '確定', exact: true }).click();
    await expect(keys).toBeVisible();
    await fillKeys(page, f, f.key);
    await expect(
      page.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
    ).toHaveValue('parent');
    await page.getByRole('button', { name: '処理を中止', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
  });
}

test('XF310 renders a scoped IMAGE preview on a scalar header control', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = aggregateKeyInputFixture();
  const title = f.header.fields.find((field) => field.id === 'TITLE')!;
  // The native control dispatcher chooses a textarea for VARCHAR before IMAGE.
  title.type = 'CHAR';
  title.attributes.TypeOptions = 'IMAGE';
  f.document.attributes.ImageFileFolder = 'images';
  const { base, project } = await seed(page, f, 'parent.png');
  const uploaded = await page.request.put(base + '/assets', {
    data: {
      revision: 0,
      asset: {
        path: 'images/parent.png',
        name: 'parent.png',
        kind: 'image',
        mime: 'image/png',
        metadata: {},
        base64: assetImageFixture.toString('base64'),
      },
    },
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const password = 'aggregate image fixture password';
  const user = await page.request.post(base + '/users', {
    data: {
      id: 'reader',
      name: 'Reader',
      employeeNumber: '',
      email: '',
      enabled: true,
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      menuGrant: 'keys',
      password,
      confirmation: password,
    },
  });
  expect(user.status(), await user.text()).toBe(201);
  // The studio owner uses unscoped project assets. Use a separate runtime login
  // so this exercises the restricted, live-frame IMAGE route.
  const runtime = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: new URL(baseURL!).origin },
  });
  try {
    const login = await runtime.request.post('/api/auth/runtime/login', {
      data: { project: project.id, id: 'reader', password },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const reader = await runtime.newPage();
    await reader.goto('/');
    await reader.locator('.function-browser button').filter({ hasText: f.aggregate.id }).click();
    const downloadStatuses: number[] = [];
    reader.on('response', (response) => {
      if (new URL(response.url()).pathname === base + '/execute/presentation/images/download')
        downloadStatuses.push(response.status());
    });
    await fillKeys(reader, f, f.key);
    const editor = reader.getByRole('dialog').filter({ has: reader.locator('.aggregate-header') });
    const header = editor.locator('.aggregate-header');
    await expect(header.getByLabel('見出し名', { exact: true })).toHaveValue('parent.png');
    const preview = header.getByRole('img', { name: '見出し名のプレビュー', exact: true });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveJSProperty('naturalWidth', 1);
    expect(downloadStatuses).toContain(200);
    await editor.getByRole('button', { name: '画面を閉じる', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await reader.getByRole('button', { name: 'セッションを終了', exact: true }).click();
    await expect(reader.getByRole('heading', { name: 'セッションを終了しました' })).toBeVisible();
  } finally {
    await runtime.close();
  }
});

for (const invocation of ['instance', 'session'] as const) {
  test(`R22 nested ${invocation}: owned Map survives child wait/reload and RETURN follows the call API`, async ({
    page,
  }) => {
    const f = aggregateKeyInputFixture();
    keyNestedCase(f, invocation);
    const { project } = await seed(page, f);
    await launch(page, project, f.root.id);
    await fillKeys(page, f, f.key);
    const nested = page.getByRole('dialog', { name: 'nested key owner', exact: true });
    await expect(nested).toBeVisible();
    await reloadSettled(page);
    await nested.getByRole('button', { name: '確定', exact: true }).click();
    const aggregate = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
    await expect(
      aggregate.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
    ).toHaveValue('parent');
    await aggregate.getByRole('button', { name: '画面を閉じる', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Nested Map preserved' }),
    ).toBeVisible();
  });
}

test('A03 XF310 key launch keeps the cancellation notice through reload', async ({ page }) => {
  const f = aggregateKeyInputFixture();
  f.aggregate.scripts.push({
    ...keyRule("instance.cancelWithMessage('Stop before display');", 'AR'),
    phase: 'AR()',
  });
  const { base, project } = await seed(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.locator('.function-browser button').filter({ hasText: f.aggregate.id }).click();
  for (const [field, value] of Object.entries(f.key))
    await page.getByLabel('見出しキー ' + field, { exact: true }).fill(value!);
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  const notice = page.getByRole('dialog', { name: 'お知らせ', exact: true });
  await expect(notice).toContainText('Stop before display');
  const before = (await (await page.request.get(base + '/execute')).json()).execution;
  await reloadSettled(page);
  await expect(notice).toContainText('Stop before display');
  const restored = (await (await page.request.get(base + '/execute')).json()).execution;
  expect(restored.id).toBe(before.id);
  expect(restored.pending.stepId).toBe(before.pending.stepId);
  await notice.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(notice).not.toBeVisible();
  await expect(page.locator('.aggregate-header')).toHaveCount(0);
});

test('A03 direct reload resumes its rule on the same XF310 after browser reload', async ({
  page,
}) => {
  const f = aggregateKeyInputFixture();
  f.aggregate.scripts.push({
    ...keyRule(
      `
      if (instance.getVariant('READ')) {
        const d=session.getOptionDialog(); d.addOption('Continue');
        if(d.request('Retained reload')!==0) throw Error('unexpected reload reply');
      }
      instance.setVariant('READ',true);
    `,
      'AR',
    ),
    phase: 'AR()',
  });
  const { base, project } = await seed(page, f);
  // Launch this studio editor through the direct retained alias, preserving
  // the real browser tab, start envelope and response consumed by the UI.
  await page.route(
    `**${base}/execute/${f.aggregate.id}/start`,
    async (route) => {
      const url = route
        .request()
        .url()
        .replace(/\/start$/, '/aggregate/open');
      await route.fulfill({ response: await route.fetch({ url }) });
    },
    { times: 1 },
  );
  await page.goto('/#/projects/' + project.id + '/run');
  await page.locator('.function-browser button').filter({ hasText: f.aggregate.id }).click();
  for (const [field, value] of Object.entries(f.key))
    await page.getByLabel('見出しキー ' + field, { exact: true }).fill(value!);
  const start = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/execute/${f.aggregate.id}/start`) &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  const opened = await start;
  expect(opened.ok(), await opened.text()).toBe(true);
  const initial = await opened.json();
  const headers = await opened.request().allHeaders();
  const path = base + '/execute/' + f.aggregate.id + '/aggregate';
  const delivered = await page.request.post(path, {
    headers: {
      'X-Xtea-Tab': headers['x-xtea-tab']!,
      'X-Xtea-Tab-Page': headers['x-xtea-tab-page']!,
      'X-Xtea-Aggregate-Owner': initial.id,
      'X-Xtea-Aggregate-Step': initial.pending.stepId,
      'X-Xtea-Aggregate-Attempt': crypto.randomUUID(),
    },
    data: f.key,
  });
  expect(delivered.ok(), await delivered.text()).toBe(true);
  const { execution } = await delivered.json();
  expect(execution).toMatchObject({
    id: initial.id,
    pending: { dialog: { title: 'Retained reload' } },
  });
  await reloadSettled(page);
  await page
    .getByRole('dialog', { name: 'Retained reload', exact: true })
    .getByRole('button', { name: 'Continue', exact: true })
    .click();
  await expect(
    page.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
  ).toHaveValue('parent');
});

test('R22 XF300 UI ADD to XF310: rebound child Map never overwrites parent arguments; shared aliases return', async ({
  page,
}) => {
  const f = aggregateUiAddFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'UI ADD ownership' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  for (const [fn, values] of [
    [f.edit.id, { TENANT: '0', CODE: 'A', TITLE: 'parent' }],
    ['AggregateAdd_TASK_EDIT', { YEAR: '0', OWNER: 'A', SEQ: '1', LABEL: 'detail' }],
    ['HeaderEdit', { ...f.childKey, TITLE: 'child parent' }],
    ['LineEdit', { ...f.childLinks, SLOT: '1', TEXT: 'child detail' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await launch(page, project, f.root.id);
  const parent = page.getByRole('dialog', { name: f.header.name, exact: true });
  await parent.getByRole('button', { name: '子の追加処理', exact: true }).click();
  const keys = page.getByRole('dialog', { name: f.inquiry.name + '・見出しキー', exact: true });
  await keys.getByLabel('DAY', { exact: true }).fill(f.childKey.DAY!);
  await reloadSettled(page);
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.inquiry.name, exact: true });
  await expect(
    child.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
  ).toHaveValue('child parent');
  await child.getByRole('button', { name: '画面を閉じる', exact: true }).click();
  await parent.getByRole('button', { name: '子を呼び出す', exact: true }).click();
  await expect(parent.getByRole('cell', { name: 'detail', exact: true })).toBeVisible();
  await parent.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'ADD Map verified' })).toBeVisible();
});

test('R22 CALL_TO_ADD maps RETURN values from a key-entry child, not its rebound parameters', async ({
  page,
}) => {
  const f = aggregateKeyInputFixture();
  const child = structuredClone(f.aggregate);
  child.id = 'AdditionKeys';
  child.name = '行追加キー';
  child.scripts = [
    keyRule(
      "instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('PICK','from RETURN');",
    ),
  ];
  f.document.functions.push(child);
  f.aggregate.buttons.push({
    action: `CALL_TO_ADD(${child.id}) PUT_FROM(${f.header.id}.TITLE) PUT_TO(EXTRA) GET_FROM(PICK) GET_TO(${f.line.id}.TEXT)`,
    caption: '外部追加',
    number: '8',
    position: 4,
  });
  f.root.scripts = [
    keyRule(
      `instance.parmMap.put('REGION','north');instance.parmMap.put('DOC','A');instance.parmMap.put('KEEP','caller');instance.callFunction('${f.aggregate.id}');if(instance.parmMap.containsKey('EXTRA') || instance.parmMap.get('KEEP')!=='caller')throw Error('exchange Map leaked');instance.returnMap.put('RETURN_MESSAGE','Exchange Map preserved');`,
      'execute',
    ),
  ];
  const { project } = await seed(page, f);
  await launch(page, project, f.root.id);
  const parent = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
  await parent.getByRole('button', { name: '外部追加', exact: true }).click();
  const keys = page.getByRole('dialog', { name: child.name + '・見出しキー', exact: true });
  for (const [id, value] of Object.entries(f.key))
    await keys.getByLabel(id, { exact: true }).fill(value);
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  const added = page.getByRole('dialog', { name: child.name, exact: true });
  await added.getByRole('button', { name: '画面を閉じる', exact: true }).click();
  await expect(
    parent
      .getByRole('region', { name: '明細行 2', exact: true })
      .getByLabel('明細名', { exact: true }),
  ).toHaveValue('from RETURN');
  page.once('dialog', (d) => d.accept());
  await parent.getByRole('button', { name: '画面を閉じる', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Exchange Map preserved' }),
  ).toBeVisible();
});
