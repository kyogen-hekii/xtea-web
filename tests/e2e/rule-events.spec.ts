import { expect, test } from '@playwright/test';
import { newField } from '@xtea/model';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { headerDetailFixture } from '../fixtures/header-detail';

test('S02 review XF310: phase veto survives clearing; normal AS/AU retain detail bindings through CHECK, reload and save', async ({
  page,
}) => {
  const definition = headerDetailFixture('EventContextBrowser');
  const doc = definition.documents[0]!;
  const fn = doc.functions.find((item) => item.type === 'XF310')!;
  const detail = doc.tables[1]!;
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
  });
  const bindingCheck =
    "if(EventContextBrowser_TASK_SEQ.value!==2 || instance.getFieldObjectByID('EventContextBrowser_TASK','LABEL')!==EventContextBrowser_TASK_LABEL || !instance.getFieldObjectByID('project','TITLE') || !instance.getFieldObjectByID('second','TITLE')) throw Error('header lost final detail/aliases');";
  fn.scripts.push(
    {
      id: 'veto',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: "if(EventContextBrowser_PROJECT_TITLE.value==='reject') EventContextBrowser_PROJECT_TITLE.setError('phase veto');",
    },
    {
      id: 'clear',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: 'EventContextBrowser_PROJECT_TITLE.setError(false);',
    },
    {
      id: 'read-summary',
      name: '',
      event: 'AR',
      phase: 'AS()',
      attributes: {},
      text: bindingCheck + "EventContextBrowser_TASK_LABEL.value='read summary';",
    },
    {
      id: 'write-summary',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: bindingCheck + "EventContextBrowser_TASK_LABEL.value='write summary';",
    },
    {
      id: 'after-header',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text:
        bindingCheck +
        "if(EventContextBrowser_TASK_LABEL.value!=='write summary') throw Error('AU lost row calculation');instance.returnMap.put('BOUND',true);",
    },
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Event context review' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/EventContextBrowser_PROJECT_EDIT/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of ['1', '2'])
    expect(
      (
        await page.request.post(base + '/execute/EventContextBrowser_TASK_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(fn.id) }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + fn.id + '/start'),
  );
  await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  const run = await (await started).json();
  const row = page.getByRole('region', { name: '明細行 2' });
  // Initial AS requests AR,BU together; both authored scripts run in order.
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('write summary');
  await page.getByLabel('プロジェクト名', { exact: true }).fill('reject');
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(
    page.locator('.notice[role="alert"]').filter({ hasText: 'phase veto' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(
    page.locator('.notice[role="alert"]').filter({ hasText: 'phase veto' }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue('reject');
  await page.getByLabel('プロジェクト名', { exact: true }).fill('corrected');
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('write summary');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '20', BOUND: true });
});

test('S02 review-2 XF310: computed display order preserves initial AS read tail; BD temporary reference miss permits CHECK/save', async ({
  page,
}) => {
  // XF310:1501–1590 (read tail vs sorted display), :2176/:1384–1387 (BD unchecked references).
  const definition = headerDetailFixture('EventOrderBrowser');
  const doc = definition.documents[0]!;
  const fn = doc.functions.find((item) => item.type === 'XF310')!;
  const detail = doc.tables[1]!;
  detail.fields.push({ ...newField('TRACE', 'Trace'), virtual: true });
  fn.details[0]!.attributes.OrderBy = detail.id + '.TRACE';
  const rule = (id: string, event: string, phase: string, text: string) => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  fn.details[0]!.scripts.push(
    rule(
      'read-order',
      'AR',
      'AR()',
      "EventOrderBrowser_TASK_TRACE.value=String(3-EventOrderBrowser_TASK_SEQ.value);instance.setVariant('lastRead',EventOrderBrowser_TASK_SEQ.value);",
    ),
    rule(
      'missing',
      'BD',
      'BR(project)',
      "EventOrderBrowser_TASK_TRACE.value='BR|';EventOrderBrowser_TASK_OWNER.value='missing';",
    ),
    rule('missing-after', 'BD', 'AR(project)', "throw Error('missing reference ran AR(alias)');"),
    rule(
      'repair',
      'BD',
      'AR()',
      "EventOrderBrowser_TASK_OWNER.value='A';EventOrderBrowser_TASK_OWNER.setError(false);EventOrderBrowser_TASK_YEAR.setError(false);EventOrderBrowser_TASK_TRACE.value+='AR|';",
    ),
    rule(
      'deleted',
      'AD',
      '',
      "if(EventOrderBrowser_TASK_TRACE.value!=='BR|AR|') throw Error('delete phases lost/repeated');instance.returnMap.put('DELETED',true);",
    ),
  );
  fn.scripts.push(
    rule(
      'read-summary',
      'AR',
      'AS()',
      "var seq=instance.getFieldObjectByID('EventOrderBrowser_TASK','SEQ');if(!seq || seq!==EventOrderBrowser_TASK_SEQ || seq.value!==instance.getVariant('lastRead')) throw Error('AS selected display tail');EventOrderBrowser_TASK_LABEL.value='read tail';EventOrderBrowser_TASK_TRACE.value='9';",
    ),
    rule(
      'delete-summary',
      'BD',
      'AS()',
      "if(EventOrderBrowser_TASK_SEQ.value!==2 || EventOrderBrowser_TASK_OWNER.value!=='A' || EventOrderBrowser_TASK_TRACE.value!=='BR|AR|') throw Error('BD lost repaired row binding');",
    ),
    rule(
      'after-header',
      'AU',
      '',
      "if(EventOrderBrowser_TASK_SEQ.value!==1) throw Error('AU lost final remaining row');instance.returnMap.put('BOUND',true);",
    ),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Event order review-2' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/EventOrderBrowser_PROJECT_EDIT/records', {
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of ['1', '2'])
    expect(
      (
        await page.request.post(base + '/execute/EventOrderBrowser_TASK_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(fn.id) }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + fn.id + '/start'),
  );
  await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  const run = await (await started).json();
  const first = page.getByRole('region', { name: '明細行 1' });
  const second = page.getByRole('region', { name: '明細行 2' });
  await expect(first.getByLabel('作業番号', { exact: true })).toHaveValue('2');
  await expect(first.getByLabel('作業名', { exact: true })).toHaveValue('read tail');
  await expect(second.getByLabel('作業番号', { exact: true })).toHaveValue('1');
  await expect(second.getByLabel('作業名', { exact: true })).toHaveValue('before 1');
  await first.getByRole('button', { name: '行を削除', exact: true }).click();
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  const checkedRows = await (
    await page.request.get(base + '/execute/EventOrderBrowser_TASK_EDIT/records')
  ).json();
  expect(checkedRows.records).toHaveLength(2); // CHECK never deletes.
  await page.reload();
  await expect(first).toContainText('削除予定');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '20', DELETED: true, BOUND: true });
  const savedRows = await (
    await page.request.get(base + '/execute/EventOrderBrowser_TASK_EDIT/records')
  ).json();
  expect(savedRows.records.map((row: { key: { SEQ: string } }) => row.key.SEQ)).toEqual(['1']);
});

test('XF110 batch BC stage veto blocks CHECK/UPDATE after terminal clearing; correction survives reload and saves', async ({
  page,
}) => {
  const f = batchGroupingFixture('EventGroups');
  f.header.scripts = [
    {
      id: 'before',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(${f.header.id}_COMMENT.value==='reject') ${f.header.id}_COMMENT.setError('phase veto');`,
    },
    {
      id: 'after',
      name: '',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `${f.header.id}_COMMENT.setError(false);if(${f.header.id}_COMMENT.value==='') ${f.header.id}_COMMENT.value='initial';`,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Event groups' } })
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
  expect(
    (
      await (
        await page.request.post(base + '/execute/' + f.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json()
    ).status,
  ).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(3);
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog).toContainText('phase veto');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toContainText('phase veto');
  await page.reload();
  await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('corrected');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog).not.toContainText('phase veto');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const listed = await (
    await page.request.get(base + '/execute/' + f.list.id + '/records?offset=0')
  ).json();
  expect(
    listed.records.every(
      (row: { values: Record<string, string | null> }) =>
        row.values[f.table.id + '.BATCH_ID'] !== null,
    ),
  ).toBe(true);
});

test('imported multi-event rule and held rule survive apply; read and update continuation dispatch once', async ({
  page,
}) => {
  const model = recordExecutionFixture('EventBrowser');
  model.table.scripts.push({
    id: 'shared-event',
    name: 'shared-event',
    event: 'AR,BU',
    phase: 'AR()',
    text: `var steps=(instance.getVariant('steps')||'')+(instance.getVariant('loaded')?'seen|':'new|');instance.setVariant('steps',steps);`,
    attributes: {},
  });
  model.table.scripts.push({
    id: 'scope-event',
    name: 'scope-event',
    event: 'BR',
    phase: '',
    text: '',
    attributes: { ReadScope: 'ROW' },
  });
  model.table.scripts.push({
    id: 'held-event',
    name: 'held-event',
    event: 'BU',
    phase: 'unknown-phase',
    text: "throw new Error('held event executed');",
    attributes: { Hold: 'T' },
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Event regression' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/' + model.form.id + '/records', {
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', LOCKED: 'initial', STATE: 'new' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByLabel('実行状態', { exact: true })).toHaveValue('read=1; checks=1');
  await dialog.getByLabel('件名', { exact: true }).fill('saved');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('単票から戻りました');
  const state = await (await page.request.get(base + '/application')).json();
  const scripts = state.definition.documents[0].tables[0].scripts;
  expect(scripts.find((rule: { id: string }) => rule.id === 'shared-event')).toMatchObject({
    event: 'AR,BU',
    phase: 'AR()',
  });
  expect(scripts.find((rule: { id: string }) => rule.id === 'held-event').attributes.Hold).toBe(
    'T',
  );
  await page.goto('/#/projects/' + project.id + '/modeler');
  await page
    .locator('.modeler-inspector')
    .getByRole('button', { name: /EventBrowser_Rows/ })
    .click();
  const held = page
    .locator('.modeler-inspector .script-definition')
    .filter({ hasText: 'held-event' });
  await held.locator('summary').click();
  await expect(held.getByRole('checkbox', { name: 'ルールを保留' })).toBeChecked();
  await held.getByRole('checkbox', { name: 'ルールを保留' }).uncheck();
  const target = page
    .locator('.modeler-inspector .script-definition')
    .filter({ hasText: 'scope-event' });
  await target.locator('summary').click();
  await target.getByRole('combobox', { name: '読込前ルールの対象' }).selectOption('QUERY');
  await page.getByRole('button', { name: '設計を保存' }).click();
  const changed = await (await page.request.get(base + '/application')).json();
  expect(
    changed.definition.documents[0].tables[0].scripts.find(
      (rule: { id: string }) => rule.id === 'held-event',
    ).attributes.Hold,
  ).toBe('F');
  expect(
    changed.definition.documents[0].tables[0].scripts.find(
      (rule: { id: string }) => rule.id === 'scope-event',
    ).attributes.ReadScope,
  ).toBe('QUERY');
});
