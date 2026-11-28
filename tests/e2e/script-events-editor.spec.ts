import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/runtime-test';
import { readFile } from 'node:fs/promises';
import { batchFixture } from '../fixtures/batch-list';
import { chooseFiles, reloadSettled } from './support/settle';

async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
}
async function apply(page: Page) {
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page).toHaveURL(/\/run$/);
}
async function nativeProject(page: Page) {
  const xml = `<System Name="Script events"><Table ID="T" Name="Rows"><Field ID="ID" Name="ID" Type="CHAR" Size="8" Nullable="F"/><Field ID="TITLE" Name="Title" Size="200"/><Key Type="PK" Fields="ID"/>
    <Refer ToTable="T" TableAlias="z" WithKeyFields="ID" ToKeyFields="ID" Fields="TITLE" Optional="T" Order="0010"/><Refer ToTable="T" TableAlias="a" WithKeyFields="ID" ToKeyFields="ID" Fields="TITLE" Optional="T" Order="0020"/>
    <Script Name="native two" Order="2" EventP="AR" EventR="AR()" Text="T_TITLE.value+='|two';" Mystery="two"/>
    <Script Name="native ten" Order="10" EventP="AR" EventR="AR()" Text="T_TITLE.value+='|ten';" Mystery="ten"/>
    <Script Name="held invalid" Order="30" EventP="AR,BU" EventR="future-phase" Hold="T" Mystery="held" Text="throw Error('held executed');"/>
    </Table><Function ID="FORM" Name="Form" Type="XF200" PrimaryTable="T"><Field DataSource="T.ID"/><Field DataSource="T.TITLE"/><Script Name="read z" Order="0010" EventP="AR" EventR="AR(z)" Text="if(z_TITLE.value==='start') T_TITLE.value+='|z';"/><Script Name="read a" Order="0020" EventP="AR" EventR="AR(a)" Text="if(a_TITLE.value==='start') T_TITLE.value+='|a';"/></Function>
    <Function ID="HEADER" Name="Header" Type="XF300" HeaderTable="T"><Field DataSource="T.ID"/><Field DataSource="T.TITLE"/><Detail Table="T" Caption="Rows"><Column DataSource="T.ID"/><Script Name="detail native" EventP="AR" EventR="BR(z)" Future="detail" Text="// original detail"/></Detail><Script Name="summary" EventP="AR" EventR="AS()" Future="summary" Text="// original summary"/></Function>
    <Function ID="REPORT" Name="Report" Type="XF390" HeaderTable="T"><Detail Table="T" Caption="Report rows"><Script Name="report detail" EventP="AR" EventR="AR()" Future="report" Text="// report detail"/></Detail></Function></System>`;
  const response = await page.request.post('/api/imports', {
    data: {
      name: 'Native script editing',
      files: [{ name: 'events.xeaf', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(response.ok()).toBe(true);
  const { project } = await response.json();
  const base = '/api/projects/' + project.id;
  const state = await (await page.request.get(base + '/application')).json();
  return { id: project.id as string, base, state };
}

test('new UI definition: add, edit and reorder unsaved same-event scripts; preview, export/import, save/reload/apply match runtime log', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('New ordered scripts');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('Events');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.locator('.field-definition').last().locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('Log');
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
  for (const name of ['one', 'two']) {
    await page.getByRole('button', { name: 'ルールを追加', exact: true }).click();
    const panel = page.locator('.script-definition').last();
    await panel.locator('summary').click();
    await panel.getByRole('textbox', { name: 'ルール名', exact: true }).fill(name);
    await panel.getByRole('textbox', { name: 'ルールのイベント', exact: true }).fill('BC');
    await panel.getByRole('textbox', { name: 'ルールの実行段階', exact: true }).fill('BR()');
    await panel
      .getByRole('textbox', { name: 'スクリプト', exact: true })
      .fill(`TABLE_1_FIELD_2.value+='|${name}'; // 日本語 😀`);
  }
  const two = page
    .locator('.script-definition')
    .filter({ has: page.locator('summary', { hasText: /^two/ }) });
  const id = await two.getAttribute('data-script-id');
  await two
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill("TABLE_1_FIELD_2.value+='|edited two'; // 日本語 😀");
  await two.getByRole('button', { name: 'ルールを上へ', exact: true }).click();
  await expect(page.locator('.script-definition').first()).toHaveAttribute('data-script-id', id!);
  await expect(two.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    "TABLE_1_FIELD_2.value+='|edited two'; // 日本語 😀",
  );
  // RV-02: primary/reference-terminal/exact-empty must be previewed in dispatch order.
  for (const [name, phase] of [
    ['terminal', 'AR()'],
    ['empty', ''],
  ]) {
    await page.getByRole('button', { name: 'ルールを追加', exact: true }).click();
    const panel = page.locator('.script-definition').last();
    await panel.locator('summary').click();
    await panel.getByRole('textbox', { name: 'ルール名', exact: true }).fill(name!);
    await panel.getByRole('textbox', { name: 'ルールのイベント', exact: true }).fill('BC');
    await panel.getByRole('textbox', { name: 'ルールの実行段階', exact: true }).fill(phase!);
    await panel
      .getByRole('textbox', { name: 'スクリプト', exact: true })
      .fill(`TABLE_1_FIELD_2.value+='|${name}';`);
  }
  const preview = page.locator('.script-event-plan');
  await preview.locator('summary').click();
  await expect(preview.locator(':scope > ol > li > code').filter({ hasText: /^BC \// })).toHaveText(
    ['BC / BR()', 'BC / AR()', 'BC / 空段階'],
  );
  const phase = preview
    .locator('li')
    .filter({ has: page.locator('code', { hasText: /^BC \/ BR\(\)$/ }) })
    .first();
  await expect(phase.locator('ol > li')).toHaveText([/edited two|two/, /one/]);
  // Invalid JSON import does not replace unsaved code or order.
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect(two.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    "TABLE_1_FIELD_2.value+='|edited two'; // 日本語 😀",
  );
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
  const download = await downloadEvent;
  const exported = await readFile((await download.path())!, 'utf8');
  const json = JSON.parse(exported);
  expect(
    json.documents[0].functions[0].scripts.map((script: { name: string }) => script.name),
  ).toEqual(['two', 'one', 'terminal', 'empty']);
  await save(page);
  await reloadSettled(page);
  await page.getByRole('button', { name: /FUNCTION_1.*XF200/ }).click();
  const reloaded = page.locator('[data-script-id="' + id + '"]');
  await reloaded.locator('summary').click();
  await expect(reloaded.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    "TABLE_1_FIELD_2.value+='|edited two'; // 日本語 😀",
  );
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'exported.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exported),
  });
  await save(page);
  await apply(page);
  await page.getByRole('button', { name: /FUNCTION_1.*XF200/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  await page.getByLabel('識別子', { exact: true }).fill('A');
  await page.getByLabel('Log', { exact: true }).fill('start');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(
    page.getByRole('cell', { name: 'start|edited two|one|terminal|empty', exact: true }),
  ).toBeVisible();
});

test('native table: string order, Hold retains exact attributes, release diagnostics, reordered runtime and conflict preserves draft', async ({
  page,
}) => {
  const { id, base, state } = await nativeProject(page);
  expect(
    state.definition.documents[0].tables[0].scripts.map((script: { name: string }) => script.name),
  ).toEqual(['native ten', 'native two', 'held invalid']);
  await page.goto('/#/projects/' + id + '/modeler');
  await page.locator('.model-table-name').getByText('Rows', { exact: true }).click();
  const panels = page.locator('.script-definition');
  const held = panels.filter({ has: page.locator('summary', { hasText: 'held invalid' }) });
  await held.locator('summary').click();
  await expect(held.getByRole('checkbox', { name: 'ルールを保留', exact: true })).toBeChecked();
  await held.getByRole('checkbox', { name: 'ルールを保留', exact: true }).uncheck();
  await expect(held.getByRole('status')).toContainText(['AR/future-phase', 'BU/future-phase']);
  await held.getByRole('checkbox', { name: 'ルールを保留', exact: true }).check();
  await expect(held.getByRole('status')).toHaveCount(0);
  const two = panels.filter({ has: page.locator('summary', { hasText: 'native two' }) });
  await two.locator('summary').click();
  await two
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill("T_TITLE.value+='|edited two'; // unsaved 😀");
  await two.getByRole('button', { name: 'ルールを上へ', exact: true }).click();
  await save(page);
  const saved = await (await page.request.get(base + '/application')).json();
  const scripts = saved.definition.documents[0].tables[0].scripts;
  expect(scripts.map((script: { name: string }) => script.name)).toEqual([
    'native two',
    'native ten',
    'held invalid',
  ]);
  expect(scripts[2]).toMatchObject({
    event: 'AR,BU',
    phase: 'future-phase',
    attributes: { Hold: 'T', EventP: 'AR,BU', EventR: 'future-phase', Mystery: 'held' },
  });
  expect(scripts[0].attributes.Mystery).toBe('two');
  expect(saved.definition.documents[0].sourceTree).toBe(state.definition.documents[0].sourceTree);
  await reloadSettled(page);
  await page.locator('.model-table-name').getByText('Rows', { exact: true }).click();
  const first = page.locator('.script-definition').first();
  await first.locator('summary').click();
  await expect(first.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    "T_TITLE.value+='|edited two'; // unsaved 😀",
  );
  await apply(page);
  const active = await (await page.request.get(base + '/application')).json();
  const created = await page.request.post(base + '/execute/FORM/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: active.revision, values: { ID: 'A', TITLE: 'start' } },
  });
  expect(created.ok(), await created.text()).toBe(true);
  await page.getByRole('button', { name: /FORM.*XF200/ }).click();
  // Apply mounts the first function before the out-of-band seed above. Read
  // again explicitly: an already successful picker can predate the seed.
  await page.getByRole('button', { name: '再読み込み', exact: true }).click();
  await page.getByRole('button', { name: '照会', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('start|z|a|edited two|ten');
  await page.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page.locator('.model-table-name').getByText('Rows', { exact: true }).click();
  const conflict = page.locator('.table-editor .script-definition').first();
  await conflict.locator('summary').click();
  await conflict
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill('// conflicting unsaved edit');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: active.revision, definition: active.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(/更新|競合|保存/);
  await expect(conflict.getByRole('textbox', { name: 'スクリプト', exact: true })).toHaveValue(
    '// conflicting unsaved edit',
  );
  const after = await (await page.request.get(base + '/application')).json();
  expect(after.definition.documents[0].tables[0].scripts[0].text).toBe(
    "T_TITLE.value+='|edited two'; // unsaved 😀",
  );
});

test('native function/detail: alias targets, summary phases, XF390 report owner and held release remain editable and roundtrip', async ({
  page,
}) => {
  const { id, base } = await nativeProject(page);
  await page.goto('/#/projects/' + id + '/editor');
  await page.getByRole('button', { name: /HEADER.*XF300/ }).click();
  const detail = page.locator('.detail-editor-panel');
  const rule = detail.locator('.script-definition');
  await rule.locator('summary').click();
  const choices = rule.getByRole('combobox', { name: 'イベント・段階を選択', exact: true });
  await expect(choices.locator('option').filter({ hasText: 'AR / BR(z)' })).toHaveCount(1);
  await expect(choices.locator('option').filter({ hasText: 'AR / AR(a)' })).toHaveCount(1);
  await expect(choices.locator('option').filter({ hasText: 'AS()' })).toHaveCount(0);
  const aliasTarget = await choices
    .locator('option')
    .filter({ hasText: 'AR / AR(a)' })
    .getAttribute('value');
  await choices.selectOption(aliasTarget!);
  await expect(rule.getByRole('textbox', { name: 'ルールのイベント', exact: true })).toHaveValue(
    'AR',
  );
  await expect(rule.getByRole('textbox', { name: 'ルールの実行段階', exact: true })).toHaveValue(
    'AR(a)',
  );
  await rule.getByRole('textbox', { name: 'ルールの実行段階', exact: true }).fill('AS()');
  await expect(rule.getByRole('status')).toContainText('AS()');
  await rule.getByRole('checkbox', { name: 'ルールを保留', exact: true }).check();
  await expect(rule.getByRole('status')).toHaveCount(0);
  const summary = page.locator('#definition-function-editor > .script-editor .script-definition');
  await summary.locator('summary').click();
  await expect(
    summary
      .getByRole('combobox', { name: 'イベント・段階を選択', exact: true })
      .locator('option')
      .filter({ hasText: 'AS()' }),
  ).toHaveCount(1);
  await summary
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill('// edited summary 😀');
  await save(page);
  await page.getByRole('button', { name: /REPORT.*XF390/ }).click();
  const report = page.locator('.detail-editor-panel .script-definition');
  await report.locator('summary').click();
  await expect(report.getByRole('status')).toHaveCount(0);
  await expect(
    report
      .getByRole('combobox', { name: 'イベント・段階を選択', exact: true })
      .locator('option')
      .filter({ hasText: 'AR / AR()' }),
  ).toHaveCount(1);
  await report
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill('// editable XF390 report');
  await report.getByRole('checkbox', { name: 'ルールを保留', exact: true }).check();
  await save(page);
  await reloadSettled(page);
  await page.getByRole('button', { name: /REPORT.*XF390/ }).click();
  await page.locator('.detail-editor-panel .script-definition summary').click();
  await expect(
    page
      .locator('.detail-editor-panel .script-definition')
      .getByRole('textbox', { name: 'スクリプト', exact: true }),
  ).toHaveValue('// editable XF390 report');
  const saved = await (await page.request.get(base + '/application')).json();
  const header = saved.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'HEADER',
  );
  expect(header.scripts[0]).toMatchObject({
    phase: 'AS()',
    text: '// edited summary 😀',
    attributes: { Future: 'summary' },
  });
  expect(header.details[0].scripts[0]).toMatchObject({
    phase: 'AS()',
    attributes: { Future: 'detail', Hold: 'T' },
  });
  const result = saved.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'REPORT',
  );
  expect(result.details[0].scripts[0]).toMatchObject({
    phase: 'AR()',
    text: '// editable XF390 report',
    attributes: { Future: 'report', Hold: 'T' },
  });
});

test('RV-01: XF110 without BatchTable exposes selected-row presets and runs authored BU/AU in planned order', async ({
  page,
}) => {
  const f = batchFixture('ContextReview');
  f.batch.scripts = [
    {
      id: 'entry',
      name: 'entry',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: "instance.setVariant('phaseLog',(instance.getVariant('phaseLog')||'')+'entry|');",
    },
  ];
  expect(f.batch.attributes.BatchTable).toBeUndefined();
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: 'Selected rows without batch generation' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const preview = page.locator('.script-event-plan');
  await preview.locator('summary').click();
  const context = preview.getByRole('combobox', {
    name: 'イベントの実行コンテキスト',
    exact: true,
  });
  await expect(context.locator('option')).toHaveText(['XF110 / main', 'XF110 / detail']);
  const entry = page.locator('[data-script-id="entry"]');
  await entry.locator('summary').click();
  await expect(entry.getByRole('status')).toHaveCount(0); // Valid for detail even when previewing main.
  await context.selectOption('XF110:detail');
  await expect(
    entry
      .getByRole('combobox', { name: 'イベント・段階を選択', exact: true })
      .locator('option')
      .filter({ hasText: 'BU / AR()' }),
  ).toHaveCount(2);
  await page.getByRole('button', { name: 'ルールを追加', exact: true }).click();
  const after = page.locator('.script-definition').last();
  await after.locator('summary').click();
  await after.getByRole('textbox', { name: 'ルール名', exact: true }).fill('after');
  const presets = after.getByRole('combobox', { name: 'イベント・段階を選択', exact: true });
  await presets.selectOption(
    (await presets
      .locator('option')
      .filter({ hasText: /^AU \/ 空段階/ })
      .getAttribute('value'))!,
  );
  await after
    .getByRole('textbox', { name: 'スクリプト', exact: true })
    .fill(
      "instance.setVariant('phaseLog',(instance.getVariant('phaseLog')||'')+'after|');instance.returnMap.put('PHASES',instance.getVariant('phaseLog'));",
    );
  await expect(after.getByRole('status')).toHaveCount(0);
  await expect(preview.locator('ol ol > li')).toHaveText([/entry/, /entry/, /after/]);
  await save(page);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  await page.locator('.script-event-plan summary').click();
  await expect(
    page
      .getByRole('combobox', { name: 'イベントの実行コンテキスト', exact: true })
      .locator('option'),
  ).toHaveText(['XF110 / main', 'XF110 / detail']);
  await apply(page);
  const state = await (await page.request.get(base + '/application')).json();
  const seeded = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: state.revision, parameters: {} },
    })
  ).json();
  expect(seeded.status, seeded.error).toBe('completed');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.batch.id + '/start'),
  );
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const run = await (await started).json();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
  await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('5');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const done = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(done.status, done.error).toBe('completed');
  expect(done.result.PHASES).toBe('entry|entry|after|');
});

test('RV-03: evaluator automatic presets and plans exclude manual empty stages without discarding authored rules', async ({
  page,
}) => {
  const { id, base } = await nativeProject(page);
  await page.goto('/#/projects/' + id + '/modeler');
  await page.locator('.model-table-name').getByText('Rows', { exact: true }).click();
  await page.getByRole('button', { name: 'ルールを追加', exact: true }).click();
  const panel = page.locator('.script-definition').last();
  await panel.locator('summary').click();
  await panel.getByRole('textbox', { name: 'ルール名', exact: true }).fill('manual AR');
  await panel.getByRole('textbox', { name: 'ルールのイベント', exact: true }).fill('AR');
  const presets = panel.getByRole('combobox', { name: 'イベント・段階を選択', exact: true });
  for (const event of ['AR', 'BC', 'BU', 'BD'])
    await expect(
      presets.locator('option').filter({ hasText: new RegExp('^' + event + ' / 空段階') }),
    ).toHaveCount(0);
  await expect(panel.getByRole('status')).toContainText('明示呼出のみ');
  const preview = page.locator('.script-event-plan');
  await preview.locator('summary').click();
  await expect(preview.locator('ol ol > li').filter({ hasText: 'manual AR' })).toHaveCount(0);
  await panel.getByRole('checkbox', { name: 'ルールを保留', exact: true }).check();
  await expect(panel.getByRole('status')).toHaveCount(0);
  await panel.getByRole('checkbox', { name: 'ルールを保留', exact: true }).uncheck();
  await expect(panel.getByRole('status')).toContainText('明示呼出のみ');
  // It remains a valid exact-empty extension when inspecting a screen runtime instead.
  await preview
    .getByRole('combobox', { name: 'イベントの実行コンテキスト', exact: true })
    .selectOption('XF200:main');
  await expect(panel.getByRole('status')).toHaveCount(0);
  await expect(preview.locator('ol ol > li').filter({ hasText: 'manual AR' })).toHaveCount(1);
  await save(page);
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.definition.documents[0].tables[0].scripts.at(-1)).toMatchObject({
    name: 'manual AR',
    event: 'AR',
    phase: '',
    attributes: { Hold: 'F' },
  });
});
