import { expect, test } from '@playwright/test';
import { executionFixture } from '../fixtures/execution';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { resolve, join } from 'node:path';

test('nested child commit survives parent browser cancel and reload; uncommitted work does not', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '入れ子取引' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = executionFixture('NestedBrowser');
  f.child.scripts[0]!.text = `
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',2);op.setValueOf('COUNT',2);op.execute();instance.commit();
  `;
  f.root.scripts[0]!.text = `
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
    instance.callFunction('${f.child.id}');
    var later=instance.createTableOperator('Insert','${f.table.id}');
    later.setValueOf('ID',3);later.setValueOf('COUNT',3);later.execute();
    var dialog=session.getOptionDialog();dialog.addOption('取消');
    dialog.request('後続処理');instance.cancelWithMessage('後続を中止しました');
  `;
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
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '後続処理' });
  await expect(dialog).toBeVisible();
  const rows = () => {
    // HTTP reads are denied during a write run; inspect via a separate SQLite connection.
    const db = openDatabase(join(resolve('.scratch/e2e-projects'), project.id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT ID FROM ' +
            quoteIdentifier(physicalTable(db, f.document.id, f.table.id)) +
            ' ORDER BY ID',
        )
        .all()
        .map((row) => Number(row.ID));
    } finally {
      db.close();
    }
  };
  expect(rows()).toEqual([1, 2]);
  await page.reload();
  dialog = page.getByRole('dialog', { name: '後続処理' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('後続を中止しました');
  expect(rows()).toEqual([1, 2]);
  expect(errors).toEqual([]);
});
