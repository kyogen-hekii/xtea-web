import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { headerDetailFixture } from '../fixtures/header-detail';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { readFileSync } from 'node:fs';
import { reloadSettled, settled, startAndSettle } from './support/settle';

test('XF110 list, detail and batch controls render native state and survive rejection/reload/correction', async ({
  page,
}) => {
  const f = batchGroupingFixture('Controls110Browser');
  delete f.batch.attributes.BatchRecordFunction;
  f.batch.scripts = [
    {
      id: 'read-color',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_NOTE.setColor('magenta');`,
    },
    {
      id: 'controls',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      ${f.table.id}_NOTE.setEnabled(${f.table.id}_ID.value!==1);
      ${f.table.id}_NOTE.setColor(${f.table.id}_ID.value===1?'orange':'green');
      ${f.table.id}_NOTE.setValueList(${f.table.id}_COUNT.value===10?null:['row'+${f.table.id}_ID.value,'accepted']);
      if(${f.table.id}_COUNT.value===8) { ${f.table.id}_COUNT.setWarning('数量を確認してください');${f.table.id}_COUNT.setWarning('数量を確認してください'); }
    `,
    },
  ];
  f.header.scripts = [
    {
      id: 'batch-control',
      name: '',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `
    if(${f.header.id}_COMMENT.value==='') ${f.header.id}_COMMENT.value='old';
    ${f.header.id}_COMMENT.setColor('blue');
    ${f.header.id}_COMMENT.setValueList(${f.header.id}_COMMENT.value==='trigger'?['fresh']:['old','trigger','fresh']);
  `,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'XF110 controls' } })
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
      await page.request.post(base + '/execute/' + f.seed.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((r) => r.url().endsWith('/' + f.batch.id + '/start'));
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const run = await (await started).json();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.locator('td span').filter({ hasText: 'row2' })).toHaveCSS(
    'color',
    'rgb(255, 0, 255)',
  );
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  const locked = dialog.getByLabel('2行 説明', { exact: true });
  const editable = dialog.getByLabel('1行 説明', { exact: true });
  const comment = dialog.getByLabel('バッチ バッチ説明', { exact: true });
  await expect(locked).toBeDisabled();
  await expect(locked).toHaveCSS('color', 'rgb(178, 140, 0)');
  await expect(editable).toBeEnabled();
  await expect(editable).toHaveCSS('color', 'rgb(0, 178, 0)');
  await expect(comment).toHaveCSS('color', 'rgb(0, 0, 255)');
  // Empty batch getWarning() has a script prefix, never a rendered warning.
  await expect(dialog.locator('.field-warning')).toHaveCount(0);
  const held = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  const row = held.pending.dialog.rows[1];
  const forged = await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
    data: {
      stepId: held.pending.stepId,
      cancel: false,
      values: {},
      action: 'batchEdit',
      edits: [
        { key: row.key, revision: row.revision, values: { [f.table.id + '.NOTE']: 'forged' } },
      ],
    },
  });
  expect(forged.status()).toBe(422);
  await comment.selectOption({ label: 'trigger' });
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog.getByRole('alert').filter({ hasText: 'バッチ候補' })).toBeVisible();
  await expect(comment.locator('option')).toContainText(['選択してください', 'fresh']);
  await reloadSettled(page);
  await expect(locked).toBeDisabled();
  await expect(comment.locator('option')).toContainText(['選択してください', 'fresh']);
  await comment.selectOption({ label: 'fresh' });
  await dialog.getByLabel('1行 数量', { exact: true }).fill('8');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog.locator('.field-warning[role="status"]')).toHaveText(
    '数量を確認してください',
  );
  await expect(dialog.getByLabel('1行 数量', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await dialog.getByLabel('1行 数量', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
  await expect(dialog.locator('.field-warning')).toHaveCount(0);
  await expect(editable).toHaveJSProperty('tagName', 'TEXTAREA');
  await editable.fill('free after clear');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/record', {
      data: { TENANT: '2026', ID: '2' },
    })
  ).json();
  expect(saved.values[f.table.id + '.NOTE']).toBe('free after clear');
});

test('S04-RV-02/04: XF200 [] restores scalar input and flag-only errors render, clear and retry', async ({
  page,
}) => {
  const f = recordExecutionFixture('ReviewRecord');
  f.table.scripts = [
    {
      id: 'controls',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_STATE.setValueList([]);${f.table.id}_TITLE.setError(${f.table.id}_TITLE.value==='flag');`,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'review record controls' } })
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
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: 'A', TITLE: 'before', STATE: 'old' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.form.name });
  const state = dialog.getByLabel('状態', { exact: true });
  const title = dialog.getByLabel('件名', { exact: true });
  await expect(state).toHaveJSProperty('tagName', 'TEXTAREA');
  await state.fill('free');
  await title.fill('flag');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  const fieldStatus = dialog.locator('[id="field-status-' + f.table.id + '.TITLE"]');
  await expect(fieldStatus.getByRole('alert')).toHaveText('入力を確認してください。');
  await expect(title).toHaveAttribute('aria-describedby', 'field-status-' + f.table.id + '.TITLE');
  await reloadSettled(page);
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await title.fill('corrected');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(title).toHaveAttribute('aria-invalid', 'false');
  await expect(fieldStatus).toHaveCount(0);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const savedResponse = await page.request.post(base + '/execute/' + f.form.id + '/record', {
    data: { ID: 'A' },
  });
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  expect((await savedResponse.json()).values[f.table.id + '.STATE']).toBe('free');
});

test('S04-RV-02: XF310 [] restores header and detail scalar inputs and permits saving nonempty values', async ({
  page,
}) => {
  const prefix = 'ReviewEmpty310';
  const definition = headerDetailFixture(prefix);
  const fn = definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!;
  fn.scripts = [
    {
      id: 'header-clear',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `${prefix}_PROJECT_TITLE.setValueList([]);`,
    },
  ];
  fn.details[0]!.scripts = ['BU', 'BC'].map((event) => ({
    id: event + 'clear',
    name: '',
    event,
    phase: 'AR()',
    attributes: {},
    text: `${prefix}_TASK_LABEL.setValueList([]);`,
  }));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'review aggregate controls' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: prefix },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(fn.id) }).click();
  await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  await settled(page);
  const title = page.getByLabel('プロジェクト名', { exact: true });
  const existing = page
    .getByRole('region', { name: '明細行 1' })
    .getByLabel('作業名', { exact: true });
  await expect(title).toHaveJSProperty('tagName', 'INPUT');
  await expect(existing).toHaveJSProperty('tagName', 'INPUT');
  await title.fill('free header');
  await existing.fill('free existing');
  await page.getByRole('button', { name: '行を追加', exact: true }).click();
  const added = page.getByRole('region', { name: '明細行 2' });
  await added.getByLabel('作業番号', { exact: true }).fill('2');
  await added.getByLabel('作業名', { exact: true }).fill('free new');
  await expect(added.getByLabel('作業名', { exact: true })).toHaveJSProperty('tagName', 'INPUT');
  const restarted = page.waitForResponse((r) => r.url().endsWith('/' + fn.id + '/start'));
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  expect((await restarted).ok()).toBe(true);
  for (const [seq, label] of [
    ['1', 'free existing'],
    ['2', 'free new'],
  ]) {
    const response = await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/record', {
      // The newly opened aggregate owns the original Session; observe only committed state.
      headers: { 'X-Xtea-Tab': crypto.randomUUID() },
      data: { YEAR: '2026', OWNER: 'A', SEQ: seq },
    });
    expect(response.ok(), await response.text()).toBe(true);
    expect((await response.json()).values[prefix + '_TASK.LABEL']).toBe(label);
  }
});

test('imported bundled definition uses the same dynamic state and accessible warnings/errors', async ({
  page,
}) => {
  const definition = JSON.parse(
    readFileSync(new URL('../../examples/record-call.json', import.meta.url), 'utf8'),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '読込済み定義' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'RecordCall' },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'メモを確認して保存' });
  await expect(dialog.getByLabel('管理値', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('状態', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(dialog.getByLabel('状態', { exact: true }).locator('option')).toContainText([
    '選択してください',
    '下書き',
    '確認済み',
  ]);
  await dialog.getByLabel('件名', { exact: true }).fill('NG');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(
    dialog.locator('[role="status"]').filter({ hasText: '内容を確認して保存' }),
  ).toBeVisible();
  await expect(
    dialog.locator('[role="alert"]').filter({ hasText: '件名がNG' }).first(),
  ).toBeVisible();
});

test('batch header and row rule controls disable real inputs and guard forged aggregate writes', async ({
  page,
}) => {
  const prefix = 'BatchBrowser';
  const definition = headerDetailFixture(prefix);
  const batch = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  batch.scripts.push({
    id: 'header-rule',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `${prefix}_PROJECT_TITLE.setEnabled(false); ${prefix}_PROJECT_TITLE.setColor('red');`,
  });
  batch.details[0]!.scripts.push({
    id: 'row-rule',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `var seen=instance.getVariant('seen'+${prefix}_TASK_SEQ.value);
      if(seen) throw new Error('batch read replayed');
      instance.setVariant('seen'+${prefix}_TASK_SEQ.value,true);
      ${prefix}_TASK_LABEL.setEnabled(false); ${prefix}_TASK_LABEL.setColor('blue'); ${prefix}_TASK_LABEL.setWarning('行は編集できません');`,
  });
  batch.details[0]!.scripts.push({
    id: 'new-row-rule',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `${prefix}_TASK_LABEL.setValue('generated'); ${prefix}_TASK_LABEL.setEnabled(false); ${prefix}_TASK_LABEL.setColor('green');
      ${prefix}_TASK_LABEL.setWarning('新規行は編集できません');
      ${prefix}_TASK_COST.setValueList(['1.25', '2.50']);`,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一括状態' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: prefix },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'initial' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'original' },
        },
      })
    ).ok(),
  ).toBe(true);
  const offer = await (
    await page.request.post(base + '/execute/' + batch.id + '/aggregate', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  const aggregate = base + '/execute/' + batch.id + '/aggregate';
  const owner = { 'X-Xtea-Aggregate-Owner': offer.frameId };
  const forged = await page.request.put(aggregate, {
    headers: { ...owner, 'X-Xtea-Aggregate-Attempt': crypto.randomUUID() },
    data: {
      definitionRevision: 1,
      key: offer.header.key,
      revision: offer.revision,
      offerRevision: offer.offerRevision,
      header: {},
      rows: [
        {
          operation: 'update',
          key: offer.rows[0].key,
          revision: offer.rows[0].revision,
          values: { LABEL: 'forged' },
        },
      ],
    },
  });
  expect(forged.status(), await forged.text()).toBe(422);
  const closed = await page.request.post(aggregate + '/close', { headers: owner, data: {} });
  expect(closed.ok(), await closed.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(batch.id) }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + batch.id + '/start'),
  );
  await page.getByRole('button', { name: /2026 \/ A \/ initial/ }).click();
  const run = await (await started).json();
  await settled(page);
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toBeDisabled();
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveCSS(
    'color',
    'rgb(255, 0, 0)',
  );
  const row = page.getByRole('region', { name: '明細行 1' });
  await expect(row.getByLabel('作業名', { exact: true })).toBeDisabled();
  await expect(row.getByLabel('作業名', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(row.locator('[role="status"]')).toContainText('行は編集できません');
  const previewResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/runs/' + run.id + '/reply') &&
      response.request().postDataJSON()?.action === 'aggregateRow',
  );
  await expect(page.getByRole('button', { name: '行を追加（未対応）', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: '行を追加', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '行を追加', exact: true }).click();
  const preview = await previewResponse;
  expect(preview.ok(), await preview.text()).toBe(true);
  const created = page.getByRole('region', { name: '明細行 2' });
  await expect(created.getByLabel('作業名', { exact: true })).toBeDisabled();
  await expect(created.getByLabel('作業名', { exact: true })).toHaveValue('generated');
  await expect(created.getByLabel('作業名', { exact: true })).toHaveCSS('color', 'rgb(0, 178, 0)');
  await expect(created.locator('[role="status"]')).toContainText('新規行は編集できません');
  await expect(created.getByLabel('費用', { exact: true }).locator('option')).toContainText([
    '選択してください',
    '1.25',
    '2.50',
  ]);
  await reloadSettled(page);
  // Restore the same retained invocation; do not reread rules or replace its new-row scope.
  await expect(
    page.getByRole('region', { name: '明細行 1' }).getByLabel('作業名', { exact: true }),
  ).toBeDisabled();
  await expect(created.getByLabel('作業名', { exact: true })).toHaveValue('generated');
  await expect(created.getByLabel('作業名', { exact: true })).toBeDisabled();
});

test('batch save rechecks BU after edits and shows rule errors before a successful correction', async ({
  page,
}) => {
  const prefix = 'RetryBrowser';
  const definition = headerDetailFixture(prefix);
  const batch = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  batch.details[0]!.scripts.push({
    id: 'reoffer',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `var fresh=${prefix}_TASK_COST.value === 1.25;
      ${prefix}_TASK_LABEL.setValueList(fresh ? ['fresh'] : ['old']);
      if(fresh && ${prefix}_TASK_LABEL.value !== 'fresh')
        ${prefix}_TASK_COST.setError('新しい作業名を選んでください');`,
  });
  batch.scripts.push({
    id: 'recheck',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_PROJECT_TITLE.value === 'NG')
      ${prefix}_PROJECT_TITLE.setError('見出しはNGにできません');`,
  });
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: '再検査' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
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
        data: { revision: 1, documentId: prefix },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'initial' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            YEAR: '2026',
            OWNER: 'A',
            SEQ: '1',
            LABEL: 'old',
            COST: '3.00',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(batch.id) }).click();
  await page.getByRole('button', { name: /2026 \/ A \/ initial/ }).click();
  const title = page.getByLabel('プロジェクト名', { exact: true });
  await title.fill('NG');
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(
    page.locator('.field-error').filter({ hasText: '見出しはNGにできません' }),
  ).toBeVisible();
  await title.fill('corrected');
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  await expect(title).toHaveValue('corrected');
  const row = page.getByRole('region', { name: '明細行 1' });
  await expect(row.getByLabel('作業名', { exact: true }).locator('option')).toContainText([
    '選択してください',
    'old',
  ]);
  await row.getByLabel('費用', { exact: true }).fill('1.25');
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(
    page.locator('.field-error').filter({ hasText: '新しい作業名を選んでください' }),
  ).toBeVisible();
  await expect(row.getByLabel('作業名', { exact: true }).locator('option')).toContainText([
    '選択してください',
    'fresh',
  ]);
  await row.getByLabel('作業名', { exact: true }).selectOption({ label: 'fresh' });
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
});

test('batch retry accepts an already edited field after BU disables it, but rejects new tampering', async ({
  page,
}) => {
  const prefix = 'LockedRetryBrowser';
  const definition = headerDetailFixture(prefix);
  const batch = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  batch.details[0]!.scripts.push({
    id: 'lock-after-edit',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_TASK_COST.value === 1.25) {
      ${prefix}_TASK_LABEL.setEnabled(false);
      ${prefix}_TASK_COST.setError('費用を訂正してください');
    }`,
  });
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: '無効化後の再試行' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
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
        data: { revision: 1, documentId: prefix },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'initial' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            YEAR: '2026',
            OWNER: 'A',
            SEQ: '1',
            LABEL: 'original',
            COST: '3.00',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(batch.id) }).click();
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + batch.id + '/start'),
  );
  await page.getByRole('button', { name: /2026 \/ A \/ initial/ }).click();
  const run = await (await started).json();
  const row = page.getByRole('region', { name: '明細行 1' });
  const label = row.getByLabel('作業名', { exact: true });
  await label.fill('accepted');
  await row.getByLabel('費用', { exact: true }).fill('1.25');
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(
    page.locator('.field-error').filter({ hasText: '費用を訂正してください' }),
  ).toBeVisible();
  await expect(label).toBeDisabled();
  await expect(label).toHaveValue('accepted');
  const held = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  const aggregate = structuredClone(held.pending.dialog.input);
  aggregate.rows[0].values.LABEL = 'forged';
  const tampered = await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
    data: { stepId: held.pending.stepId, action: 'save', aggregate, values: {} },
  });
  expect(tampered.status()).toBe(200);
  const rejected = await tampered.json();
  expect(rejected.status).toBe('waiting');
  expect(rejected.pending.dialog.message).toContain('変更できない');
  expect(rejected.pending.dialog.snapshot.rows[0].values[prefix + '_TASK.LABEL']).toBe('accepted');
  expect(rejected.pending.dialog.input.rows[0].values.LABEL).toBe('accepted');
  // Synchronize the browser with the new step produced by the direct API reply.
  await reloadSettled(page);
  await expect(label).toBeDisabled();
  await expect(label).toHaveValue('accepted');
  await row.getByLabel('費用', { exact: true }).fill('2.50');
  // R20 ordinary success opens a new retained invocation. Do not race that
  // asynchronous read with the legacy aggregate inspection endpoint.
  const restarted = page.waitForResponse((response) =>
    response.url().endsWith('/' + batch.id + '/start'),
  );
  await page.getByRole('button', { name: 'まとめて保存' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  expect((await restarted).ok()).toBe(true);
  // The ordinary aggregate owner opens a new retained invocation after SAVE.
  // Close that unsaved baseline before an independent runtime read (otherwise 409).
  await page.getByRole('button', { name: '処理を中止', exact: true }).click();
  await expect(page.getByRole('button', { name: /2026 \/ A \/ initial/ })).toBeVisible();
  const savedResponse = await page.request.post(base + '/execute/' + batch.id + '/aggregate', {
    data: { TENANT: '2026', CODE: 'A' },
  });
  expect(savedResponse.ok()).toBe(true);
  const saved = await savedResponse.json();
  expect(saved.rows[0].values[prefix + '_TASK.LABEL']).toBe('accepted');
});

test('renamed Web definition keeps rule controls across reload and rejects forged disabled/candidate input', async ({
  page,
}) => {
  const model = recordExecutionFixture('FieldStateBrowser');
  const rule = model.table.scripts.find(
    (script) => script.event === 'BU' && script.phase === 'BR()',
  )!;
  rule.text += ` ${model.table.id}_STATE.setColor('orange'); ${model.table.id}_STATE.setEnabled(false);
    ${model.table.id}_STATE.setWarning('変更できません');
    ${model.table.id}_TITLE.setColor('green');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '項目状態' } })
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
        data: { definitionRevision: 1, values: { ID: 'A', TITLE: 'before', STATE: 'new' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + model.root.id + '/start'),
  );
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const execution = await (await started).json();
  const dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  const state = dialog.getByLabel('状態', { exact: true });
  await expect(state).toBeDisabled();
  await expect(state).toHaveCSS('color', 'rgb(178, 140, 0)');
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveCSS('color', 'rgb(0, 178, 0)');
  const source = model.table.id + '.STATE';
  const forged = await page.request.post(base + '/execute/runs/' + execution.id + '/reply', {
    data: {
      stepId: execution.pending.stepId,
      cancel: false,
      action: 'save',
      values: { [source]: 'forged' },
    },
  });
  expect(forged.status()).toBe(422);
  await reloadSettled(page);
  await expect(
    page.getByRole('dialog', { name: model.form.name }).getByLabel('状態', { exact: true }),
  ).toHaveValue('v:0');
  expect(
    (await (await page.request.get(base + '/execute/runs/' + execution.id)).json()).pending.dialog
      .controls[source],
  ).toMatchObject({ enabled: false, color: 'orange' });
  const restored = page.getByRole('dialog', { name: model.form.name });
  await restored.getByLabel('件名', { exact: true }).fill('reject');
  await restored.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(
    restored.locator('[role="status"]').filter({ hasText: '変更できません' }),
  ).toBeVisible();
  await expect(
    restored.getByRole('alert').filter({ hasText: 'この件名は登録できません' }).first(),
  ).toBeVisible();
});
