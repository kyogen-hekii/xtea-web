import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test, type Page } from './support/owner-test';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { newField, newTable, newFunction, type ApplicationDefinition } from '@xtea/model';
import { authoredApplyDefinition, importedApplyXml } from '../fixtures/application-apply';
import { completeReferenceFixture } from '../fixtures/reference-editor';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier as q } from '../../packages/storage/src/application-store';
import { chooseFiles, reloadSettled } from './support/settle';
import { readRecords } from './support/read-records';

function database(id: string) {
  return openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
}
// The Driver session's workspace receipt journal is created lazily by whichever Driver
// turn publishes first (e.g. the /run page reached after Apply); it is runtime
// bookkeeping, not part of the application schema that Apply or inspection may change.
const driverJournal = "tbl_name<>'xtea_workspace_receipts'";
function snapshot(id: string) {
  const db = database(id);
  try {
    return {
      schema: db
        .prepare(
          'SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE ' +
            driverJournal +
            ' ORDER BY type,name',
        )
        .all(),
      tables: db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND " +
            driverJournal +
            ' ORDER BY name',
        )
        .all()
        .map((table) => [table.name, db.prepare('SELECT * FROM ' + q(String(table.name))).all()]),
    };
  } finally {
    db.close();
  }
}
async function importWeb(page: Page, definition: ApplicationDefinition) {
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await expect(
    page.getByText('定義を読み込みました。保存前に内容を確認できます。', { exact: true }),
  ).toBeVisible();
}
const dialog = (page: Page) => page.getByRole('dialog', { name: '実行への適用内容', exact: true });
async function inspect(page: Page) {
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}
async function cancelInspection(page: Page) {
  await dialog(page).locator('button.button.secondary').click();
}
async function confirm(page: Page) {
  const check = dialog(page).getByRole('checkbox', { name: '置換・除去と退避内容を確認しました' });
  if (await check.count()) await check.check();
  await dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }).click();
}
test('unsupported Java SQL declarations remain editable but cannot replace the active revision', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: 'SQL 型の適用拒否' },
    })
  ).json();
  const definition = authoredApplyDefinition();
  const base = '/api/projects/' + project.id;
  const doc = definition.documents[0]!;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await inspect(page);
  await confirm(page);
  await expect(page).toHaveURL(/\/run$/);
  const activeSchema = snapshot(project.id).schema;
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  doc.tables[0]!.fields.push({
    ...newField('OBJECT_VALUE', 'Object'),
    type: '"Types"."BusinessDay"',
  });
  await importWeb(page, definition);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  await reloadSettled(page);
  const beforeInspection = snapshot(project.id);
  expect(beforeInspection.schema).toEqual(activeSchema);
  await inspect(page);
  await expect(dialog(page)).toContainText('D16(a)区分3: Java SQL UDT');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  expect(snapshot(project.id)).toEqual(beforeInspection);
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved).toMatchObject({ revision: 2, activeRevision: 1 });
  expect(saved.definition.documents[0].tables[0].fields).toContainEqual(
    expect.objectContaining({ id: 'OBJECT_VALUE', type: '"Types"."BusinessDay"' }),
  );
});

test('native default values: inspect/apply/copy/reload retain historical dates and end-of-day; DB identity refuses before apply', async ({
  page,
}) => {
  const response = await page.request.post('/api/projects', {
    data: { name: '共通SQL日時既定値' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { project } = await response.json();
  const definition = authoredApplyDefinition();
  const document = definition.documents.find((doc) => doc.kind === 'runtime')!;
  const table = newTable('TEMPORAL_ROWS', '日時既定値');
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    {
      ...newField('HIST_DATE', '歴史日付'),
      type: 'DATE',
      attributes: { Default: "DATE(CAST('1500365' AS VARCHAR(7)))" },
    },
    {
      ...newField('END_TIME', '一日の終端'),
      type: 'TIME',
      attributes: { Default: "TIME('12 AM')" },
    },
    {
      ...newField('END_STAMP', '終端日時'),
      type: 'TIMESTAMP',
      attributes: { Default: "TIMESTAMP(DATE('2028-02-29'),TIME('24:00:00'))" },
    },
    {
      ...newField('EXPR_DATE', '定数式日付'),
      type: 'DATE',
      attributes: { Default: "DATE(CASE WHEN TRUE THEN CAST('1' AS INTEGER)+2 ELSE 1/0 END)" },
    },
    {
      ...newField('DIVISION_DATE', '桁数付き除算'),
      type: 'DATE',
      attributes: {
        Default: 'DATE(1000000000000000000000000000001/2-499999999999999999999999999999+0.5)',
      },
    },
    {
      ...newField('JDBC_STAMP', '文字日付のJDBC変換'),
      type: 'TIMESTAMP',
      attributes: { Default: "TIMESTAMP('1582-10-10',TIME('24:00:00'))" },
    },
    {
      ...newField('TYPED_STAMP', '型付き日付の直接コピー'),
      type: 'TIMESTAMP',
      attributes: { Default: "TIMESTAMP(DATE('1582-10-10'),TIME('24:00:00'))" },
    },
    {
      ...newField('FUNCTION_DATE', '関数既定値'),
      type: 'DATE',
      attributes: {
        Default: 'DATE(CASE MONTH(CURRENT_DATE) WHEN IN (2,3) THEN MONTH(CURRENT_DATE) ELSE 4 END)',
      },
    },
    {
      ...newField('UTF16_DATE', 'UTF16既定値'),
      type: 'DATE',
      attributes: {
        Default:
          "DATE(LENGTH(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN VARCHAR('🙂x') ELSE VARCHAR('🙂') END))",
      },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables.push(table);
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 1', { exact: true })).toBeVisible();
  await inspect(page);
  await expect(dialog(page)).toContainText('日時既定値');
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  let db = database(project.id);
  const physical = physicalTable(db, document.id, table.id);
  try {
    db.function('current_date', () => '2028-02-29');
    db.exec('INSERT INTO ' + q(physical) + "(ID) VALUES('before')");
  } finally {
    db.close();
  }
  table.attributes.UpdateCounter = 'NEXT_COUNTER';
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  await inspect(page);
  await expect(dialog(page)).toContainText('テーブル属性変更:');
  await expect(dialog(page)).toContainText('NEXT_COUNTER');
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  db = database(project.id);
  try {
    expect(
      db
        .prepare('PRAGMA table_info(' + q(physical) + ')')
        .all()
        .map((column) => column.name),
    ).toContain('NEXT_COUNTER');
    db.function('current_date', () => '2030-03-01');
    db.exec('INSERT INTO ' + q(physical) + "(ID) VALUES('after')");
    expect(
      db
        .prepare(
          'SELECT HIST_DATE,END_TIME,END_STAMP,EXPR_DATE,DIVISION_DATE,JDBC_STAMP,TYPED_STAMP,FUNCTION_DATE,UTF16_DATE FROM ' +
            q(physical) +
            ' ORDER BY ID',
        )
        .all(),
    ).toEqual([
      {
        HIST_DATE: '1500-12-30',
        END_TIME: '24:00:00',
        END_STAMP: '2028-02-29 24:00:00',
        EXPR_DATE: '1970-01-03',
        DIVISION_DATE: '1970-01-01',
        JDBC_STAMP: '1582-10-20 24:00:00',
        TYPED_STAMP: '1582-10-10 24:00:00',
        FUNCTION_DATE: '1970-01-03',
        UTF16_DATE: '1970-01-02',
      },
      {
        HIST_DATE: '1500-12-30',
        END_TIME: '24:00:00',
        END_STAMP: '2028-02-29 24:00:00',
        EXPR_DATE: '1970-01-03',
        DIVISION_DATE: '1970-01-01',
        JDBC_STAMP: '1582-10-20 24:00:00',
        TYPED_STAMP: '1582-10-10 24:00:00',
        FUNCTION_DATE: '1970-01-02',
        UTF16_DATE: '1970-01-03',
      },
    ]);
  } finally {
    db.close();
  }
  table.fields.push({
    ...newField('CONNECTION_USER', 'DB接続利用者'),
    size: 200,
    attributes: { Default: 'USER' },
  });
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 3', { exact: true })).toBeVisible();
  const before = snapshot(project.id);
  await inspect(page);
  await expect(dialog(page)).toContainText('D15');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(before);
});

for (const imported of [false, true])
  test(`${imported ? 'imported inventory' : 'authored diary'}: UI save → inspect → cancel/apply → reload preserves complete values, source metadata and history`, async ({
    page,
  }) => {
    const response = imported
      ? await page.request.post('/api/imports', {
          data: {
            name: '在庫の適用',
            files: [
              { name: 'inventory.xeaf', base64: Buffer.from(importedApplyXml).toString('base64') },
            ],
          },
        })
      : await page.request.post('/api/projects', { data: { name: '日誌の適用' } });
    expect(response.ok(), await response.text()).toBe(true);
    const { project } = await response.json();
    const base = '/api/projects/' + project.id;
    await page.goto('/#/projects/' + project.id + '/editor');
    if (!imported) await importWeb(page, authoredApplyDefinition());
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('保存版 1', { exact: true })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    const document = saved.definition.documents.find(
      (doc: { kind: string }) => doc.kind === 'runtime',
    );
    const first = snapshot(project.id);
    await inspect(page);
    await expect(dialog(page)).toContainText('実行定義の変更');
    await cancelInspection(page);
    expect(snapshot(project.id)).toEqual(first);
    expect(
      (await (await page.request.get(base + '/application')).json()).activeRevision,
    ).toBeNull();
    await inspect(page);
    await confirm(page);
    await expect(dialog(page)).toBeHidden();
    expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
    const seed = async (fn: string, values: Record<string, string | null>) => {
      const response = await page.request.post(base + '/execute/' + fn + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values },
      });
      expect(response.ok(), await response.text()).toBe(true);
    };
    if (imported)
      await seed('Maintain', {
        SKU: 'X-1',
        QTY: '999999999999999999.12',
        PHOTO: 'AAH/',
        MEMO: null,
      });
    else {
      await seed('DAYS_EDIT', { DAY: '2028-02-29', TITLE: '日誌 🫖' });
      await seed('ENTRY_EDIT', { DAY: '2028-02-29', SEQ: '7', NOTE: '全値\n保持' });
    }
    const dbBefore = database(project.id);
    const mainTable = imported ? 'STOCK' : 'ENTRIES';
    const physical = physicalTable(dbBefore, document.id, mainTable);
    const originalRows = dbBefore.prepare('SELECT * FROM ' + q(physical)).all();
    const histories = dbBefore.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    const versions = dbBefore
      .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
      .all();
    const originalDefinition = dbBefore
      .prepare('SELECT * FROM xtea_definition_versions WHERE revision=1')
      .get();
    dbBefore.close();
    const updated: ApplicationDefinition = structuredClone(saved.definition);
    const next = updated.documents.find((doc) => doc.id === document.id)!;
    const table = next.tables.find((table) => table.id === mainTable)!;
    const renamed = imported ? 'MEMO' : 'NOTE';
    const field = table.fields.find((field) => field.id === renamed)!;
    field.id = 'DESCRIPTION';
    field.attributes.WebRenameFrom = renamed;
    table.fields.push({
      ...newField('CATEGORY', '分類'),
      nullable: false,
      attributes: { WebDefault: '標準' },
    });
    for (const key of table.keys)
      key.fields = key.fields.map((id) => (id === renamed ? 'DESCRIPTION' : id));
    for (const fn of next.functions)
      for (const item of [...fn.fields, ...fn.columns, ...fn.filters])
        item.source = item.source.replace(mainTable + '.' + renamed, mainTable + '.DESCRIPTION');
    if (imported) {
      const qty = table.fields.find((field) => field.id === 'QTY')!;
      qty.size = 21;
      qty.scale = 3;
    }
    await page.goto('/#/projects/' + project.id + '/editor');
    await importWeb(page, updated);
    await inspect(page);
    await expect(dialog(page)).toContainText('項目改名: ' + renamed + ' → DESCRIPTION');
    await expect(
      dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
    ).toBeDisabled();
    await cancelInspection(page);
    const cancelDb = database(project.id);
    try {
      expect(cancelDb.prepare('SELECT * FROM ' + q(physical)).all()).toEqual(originalRows);
    } finally {
      cancelDb.close();
    }
    expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
    await reloadSettled(page);
    await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
    await inspect(page);
    await confirm(page);
    await expect(dialog(page)).toBeHidden();
    await reloadSettled(page);
    const after = await (await page.request.get(base + '/application')).json();
    expect({
      revision: after.revision,
      activeRevision: after.activeRevision,
      activeDocument: after.activeDocument,
    }).toEqual({ revision: 2, activeRevision: 2, activeDocument: document.id });
    const dbAfter = database(project.id);
    try {
      expect(dbAfter.prepare('SELECT * FROM ' + q(physical)).all()).toEqual(
        imported
          ? [
              {
                SKU: 'X-1',
                QTY: '999999999999999999.120',
                PHOTO: new Uint8Array([0, 1, 255]),
                DESCRIPTION: null,
                CATEGORY: '標準',
                UPDCOUNTER: originalRows[0]!.UPDCOUNTER,
              },
            ]
          : [
              {
                DAY: '2028-02-29',
                SEQ: 7,
                DESCRIPTION: '全値\n保持',
                CATEGORY: '標準',
                UPDCOUNTER: originalRows[0]!.UPDCOUNTER,
              },
            ],
      );
      expect(dbAfter.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(
        histories,
      );
      expect(
        dbAfter.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
      ).toEqual(versions);
      expect(
        dbAfter.prepare('SELECT * FROM xtea_definition_versions WHERE revision=1').get(),
      ).toEqual(originalDefinition);
      expect(dbAfter.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok');
    } finally {
      dbAfter.close();
    }
    if (imported) {
      expect(after.definition.documents[0].sourceTree).toBe(
        saved.definition.documents[0].sourceTree,
      );
      expect(after.definition.documents[0].tables[0].attributes.Unrecognized).toBe('keep');
    } else expect(after.definition.documents[1]).toEqual(saved.definition.documents[1]);
    expect(
      readdirSync(join(e2eDataRoot(), project.id, 'backups'), {
        withFileTypes: true,
      }).filter((entry) => entry.isDirectory() && entry.name.startsWith('before-apply-')),
    ).toHaveLength(2);
  });

test('UI rejects stale data/draft/schema inspections, then rolls back a late failure and can reinspect/retry', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '適用競合と復旧' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = authoredApplyDefinition();
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  let plan = await (await page.request.get(base + '/application/plan/Journal')).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'Journal', planToken: plan.planToken },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/DAYS_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { DAY: '2028-01-01', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  definition.documents[0]!.tables[1]!.fields[1]!.size = 120;
  await page.request.put(base + '/application', { data: { revision: 1, definition } });
  await page.goto('/#/projects/' + project.id + '/editor');
  await inspect(page);
  let db = database(project.id);
  const physical = physicalTable(db, 'Journal', 'DAYS');
  db.prepare('UPDATE ' + q(physical) + ' SET TITLE=?').run('concurrent');
  db.close();
  const changed = snapshot(project.id);
  await confirm(page);
  await expect(dialog(page).getByRole('alert')).toContainText('差分確認後');
  expect(snapshot(project.id)).toEqual(changed);
  await cancelInspection(page);
  // Inject a genuine late SQLite failure after a valid inspection, not a fake HTTP response.
  db = database(project.id);
  db.exec(
    "CREATE TRIGGER fail_publish BEFORE UPDATE OF active ON xtea_application WHEN NEW.active=2 BEGIN SELECT RAISE(ABORT,'late failure'); END",
  );
  db.close();
  await inspect(page);
  const lateBefore = snapshot(project.id);
  await confirm(page);
  await expect(dialog(page).getByRole('alert')).toBeVisible();
  expect(snapshot(project.id)).toEqual(lateBefore);
  await cancelInspection(page);
  db = database(project.id);
  db.exec('DROP TRIGGER fail_publish');
  db.close();
  await inspect(page);
  // A concurrent draft must not be substituted by reusing the old dialog.
  definition.documents[0]!.functions[0]!.name = '別の保存版';
  await page.request.put(base + '/application', { data: { revision: 2, definition } });
  await confirm(page);
  await expect(dialog(page).getByRole('alert')).toContainText('版が変わっています');
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
  await cancelInspection(page);
  await reloadSettled(page);
  await inspect(page);
  db = database(project.id);
  db.exec('CREATE INDEX changed_schema ON ' + q(physical) + '(TITLE)');
  db.close();
  const changedSchema = snapshot(project.id);
  await confirm(page);
  await expect(dialog(page).getByRole('alert')).toContainText('差分確認後');
  expect(snapshot(project.id)).toEqual(changedSchema);
  await cancelInspection(page);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  plan = await (await page.request.get(base + '/application')).json();
  expect(plan.activeRevision).toBe(3);
  db = database(project.id);
  try {
    expect(db.prepare('SELECT * FROM ' + q(physical)).all()).toEqual([
      { DAY: '2028-01-01', TITLE: 'concurrent', UPDCOUNTER: 0 },
    ]);
  } finally {
    db.close();
  }
});

test('browser inspection rejects duplicate keys and precision loss, then applies valid composite PK and integer boundaries', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/imports', {
      data: {
        name: 'キーと境界',
        files: [
          { name: 'inventory.xeaf', base64: Buffer.from(importedApplyXml).toString('base64') },
        ],
      },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  const initial = await (await page.request.get(base + '/application')).json();
  const definition: ApplicationDefinition = initial.definition;
  const document = definition.documents[0]!;
  await page.request.put(base + '/application', { data: { revision: 0, definition } });
  const first = await (await page.request.get(base + '/application/plan/' + document.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id, planToken: first.planToken },
      })
    ).ok(),
  ).toBe(true);
  for (const [SKU, QTY] of [
    ['low', '-32768.00'],
    ['high', '32767.00'],
  ]) {
    expect(
      (
        await page.request.post(base + '/execute/Maintain/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { SKU, QTY, PHOTO: null, MEMO: 'same' } },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/editor');
  const table = document.tables[0]!;
  table.keys.push({ type: 'SK', fields: ['MEMO'] });
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('ユニークキーの重複');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  await cancelInspection(page);
  const before = database(project.id);
  const physical = physicalTable(before, document.id, table.id);
  const stored = before.prepare('SELECT * FROM ' + q(physical)).all();
  const history = before.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
  before.close();
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
  table.keys.pop();
  table.keys[0]!.fields = ['QTY', 'SKU'];
  const quantity = table.fields.find((field) => field.id === 'QTY')!;
  quantity.type = 'SMALLINT';
  quantity.scale = 0;
  quantity.size = 5;
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('主キー変更');
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await page.goto('/#/projects/' + project.id + '/editor');
  quantity.size = 4;
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('入力桁数');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  await cancelInspection(page);
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(3);
  const after = database(project.id);
  try {
    expect(after.prepare('SELECT * FROM ' + q(physical)).all()).toEqual(
      stored.map((row) => ({ ...row, QTY: Number(row.QTY) })),
    );
    expect(after.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
  } finally {
    after.close();
  }
});

test('review: invalid first publication stays inactive; additive and metadata-only widening preserve external CHECK and working audit', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Review lifecycle' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = authoredApplyDefinition();
  const doc = definition.documents[0]!;
  doc.functions[0]!.table = 'MISSING';
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('使用テーブルがありません');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  const rejected = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(rejected);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBeNull();
  doc.functions[0]!.table = 'DAYS';
  await importWeb(page, definition);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  for (const [fn, values] of [
    ['DAYS_EDIT', { DAY: '2028-02-29', TITLE: 'parent' }],
    ['ENTRY_EDIT', { DAY: '2028-02-29', SEQ: '7', NOTE: 'before' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 2, values },
        })
      ).ok(),
    ).toBe(true);
  let db = database(project.id);
  const physical = physicalTable(db, doc.id, 'ENTRIES');
  db.exec(
    'ALTER TABLE ' +
      q(physical) +
      " ADD COLUMN external TEXT CHECK(external IS NULL OR external='keep'); CREATE TABLE audit(value TEXT); CREATE TRIGGER audit AFTER UPDATE OF NOTE ON " +
      q(physical) +
      ' BEGIN INSERT INTO audit VALUES(NEW.NOTE); END',
  );
  const rows = db.prepare('SELECT * FROM ' + q(physical)).all();
  const history = db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
  db.close();
  doc.tables[0]!.fields.push(newField('APPENDED', '追加'));
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('項目追加: APPENDED');
  await expect(
    dialog(page).getByRole('checkbox', { name: '置換・除去と退避内容を確認しました' }),
  ).toHaveCount(0);
  const inspected = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(inspected);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(3);
  db = database(project.id);
  try {
    expect(db.prepare('SELECT * FROM ' + q(physical)).all()).toEqual(
      rows.map((row) => ({ ...row, APPENDED: null })),
    );
    expect(db.prepare('SELECT * FROM audit').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
    expect(() => db.exec('UPDATE ' + q(physical) + " SET external='wrong'")).toThrow(/CHECK/);
  } finally {
    db.close();
  }
  const record = (await readRecords(page, base + '/execute/ENTRY_EDIT/records', { settle: true }))
    .records[0];
  expect(
    (
      await page.request.put(base + '/execute/ENTRY_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 3,
          key: record.key,
          revision: record.revision,
          values: { NOTE: 'after' },
        },
      })
    ).ok(),
  ).toBe(true);
  db = database(project.id);
  let widenedRows;
  let widenedSchema;
  let widenedHistory;
  try {
    expect(db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after' }]);
    widenedRows = db.prepare('SELECT rowid,* FROM ' + q(physical)).all();
    widenedSchema = db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all();
    widenedHistory = db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
  } finally {
    db.close();
  }
  doc.tables[0]!.fields.find((field) => field.id === 'NOTE')!.size = 300;
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('VARCHAR(300,0)');
  await expect(
    dialog(page).getByRole('checkbox', { name: '置換・除去と退避内容を確認しました' }),
  ).toHaveCount(0);
  const beforeWidening = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(beforeWidening);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(4);
  db = database(project.id);
  try {
    expect(db.prepare('SELECT rowid,* FROM ' + q(physical)).all()).toEqual(widenedRows);
    expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all()).toEqual(
      widenedSchema,
    );
    expect(db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(widenedHistory);
    expect(() => db.exec('UPDATE ' + q(physical) + " SET external='wrong'")).toThrow(/CHECK/);
  } finally {
    db.close();
  }
  const wideRecord = (
    await readRecords(page, base + '/execute/ENTRY_EDIT/records', { settle: true })
  ).records[0];
  expect(
    (
      await page.request.put(base + '/execute/ENTRY_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 4,
          key: wideRecord.key,
          revision: wideRecord.revision,
          values: { NOTE: 'x'.repeat(250) },
        },
      })
    ).ok(),
  ).toBe(true);
  db = database(project.id);
  try {
    expect(db.prepare('SELECT * FROM audit').all()).toEqual([
      { value: 'after' },
      { value: 'x'.repeat(250) },
    ]);
  } finally {
    db.close();
  }
});

test('D7 inspection names retained index/trigger/views and refused CHECK before confirming a rebuild', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Unmanaged objects' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = authoredApplyDefinition();
  const doc = definition.documents[0]!;
  await page.request.put(base + '/application', { data: { revision: 0, definition } });
  const plan = await (await page.request.get(base + '/application/plan/' + doc.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id, planToken: plan.planToken },
      })
    ).ok(),
  ).toBe(true);
  for (const [fn, values] of [
    ['DAYS_EDIT', { DAY: '2028-02-29', TITLE: 'parent' }],
    ['ENTRY_EDIT', { DAY: '2028-02-29', SEQ: '7', NOTE: 'before' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  let db = database(project.id);
  const physical = physicalTable(db, doc.id, 'ENTRIES');
  db.exec(
    'CREATE INDEX external_index ON ' +
      q(physical) +
      '(length(NOTE)) WHERE NOTE IS NOT NULL;' +
      'CREATE VIEW external_view AS SELECT DAY,SEQ,NOTE FROM ' +
      q(physical) +
      ';' +
      'CREATE VIEW nested_view AS SELECT * FROM external_view;' +
      'CREATE TABLE external_audit(v TEXT); CREATE TRIGGER external_trigger AFTER UPDATE OF NOTE ON ' +
      q(physical) +
      ' BEGIN INSERT INTO external_audit VALUES(NEW.NOTE); END',
  );
  const objects = db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name IN ('external_index','external_view','nested_view','external_trigger') ORDER BY name",
    )
    .all();
  const rows = db.prepare('SELECT rowid,* FROM ' + q(physical)).all();
  db.close();
  const note = doc.tables[0]!.fields.find((field) => field.id === 'NOTE')!;
  note.attributes.WebDefault = 'default only';
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  for (const name of [
    'index external_index',
    'trigger external_trigger',
    'view external_view',
    'view nested_view',
  ])
    await expect(dialog(page)).toContainText('保持（SQLそのまま・依存を検査）: ' + name);
  const inspected = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(inspected);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
  db = database(project.id);
  try {
    expect(
      db
        .prepare(
          "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name IN ('external_index','external_view','nested_view','external_trigger') ORDER BY name",
        )
        .all(),
    ).toEqual(objects);
    expect(db.prepare('SELECT rowid,* FROM ' + q(physical)).all()).toEqual(rows);
    expect(db.prepare('SELECT * FROM nested_view').all()).toEqual(
      rows.map(({ DAY, SEQ, NOTE }) => ({ DAY, SEQ, NOTE })),
    );
    expect(
      db
        .prepare(
          'SELECT DAY FROM ' +
            q(physical) +
            ' INDEXED BY external_index WHERE length(NOTE)=6 AND NOTE IS NOT NULL',
        )
        .all(),
    ).toEqual(rows.map(({ DAY }) => ({ DAY })));
    db.prepare('UPDATE ' + q(physical) + ' SET NOTE=?').run('after');
    expect(db.prepare('SELECT * FROM external_audit').all()).toEqual([{ v: 'after' }]);
    db.exec(
      'ALTER TABLE ' +
        q(physical) +
        ' ADD COLUMN extension TEXT CONSTRAINT keep_note CHECK(length(NOTE)>0)',
    );
  } finally {
    db.close();
  }
  delete note.attributes.WebDefault;
  note.type = 'INTEGER';
  note.size = 10;
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  const beforeRefusal = snapshot(project.id);
  await inspect(page);
  await expect(dialog(page)).toContainText('keep_note');
  await expect(dialog(page)).toContainText('参照列・所有列を保持できません');
  await expect(dialog(page)).toContainText('変更:');
  await expect(dialog(page)).toContainText('型変更: NOTE');
  for (const object of [
    'index external_index',
    'view external_view',
    'view nested_view',
    'trigger external_trigger',
  ])
    await expect(dialog(page)).toContainText(object + ': 参照列を保持できません');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  // Inspect saves the draft; compare physical state only after that save.
  const refused = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(refused);
  expect(beforeRefusal.schema).toEqual(refused.schema);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
});

test('D11(c) dynamic reference inspection publishes enforced alias descendants by key shape and checks the current session at use', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Dynamic references' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = completeReferenceFixture('Dynamic');
  const doc = definition.documents[0]!;
  const table = doc.tables[0]!;
  table.references[0]!.attributes.FixedWhere = "REGION = 'USER_ATTRIBUTE:Region'";
  table.references[0]!.attributes.Optional = 'F';
  table.references[1]!.attributes.Optional = 'F';
  doc.scripts.push({
    id: 'login-region',
    name: '',
    event: 'LoginScript',
    phase: '',
    attributes: {},
    text: "session.setAttribute('Region','west');",
  });
  const scope = newFunction('Dynamic_Scope', table, 'XF000');
  scope.table = '';
  scope.scripts.push({
    id: 'set-region',
    name: '',
    event: 'execute',
    phase: '',
    attributes: {},
    text: "session.setAttribute('Region',instance.parmMap.get('Region'));",
  });
  doc.functions.push(scope);
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('動的参照 ' + table.id + '/');
  await expect(dialog(page)).toContainText('構文のみ検査');
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(1);
  // A missing optional upstream lookup makes downstream keys NULL; the native
  // empty-key rule skips those. Enforce the conditional root too so this case
  // observes an actual per-session membership check, not a NULL-key exemption.
  table.references[0]!.enforce = true;
  table.references[1]!.enforce = true;
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('D11(c)');
  await expect(dialog(page)).toContainText('強制参照とその依存キーは形を検査');
  await expect(dialog(page)).toContainText('条件は使用時の利用者セッションで確認');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeEnabled();
  const inspected = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(inspected);
  await inspect(page);
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
  const create = (fn: string, values: Record<string, string>) =>
    page.request.post(base + '/execute/' + fn + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 2, values },
    });
  expect(
    (
      await create(doc.tables[1]!.id + '_Edit', {
        SPACE: 'N',
        TOKEN: 'A',
        REGION: 'west',
        NUMBER: '9',
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await create(doc.tables[2]!.id + '_Edit', {
        ZONE: 'west',
        NO: '9',
        NAME: 'arrived',
        STATE: 'active',
      })
    ).ok(),
  ).toBe(true);
  expect((await create(table.id + '_Edit', { ID: 'one', TENANT: 'N', CODE: 'A' })).ok()).toBe(true);
  for (const [region, accepted] of [
    ['east', false],
    ['west', true],
  ] as const) {
    const changed = await (
      await page.request.post(base + '/execute/' + scope.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 2,
          parameters: { Region: region },
        },
      })
    ).json();
    expect(changed.status, changed.error).toBe('completed');
    expect(
      (await (await page.request.get(base + '/execute')).json()).session.attributes.Region,
    ).toBe(region);
    const before = snapshot(project.id);
    const response = await create(table.id + '_Edit', { ID: 'two', TENANT: 'N', CODE: 'A' });
    expect(response.ok()).toBe(accepted);
    if (!accepted) {
      expect(await response.text()).toContain('参照先');
      expect(snapshot(project.id)).toEqual(before);
    }
  }
  // Contextual ancestors still have strict key-shape checks even with valid
  // stored values. Publication must not test membership using this session.
  table.fields.find((field) => field.id === 'CODE')!.size = 9;
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('D11(c) 公開キー形');
  await expect(dialog(page)).toContainText('桁数');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  const before = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(before);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
});

test('D7 applies an unrelated-column type rebuild with unmanaged CHECK/default SQL, refusing a later change to its owning column', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Retained table CHECK' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = authoredApplyDefinition();
  const doc = definition.documents[0]!;
  await page.request.put(base + '/application', { data: { revision: 0, definition } });
  const firstPlan = await (await page.request.get(base + '/application/plan/' + doc.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id, planToken: firstPlan.planToken },
      })
    ).ok(),
  ).toBe(true);
  let db = database(project.id);
  const physical = physicalTable(db, doc.id, 'DAYS');
  const clause = "CONSTRAINT keep_extension CHECK(extension IN ('keep','also'))";
  const defaultClause = "CREATED_AT TEXT /* preserve exactly */ DEFAULT (datetime('now'))";
  db.exec(
    'ALTER TABLE ' +
      q(physical) +
      ' ADD COLUMN extension TEXT ' +
      clause +
      '; ALTER TABLE ' +
      q(physical) +
      ' ADD COLUMN ' +
      defaultClause,
  );
  db.close();
  expect(
    (
      await page.request.post(base + '/execute/DAYS_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { DAY: '2028-01-01', TITLE: '7' } },
      })
    ).ok(),
  ).toBe(true);
  db = database(project.id);
  db.exec('UPDATE ' + q(physical) + " SET extension='keep'");
  const originalSQL = String(
    db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql,
  );
  const rows = db.prepare('SELECT rowid,DAY,TITLE,extension,CREATED_AT FROM ' + q(physical)).all();
  const history = db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
  db.close();
  const title = doc.tables[1]!.fields.find((field) => field.id === 'TITLE')!;
  title.type = 'INTEGER';
  title.size = 10;
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('keep_extension');
  await expect(dialog(page)).toContainText('保持（句のSQLそのまま）');
  await expect(dialog(page)).toContainText('型・桁・必須: TITLE');
  await confirm(page);
  await expect(dialog(page)).toBeHidden();
  await reloadSettled(page);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
  db = database(project.id);
  try {
    const afterSQL = String(
      db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql,
    );
    expect(originalSQL).toContain(clause);
    expect(afterSQL).toContain(clause);
    expect(originalSQL).toContain(defaultClause);
    expect(afterSQL).toContain(defaultClause);
    expect(
      db.prepare('SELECT rowid,DAY,TITLE,extension,CREATED_AT FROM ' + q(physical)).all(),
    ).toEqual(rows.map((row) => ({ ...row, TITLE: 7 })));
    expect(db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
    expect(() => db.exec('UPDATE ' + q(physical) + " SET extension='bad'")).toThrow(/CHECK/);
    expect(db.prepare('SELECT extension FROM ' + q(physical)).get()!.extension).toBe('keep');
    db.exec('INSERT INTO ' + q(physical) + "(DAY,TITLE,extension) VALUES('2028-01-02',8,'also')");
    expect(
      db.prepare('SELECT CREATED_AT FROM ' + q(physical) + " WHERE DAY='2028-01-02'").get()!
        .CREATED_AT,
    ).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  } finally {
    db.close();
  }
  doc.tables[1]!.fields.push({
    ...newField('CREATED_AT', 'Created at'),
    type: 'INTEGER',
    size: 10,
  });
  await page.goto('/#/projects/' + project.id + '/editor');
  await importWeb(page, definition);
  await inspect(page);
  await expect(dialog(page)).toContainText('DEFAULT ' + physical + '/CREATED_AT');
  await expect(dialog(page)).toContainText('型変更: CREATED_AT');
  await expect(
    dialog(page).getByRole('button', { name: 'バックアップして適用', exact: true }),
  ).toBeDisabled();
  const refused = snapshot(project.id);
  await cancelInspection(page);
  expect(snapshot(project.id)).toEqual(refused);
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBe(2);
});
