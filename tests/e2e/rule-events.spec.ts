import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { newField, newFunction, type ModelScript } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from '../fixtures/aggregate-numbering-delete';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { headerDetailFixture } from '../fixtures/header-detail';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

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
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of ['1', '2'])
    expect(
      (
        await page.request.post(base + '/execute/EventContextBrowser_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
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
  await settled(page);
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
  await reloadSettled(page);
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
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  for (const seq of ['1', '2'])
    expect(
      (
        await page.request.post(base + '/execute/EventOrderBrowser_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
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
  await settled(page);
  const first = page.getByRole('region', { name: '明細行 1' });
  const second = page.getByRole('region', { name: '明細行 2' });
  await expect(first.getByLabel('作業番号', { exact: true })).toHaveValue('2');
  await expect(first.getByLabel('作業名', { exact: true })).toHaveValue('read tail');
  await expect(second.getByLabel('作業番号', { exact: true })).toHaveValue('1');
  await expect(second.getByLabel('作業名', { exact: true })).toHaveValue('before 1');
  await first.getByRole('button', { name: '行を削除', exact: true }).click();
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  // The aggregate retains its own Session until SAVE; observe durable rows in a peer tab.
  const observer = { 'X-Xtea-Tab': crypto.randomUUID() };
  const storedRows = async () =>
    (
      await readRecords(page, base + '/execute/EventOrderBrowser_TASK_EDIT/records', {
        settle: true,
        headers: observer,
      })
    ).records;
  await settled(page);
  expect(await storedRows()).toHaveLength(2); // CHECK never deletes.
  await reloadSettled(page);
  await expect(first).toContainText('削除予定');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '20', DELETED: true, BOUND: true });
  // The completed run's follow-up requests settle before reading the stored rows.
  await settled(page);
  const savedRows = await storedRows();
  expect(savedRows.map((row: { key: { SEQ: string } }) => row.key.SEQ)).toEqual(['1']);
});

test('S02-B34-RV02 XF310: BU and previewed BC initialize optional references before CHECK/save, not stale calculations', async ({
  page,
}) => {
  const definition = headerDetailFixture('ReferenceCheckBrowser');
  const doc = definition.documents[0]!;
  const detail = doc.tables[1]!;
  const fn = doc.functions.find((item) => item.type === 'XF310')!;
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
    attributes: { Optional: 'T' },
  });
  const rule = (id: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event: 'BU,BC',
    phase,
    text,
    attributes: {},
  });
  // The launcher reopens the saved header. Exercise the edit from the old title
  // without applying its reference assertions to the new run's initial read.
  const active =
    "ReferenceCheckBrowser_PROJECT_TITLE.oldValue==='before' && ReferenceCheckBrowser_PROJECT_TITLE.value==='changed'";
  const old = "if(second_TITLE.oldValue!=='before') throw Error('reset oldValue');";
  fn.details[0]!.scripts.push(
    rule(
      'clear-entry',
      'BR()',
      `if(${active}) {if(!project_TITLE.isNull() || !second_TITLE.isNull()) throw Error('stale reference before BR');${old}}`,
    ),
    rule(
      'missing',
      'BR(second)',
      `if(${active}) {if(project_TITLE.value!=='before' || !second_TITLE.isNull()) throw Error('reference order/reset');ReferenceCheckBrowser_TASK_OWNER.value='missing';}`,
    ),
    rule('skip-missing', 'AR(second)', `if(${active}) throw Error('miss dispatched AR(alias)');`),
    rule(
      'calculate',
      'AR()',
      `if(${active}) {${old}if(!second_TITLE.isNull() || instance.getFieldObjectByID('second','TITLE')!==second_TITLE) throw Error('stale reference after miss');ReferenceCheckBrowser_TASK_COST.value=second_TITLE.isNull()?7:99;ReferenceCheckBrowser_TASK_OWNER.value='A';}`,
    ),
    rule(
      'summary',
      'AS()',
      `if(${active} && (!second_TITLE.isNull() || ReferenceCheckBrowser_TASK_COST.value!==7)) throw Error('stale summary calculation');`,
    ),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Reference entry reset' } })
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
      await page.request.post(base + '/execute/ReferenceCheckBrowser_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/ReferenceCheckBrowser_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row' },
        },
      })
    ).ok(),
  ).toBe(true);
  const observer = { 'X-Xtea-Tab': crypto.randomUUID() };
  const storedRows = async (settle = false) =>
    (
      await readRecords(page, base + '/execute/ReferenceCheckBrowser_TASK_EDIT/records', {
        settle,
        headers: observer,
      })
    ).records;
  const baseline = await storedRows();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(fn.id) }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + fn.id + '/start'),
  );
  await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  const run = await (await started).json();
  await settled(page);
  const first = page.getByRole('region', { name: '明細行 1', exact: true });
  await expect(first.getByLabel('作業名', { exact: true })).toHaveValue('before row');
  await page.getByRole('button', { name: '行を追加', exact: true }).click();
  const added = page.getByRole('region', { name: '明細行 2', exact: true });
  await added.getByLabel('作業番号', { exact: true }).fill('2');
  await added.getByLabel('作業名', { exact: true }).fill('new');
  await added.getByRole('button', { name: '行の初期値・候補を確認', exact: true }).click();
  await expect
    .poll(async () => {
      const state = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
      return Object.values(state.pending?.dialog.previews ?? {}).some((row: unknown) => {
        const values = (row as { values: Record<string, string> }).values;
        return (
          values['ReferenceCheckBrowser_TASK.SEQ'] === '2' && values['second.TITLE'] === 'before'
        );
      });
    })
    .toBe(true);
  await page.getByLabel('プロジェクト名', { exact: true }).fill('changed');
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  await expect(first.getByLabel('費用', { exact: true })).toHaveValue('7.00');
  // Current-row CHECK offers normalized scale; the staged new preview keeps its setter text.
  await expect(added.getByLabel('費用', { exact: true })).toHaveValue('7');
  expect(await storedRows(true)).toEqual(baseline);
  await reloadSettled(page);
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue('changed');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status, done.error).toBe('completed');
  // The completed run's follow-up requests settle before reading the stored rows.
  await settled(page);
  const saved = await storedRows(true);
  expect(saved).toHaveLength(2);
  expect(
    saved.map(
      (row: { values: Record<string, string> }) => row.values['ReferenceCheckBrowser_TASK.COST'],
    ),
  ).toEqual(['7.00', '7.00']);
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
  await reloadSettled(page);
  await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('corrected');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog).not.toContainText('phase veto');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const listed = await readRecords(page, base + '/execute/' + f.list.id + '/records?offset=0', {
    settle: true,
  });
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
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', LOCKED: 'initial', STATE: 'new' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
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

for (const missing of [false, true])
  test(`S02 header DELETE ${missing ? 'reference miss retention' : 'found references'}: veto/correction, ordered references and table/function wildcard targets survive BD/AD waits and reload without replay`, async ({
    page,
  }) => {
    const f = aggregateNumberingDeleteFixture();
    f.line.references.push({
      ...structuredClone(f.line.references[0]!),
      id: 'second',
      alias: 'second',
    });
    f.aggregate.details[0]!.columns.push({
      source: 'second.TITLE',
      caption: 'Second',
      options: '',
      visible: true,
    });
    const rule = (
      id: string,
      event: string,
      phase: string,
      text: string,
      hold = '',
    ): ModelScript => ({
      id,
      name: id,
      event,
      phase,
      text,
      attributes: hold ? { Hold: hold } : {},
    });
    const log = (value: string) =>
      `instance.setVariant('log',(instance.getVariant('log')||'')+${value}+'|');`;
    const bound =
      "if(instance.getFieldObjectByID('Entries','POS')!==Entries_POS || instance.getFieldObjectByID('Documents','TITLE')!==Documents_TITLE || !instance.getFieldObjectByID('parent','TITLE') || instance.getFieldObjectByID('second','TITLE')!==second_TITLE) throw Error('lost DELETE binding');if(second_TITLE.value!=='original') throw Error('reference miss lost retained value');";
    const phases = ['BR()', 'BR(parent)', 'AR(parent)', 'BR(second)', 'AR(second)', 'AR()'];
    for (const [i, phase] of phases.entries()) {
      f.line.scripts.push(
        rule(
          'table-' + i,
          'BD',
          phase,
          bound +
            log(`'t${i}:'+Entries_POS.value`) +
            (i === 0
              ? "if(Entries_TEXT.value==='reject') Entries_TEXT.setError('delete phase veto');"
              : i === 5
                ? 'Entries_TEXT.setError(false);'
                : '') +
            (missing && phase === 'BR(second)' ? "Entries_AREA.value='missing';" : '') +
            (missing && phase === 'AR()' ? "Entries_AREA.value='north';" : '') +
            (phase.startsWith('AR(') && phase !== 'AR()'
              ? `if(${phase === 'AR(parent)' ? 'parent' : 'second'}_TITLE.value!=='original') throw Error('wrong reference');`
              : ''),
        ),
      );
      f.aggregate.details[0]!.scripts.push(
        rule('detail-' + i, 'BD', phase, bound + log(`'f${i}:'+Entries_POS.value`)),
      );
    }
    f.aggregate.details[0]!.scripts.push(
      rule('after-detail', 'AD', 'wild', bound + log("'dAD:'+Entries_POS.value")),
      rule('held-detail', 'BD', 'unsupported-held', "throw Error('held detail');", 'T'),
    );
    f.header.scripts.push(
      rule('summary-table', 'BD', 'AS()', bound + log("'tAS:'+Entries_POS.value")),
      rule('wild-table', 'BD', 'unknown-native-target', bound + log("'tBD'")),
      rule('after-table', 'AD', 'wild', bound + log("'tAD'")),
    );
    f.aggregate.scripts.push(
      rule('reset', 'BU', 'AS()', "instance.setVariant('log','');"),
      rule('summary-function', 'BD', 'AS()', bound + log("'fAS:'+Entries_POS.value")),
      rule('held-header', 'BD,AD', 'unsupported-held', "throw Error('held header');", 'T'),
      rule(
        'before-header',
        'BD',
        'unknown-native-target',
        bound +
          log("'fBD'") +
          "var option=session.getOptionDialog();option.addOption('Continue');option.request('BD event wait');",
      ),
      rule(
        'after-header',
        'AD',
        'wild',
        bound +
          log("'fAD'") +
          "session.executeFunction('DeleteChild',null);" +
          bound +
          log("'returned'") +
          "instance.returnMap.put('LOG',instance.getVariant('log'));",
      ),
    );
    const child = newFunction('DeleteChild', f.header, 'XF000');
    child.scripts = [
      rule(
        'wait',
        'execute',
        '',
        "var option=session.getOptionDialog();option.addOption('Continue');option.request('AD child event wait');",
      ),
    ];
    f.document.functions.push(child);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'S02 header DELETE events' } })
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
        await page.request.post(base + '/execute/HeaderEdit/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ...f.key, TITLE: 'original' } },
        })
      ).ok(),
    ).toBe(true);
    for (const text of ['reject', 'two'])
      expect(
        (
          await page.request.post(base + '/execute/LineEdit/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { ...f.rowLinks(f.key), TEXT: text } },
          })
        ).ok(),
      ).toBe(true);
    const raw = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          tables: f.document.tables.map((table) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
          ),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: /採番と見出し削除.*Aggregate/ }).click();
    await page.getByRole('button', { name: 'north / A / original', exact: true }).click();
    const editor = page.locator('.aggregate-editor');
    const first = editor.getByRole('region', { name: '明細行 1', exact: true });
    const before = raw();
    await first.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('delete phase veto');
    expect(raw()).toEqual(before);
    await reloadSettled(page);
    await first.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    await first.getByLabel('明細名', { exact: true }).fill('corrected');
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(editor.locator('.notice[role="alert"]')).toContainText('まだ保存');
    expect(raw()).toEqual(before); // CHECK does not write or run AD.
    for (const row of await editor.getByRole('region').all())
      await row.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
    expect(raw()).toEqual(before);
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    const response = (choice: number) =>
      page.waitForResponse(
        (r) =>
          r.request().method() === 'POST' &&
          /\/runs\/[^/]+\/reply$/.test(r.url()) &&
          r.request().postDataJSON().choice === choice,
      );
    const bdReply = response(0);
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    const bd = await (await bdReply).json();
    await settled(page);
    await expect(page.getByRole('dialog', { name: 'BD event wait', exact: true })).toBeVisible();
    await reloadSettled(page);
    const adReply = response(0);
    await page
      .getByRole('dialog', { name: 'BD event wait', exact: true })
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
    const ad = await (await adReply).json();
    expect(
      await (
        await page.request.post(base + '/execute/runs/' + bd.id + '/reply', {
          data: { stepId: bd.pending.stepId, choice: 0, values: {}, cancel: false },
        })
      ).json(),
    ).toEqual(ad);
    await expect(
      page.getByRole('dialog', { name: 'AD child event wait', exact: true }),
    ).toBeVisible();
    await reloadSettled(page);
    const doneReply = response(0);
    await page
      .getByRole('dialog', { name: 'AD child event wait', exact: true })
      .getByRole('button', { name: 'Continue', exact: true })
      .click();
    const done = await (await doneReply).json();
    await expect(editor).toHaveCount(0);
    const rowLog = (n: number) =>
      phases
        .flatMap((phase, i) =>
          missing && phase === 'AR(second)' ? [] : [`t${i}:${n}`, `f${i}:${n}`],
        )
        .concat([`tAS:${n}`, `fAS:${n}`]);
    const expected =
      [
        ...rowLog(1),
        ...rowLog(2),
        'dAD:1',
        'dAD:2',
        'tAS:2',
        'tBD',
        'fAS:2',
        'fBD',
        'tAD',
        'fAD',
        'returned',
      ].join('|') + '|';
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '30', LOG: expected });
    expect(
      await (
        await page.request.post(base + '/execute/runs/' + ad.id + '/reply', {
          data: { stepId: ad.pending.stepId, choice: 0, values: {}, cancel: false },
        })
      ).json(),
    ).toEqual(done);
    expect(raw().tables).toEqual([[], []]);
    expect(raw().history.length - before.history.length).toBe(3);
  });
