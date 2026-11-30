import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { expect, test } from './support/owner-test';
import { e2eDataRoot } from './support/data-root';
import { pressFocused, reloadSettled, settled } from './support/settle';

test('owner sees distinct dialect/binding states and an unassigned publish error without exposing server credentials', async ({
  page,
}) => {
  const project = (
    await (await page.request.post('/api/projects', { data: { name: 'External catalog' } })).json()
  ).project;
  const path = '/api/projects/' + project.id;
  const doc = newDocument('runtime', 'Planning', 'Planning');
  const external = newTable('CATALOG', 'Catalog');
  external.attributes.DB = 'PLANNING';
  external.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  external.keys = [{ type: 'PK', fields: ['ID'] }];
  doc.tables = [external];
  doc.functions = [newFunction('CatalogList', external, 'XF100')];
  doc.editorSystem!.subDBs = [
    { id: 'PLANNING', attributes: { ID: 'PLANNING', Name: 'jdbc:postgresql:' } },
    { id: 'OTHER', attributes: { ID: 'OTHER', Name: 'jdbc:oracle:retained' } },
  ];
  const saved = await page.request.put(path + '/application', {
    data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const planResponse = await page.request.get(path + '/application/plan/Planning');
  expect(planResponse.ok()).toBe(true);
  const plan = await planResponse.json();
  expect(
    plan.changes.find(({ table }: { table: string }) => table === 'CATALOG').errors.join(),
  ).toContain('サーバー割当がありません');
  await page.goto('/#/projects/' + project.id);
  await page.getByText('サブDB接続状態', { exact: true }).click();
  const list = page.getByLabel('サブDB状態一覧');
  await expect(list).toContainText('PLANNING: PostgreSQL サーバー未割当または設定不正');
  await expect(list).toContainText('OTHER: 未対応の接続設定');
  const config = join(e2eDataRoot(), project.id, 'external-databases.json');
  try {
    writeFileSync(
      config,
      JSON.stringify({
        Planning: {
          PLANNING: {
            host: '127.0.0.1',
            port: 5432,
            database: 'protected_catalog_database',
            schema: 'public',
            user: 'protected_catalog_user',
            password: 'protected_catalog_secret',
            tls: true,
            writable: false,
          },
        },
      }),
      { mode: 0o600 },
    );
    await page.getByRole('button', { name: 'サブDB状態を再読込', exact: true }).click();
    await expect(list).toContainText('PLANNING: PostgreSQL サーバー割当済み（疎通未確認）');
    expect(await (await page.request.get(path + '/subdb')).text()).not.toContain(
      'protected_catalog',
    );
  } finally {
    rmSync(config, { force: true });
  }
});

test('PostgreSQL secondary-key Apply preserves refusal and requires confirmed fresh plans for managed changes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'External keys' } })
  ).json();
  const path = '/api/projects/' + project.id;
  const doc = newDocument('runtime', 'CatalogKeys', 'Catalog keys');
  const table = newTable('CONTACT', 'Contacts');
  table.attributes = { DB: 'DIRECTORY', ModuleID: 'Contact directory' };
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('EMAIL', 'Email')];
  table.keys = [
    { type: 'PK', fields: ['ID'] },
    { type: 'SK', fields: ['EMAIL'] },
  ];
  doc.tables = [table];
  doc.editorSystem!.subDBs = [
    { id: 'DIRECTORY', attributes: { ID: 'DIRECTORY', Name: 'jdbc:postgresql:' } },
  ];
  doc.functions = [newFunction('BrowseContacts', table, 'XF100')];
  const saved = await page.request.put(path + '/application', {
    data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  // Unit coverage exercises real local publication with an adapter fake. Here we
  // isolate the browser contract and stale-token response without a live PG host.
  let managed = false;
  await page.route('**' + path + '/application/plan/CatalogKeys', (route) =>
    route.fulfill({
      json: {
        revision: 1,
        documentId: doc.id,
        planToken: 'inspected',
        definitionChanges: [],
        issues: [],
        blockingIssues: [],
        changes: [
          {
            table: table.id,
            name: table.name,
            action: managed ? 'alter' : 'reuse',
            additions: [],
            differences: [
              'PostgreSQL: Contact directory',
              ...(managed ? ['副キー変更: EMAIL'] : []),
            ],
            errors: managed ? [] : ['PostgreSQLの物理副キーが定義と異なります。'],
            destructive: managed,
          },
        ],
      },
    }),
  );
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '実行への適用内容' });
  await expect(dialog).toContainText('PostgreSQLの物理副キーが定義と異なります。');
  await expect(dialog.getByRole('button', { name: 'バックアップして適用' })).toBeDisabled();
  const state = await (await page.request.get(path + '/application')).json();
  expect(state.activeRevision).toBeNull();
  expect(state.definition.documents[0].tables[0].keys).toContainEqual({
    type: 'SK',
    fields: ['EMAIL'],
  });
  await pressFocused(page, 'Escape');
  await expect(dialog).toBeHidden();
  managed = true;
  await page.route('**' + path + '/application/apply', (route) =>
    route.fulfill({ status: 409, json: { error: '差分確認後にPostgreSQL構造が変更されました。' } }),
  );
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await expect(dialog).toContainText('副キー変更: EMAIL');
  const apply = dialog.getByRole('button', { name: 'バックアップして適用' });
  await expect(apply).toBeDisabled();
  await dialog.getByRole('checkbox', { name: '置換・除去と退避内容を確認しました' }).check();
  const sent = page.waitForRequest(
    (request) => request.url().endsWith('/application/apply') && request.method() === 'POST',
  );
  await apply.click();
  expect((await sent).postDataJSON()).toMatchObject({
    revision: 1,
    documentId: doc.id,
    confirmDestructive: true,
    planToken: 'inspected',
  });
  await expect(dialog.getByRole('alert')).toContainText(
    '差分確認後にPostgreSQL構造が変更されました。',
  );
});

test('Editor saves and reloads a correlated FixedWhere on a PostgreSQL reference without a live binding', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'External reference' } })
  ).json();
  const path = '/api/projects/' + project.id;
  const doc = newDocument('runtime', 'ReferenceSystem', 'Reference system');
  const physicalId = { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false };
  const make = (id: string) => {
    const table = newTable(id, id);
    table.fields = [structuredClone(physicalId)];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    return table;
  };
  const request = make('REQUEST');
  const catalog = make('CATALOG');
  const permissions = make('PERMISSIONS');
  request.references = [
    {
      id: 'choice',
      target: catalog.id,
      alias: 'choice',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: ['ID'],
      enforce: true,
      attributes: {},
    },
  ];
  for (const table of [catalog, permissions]) table.attributes.DB = 'EXTERNAL';
  doc.editorSystem!.subDBs = [
    { id: 'EXTERNAL', attributes: { ID: 'EXTERNAL', Name: 'jdbc:postgresql:' } },
  ];
  doc.tables = [request, catalog, permissions];
  doc.functions = [newFunction('EditRequest', request, 'XF200')];
  expect(
    (
      await page.request.put(path + '/application', {
        data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByLabel('キー・参照のテーブル').selectOption(request.id);
  const predicate = 'EXISTS (SELECT 1 FROM PERMISSIONS p WHERE p.ID=CATALOG.ID)';
  await page.getByLabel('参照の固定条件', { exact: true }).fill(predicate);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await settled(page);
  await expect
    .poll(async () => {
      const state = await (await page.request.get(path + '/application')).json();
      return state.definition.documents[0].tables.find(
        ({ id }: { id: string }) => id === request.id,
      ).references[0].attributes.FixedWhere;
    })
    .toBe(predicate);
  await reloadSettled(page);
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByLabel('キー・参照のテーブル').selectOption(request.id);
  await expect(page.getByLabel('参照の固定条件', { exact: true })).toHaveValue(predicate);
});

test('a PostgreSQL repair suggestion changes only the draft and requires a new preview', async ({
  page,
}) => {
  const project = (
    await (await page.request.post('/api/projects', { data: { name: 'External repair' } })).json()
  ).project;
  const path = '/api/projects/' + project.id;
  const doc = newDocument('runtime', 'Repair', 'Repair');
  const table = newTable('ACCOUNT', 'Accounts');
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    { ...newField('NAME', 'Name'), size: 20 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  doc.tables = [table];
  doc.functions = [newFunction('List', table, 'XF100')];
  expect(
    (
      await page.request.put(path + '/application', {
        data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
      })
    ).ok(),
  ).toBe(true);
  // Isolate the UI contract; catalog construction is covered independently by the fake storage adapter.
  let previews = 0;
  await page.route('**' + path + '/application/plan/Repair', (route) => {
    const revision = ++previews;
    return route.fulfill({
      json: {
        revision,
        documentId: doc.id,
        planToken: 'inspected',
        definitionChanges: [],
        issues: [],
        blockingIssues: [],
        changes: [
          {
            table: table.id,
            name: table.name,
            action: 'reuse',
            additions: [],
            differences: [],
            errors: revision === 1 ? ['NAME: width mismatch'] : [],
            destructive: false,
            externalRepairs: revision === 1 ? [{ field: 'NAME', size: 40, nullable: false }] : [],
          },
        ],
      },
    });
  });
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '実行への適用内容' });
  await expect(dialog.getByRole('button', { name: 'バックアップして適用' })).toBeDisabled();
  await dialog.getByRole('button', { name: /NAME: PostgreSQL実体に下書きを合わせる/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('未保存の変更あり', { exact: true })).toBeVisible();
  const persisted = async () => (await page.request.get(path + '/application')).json();
  const savedField = async () => (await persisted()).definition.documents[0].tables[0].fields[1];
  expect(await persisted()).toMatchObject({ revision: 1, activeRevision: null });
  expect(await savedField()).toMatchObject({ size: 20, nullable: true });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await settled(page);
  expect(await persisted()).toMatchObject({ revision: 2, activeRevision: null });
  expect(await savedField()).toMatchObject({ size: 40, nullable: false });
  expect(previews).toBe(1);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await expect(dialog).toContainText('保存版 2');
  await expect(dialog.getByRole('button', { name: 'バックアップして適用' })).toBeEnabled();
  expect(previews).toBe(2);
});
