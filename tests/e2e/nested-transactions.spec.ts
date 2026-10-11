import { expect, test } from '@playwright/test';
import { executionFixture } from '../fixtures/execution';
import { headerDetailFixture } from '../fixtures/header-detail';
import { batchFixture } from '../fixtures/batch-list';
import { newFunction } from '@xtea/model';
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

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} nested CHECK/reload/save checkpoints before parent browser cancel`, async ({
    page,
  }) => {
    const prefix = type === 'XF110' ? 'BatchBoundary' : 'AggregateBoundary';
    const batch = batchFixture(prefix);
    const definition = type === 'XF110' ? batch.definition : headerDetailFixture(prefix);
    const document = definition.documents[0]!;
    const child = document.functions.find((fn) => fn.type === type)!;
    const root =
      type === 'XF110' ? batch.root : newFunction(prefix + '_Root', document.tables[0]!, 'XF000');
    root.name = '取引境界の親';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${child.id}');
          var later=instance.createTableOperator('Update','${document.tables[0]!.id}');later.addKeyValue('TENANT','2026');
          ${type === 'XF110' ? "later.addKeyValue('ID',3);later.setValueOf('COUNT',99);" : "later.addKeyValue('CODE','A');later.setValueOf('TITLE','pending parent');"}
          later.execute();var d=session.getOptionDialog();d.addOption('戻る');d.request('保存後の親');instance.cancelWithMessage('親を中止しました');`,
      },
    ];
    if (type === 'XF310') document.functions.push(root);
    else {
      child.filters = [];
      child.scripts = [];
      child.attributes.InitialListing = 'T';
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: document.id },
        })
      ).ok(),
    ).toBe(true);
    if (type === 'XF110') {
      const seed = await (
        await page.request.post(base + '/execute/' + batch.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seed.status).toBe('completed');
    } else {
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
            data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
            data: {
              definitionRevision: 1,
              values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
            },
          })
        ).ok(),
      ).toBe(true);
    }
    const observe = () => {
      const db = openDatabase(join(resolve('.scratch/e2e-projects'), project.id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              'SELECT * FROM ' +
                quoteIdentifier(physicalTable(db, document.id, document.tables[0]!.id)) +
                ' ORDER BY 1,2',
            )
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = observe();
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(root.name + '.*' + root.id) }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    let editor = page.getByRole('dialog', { name: child.name, exact: true });
    if (type === 'XF110') {
      await editor.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
      await editor.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
      await editor.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
      await editor.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
      await expect(editor.getByRole('status')).toContainText('業務データは未保存');
    } else {
      await editor.getByLabel('プロジェクト名', { exact: true }).fill('checkpoint');
      await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
      await expect(editor.getByRole('alert')).toContainText('まだ保存していません');
    }
    expect(observe()).toEqual(before);
    await page.reload();
    editor = page.getByRole('dialog', { name: child.name, exact: true });
    if (type === 'XF110')
      await expect(editor.getByRole('textbox', { name: '1行 数量', exact: true })).toHaveValue(
        '12',
      );
    else
      await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue('checkpoint');
    await editor
      .getByRole('button', { name: type === 'XF110' ? '更新' : 'まとめて保存', exact: true })
      .click();
    let parent = page.getByRole('dialog', { name: '保存後の親', exact: true });
    await expect(parent).toBeVisible();
    const checkpoint = observe();
    if (type === 'XF110') expect(checkpoint.rows.at(-1)!.COUNT).toBe(12);
    else expect(checkpoint.rows[0]!.TITLE).toBe('checkpoint');
    expect(checkpoint.history.length).toBeGreaterThan(before.history.length);
    await page.reload();
    parent = page.getByRole('dialog', { name: '保存後の親', exact: true });
    await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(parent).toHaveCount(0);
    expect(observe()).toEqual(checkpoint);
  });
