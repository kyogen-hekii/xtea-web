import { recordAttemptHeaders, recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect, type Page } from './support/runtime-test';
import { promptListFixture } from '../fixtures/prompt-list';
import { focusOn, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction, type ApplicationDefinition } from '@xtea/model';
import { randomUUID } from 'node:crypto';

async function install(
  page: Page,
  f: ReturnType<typeof promptListFixture>,
  seed = true,
  seedTab?: string,
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索候補の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  if (seed) {
    const create = async (fn: string, values: Record<string, string | null>) => {
      const response = await page.request.post(base + '/execute/' + fn + '/records', {
        headers: recordSeedHeaders(seedTab ? { 'X-Xtea-Tab': seedTab } : undefined),
        data: { definitionRevision: 1, values },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await create(f.document.id + '_CodesEdit', {
      IDUSERKUBUN: 'STATE',
      KBUSERKUBUN: 'Z',
      TXUSERKUBUN: '最後',
      SQLIST: '20',
    });
    await create(f.document.id + '_CodesEdit', {
      IDUSERKUBUN: 'STATE',
      KBUSERKUBUN: 'A',
      TXUSERKUBUN: '受付',
      SQLIST: '10',
    });
    await create(f.document.id + '_HeaderEdit', { ID: 'H' });
    for (const [ID, TITLE] of [
      ['11', 'Same'],
      ['12', 'Same'],
      ['13', 'Zulu'],
    ])
      await create(f.document.id + '_LookupEdit', { ID: ID!, TITLE: TITLE! });
    for (const [ID, TERM, STATE, CHANNEL, REF] of [
      ['1', 'Alpha', 'A', 'beta', '11'],
      ['2', 'Alpine', 'Z', 'alpha', '12'],
      ['3', 'Alpha', 'Z', 'beta', '13'],
    ])
      await create(f.document.id + '_Edit', {
        ID: ID!,
        OWNER: 'H',
        TERM: TERM!,
        STATE: STATE!,
        CHANNEL: CHANNEL!,
        REF: REF!,
      });
  }
  return { base, project };
}

test('I04 real-applied XF300 header/detail browse snapshots and XF110 refuses the write transition', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-xf300-110-subdb-'));
  try {
    const f = promptListFixture('AppliedHeader');
    f.document.editorSystem!.subDBs = [
      { id: 'HEAD', attributes: { ID: 'HEAD' } },
      { id: 'ROWS', attributes: { ID: 'ROWS' } },
      { id: 'CODES', attributes: { ID: 'CODES' } },
    ];
    f.header.fields.push(newField('TITLE', 'Header title'));
    const title = {
      source: f.header.id + '.TITLE',
      caption: 'Header title',
      options: '',
      visible: true,
    };
    f.inquiry.fields.push(title);
    f.document.functions.find((fn) => fn.id === f.document.id + '_HeaderEdit')!.fields.push(title);
    const batch = newFunction(f.document.id + '_Batch', f.rows, 'XF110');
    f.document.functions.push(batch);
    f.rows.scripts.push({
      id: 'rejectBU',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: "throw Error('BU RULE MUST NOT RUN');",
    });
    f.start.scripts[0]!.text = `instance.parmMap.put('ID','H');instance.callFunction('${f.inquiry.id}');`;
    const { base, project } = await install(page, f);
    const source = join(temporary, 'source.sqlite');
    const db = new DatabaseSync(source);
    db.exec(
      'CREATE TABLE remote_header(ID TEXT NOT NULL PRIMARY KEY,TITLE TEXT,PRIVATE TEXT);CREATE TABLE remote_rows(ID TEXT NOT NULL PRIMARY KEY,OWNER TEXT NOT NULL,TERM TEXT,STATE TEXT,CHANNEL TEXT,REF INTEGER,PRIVATE TEXT);CREATE TABLE remote_codes(IDUSERKUBUN TEXT NOT NULL,KBUSERKUBUN TEXT NOT NULL,TXUSERKUBUN TEXT NOT NULL,SQLIST INTEGER NOT NULL,PRIMARY KEY(IDUSERKUBUN,KBUSERKUBUN))',
    );
    db.prepare('INSERT INTO remote_header VALUES(?,?,?)').run(
      'H'.padEnd(8),
      'Snapshot header',
      'hidden',
    );
    db.prepare('INSERT INTO remote_rows VALUES(?,?,?,?,?,?,?)').run(
      '1'.padEnd(8),
      'H'.padEnd(8),
      'Snapshot row',
      'A'.padEnd(8),
      'beta',
      11,
      'hidden',
    );
    db.prepare('INSERT INTO remote_codes VALUES(?,?,?,?)').run(
      'STATE'.padEnd(16),
      'A'.padEnd(8),
      'Snapshot state',
      1,
    );
    db.close();
    f.codes.attributes = { DB: 'CODES', ModuleID: 'remote_codes' };
    f.header.attributes = {
      DB: 'HEAD',
      ModuleID: 'remote_header',
      ActiveWhere: 'ignored',
      RangeKey: ';',
    };
    f.rows.attributes = {
      DB: 'ROWS',
      ModuleID: 'remote_rows',
      ActiveWhere: 'ignored',
      RangeKey: ';',
    };
    const saved = await page.request.put(base + '/application', {
      data: { revision: 1, definition: f.definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const bind = (id: string) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--no-warnings',
            resolve('node_modules/tsx/dist/cli.mjs'),
            resolve('tools/subdb.ts'),
            'bind',
            project.id,
            id,
            source,
            '--document',
            f.document.id,
          ],
          {
            env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
            encoding: 'utf8',
          },
        ),
      );
    const bound = bind('HEAD');
    bind('ROWS');
    bind('CODES');
    const snapshot = join(e2eDataRoot(), project.id, bound.file);
    const bytes = readFileSync(snapshot);
    const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    const applied = await page.request.post(base + '/application/apply', {
      data: {
        revision: 2,
        documentId: f.document.id,
        planToken: plan.planToken,
        confirmDestructive: true,
      },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.start.id) }).click();
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const header = page.getByRole('dialog', { name: f.inquiry.name, exact: true });
    await expect(header.getByText('Snapshot header', { exact: true })).toBeVisible();
    await expect(header.getByText('Snapshot row', { exact: true })).toBeVisible();
    await expect(header.getByRole('option', { name: 'Snapshot state', exact: true })).toHaveCount(
      1,
    );
    await expect(header.getByText('hidden', { exact: true })).toHaveCount(0);
    await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await settled(page);
    const deniedControl = await page.request.post(
      base + '/execute/' + f.document.id + '_CodesEdit/records',
      {
        headers: recordAttemptHeaders(),
        data: {
          definitionRevision: 2,
          values: { IDUSERKUBUN: 'STATE', KBUSERKUBUN: 'B', TXUSERKUBUN: 'bad', SQLIST: '2' },
        },
      },
    );
    expect(deniedControl.status()).toBe(422);
    expect(await deniedControl.text()).toContain('CODES');
    const started = await page.request.post(base + '/execute/' + batch.id + '/start', {
      data: { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    });
    expect(started.ok(), await started.text()).toBe(true);
    const state = await started.json();
    expect(state.pending.dialog.kind).toBe('batch');
    const offer = state.pending.dialog.page.records[0];
    expect(offer.values[f.rows.id + '.TERM']).toBe('Snapshot row');
    const next = state.pending.dialog.buttons.find(
      (button: { action: string }) => button.action === 'NEXT',
    );
    const reply = await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
      data: {
        stepId: state.pending.stepId,
        action: 'batchButton',
        source: next.id,
        values: {},
        cancel: false,
        selections: [{ key: offer.key, revision: offer.revision }],
      },
    });
    const result = await reply.text();
    expect(result).toContain('ROWS');
    expect(result).not.toContain('BU RULE MUST NOT RUN');
    if (JSON.parse(result).status === 'waiting')
      expect(
        (await page.request.delete(base + '/execute/runs/' + state.id, { data: {} })).ok(),
      ).toBe(true);
    expect(readFileSync(snapshot)).toEqual(bytes);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('I04 XF100 primary reads and selects bound snapshot rows rather than the retained main shadow', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-list-subdb-'));
  try {
    const f = promptListFixture('RemotePrimaryList');
    f.list.attributes.DetailFunction = f.document.id + '_Edit';
    f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    // The out-of-band fixture installs a binding after seeding. Leave the UI tab's
    // Session unallocated so its first image includes those installed bytes.
    const { base, project } = await install(page, f, true, randomUUID());
    const source = join(temporary, 'source.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec(
      'CREATE TABLE external_rows(ID TEXT NOT NULL PRIMARY KEY,OWNER TEXT NOT NULL,TERM TEXT,STATE TEXT,CHANNEL TEXT,REF INTEGER,PRIVATE TEXT)',
    );
    const insert = writer.prepare('INSERT INTO external_rows VALUES(?,?,?,?,?,?,?)');
    insert.run('1'.padEnd(8), 'H'.padEnd(8), 'Snapshot one', 'A'.padEnd(8), 'beta', 11, 'hidden');
    insert.run('2'.padEnd(8), 'H'.padEnd(8), 'Snapshot two', 'Z'.padEnd(8), 'alpha', 12, 'hidden');
    writer.close();
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        resolve('node_modules/tsx/dist/cli.mjs'),
        resolve('tools/subdb.ts'),
        'bind',
        project.id,
        'READ',
        source,
        '--document',
        f.document.id,
      ],
      {
        env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
        encoding: 'utf8',
      },
    );
    const path = join(e2eDataRoot(), project.id, 'data.sqlite3');
    const db = new DatabaseSync(path);
    let shadow = '',
      snapshot = '';
    try {
      const definition = JSON.parse(
        String(
          db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
            .definition,
        ),
      ) as ApplicationDefinition;
      const rows = definition.documents[0]!.tables.find((table) => table.id === f.rows.id)!;
      shadow = String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(f.document.id, rows.id)!.physical,
      );
      snapshot = join(
        e2eDataRoot(),
        project.id,
        'subdb',
        String(
          db
            .prepare('SELECT sha256 FROM xtea_subdb_bindings WHERE document=? AND id=?')
            .get(f.document.id, 'READ')!.sha256,
        ) + '.sqlite3',
      );
      rows.attributes = { DB: 'READ', ModuleID: 'external_rows' };
      // Synthetic metadata: real apply/migration remains pending.
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(definition),
      );
      db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
        JSON.stringify(rows),
        f.document.id,
        rows.id,
      );
    } finally {
      db.close();
    }
    const bytes = readFileSync(snapshot);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
    const assist = dialog.getByLabel('検索条件 自由入力');
    await assist.fill('Snapshot');
    await expect(dialog.getByRole('listbox').getByRole('option')).toHaveText([
      'Snapshot one',
      'Snapshot two',
    ]);
    await assist.fill('');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await expect(dialog.getByRole('cell', { name: 'Snapshot one', exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Alpha', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'この行を選択', exact: true }).click();
    const record = page.getByRole('dialog', { name: '候補の記録編集', exact: true });
    await expect(record.getByLabel('自由入力', { exact: true })).toHaveValue('Snapshot one');
    await expect(record.getByLabel('自由入力', { exact: true })).toBeDisabled();
    await expect(record.getByRole('button', { name: '編集する', exact: true })).toHaveCount(0);
    await record
      .locator('.modal-actions')
      .getByRole('button', { name: '閉じる', exact: true })
      .click();
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await settled(page);
    const denied = await page.request.post(base + '/execute/' + f.document.id + '_Edit/records', {
      // Use a valid attempt so this request tests the sub-DB write refusal, not wire admission.
      headers: recordAttemptHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID: '3', OWNER: 'H', TERM: 'forbidden', STATE: 'A', CHANNEL: 'beta', REF: '11' },
      },
    });
    expect(denied.status()).toBe(422);
    expect(await denied.text()).toContain('READ');
    const inspect = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    try {
      expect(
        inspect
          .prepare('SELECT TERM FROM "' + shadow.replaceAll('"', '""') + '" WHERE ID=?')
          .get('1'.padEnd(8))!.TERM,
      ).toBe('Alpha');
    } finally {
      inspect.close();
    }
    expect(readFileSync(snapshot)).toEqual(bytes);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('I04 main XF100 and XF300 prompts and reference cells read a bound sub-DB, not the local shadow', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-prompt-subdb-'));
  const source = join(temporary, 'source.sqlite');
  const writer = new DatabaseSync(source);
  try {
    writer.exec(
      "CREATE TABLE remote_names(ID INTEGER PRIMARY KEY,TITLE TEXT); INSERT INTO remote_names VALUES(11,'Remote A'),(12,'Remote B'),(13,'Remote Z')",
    );
    const f = promptListFixture('SubDbPrompt');
    f.document.editorSystem!.subDBs = [{ id: 'REMOTE', attributes: { ID: 'REMOTE' } }];
    f.list.columns.push({ source: 'names.TITLE', caption: '参照名', visible: true, options: '' });
    f.detail.columns.push({ source: 'names.TITLE', caption: '参照名', visible: true, options: '' });
    const { project } = await install(page, f, true, randomUUID());
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        resolve('node_modules/tsx/dist/cli.mjs'),
        resolve('tools/subdb.ts'),
        'bind',
        project.id,
        'REMOTE',
        source,
        '--document',
        f.document.id,
      ],
      {
        env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
        encoding: 'utf8',
      },
    );
    // Runtime-only synthetic pre-I04 metadata; this does not exercise pending migration/apply.
    const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const row = db
        .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1')
        .get()!;
      const definition = JSON.parse(String(row.definition)) as ApplicationDefinition;
      const lookup = definition.documents[0]!.tables.find((table) => table.id === f.lookup.id)!;
      lookup.attributes = { DB: 'REMOTE', ModuleID: 'remote_names' };
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(definition),
      );
      db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
        JSON.stringify(lookup),
        f.document.id,
        f.lookup.id,
      );
    } finally {
      db.close();
    }
    const referenceResponse = await page.request.get(
      '/api/projects/' +
        project.id +
        '/execute/' +
        f.list.id +
        '/references/' +
        f.rows.references[0]!.id +
        '?search=Remote%20B&offset=0',
      { headers: { 'X-Xtea-Tab': randomUUID() } },
    );
    expect(referenceResponse.ok(), await referenceResponse.text()).toBe(true);
    const reference = await referenceResponse.json();
    expect(
      reference.records.map((row: { values: Record<string, string> }) => row.values.TITLE),
    ).toEqual(['Remote B']);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
    await expect(dialog.getByLabel('検索条件 参照名').locator('option')).toHaveText([
      '指定なし',
      'Remote A',
      'Remote B',
      'Remote Z',
    ]);
    await dialog.getByLabel('検索条件 必須選択').selectOption({ label: 'alpha' });
    await dialog.getByLabel('検索条件 参照名').selectOption({ label: 'Remote B' });
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Remote B', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await page.getByRole('button', { name: /候補の明細.*SubDbPrompt_Inquiry/ }).click();
    await page.getByLabel('見出しキー ID').fill('H');
    await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
    const panel = page.getByRole('tabpanel', { name: f.detail.name, exact: true });
    await expect(panel.getByLabel('検索条件 参照名').locator('option')).toHaveText([
      '指定なし',
      'Remote A',
      'Remote B',
      'Remote Z',
    ]);
    await panel.getByLabel('検索条件 参照名').selectOption({ label: 'Remote Z' });
    await expect(panel.getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'Remote Z', exact: true })).toBeVisible();
  } finally {
    writer.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('O08 RV02: assist ignores IME and consumed keys without changing autocomplete state or learning entries', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = promptListFixture('ImeAssist');
  const { project } = await install(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  const assist = dialog.getByLabel('検索条件 自由入力', { exact: true });
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowDown');
  const active = await assist.getAttribute('aria-activedescendant');
  expect(active).toBeTruthy();
  let replies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply')) replies++;
  });
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowRight', 'Enter', 'Escape']) {
    for (const properties of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      await assist.dispatchEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...properties,
      });
      await expect(assist).toHaveValue('Al');
      await expect(assist).toHaveAttribute('aria-activedescendant', active!);
      await expect(assist).toHaveAttribute('aria-expanded', 'true');
    }
    await assist.evaluate((element, key) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      event.preventDefault();
      element.dispatchEvent(event);
    }, key);
    await expect(assist).toHaveValue('Al');
    await expect(assist).toHaveAttribute('aria-activedescendant', active!);
    await expect(assist).toHaveAttribute('aria-expanded', 'true');
  }
  await settled(page);
  expect(replies).toBe(0);
  for (const properties of [{ isComposing: true }, { keyCode: 229 }]) {
    await assist.fill('NewImeEntry');
    await settled(page);
    await assist.dispatchEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...properties,
    });
    await assist.fill('NewIme');
    await expect(dialog.getByRole('listbox')).toHaveCount(0);
  }
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowRight');
  await expect(assist).toHaveValue('Alpha');
  await assist.fill('Al');
  await settled(page);
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'Enter');
  await expect(assist).toHaveValue('Alpine');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
});

test('Editor persists all three modes; keyboard assistance and code/label selections survive search and reload', async ({
  page,
}) => {
  const f = promptListFixture('BrowserPrompt');
  f.list.attributes.DetailFunction = 'BrowserPrompt_Edit';
  f.list.filters.forEach((filter) => {
    filter.options = filter.source.endsWith('.TERM') ? 'GENERIC' : '';
  });
  const { base, project } = await install(page, f);
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  const filters = page.getByRole('region', { name: '検索項目', exact: true });
  const expected = ['PROMPT_LIST0,GENERIC', 'PROMPT_LIST1', 'PROMPT_LIST2', 'PROMPT_LIST1'];
  for (const [index, filter] of f.list.filters.entries())
    await filters
      .getByLabel(filter.source + ' のオプション', { exact: true })
      .fill(expected[index]!);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => {
      const app = await (await page.request.get(base + '/application')).json();
      return app.definition.documents[0].functions
        .find((fn: { id: string }) => fn.id === f.list.id)
        .filters.map((filter: { options: string }) => filter.options);
    })
    .toEqual(expected);
  await reloadSettled(page);
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  await expect(
    page
      .getByRole('region', { name: '検索項目', exact: true })
      .getByLabel(f.rows.id + '.CHANNEL のオプション', { exact: true }),
  ).toHaveValue('PROMPT_LIST2');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /候補の一覧.*BrowserPrompt_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  const required = dialog.getByLabel('検索条件 必須選択', { exact: true });
  await expect(required.locator('option')).toHaveText(['beta', 'alpha', 'beta']);
  await expect(required.locator('option:checked')).toHaveText('beta');
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option')).toHaveText([
    '指定なし',
    '受付',
    '最後',
  ]);
  await expect(dialog.getByLabel('検索条件 参照名').locator('option')).toHaveText([
    '指定なし',
    'Same',
    'Same',
    'Zulu',
  ]);
  const assist = dialog.getByLabel('検索条件 自由入力', { exact: true });
  await assist.fill('Al');
  await expect(dialog.getByRole('listbox').getByRole('option')).toHaveText(['Alpha', 'Alpine']);
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'ArrowDown');
  await pressKey(assist, 'Enter');
  await expect(assist).toHaveValue('Alpine');
  await assist.fill('Al');
  await pressKey(assist, 'ArrowRight');
  await expect(assist).toHaveValue('Alpha');
  await assist.fill('Al');
  await pressKey(assist, 'Escape');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await assist.fill('al');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await assist.fill('free text');
  await expect(assist).toHaveValue('free text');
  await assist.fill('');
  await focusOn(dialog.getByLabel('検索条件 区分選択'));
  await pressKey(dialog.getByLabel('検索条件 区分選択'), 'End');
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await focusOn(required);
  await pressKey(required, 'Home');
  await pressKey(required, 'ArrowDown');
  await expect(required.locator('option:checked')).toHaveText('alpha');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '1', exact: true })).toHaveCount(0);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await expect(dialog.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText(
    'alpha',
  );
  await expect(dialog.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await dialog.getByLabel('検索条件 必須選択').selectOption({ label: 'beta' });
  await dialog.getByLabel('検索条件 参照名').selectOption({ label: 'Zulu' });
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByLabel('検索条件 区分選択').selectOption({ label: '指定なし' });
  await expect(dialog.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText(
    '指定なし',
  );
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'この行を選択', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '候補の記録編集', exact: true });
  await expect(child.getByLabel('自由入力', { exact: true })).toHaveValue('Alpha');
  await child
    .locator('.modal-actions')
    .getByRole('button', { name: '閉じる', exact: true })
    .click();
  await expect(dialog.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('beta');
  await expect(dialog.getByLabel('検索条件 参照名').locator('option:checked')).toHaveText('Zulu');
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const invalid = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"2":""}' },
  });
  expect(invalid.status()).toBe(422);
  const foreign = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"3":"foreign"}' },
  });
  expect(foreign.status()).toBe(422);
});

test('XF300 tab filters keep independent prompt selections across tab switches and reload', async ({
  page,
}) => {
  const f = promptListFixture('TabPrompt');
  const { project } = await install(page, f);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の明細.*TabPrompt_Inquiry/ }).click();
  await page.getByLabel('見出しキー ID').fill('H');
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  let panel = page.getByRole('tabpanel', { name: f.detail.name, exact: true });
  await expect(panel.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('beta');
  await panel.getByLabel('検索条件 必須選択').selectOption({ label: 'alpha' });
  await panel.getByLabel('検索条件 区分選択').selectOption({ label: '最後' });
  await expect(panel.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '別の候補タブ', exact: true }).click();
  await expect(
    page
      .getByRole('tabpanel', { name: '別の候補タブ', exact: true })
      .getByLabel('検索条件 必須選択')
      .locator('option:checked'),
  ).toHaveText('beta');
  await page.getByRole('tab', { name: f.detail.name, exact: true }).click();
  await expect(panel.getByLabel('検索条件 必須選択').locator('option:checked')).toHaveText('alpha');
  await reloadSettled(page);
  panel = page.getByRole('tabpanel', { name: f.detail.name, exact: true });
  await expect(panel.getByLabel('検索条件 区分選択').locator('option:checked')).toHaveText('最後');
  await expect(panel.getByRole('cell', { name: '2', exact: true })).toBeVisible();
});

test('record prompt choices follow exact numeric order instead of SQLite text order', async ({
  page,
}) => {
  const f = promptListFixture('NumericChoices');
  Object.assign(
    f.lookup.fields.find(({ id }) => id === 'TITLE')!,
    { type: 'DECIMAL', scale: 2 },
  );
  f.list.filters = [{ ...f.list.filters[3]!, options: 'PROMPT_LIST2' }];
  const { base, project } = await install(page, f, false);
  // Opening the standalone list requires a valid KUBUN for the record control too.
  const code = await page.request.post(base + '/execute/NumericChoices_CodesEdit/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { IDUSERKUBUN: 'STATE', KBUSERKUBUN: 'A', TXUSERKUBUN: '受付', SQLIST: '10' },
    },
  });
  expect(code.ok(), await code.text()).toBe(true);
  for (const [ID, TITLE] of [
    ['11', '10.00'],
    ['12', '2.00'],
  ]) {
    const response = await page.request.post(base + '/execute/NumericChoices_LookupEdit/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ID, TITLE } },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の一覧.*NumericChoices_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const control = page.getByRole('combobox', { name: '検索条件 参照名', exact: true });
  await expect(control.locator('option')).toHaveText(['2.00', '10.00']);
  await expect(control.locator('option:checked')).toHaveText('2.00');
});

test('empty required KUBUN is safe and disabled; optional blank remains available', async ({
  page,
}) => {
  const f = promptListFixture('EmptyPrompt');
  f.rows.fields.find((field) => field.id === 'STATE')!.attributes.TypeOptions = 'KUBUN(EMPTY)';
  f.list.filters = [
    { ...f.list.filters[1]!, options: 'PROMPT_LIST1', caption: '任意の空候補' },
    { ...f.list.filters[1]!, options: 'PROMPT_LIST2', caption: '必須の空候補' },
  ];
  const { base, project } = await install(page, f, false);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /候補の一覧.*EmptyPrompt_List/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(dialog.getByLabel('検索条件 任意の空候補')).toBeEnabled();
  await expect(dialog.getByLabel('検索条件 任意の空候補').locator('option')).toHaveText([
    '指定なし',
  ]);
  await expect(dialog.getByLabel('検索条件 必須の空候補')).toBeDisabled();
  await expect(dialog.getByLabel('検索条件 必須の空候補').locator('option')).toHaveText([
    '候補がありません',
  ]);
  const queried = page.waitForResponse(
    (response) =>
      response.url().includes(base + '/execute/runs/') &&
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'selectionQuery',
  );
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  const state = await (await queried).json();
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending.dialog.kind).toBe('selection');
  expect(state.pending.dialog.page.total).toBe(0);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const rejected = await page.request.get(base + '/execute/' + f.list.id + '/records', {
    params: { filters: '{"1":"invented"}' },
  });
  expect(rejected.status()).toBe(422);
});
