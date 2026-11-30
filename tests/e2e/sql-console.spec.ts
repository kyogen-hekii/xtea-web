import { expect, test } from './support/owner-test';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { newDocument, parseCreateTable, type ApplicationDefinition } from '@xtea/model';
import { importedApplyXml } from '../fixtures/application-apply';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled } from './support/settle';
import { physicalTable } from '../../packages/storage/src/application-store';

for (const imported of [false, true])
  test(`E18 ${imported ? 'imported' : 'authored'}: SQL draft undo/save/apply, query/update/error/module list and protected schema`, async ({
    page,
  }) => {
    const created = await page.request.post(imported ? '/api/imports' : '/api/projects', {
      data: imported
        ? {
            name: 'Imported SQL tools',
            files: [
              { name: 'inventory.xeaf', base64: Buffer.from(importedApplyXml).toString('base64') },
            ],
          }
        : { name: 'Authored SQL tools' },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { project } = await created.json();
    const base = '/api/projects/' + project.id;
    const initial = await (await page.request.get(base + '/application')).json();
    const definition: ApplicationDefinition = imported
      ? initial.definition
      : {
          formatVersion: 2,
          documents: [newDocument('runtime', 'Runtime', 'SQL application')],
          mappings: [],
        };
    const document = definition.documents.find((d) => d.kind === 'runtime')!;
    document.groups = [{ id: 'SQL_GROUP', name: 'SQL subsystem' }];
    const originalSource = document.sourceTree;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: initial.revision, definition },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    const panel = page.getByRole('region', { name: 'SQLツール', exact: true });
    await panel.getByRole('button', { name: 'SQLツールを開く', exact: true }).click();
    await expect(panel.getByLabel('SQL対象DB')).toBeEnabled();
    await panel.getByLabel('SQL作成先サブシステム').selectOption('SQL_GROUP');
    await panel
      .getByLabel('定義用CREATE TABLE')
      .fill(
        "CREATE TABLE CONSOLE_ROWS (ID INTEGER PRIMARY KEY, LABEL VARCHAR(30) DEFAULT 'first', AMOUNT DECIMAL(8,2), OTHER INTEGER REFERENCES PARENT(ID), UNIQUE(LABEL))",
      );
    await panel.getByRole('button', { name: 'SQLから表定義を追加', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('外部キー制約は無視');
    expect(
      (await (await page.request.get(base + '/application')).json()).definition.documents
        .find((d: { id: string }) => d.id === document.id)
        .tables.some((t: { id: string }) => t.id === 'CONSOLE_ROWS'),
    ).toBe(false);
    await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
    await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
    await panel.getByRole('button', { name: 'SQLから表定義を追加', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('重複');
    await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
    await page.getByLabel('テーブル定義を選ぶ', { exact: true }).selectOption('web:CONSOLE_ROWS');
    const editorName = imported ? 'Imported SQL rows' : 'Authored SQL rows';
    await page.getByLabel('テーブル名', { exact: true }).fill(editorName);
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    const savedDocument = saved.definition.documents.find(
      (d: { id: string }) => d.id === document.id,
    );
    expect(savedDocument.sourceTree).toBe(originalSource);
    expect(savedDocument.tables.find((t: { id: string }) => t.id === 'CONSOLE_ROWS')).toMatchObject(
      {
        group: 'SQL_GROUP',
        keys: [
          { type: 'PK', fields: ['ID'] },
          { type: 'SK', fields: ['LABEL'] },
        ],
      },
    );
    const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      expect(
        db.prepare("SELECT name FROM sqlite_schema WHERE name='CONSOLE_ROWS'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    const apply = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
    await expect(apply).toContainText('CONSOLE_ROWS');
    await apply.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect(apply).toBeHidden();
    await reloadSettled(page);
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await panel.getByRole('button', { name: 'SQLツールを開く', exact: true }).click();
    await panel.getByRole('button', { name: 'モジュールの一覧', exact: true }).click();
    await expect(
      panel.getByRole('table', { name: 'SQLモジュール一覧', exact: true }),
    ).toContainText(editorName);
    await expect(
      panel.getByRole('table', { name: 'SQLモジュール一覧', exact: true }),
    ).toContainText('N/A');
    const reader = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    let physical: string;
    try {
      physical = physicalTable(reader, document.id, 'CONSOLE_ROWS');
    } finally {
      reader.close();
    }
    const sql = panel.getByLabel('実行SQL', { exact: true });
    const execute = panel.getByRole('button', { name: 'SQLを実行', exact: true });
    await sql.fill(`INSERT INTO "${physical}" (ID) VALUES(1)`);
    await execute.click();
    await expect(panel.getByRole('alert')).toContainText('更新SQL');
    await panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }).check();
    await execute.click();
    await expect(panel.getByRole('status')).toContainText('更新件数: 1');
    await expect(
      panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }),
    ).not.toBeChecked();
    await sql.fill(`SELECT ID,LABEL FROM "${physical}"`);
    await execute.click();
    await expect(panel.getByRole('table', { name: 'SQL結果', exact: true })).toContainText('first');
    await sql.fill(
      'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<205) SELECT x FROM n',
    );
    await execute.click();
    await expect(panel.getByRole('status')).toContainText('表示 200 行');
    await expect(panel.getByRole('status')).toContainText('切り詰め');
    await sql.fill(`UPDATE "${physical}" SET LABEL='after' WHERE ID=1`);
    await panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }).check();
    await execute.click();
    await expect(panel.getByRole('status')).toContainText('更新件数: 1');
    await sql.fill('SELECT * FROM nonexistent_relation');
    await execute.click();
    await expect(panel.getByRole('alert')).toContainText('no such table');
    await sql.fill(`DROP TABLE "${physical}"`);
    await panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }).check();
    await execute.click();
    await expect(panel.getByRole('alert')).toContainText('適用');
    await sql.fill('DELETE FROM xtea_definition_versions');
    await panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }).check();
    await execute.click();
    await expect(panel.getByRole('alert')).toContainText('保護');
    await sql.fill(`SELECT ID,LABEL FROM "${physical}"`);
    await execute.click();
    await expect(panel.getByRole('table', { name: 'SQL結果', exact: true })).toContainText('after');
    await settled(page);
    const final = await (await page.request.get(base + '/application')).json();
    expect(final.activeRevision).toBe(2);
    expect(final.definition).toEqual(saved.definition);
  });

test('E18 RV-01 O02 removed table is visibly an archive and cannot be deleted', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Archive console' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const document = newDocument('runtime', 'ArchiveCase', 'Archive');
  document.tables = [parseCreateTable('CREATE TABLE RECORDS (ID INTEGER PRIMARY KEY)').table];
  const definition = { formatVersion: 2, documents: [document], mappings: [] };
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  let plan = await (await page.request.get(base + '/application/plan/' + document.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: {
          revision: 1,
          documentId: document.id,
          planToken: plan.planToken,
          confirmDestructive: true,
        },
      })
    ).ok(),
  ).toBe(true);
  const reader = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  let physical: string;
  try {
    physical = physicalTable(reader, document.id, 'RECORDS');
  } finally {
    reader.close();
  }
  expect(
    (
      await page.request.post(base + '/sql/execute', {
        data: {
          document: '',
          id: '',
          sql: `INSERT INTO "${physical}"(ID) VALUES(1)`,
          confirmed: true,
        },
      })
    ).ok(),
  ).toBe(true);
  document.tables = [];
  expect(
    (await page.request.put(base + '/application', { data: { revision: 1, definition } })).ok(),
  ).toBe(true);
  plan = await (await page.request.get(base + '/application/plan/' + document.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: {
          revision: 2,
          documentId: document.id,
          planToken: plan.planToken,
          confirmDestructive: true,
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  const panel = page.getByRole('region', { name: 'SQLツール', exact: true });
  await panel.getByRole('button', { name: 'SQLツールを開く', exact: true }).click();
  await panel.getByRole('button', { name: 'モジュールの一覧', exact: true }).click();
  await expect(
    panel
      .getByRole('table', { name: 'SQLモジュール一覧', exact: true })
      .getByRole('row')
      .filter({ hasText: physical }),
  ).toContainText('アーカイブ（復旧用・更新不可）');
  await panel.getByLabel('実行SQL', { exact: true }).fill(`DELETE FROM "${physical}"`);
  await panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }).check();
  await panel.getByRole('button', { name: 'SQLを実行', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('保護');
});

const testWithBoundSubDb = test.extend<{ boundSubDbProjectId: string }>({
  boundSubDbProjectId: [
    async ({ request }, use) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-e18-browser-'));
      try {
        const source = join(root, 'snapshot.sqlite');
        const writer = new DatabaseSync(source);
        try {
          writer.exec(
            "CREATE TABLE CATALOG(ID INTEGER PRIMARY KEY, LABEL TEXT); INSERT INTO CATALOG VALUES(1,'snapshot row'); CREATE TABLE extra(x)",
          );
        } finally {
          writer.close();
        }
        const { project } = await (
          await request.post('/api/projects', { data: { name: 'SQL sub-DB' } })
        ).json();
        const base = '/api/projects/' + project.id;
        const state = await (await request.get(base + '/application')).json();
        const document = state.definition.documents.find(
          (d: { kind: string }) => d.kind === 'runtime',
        );
        document.editorSystem.subDBs = [{ id: 'LOOKUP', attributes: { ID: 'LOOKUP' } }];
        expect(
          (
            await request.put(base + '/application', {
              data: { revision: 0, definition: state.definition },
            })
          ).ok(),
        ).toBe(true);
        await promisify(execFile)(
          process.execPath,
          [
            resolve('dist/server/subdb.mjs'),
            'bind',
            project.id,
            'LOOKUP',
            source,
            '--document',
            document.id,
          ],
          { env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() }, timeout: 45_000 },
        );
        await use(project.id);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    // Snapshot helper startup can consume the 30 s browser-test budget on its own.
    { timeout: 60_000 },
  ],
});

testWithBoundSubDb(
  'E18 chosen bound SQLite sub-DB lists names/N/A/counts, queries and refuses writes',
  async ({ page, boundSubDbProjectId }) => {
    await page.goto('/#/projects/' + boundSubDbProjectId + '/editor');
    const panel = page.getByRole('region', { name: 'SQLツール', exact: true });
    await panel.getByRole('button', { name: 'SQLツールを開く', exact: true }).click();
    await panel.getByLabel('SQL対象DB', { exact: true }).selectOption('1');
    await expect(
      panel.getByRole('checkbox', { name: '更新を確認して実行', exact: true }),
    ).toBeDisabled();
    await panel.getByRole('button', { name: 'モジュールの一覧', exact: true }).click();
    const modules = panel.getByRole('table', { name: 'SQLモジュール一覧', exact: true });
    await expect(modules).toContainText('CATALOG');
    await expect(modules).toContainText('N/A');
    await expect(modules.getByRole('row').filter({ hasText: 'CATALOG' })).toContainText('1');
    const sql = panel.getByLabel('実行SQL', { exact: true });
    const execute = panel.getByRole('button', { name: 'SQLを実行', exact: true });
    await sql.fill('SELECT * FROM CATALOG');
    await execute.click();
    await expect(panel.getByRole('table', { name: 'SQL結果', exact: true })).toContainText(
      'snapshot row',
    );
    await sql.fill('DELETE FROM CATALOG');
    await execute.click();
    await expect(panel.getByRole('alert')).toContainText('読取専用');
    await sql.fill('SELECT * FROM CATALOG');
    await execute.click();
    await expect(panel.getByRole('table', { name: 'SQL結果', exact: true })).toContainText(
      'snapshot row',
    );
  },
);
