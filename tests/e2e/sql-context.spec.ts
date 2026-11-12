import { expect, test } from './support/runtime-test';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import { openDatabase, closeDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled } from './support/settle';

test('owner SQL identity enables dynamic CURRENT_USER DEFAULT and FixedWhere; unset and locale profiles stay visibly refused', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'SQL接続context' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const document = newDocument('runtime', 'SQL_CONTEXT', 'SQL接続');
  const table = newTable('ROWS', 'SQL接続記録');
  table.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('OWNER', '接続ユーザー'), size: 128, attributes: { Default: 'CURRENT_USER' } },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const fn = newFunction('BROWSE', table, 'XF100');
  fn.attributes.FixedWhere = 'OWNER=CURRENT_USER';
  document.functions = [fn];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  const refused = await page.request.get(base + '/application/plan/' + document.id);
  expect(refused.ok()).toBe(true);
  const unsetPlan = await refused.json();
  expect(unsetPlan.planToken).toBe('');
  expect(JSON.stringify(unsetPlan.blockingIssues)).toContain('D15');
  await page.goto('/#/projects/' + project.id + '/editor');
  const panel = page.locator('.sql-context-panel');
  await panel.locator('summary').click();
  await expect(panel.getByText('SQL接続identityは未設定です。', { exact: true })).toBeVisible();
  await panel.getByLabel('SQL接続ユーザー', { exact: true }).fill('SQL_OWNER');
  await expect(panel.getByLabel('SQL現在のスキーマ', { exact: true })).toHaveValue('SQL_OWNER');
  await expect(
    panel.getByRole('button', { name: 'SQL接続identityを保存', exact: true }),
  ).toBeDisabled();
  await panel
    .getByRole('checkbox', {
      name: 'SQL接続identityの値と以後の評価への影響を確認した',
      exact: true,
    })
    .check();
  await panel.getByRole('button', { name: 'SQL接続identityを保存', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('保存しました');
  await expect(panel).toContainText('日時・case profileは未設定');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  const plan = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
  await expect(plan).toBeVisible();
  await plan.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(plan).toBeHidden();
  const insert = (id: number) => {
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
      db.prepare('INSERT INTO ' + physical + '(ID) VALUES(?)').run(id);
      return db.prepare('SELECT ID,OWNER FROM ' + physical + ' ORDER BY ID').all();
    } finally {
      closeDatabase(db);
    }
  };
  expect(insert(1)).toEqual([{ ID: 1, OWNER: 'SQL_OWNER' }]);
  await reloadSettled(page);
  await page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /SQL接続記録一覧.*BROWSE/ })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const listing = page.getByRole('dialog', { name: fn.name, exact: true });
  await expect(listing.getByRole('cell', { name: 'SQL_OWNER', exact: true })).toBeVisible();
  await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(listing).toBeHidden();
  await panel.locator('summary').click();
  await panel.getByLabel('SQL接続ユーザー', { exact: true }).fill('LATER_OWNER');
  await panel
    .getByRole('checkbox', {
      name: 'SQL接続identityの値と以後の評価への影響を確認した',
      exact: true,
    })
    .check();
  await panel.getByRole('button', { name: 'SQL接続identityを保存', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('保存しました');
  await settled(page);
  expect(insert(2)).toEqual([
    { ID: 1, OWNER: 'SQL_OWNER' },
    { ID: 2, OWNER: 'LATER_OWNER' },
  ]);
  await reloadSettled(page);
  await page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /SQL接続記録一覧.*BROWSE/ })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(listing.getByRole('cell', { name: 'LATER_OWNER', exact: true })).toBeVisible();
  await expect(listing.getByRole('cell', { name: 'SQL_OWNER', exact: true })).toHaveCount(0);
  await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(listing).toBeHidden();
  // Leaving the profile unset still refuses locale-dependent forms, even when
  // the connection identity has been configured. The definition stays editable.
  fn.attributes.FixedWhere = "DATE('February 29, 2028')=DATE('2028-02-29')";
  expect(
    (await page.request.put(base + '/application', { data: { revision: 1, definition } })).ok(),
  ).toBe(true);
  const locale = await page.request.get(base + '/application/plan/' + document.id);
  expect(locale.ok()).toBe(true);
  const localePlan = await locale.json();
  expect(localePlan.planToken).toBe('');
  expect(JSON.stringify(localePlan.blockingIssues)).toContain('D15');
  const current = await (await page.request.get(base + '/application')).json();
  expect(current.activeRevision).toBe(1);
  expect(current.definition.documents[0].functions[0].attributes.FixedWhere).toBe(
    fn.attributes.FixedWhere,
  );
});

for (const [profile, date] of [
  ['java8-en-US-long-utc-v1', 'February 29, 2028'],
  ['java8-ja-JP-long-utc-v1', '2028/02/29'],
] as const)
  test(
    'owner selects ' +
      profile +
      ': locale DEFAULT and expanding-case/date FixedWhere apply, run, reload and refuse after reset',
    async ({ page }) => {
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Locale profile' } })
      ).json();
      const base = '/api/projects/' + project.id,
        document = newDocument('runtime', 'LOCALE_CONTEXT', 'Locale context'),
        table = newTable('ROWS', 'Locale records');
      table.fields = [
        { ...newField('ID', '番号'), type: 'INTEGER', size: 10, nullable: false },
        {
          ...newField('DAY', '日付'),
          type: 'DATE',
          size: 10,
          attributes: { Default: "DATE('" + date + "')" },
        },
        { ...newField('MARK', '値'), type: 'VARCHAR', size: 1, attributes: { Default: "'ß'" } },
      ];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      document.tables = [table];
      const fn = newFunction('BROWSE', table, 'XF100');
      fn.attributes.FixedWhere = "DAY='" + date + "' AND UPPER(VARCHAR(MARK))='SS'";
      document.functions = [fn];
      const definition: ApplicationDefinition = {
        formatVersion: 2,
        documents: [document],
        mappings: [],
      };
      expect(
        (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
      ).toBe(true);
      const planBefore = await (
        await page.request.get(base + '/application/plan/' + document.id)
      ).json();
      expect(planBefore.planToken).toBe('');
      expect(JSON.stringify(planBefore.blockingIssues)).toContain('D15');
      await page.goto('/#/projects/' + project.id + '/editor');
      const panel = page.locator('.sql-context-panel');
      await panel.locator('summary').click();
      await panel.getByLabel('SQL接続ユーザー', { exact: true }).fill('LOCALE_OWNER');
      await panel
        .getByRole('combobox', { name: 'SQL日時・case互換profile', exact: true })
        .selectOption(profile);
      await expect(panel.getByLabel('SQL profileの書式例')).toContainText(
        profile.includes('en-US') ? 'February 29, 2000' : '2000/02/29',
      );
      const save = panel.getByRole('button', { name: 'SQL接続identityを保存', exact: true });
      await expect(save).toBeDisabled();
      expect(
        (await (await page.request.get(base + '/application/plan/' + document.id)).json())
          .planToken,
      ).toBe('');
      const confirm = panel.getByRole('checkbox', {
        name: 'SQL接続identityの値と以後の評価への影響を確認した',
        exact: true,
      });
      await confirm.check();
      await save.click();
      await expect(panel.getByRole('status')).toContainText('保存しました');
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await expect(dialog).toBeHidden();
      await settled(page);
      const read = (insert = false) => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
          if (insert) {
            db.exec('INSERT INTO ' + physical + '(ID) VALUES(1)');
            db.exec('INSERT INTO ' + physical + "(ID,DAY) VALUES(2,'2028-03-01')");
          }
          return db.prepare('SELECT ID,DAY,MARK FROM ' + physical + ' ORDER BY ID').all();
        } finally {
          closeDatabase(db);
        }
      };
      const rows = [
        { ID: 1, DAY: '2028-02-29', MARK: 'ß' },
        { ID: 2, DAY: '2028-03-01', MARK: 'ß' },
      ];
      expect(read(true)).toEqual(rows);
      await reloadSettled(page);
      await page
        .locator('.runner-layout .function-browser')
        .getByRole('button', { name: /Locale records一覧.*BROWSE/ })
        .click();
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const listing = page.getByRole('dialog', { name: fn.name, exact: true });
      await expect(listing).toBeVisible();
      await expect(listing.getByRole('cell', { name: 'ß', exact: true })).toHaveCount(1);
      await listing.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(listing).toBeHidden();
      await panel.locator('summary').click();
      await expect(
        panel.getByRole('combobox', { name: 'SQL日時・case互換profile', exact: true }),
      ).toHaveValue(profile);
      await panel
        .getByRole('combobox', { name: 'SQL日時・case互換profile', exact: true })
        .selectOption('');
      await expect(save).toBeDisabled();
      await confirm.check();
      await save.click();
      await expect(panel.getByRole('status')).toContainText('保存しました');
      await settled(page);
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
        expect(() => db.exec('INSERT INTO ' + physical + '(ID) VALUES(3)')).toThrow('D15');
      } finally {
        closeDatabase(db);
      }
      expect(read()).toEqual(rows);
    },
  );
