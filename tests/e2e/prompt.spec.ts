import { randomUUID } from 'node:crypto';
import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/runtime-test';
import { promptFixture } from '../fixtures/prompt';
import { newDocument, newField, newFunction, newTable, restoreExecutionResult } from '@xtea/model';
import { settled } from './support/settle';

const recordObserverTabs = new WeakMap<Page, string>();
const recordObserverTab = (page: Page) => {
  const existing = recordObserverTabs.get(page);
  if (existing) return existing;
  const created = randomUUID();
  recordObserverTabs.set(page, created);
  return created;
};

test('legacy field prompt runs detail and NULL through the retained selection reply', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'prompt detail' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = promptFixture('DETAILPROMPT');
  const document = definition.documents[0]!;
  const lookup = document.functions.find((fn) => fn.id === 'DETAILPROMPT_SELECT')!;
  const detail = newFunction('DETAILPROMPT_CHILD', document.tables[0]!, 'XF000');
  detail.scripts = [
    {
      id: 'execute',
      name: 'return to list',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','child returned');
        instance.setProcessLog(JSON.stringify(instance.returnMap));`,
    },
  ];
  lookup.attributes.DetailFunction = detail.id;
  lookup.buttons.push(
    { caption: '空値を返信', action: 'NULL' },
    { caption: '選択行を返信', action: 'RETURN_ROWS' },
  );
  document.functions.push(detail);
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/DETAILPROMPT_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'A計画' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /作業編集.*DETAILPROMPT_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const form = page.getByRole('dialog', { name: '作業編集を登録' });
  await form.getByLabel('所属年度', { exact: true }).fill('2026');
  await form.getByLabel('所属コード', { exact: true }).fill('draft');
  await form.getByLabel('作業名', { exact: true }).fill('unsaved');
  await form.getByRole('button', { name: '所属コードを検索して選択' }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択' });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('checkbox', { name: /行を選択/ })).toHaveCount(0);
  await expect(prompt.getByRole('button', { name: '選択行を返信' })).toBeDisabled();
  const childReturn = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') && !!response.request().postDataJSON()?.selection,
  );
  await prompt.getByRole('button', { name: 'この行を選択' }).click();
  const returned = await (await childReturn).json();
  expect(returned).toMatchObject({
    status: 'waiting',
    pending: { dialog: { kind: 'record', functionId: 'DETAILPROMPT_TASK_EDIT' } },
  });
  expect(returned.logs).toContain('child returned');
  expect(
    returned.logs
      .filter((line: string) => line.startsWith('{'))
      .map((line: string) => JSON.parse(line)),
  ).toContainEqual(
    expect.objectContaining({
      RETURN_CODE: '20',
      RETURN_MESSAGE: 'child returned',
      RETURN_TO: 'DETAILPROMPT_TASK_EDIT',
    }),
  );
  // XF200 PROMPT_CALL supplies RETURN_TO=self, so the detail return closes the lookup.
  // Code 20 must not exchange fields; reopen to exercise the independent NULL/00 path.
  await expect(prompt).toHaveCount(0);
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('draft');
  await expect(form.getByLabel('所属年度', { exact: true })).toHaveValue('2026');
  await expect(form.getByLabel('作業名', { exact: true })).toHaveValue('unsaved');
  await form.getByRole('button', { name: '所属コードを検索して選択' }).click();
  await prompt.getByRole('button', { name: '空値を返信' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('所属年度', { exact: true })).toHaveValue('0');
});

test('legacy field prompt exposes multiple-selection without applying native code 10, then NULL code 00', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'prompt multiple' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = promptFixture('MULPROMPT');
  const doc = definition.documents[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'MULPROMPT_SELECT')!;
  lookup.buttons.push(
    { caption: '選択行を返信', action: 'RETURN_ROWS' },
    { caption: '空値を返信', action: 'NULL' },
  );
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/MULPROMPT_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /作業編集.*MULPROMPT_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const form = page.getByRole('dialog', { name: '作業編集を登録' });
  await form.getByLabel('所属年度', { exact: true }).fill('2026');
  await form.getByLabel('所属コード', { exact: true }).fill('draft');
  await form.getByRole('button', { name: '所属コードを検索して選択' }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択' });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('checkbox', { name: /^行を選択/ })).toHaveCount(2);
  await prompt
    .getByRole('checkbox', { name: /^行を選択/ })
    .first()
    .check();
  const multipleReturn = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'returnRows',
  );
  await prompt.getByRole('button', { name: '選択行を返信' }).click();
  expect(await (await multipleReturn).json()).toMatchObject({
    status: 'waiting',
    commits: 1,
    pending: {
      dialog: {
        kind: 'record',
        functionId: 'MULPROMPT_TASK_EDIT',
        values: { 'MULPROMPT_TASK.OWNER': 'draft', 'MULPROMPT_TASK.YEAR': '2026' },
      },
    },
  });
  await expect(prompt).toHaveCount(0);
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('draft');
  await form.getByRole('button', { name: '所属コードを検索して選択' }).click();
  await prompt.getByRole('button', { name: '空値を返信' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('');
});

test('definition-driven prompts exchange filter, form and aggregate values; cancel and protected keys preserve drafts', async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '機能呼び出しの確認' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = promptFixture('WEB');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'WEB' },
      })
    ).ok(),
  ).toBe(true);
  for (const [year, code] of [
    ['2026', 'A'],
    ['2026', 'B'],
    ['2027', 'C'],
    ['2026', 'EXCLUDE'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/WEB_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: year, CODE: code, TITLE: code + '計画' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const root = page.getByRole('dialog', { name: 'プロジェクト一覧', exact: true });
  await root.getByRole('button', { name: '検索', exact: true }).click();
  await root.getByRole('button', { name: '選択コードを検索して選択', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await expect(prompt.getByLabel('検索条件 対象年度')).toHaveValue('2026');
  await expect(prompt.getByLabel('検索条件 対象年度')).toBeDisabled();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'B計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(prompt).toHaveCount(0);
  await expect(root.getByLabel('検索条件 選択コード')).toHaveValue('B');
  await expect(root.locator('tbody tr')).toHaveCount(1);
  await root.getByRole('button', { name: '選択コードを検索して選択', exact: true }).click();
  await prompt.getByLabel('検索条件 候補名').fill('A');
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(root.getByLabel('検索条件 選択コード')).toHaveValue('B');
  await root.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(root).toHaveCount(0);

  await page.getByRole('button', { name: /作業編集.*WEB_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const form = page.getByRole('dialog', { name: '作業編集を登録', exact: true });
  await form.getByLabel('所属年度', { exact: true }).fill('2026');
  await form.getByLabel('作業番号', { exact: true }).fill('1');
  await form.getByLabel('作業名', { exact: true }).fill('未保存の名前');
  await form.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  await prompt.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(form.getByLabel('作業名', { exact: true })).toHaveValue('未保存の名前');
  await form.getByRole('button', { name: '所属コードを検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(form.getByLabel('所属コード', { exact: true })).toHaveValue('A');
  await expect(form.getByLabel('作業名', { exact: true })).toHaveValue('A計画');
  await expect(form.getByLabel('関連名', { exact: true })).toHaveValue('A計画');
  await form.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'A計画', exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: /プロジェクトの詳細.*WEB_INQUIRY/ }).click();
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: 'プロジェクトの詳細', exact: true });
  await expect(header.locator('tbody tr')).toHaveCount(0);
  await header.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  const promptReturn = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') && !!response.request().postDataJSON()?.selection,
  );
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  const returned = await (await promptReturn).json();
  expect(returned).toMatchObject({
    status: 'waiting',
    pending: {
      dialog: {
        kind: 'header',
        functionId: 'WEB_INQUIRY',
        tab: 'tasks',
      },
    },
  });
  expect(JSON.parse(returned.pending.dialog.query.filters)).toEqual({ '0': '2026', '1': 'A計画' });
  expect(returned.pending.dialog.page).toBeUndefined();
  await expect(prompt).toHaveCount(0);
  await expect(header.getByLabel('検索条件 作業名')).toHaveValue('A計画');
  // XF300_PromptCallField maps the filter only; this editable-filter tab remains deferred
  // until an explicit retained query (XF300.java:7314–7362), not a stateless details POST.
  const detailRead = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery',
  );
  await header.getByRole('button', { name: '明細を再検索', exact: true }).click();
  const queried = await (await detailRead).json();
  expect(queried).toMatchObject({
    status: 'waiting',
    pending: {
      dialog: {
        kind: 'header',
        functionId: 'WEB_INQUIRY',
        page: { records: [{ key: { YEAR: '2026', OWNER: 'A', SEQ: '1' } }] },
      },
    },
  });
  expect(JSON.parse(queried.pending.dialog.query.filters)).toEqual({ '0': '2026', '1': 'A計画' });
  await expect(header.locator('tbody tr')).toHaveCount(1);
  const task = header.locator('tbody tr').first();
  await expect(task.getByRole('cell', { name: 'A計画', exact: true })).toHaveCount(2);
  await expect(task.getByRole('cell', { name: 'A', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);

  await page.getByRole('button', { name: /プロジェクトと作業を一括編集.*WEB_BATCH/ }).click();
  await page.locator('.header-picker .reference-option').filter({ hasText: 'A計画' }).click();
  const row = page.getByRole('region', { name: '明細行 1', exact: true });
  await row.getByLabel('作業名', { exact: true }).fill('未保存の編集');
  await row.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'B計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(row.getByRole('alert')).toContainText('変更できないキー項目');
  await expect(prompt).toHaveCount(0);
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('未保存の編集');
  await row.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await prompt.getByRole('button', { name: '検索', exact: true }).click();
  await prompt
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'A計画', exact: true }) })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('A計画');
  // Ordinary success reopens the retained XF310 invocation. Wait for its read
  // transaction to finish before inspecting records through the legacy API.
  const restarted = page.waitForResponse((response) => response.url().endsWith('/WEB_BATCH/start'));
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '見出しと明細をまとめて保存しました' }),
  ).toBeVisible();
  expect((await (await restarted).json()).status).toBe('waiting');
  const headers =
    process.env.XTEA_S12_FORCE_HOST === '1' ? { 'x-xtea-tab': recordObserverTab(page) } : undefined;
  const records = await page.request.get(
    base + '/execute/WEB_TASK_EDIT/records',
    headers ? { headers } : undefined,
  );
  expect(records.ok(), await records.text()).toBe(true);
  const result = await records.json();
  expect(result.total).toBe(1);
  expect(result.records[0].key).toEqual({ YEAR: '2026', OWNER: 'A', SEQ: '1' });
  expect(errors).toEqual([]);
});

test('U4 INSERT HTTP POST and GET restore typed keys; direct XF100 filters consume the live 10', async ({
  request,
}) => {
  const doc = newDocument('runtime', 'U4HTTP', 'U4 HTTP');
  const numbers = newTable('SEQ', 'Sequence');
  numbers.fields = [
    { ...newField('IDNUMBER', 'Number ID'), type: 'CHAR', size: 12, nullable: false },
    { ...newField('NRCURRENT', 'Current'), type: 'INTEGER' },
    { ...newField('NRNUMDIGIT', 'Digits'), type: 'INTEGER' },
    newField('TXPREFIX', 'Prefix'),
    { ...newField('FGWITHCD', 'Check digit'), type: 'CHAR', size: 1 },
  ];
  numbers.keys = [{ id: 'PK', type: 'PK', fields: ['IDNUMBER'] }];
  doc.attributes.NumberingTable = numbers.id;
  const seed = newFunction('SEED', numbers, 'XF200');
  const rows = newTable('ITEM', 'Item');
  rows.fields = [
    {
      ...newField('ID', 'ID'),
      type: 'INTEGER',
      nullable: false,
      attributes: { TypeOptions: 'AUTO_NUMBER(ITEM_SEQ)' },
    },
    {
      ...newField('__proto__', 'Signed zero'),
      type: 'DOUBLE',
      scale: 2,
      attributes: { TypeOptions: 'ACCEPT_MINUS' },
    },
    { ...newField('BIG', 'Big'), type: 'BIGINT', size: 19 },
    {
      ...newField('FLAG', 'Flag'),
      type: 'DOUBLE',
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL,BOOLEAN(Infinity;NaN)' },
    },
    {
      ...newField('NOT_NUMBER', 'Not a number'),
      type: 'DOUBLE',
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL,BOOLEAN(NaN;1)' },
    },
    {
      ...newField('NEG_INF', 'Negative infinity'),
      type: 'DOUBLE',
      virtual: true,
      // The false slot is passed through the numeric setter at initialization.
      // Select -Infinity by action instead: its literal is not setter input.
      attributes: { TypeOptions: 'VIRTUAL,BOOLEAN(-Infinity;1)' },
    },
    newField('TARGET', 'Filter value'),
    newField('SIGN', 'Filter sign'),
    newField('SPECIAL', 'Filter special'),
  ];
  rows.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
  rows.scripts = [
    {
      id: 'check',
      name: 'Check AC',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `var r=instance.returnMap;
      if (typeof r.get('ID') !== 'number' || !r.containsKey('__proto__') ||
          !Object.is(r.get('__proto__'), -0) ||
          !(r.get('FLAG') === Infinity || Number.isNaN(r.get('FLAG'))))
        throw Error('typed INSERT keys were lost before AC');`,
    },
  ];
  const form = newFunction('ADD_ITEM', rows, 'XF200');
  form.attributes.KeyFields = 'ID;__proto__;BIG;FLAG;NOT_NUMBER;NEG_INF';
  const list = newFunction('FILTER_ITEM', rows, 'XF100');
  // The checkbox is a component of the called XF200, not an XF100 column.
  list.columns = list.columns.filter(({ source }) => source === 'ITEM.ID');
  list.filters = ['TARGET', 'SIGN', 'SPECIAL'].map((id) => ({
    source: 'ITEM.' + id,
    caption: id,
    visible: true,
    options:
      id === 'TARGET'
        ? 'PROMPT_CALL(ADD_ITEM),PROMPT_CALL_TO_GET(ID;__proto__;FLAG),PROMPT_CALL_TO_GET_TO(ITEM.TARGET;ITEM.SIGN;ITEM.SPECIAL)'
        : '',
  }));
  doc.tables = [numbers, rows];
  doc.functions = [seed, form, list];
  doc.menus = [{ id: 'MAIN', name: 'Main', functions: [seed.id, form.id, list.id] }];
  const { project } = await (
    await request.post('/api/projects', { data: { name: doc.name } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await request.put(base + '/application', {
    data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await request.post(base + '/application/apply', {
    data: { revision: 1, documentId: doc.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const seeded = await request.post(`${base}/execute/${seed.id}/records`, {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: {
        IDNUMBER: 'ITEM_SEQ',
        NRCURRENT: '9',
        NRNUMDIGIT: '0',
        TXPREFIX: '',
        FGWITHCD: 'F',
      },
    },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  const start = async (id: string) => {
    const response = await request.post(`${base}/execute/${id}/start`, {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const state = await response.json();
    expect(state.status, state.error ?? JSON.stringify(state.errorDiagnostics)).toBe('waiting');
    return state;
  };
  const values = {
    'ITEM.__proto__': '-0.0',
    'ITEM.BIG': '9007199254740993',
    'ITEM.FLAG': 'Infinity',
    'ITEM.NOT_NUMBER': 'NaN',
    'ITEM.NEG_INF': '-Infinity',
  };
  const direct = await start(form.id);
  const run = `${base}/execute/runs/${direct.id}`;
  const reply = async (path: string, stepId: string, input: object) => {
    const response = await request.post(path + '/reply', {
      data: { stepId, cancel: false, values: {}, ...input },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const done = await reply(run, direct.pending.stepId, { action: 'save', values });
  expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
  const fetched = await request.get(run);
  expect(fetched.ok(), await fetched.text()).toBe(true);
  for (const state of [done, await fetched.json()]) {
    expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 9 });
    expect(state.resultNumbers).toHaveLength(4);
    expect(state.resultNumbers).toEqual(
      expect.arrayContaining([
        ['__proto__', '-0'],
        ['FLAG', 'Infinity'],
        ['NOT_NUMBER', 'NaN'],
        ['NEG_INF', '-Infinity'],
      ]),
    );
    const restored = restoreExecutionResult(state)!;
    expect(Object.hasOwn(restored, '__proto__')).toBe(true);
    expect(restored).toEqual({
      RETURN_CODE: '10',
      ID: 9,
      ['__proto__']: -0,
      BIG: { $xteaLong: '9007199254740993' },
      FLAG: Infinity,
      NOT_NUMBER: NaN,
      NEG_INF: -Infinity,
    });
    expect(1 / Number(restored['__proto__'])).toBe(-Infinity);
  }

  const parent = await start(list.id);
  const parentRun = `${base}/execute/runs/${parent.id}`;
  const child = await reply(parentRun, parent.pending.stepId, {
    action: 'selectionPrompt',
    source: 'ITEM.TARGET',
  });
  expect(child.pending?.dialog).toMatchObject({ kind: 'record', functionId: form.id });
  const resumed = await reply(parentRun, child.pending.stepId, {
    action: 'save',
    values: { ...values, 'ITEM.FLAG': 'NaN' },
  });
  expect(resumed.pending?.dialog).toMatchObject({ kind: 'selection', functionId: list.id });
  expect(JSON.parse(resumed.pending.dialog.lastQuery.filters)).toEqual({
    '0': '10',
    '1': '-0.0',
    '2': 'NaN',
  });
  expect((await reply(parentRun, resumed.pending.stepId, { cancel: true })).status).toBe(
    'completed',
  );
});
