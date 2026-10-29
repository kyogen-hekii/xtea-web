import { e2eDataRoot } from './support/data-root';
import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { newField, type ApplicationDefinition } from '@xtea/model';
import { authoredApplyDefinition, importedApplyXml } from '../fixtures/application-apply';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier as q } from '../../packages/storage/src/application-store';
import { chooseFiles, reloadSettled } from './support/settle';
import { readRecords } from './support/read-records';

function database(id: string) {
  return openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
}
function snapshot(id: string) {
  const db = database(id);
  try {
    return {
      schema: db
        .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
        .all(),
      tables: db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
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
