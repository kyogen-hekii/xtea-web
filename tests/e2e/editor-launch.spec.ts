import { expect, test, type Page } from './support/runtime-test';
import { newDocument, newTable, type ApplicationDefinition } from '@xtea/model';
import { executionFixture } from '../fixtures/execution';
import { headerDetailFixture } from '../fixtures/header-detail';
import { chooseFiles, reloadSettled, settled, startAndSettle } from './support/settle';

async function create(page: Page, name = 'Launch settings') {
  const { project } = await (await page.request.post('/api/projects', { data: { name } })).json();
  return { id: project.id as string, base: `/api/projects/${project.id}` };
}
async function importWeb(page: Page, definition: ApplicationDefinition) {
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
}
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
}
async function apply(page: Page) {
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).toBeVisible();
}

test('new definitions persist display/launch settings, launch only the active version and retain unapplied editor input', async ({
  page,
}) => {
  const { id, base } = await create(page);
  await page.goto(`/#/projects/${id}/editor`);
  await page.getByText('Editor表示設定', { exact: true }).click();
  await page.getByLabel('ScriptFontSize', { exact: true }).fill('22');
  await page.getByLabel('MainFontSize', { exact: true }).fill('18');
  await chooseFiles(page.getByLabel('表示設定をインポート（JSON / properties）'), {
    name: 'xteaedt.properties',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      '# comment \\\nScriptFontSize=22\nMainFontSize=18\nScriptForeground=0,128,255\n! comment \\\nFutureSetting=keep\nBackupFolder=C:\\\\legacy',
    ),
  });
  await expect(page.getByText('保持中の未対応表示設定:', { exact: false })).toContainText(
    'FutureSetting',
  );
  await page.getByRole('button', { name: '表示設定を保存', exact: true }).click();
  await expect(page.getByText('表示設定を保存しました。', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(page.getByRole('heading', { name: '有効な実行定義がありません' })).toBeVisible();
  await page.getByRole('button', { name: '編集へ戻る', exact: true }).click();
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  await page.getByLabel('Driver起動機能', { exact: true }).selectOption('FUNCTION_1');
  await save(page);
  await reloadSettled(page);
  await expect(page.getByLabel('Driver起動機能', { exact: true })).toHaveValue('FUNCTION_1');
  await page.getByText('Editor表示設定', { exact: true }).click();
  await expect(page.getByLabel('ScriptFontSize', { exact: true })).toHaveValue('22');
  expect(
    await page.locator('.application-studio').evaluate((el) => getComputedStyle(el).fontSize),
  ).toBe('18px');
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('xtea.editor.preferences.v1')!).FutureSetting,
    ),
  ).toBe('keep');
  await apply(page);
  const state = await (await page.request.get(base + '/application')).json();
  await expect(page.getByTestId('launch-identity')).toContainText(state.activeDocument);
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 1');
  // The persisted FUNCTION equivalent starts the chosen XF100, not merely selects its menu row.
  const launchedList = page.getByRole('dialog');
  await expect(launchedList).toBeVisible();
  await launchedList.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(launchedList).not.toBeVisible();
  await page.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  await inspector.getByLabel('システム名', { exact: true }).fill('Unapplied name');
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).not.toContainText('Unapplied name');
  await page.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  await expect(inspector.getByLabel('システム名', { exact: true })).toHaveValue('Unapplied name');
  await inspector.getByRole('button', { name: '設定を下書きに反映' }).click();
  await save(page);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await reloadSettled(page);
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 1');
  await expect(page.getByText('下書き（保存版 2', { exact: false })).toBeVisible();
  await expect(page.getByTestId('launch-identity')).not.toContainText('Unapplied name');
});

test('native imports preserve unsupported and unknown launch settings through UI save/reload/apply', async ({
  page,
}) => {
  const xml =
    '<System Name="Native launch" DriverVMOptions="-Xmx1g" SkipPreload="T" EditorUser="old" EditorUserPassword="not-forwarded" FutureLaunch="keep"><Table ID="Records" Name="Rows"><Field ID="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="Find" Name="Find records" Type="XF100" PrimaryTable="Records"/></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'launch.xeaf',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('Native launch');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Native launch', level: 1 })).toBeVisible();
  const id = new URL(page.url()).hash.match(/projects\/([^/]+)/)![1];
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByLabel('Driver起動機能', { exact: true }).selectOption('Find');
  await save(page);
  await reloadSettled(page);
  await expect(page.getByLabel('Driver起動機能', { exact: true })).toHaveValue('Find');
  await page.getByText('Editor表示設定', { exact: true }).click();
  await expect(page.getByText('旧Java VM・外部プロセス起動', { exact: false })).toBeVisible();
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(state.definition.documents[0].attributes).toMatchObject({
    DriverVMOptions: '-Xmx1g',
    SkipPreload: 'T',
    FutureLaunch: 'keep',
    EditorUserPassword: 'not-forwarded',
  });
  await apply(page);
  await expect(page.getByTestId('launch-identity')).toContainText('Native launch');
  await reloadSettled(page);
  await expect(page.getByTestId('launch-identity')).toContainText(`有効版 ${state.revision}`);
});

test('related design uses explicit confirmed IDs, offers multiple choices and reports missing mappings without losing pending edits', async ({
  page,
}) => {
  const { id, base } = await create(page);
  const f = executionFixture('Mapping');
  const a = newDocument('design', 'design-A', 'Same name');
  const b = newDocument('design', 'design-B', 'Same name');
  a.tables = [newTable('design-table', 'Same table')];
  b.tables = [newTable('other-table', 'Same table')];
  const definition: ApplicationDefinition = {
    ...f.definition,
    documents: [f.document, a, b],
    mappings: [],
  };
  await page.goto(`/#/projects/${id}/editor`);
  await importWeb(page, definition);
  await page.getByText('関連Modeler設計', { exact: true }).click();
  await expect(page.getByText('確認済みの対応がありません。', { exact: true })).toBeVisible();
  definition.mappings = [
    {
      runtimeDocument: f.document.id,
      runtimeId: f.table.id,
      designDocument: a.id,
      designId: a.tables[0]!.id,
      confirmed: false,
    },
    {
      runtimeDocument: f.document.id,
      runtimeId: f.table.id,
      designDocument: 'gone',
      designId: 'missing',
      confirmed: true,
    },
  ];
  page.on('dialog', (dialog) => dialog.accept());
  await importWeb(page, definition);
  const related = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^関連Modeler設計$/ }) });
  await expect(related.getByText('未確認候補', { exact: false })).toBeVisible();
  await expect(
    related.getByRole('button', { name: 'この設計を開く', exact: true }).first(),
  ).toBeDisabled();
  await expect(related.getByText('対応先なし・不正な対応', { exact: false })).toBeVisible();
  await related.getByRole('button', { name: 'この対応を確認', exact: true }).click();
  await related.getByLabel('関連する実行テーブル').selectOption(f.table.id);
  await related.getByLabel('関連する設計文書').selectOption(b.id);
  await related.getByLabel('関連する設計テーブル').selectOption(b.tables[0]!.id);
  await related.getByRole('button', { name: '選択したID対応を確認して追加' }).click();
  await save(page);
  const inspector = page.getByRole('region', { name: 'システム・サブシステムの定義' });
  await inspector.getByLabel('システム名', { exact: true }).fill('pending inspector');
  await related.getByRole('button', { name: 'この設計を開く', exact: true }).nth(2).click();
  await expect(page.getByLabel('編集中の定義', { exact: true })).toHaveValue(b.id);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBeNull();
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await expect(page.getByLabel('編集中の定義', { exact: true })).toHaveValue(f.document.id);
  await expect(inspector.getByLabel('システム名', { exact: true })).toHaveValue(
    'pending inspector',
  );
  await reloadSettled(page);
  await page.getByText('関連Modeler設計', { exact: true }).click();
  await expect(
    related.getByRole('button', { name: 'この設計を開く', exact: true }).nth(2),
  ).toBeEnabled();
});

test('waiting execution and uncommitted writes survive design navigation; apply is refused and cancellation rolls back', async ({
  page,
}) => {
  const { id, base } = await create(page);
  const f = executionFixture('Transition');
  f.root.scripts[0]!.text = `
    var insert=instance.createTableOperator('Insert','${f.table.id}');
    insert.setValueOf('ID',1);insert.setValueOf('COUNT',0);insert.execute();
    var input=session.getInputDialog();
    var field=input.addField('Pending text','KANJI');field.setSize(100);field.setValue('initial');
    if(input.request('Transition input')!==0)instance.cancelWithMessage('登録を取り消しました。');
    else instance.commit();
  `;
  await page.goto(`/#/projects/${id}/editor`);
  await importWeb(page, f.definition);
  await apply(page);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'Transition input', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Pending text').fill('typed but not submitted');
  const before = await (await page.request.get(base + '/execute')).json();
  expect(before.execution.status).toBe('waiting');
  await dialog.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  await expect(page.getByLabel('Driver起動機能', { exact: true })).toBeVisible();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'このプロジェクトは' })).toContainText(
    '入力待ち',
  );
  const during = await (await page.request.get(base + '/execute')).json();
  expect(during.execution.id).toBe(before.execution.id);
  expect(during.execution.commits).toBe(0);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Pending text')).toHaveValue('typed but not submitted');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const cancelled = await (await final).json();
  expect(cancelled).toMatchObject({ status: 'completed', commits: 0 });
  expect(cancelled.result).toEqual({ RETURN_CODE: '99' });
  await expect(page.getByRole('log')).toContainText('登録を取り消しました。');
  const response = await page.request.get(base + `/execute/${f.document.id}_List/records`);
  expect(response.ok()).toBe(true);
  expect((await response.json()).records).toEqual([]);
});

test('returning to a stale runtime blocks old controls; explicit reload shows the actual active document and failures return to editing', async ({
  page,
}) => {
  const { id, base } = await create(page);
  const f = executionFixture('Stale');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto(`/#/projects/${id}/run`);
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 1');
  await page.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  f.document.name = 'New active name';
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 1, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 2, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('有効版が変更されています');
  await expect(page.locator('.runner-layout')).toHaveAttribute('inert', '');
  await page.getByRole('button', { name: '実行を読み直す', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).toContainText('New active name / 有効版 2');
  // Apply retired the old Session. The reload can replace it inside a turn;
  // observe the successor before replacing bootstrap with the failure stub.
  const current = await page.request.get(base + '/execute');
  expect(current.ok(), await current.text()).toBe(true);
  expect(current.headers()['x-xtea-session-id']).toBe((await current.json()).session.id);
  await page.route('**/api/projects/*/execute', (route) =>
    route.fulfill({ status: 422, json: { error: 'Launch unavailable' } }),
  );
  await reloadSettled(page);
  await expect(page.getByRole('alert')).toContainText('Launch unavailable');
  await page.getByRole('button', { name: '編集へ戻る', exact: true }).click();
  await expect(page.getByLabel('Driver起動機能', { exact: true })).toBeVisible();
});

test('configured XF000 starts exactly once with empty arguments and commits without an extra Start click; ordinary menu selection stays manual', async ({
  page,
}) => {
  const { id, base } = await create(page);
  const f = executionFixture('SpecifiedScript');
  f.root.scripts[0]!.text = `
    var insert=instance.createTableOperator('Insert','${f.table.id}');
    insert.setValueOf('ID',1);insert.setValueOf('COUNT',7);insert.execute();
    session.setAttribute('Starts', String(Number(session.getAttribute('Starts') || 0)+1));
    instance.commit();instance.returnMap.put('RETURN_MESSAGE','Configured startup complete');
  `;
  const starts: unknown[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/start')) starts.push(request.postDataJSON());
  });
  await page.goto(`/#/projects/${id}/editor`);
  await importWeb(page, f.definition);
  await page.getByLabel('Driver起動機能', { exact: true }).selectOption(f.root.id);
  await apply(page);
  await expect(
    page.getByRole('status').filter({ hasText: 'Configured startup complete' }),
  ).toBeVisible();
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({ definitionRevision: 1, parameters: {} });
  const response = await page.request.get(base + `/execute/${f.document.id}_List/records`);
  expect(response.ok()).toBe(true);
  expect((await response.json()).records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(
    ['1'],
  );
  await page.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Configured startup complete' }),
  ).toBeVisible();
  expect((await (await page.request.get(base + '/execute')).json()).session.attributes.Starts).toBe(
    '1',
  );
  await page.getByRole('button', { name: new RegExp(`${f.child.id}.*XF000`) }).click();
  await expect(page.getByRole('button', { name: '処理を開始', exact: true })).toBeEnabled();
  expect(starts).toHaveLength(1);
});

for (const type of ['XF200', 'XF300', 'XF310'] as const) {
  test(`configured ${type} enters the shared invocation with empty arguments instead of an ordinary menu preview`, async ({
    page,
  }) => {
    const { id } = await create(page);
    const definition =
      type === 'XF200'
        ? executionFixture('SpecifiedPanel').definition
        : headerDetailFixture('Specified_' + type);
    const panel = definition.documents[0]!.functions.find((fn) => fn.type === type)!;
    await page.goto(`/#/projects/${id}/editor`);
    await importWeb(page, definition);
    await page.getByLabel('Driver起動機能', { exact: true }).selectOption(panel.id);
    const start = page.waitForResponse((response) =>
      response.url().endsWith(`/execute/${panel.id}/start`),
    );
    await apply(page);
    const response = await start;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON().parameters).toEqual({});
    const state = await response.json();
    if (type === 'XF300') {
      // FUNCTION startup reaches the same missing-key wait as a parent call;
      // do not fabricate keys or fall back to an ordinary menu preview.
      expect(state).toMatchObject({
        functionId: panel.id,
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'input', title: panel.name + '・見出しキー' } },
      });
      await expect(
        page.getByRole('dialog', { name: panel.name + '・見出しキー', exact: true }),
      ).toBeVisible();
    } else {
      expect(state).toMatchObject({ functionId: panel.id, status: 'waiting' });
      await expect(page.getByRole('dialog')).toBeVisible();
    }
  });
}

test('version-check delay and failure suspend a waiting modal; safe recheck preserves unsent input, invocation and transaction', async ({
  page,
}) => {
  const { id, base } = await create(page);
  const f = executionFixture('VersionCheck');
  f.root.scripts[0]!.text = `
    var insert=instance.createTableOperator('Insert','${f.table.id}');
    insert.setValueOf('ID',1);insert.setValueOf('COUNT',0);insert.execute();
    var input=session.getInputDialog();var field=input.addField('Retained text','KANJI');field.setSize(100);
    if(input.request('Version check input')!==0)instance.cancelWithMessage('Cancelled pending write');
    else instance.commit();
  `;
  await page.goto(`/#/projects/${id}/editor`);
  await importWeb(page, f.definition);
  await apply(page);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.locator('dialog');
  await expect(page.getByRole('dialog', { name: 'Version check input' })).toBeVisible();
  await dialog.getByLabel('Retained text').fill('unsent before verification');
  const before = await (await page.request.get(base + '/execute')).json();
  await dialog.getByRole('button', { name: '入力を保持して編集へ', exact: true }).click();
  await expect(page.getByLabel('Driver起動機能', { exact: true })).toBeVisible();
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  let intercepted!: () => void;
  const requestSeen = new Promise<void>((resolve) => {
    intercepted = resolve;
  });
  let checks = 0;
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (++checks === 1) {
      intercepted();
      await delay;
      await route.fulfill({ status: 503, json: { error: 'Verification unavailable' } });
    } else await route.continue();
  });
  const mutations: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/execute/') && request.method() !== 'GET')
      mutations.push(request.method() + ' ' + request.url());
  });
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await requestSeen;
  try {
    await expect(dialog).toHaveJSProperty('open', false);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('有効版を確認しています');
    expect(mutations).toEqual([]);
  } finally {
    release();
  }
  await expect(page.getByRole('alert')).toContainText('有効版を確認できません');
  await expect(dialog).toHaveJSProperty('open', false);
  const waiting = await (await page.request.get(base + '/execute')).json();
  expect(waiting.execution).toMatchObject({
    id: before.execution.id,
    status: 'waiting',
    commits: 0,
  });
  await page.getByRole('button', { name: '有効版を再確認', exact: true }).click();
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.getByLabel('Retained text')).toHaveValue('unsent before verification');
  const recovered = await (await page.request.get(base + '/execute')).json();
  expect(recovered.execution).toMatchObject({
    id: before.execution.id,
    status: 'waiting',
    commits: 0,
  });
  expect(mutations).toEqual([]);
  const reply = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const cancelled = await (await reply).json();
  expect(cancelled).toMatchObject({ status: 'completed', commits: 0 });
  expect(cancelled.result).toEqual({ RETURN_CODE: '99' });
  expect(cancelled.logs.join('\n')).toContain('Cancelled pending write');
  const rows = await page.request.get(base + `/execute/${f.document.id}_List/records`);
  expect(rows.ok()).toBe(true);
  expect((await rows.json()).records).toEqual([]);
  expect(mutations).toHaveLength(1);
});
