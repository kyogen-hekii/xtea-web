import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import {
  borrowedIds,
  borrowedXf000Fixture,
  deleteBorrowed,
  insertBorrowed,
  updateBorrowed,
} from '../fixtures/owner-close-xf000';
import { headerDetailFixture } from '../fixtures/header-detail';
import { batchFixture } from '../fixtures/batch-list';
import { newFunction } from '@xtea/model';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { join } from 'node:path';
import { reloadSettled, settled, startAndSettle } from './support/settle';

import { test as workspaceTest } from '@playwright/test';
import { timerServer } from './support/timer-server';
import { seedWorkspaceRoot } from './support/workspace-root';

for (const imported of [false, true])
  workspaceTest(
    `W1a XF110 99 and passive form release the real Session turn (imported=${imported})`,
    async ({ page }) => {
      const server = await timerServer({ workspaceRoots: true });
      try {
        const f = await seedWorkspaceRoot(page, server.origin, imported);
        await f.start(f.writer);
        expect(await f.start(f.list.id)).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '99' },
        });
        const form = await f.start(f.edit, { ...f.key, INSTANCE_MODE: 'INQ' });
        expect(form.status).toBe('waiting');
        const response = await f.reply(form.id, {
          stepId: form.pending!.stepId,
          cancel: true,
          values: {},
        });
        expect(response.ok(), await response.text()).toBe(true);
        expect(await response.json()).toMatchObject({ status: 'completed', commits: 0 });
        expect((await f.start(f.read)).result?.TITLE).toBe('A');
        expect((await f.start(f.read, {}, true)).result?.TITLE).toBe('seed');
        expect((await f.start(f.read, { MODE: 'rewind' })).result?.TITLE).toBe('seed');
      } finally {
        await page.context().close();
        await server.close();
      }
    },
  );

test('private nested checkpoint renders a conflict, replays it, and resumes only after authorized receipt', async ({
  page,
}) => {
  const f = borrowedXf000Fixture(
    'imported',
    `
    ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
    instance.callFunction('${borrowedIds.child}');
    session.setAttribute('PARENT_AFTER','yes');
    ${insertBorrowed(4, 'C')}
  `,
    `
    session.setAttribute('RUNS',String(Number(session.getAttribute('RUNS')||0)+1));
    ${insertBorrowed(3, 'B')}
    try { instance.commit(); session.setAttribute('AFTER','yes'); }
    catch(e) { session.setAttribute('CAUGHT','yes'); }
    finally { session.setAttribute('FINALLY','yes'); }
  `,
  );
  let resolved = false;
  const run = f.run((phase, id) => {
    if (phase === 'retry' && (!resolved || id !== borrowedIds.child))
      throw Error('checkpoint retry denied');
  });
  try {
    f.workspace.conflicts.remaining = 1;
    const blocked = await run.start();
    if (blocked.kind !== 'merge-conflict') throw Error('Expected a retained checkpoint conflict');
    // Render the host's distinct outcome in a test-only presentation. No server
    // route or shipped browser option can construct this private graph (W1).
    await page.setContent('<output role="alert"></output>');
    const alert = page.getByRole('alert');
    await alert.evaluate((node, text) => {
      node.textContent = text;
    }, blocked.message);
    await expect(alert).toContainText('Not committed; pending work retained.');
    const pending = f.pending();
    expect(pending.rows).toEqual([
      { ID: 1, NOTE: 'A' },
      { ID: 3, NOTE: 'B' },
    ]);
    expect(pending.versions).not.toEqual(f.seed.versions);
    expect(pending.audit.slice(f.seed.audit.length)).toHaveLength(3);
    expect(f.committed()).toEqual(f.seed);
    expect(blocked.diagnostics).toEqual([]);
    expect(f.session.attributes).toEqual({ RUNS: '1' });
    expect(await run.start()).toBe(blocked);
    expect(() => run.retryCheckpoint('private-retry', blocked.conflict)).toThrow('retry denied');
    expect(f.workspace.calls).toEqual(['commit', 'wait']);
    resolved = true;
    const done = await run.retryCheckpoint('private-retry', blocked.conflict);
    expect(done).toMatchObject({
      kind: 'returned',
      diagnostics: [],
      receipts: [{ auditRows: 3 }],
      result: { returnMap: { RETURN_CODE: '00' } },
    });
    expect(await run.retryCheckpoint('private-retry', blocked.conflict)).toBe(done);
    expect(f.workspace.calls).toEqual(['commit', 'wait', 'resume', 'commit', 'rebase']);
    expect(f.session.attributes).toEqual({
      RUNS: '1',
      AFTER: 'yes',
      FINALLY: 'yes',
      PARENT_AFTER: 'yes',
    });
    expect(f.committed()).toEqual(pending);
    expect(f.pending().rows.at(-1)).toEqual({ ID: 4, NOTE: 'C' });
  } finally {
    await f.close();
  }
});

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
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: '後続処理' });
  await expect(dialog).toBeVisible();
  const rows = () => {
    // HTTP reads are denied during a write run; inspect via a separate SQLite connection.
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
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
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '後続処理' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByText('後続を中止しました', { exact: true })).toBeVisible();
  expect(rows()).toEqual([1, 2]);
  expect(errors).toEqual([]);
});

test('XF310 nested DELETE child checkpoint survives late error, parent resume, reload and cancel', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const prefix = 'DeleteBoundary';
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const child = document.functions.find((fn) => fn.type === 'XF310')!;
  child.buttons.push({ action: 'DELETE', caption: '見出しを削除' });
  child.scripts.push({
    id: 'delete-child',
    name: '',
    event: 'BD',
    phase: '',
    attributes: {},
    text: `if(!instance.getVariant('once')){instance.setVariant('once',true);instance.callFunction('${prefix}_NOTE_EDIT');session.setAttribute('pending','discard');throw Error('after delete child checkpoint');}`,
  });
  document.functions
    .find((fn) => fn.id === prefix + '_NOTE_EDIT')!
    .scripts.push({
      id: 'child-session',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text: "session.setAttribute('child','kept');",
    });
  const root = newFunction(prefix + '_Root', document.tables[0]!, 'XF000');
  root.name = '削除取引の親';
  root.table = '';
  root.scripts = [
    {
      id: 'parent',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var op=instance.createTableOperator('Insert','${prefix}_NOTE');op.setValueOf('DAY','2026-10-01');op.setValueOf('REF','A');op.setValueOf('TEXT','parent before child');op.execute();session.setAttribute('parent','kept');instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${child.id}');var later=instance.createTableOperator('Insert','${prefix}_NOTE');later.setValueOf('DAY','2026-10-03');later.setValueOf('REF','A');later.setValueOf('TEXT','discard parent');later.execute();session.setAttribute('pending','discard');var d=session.getOptionDialog();d.addOption('戻る');d.request('削除後の親');`,
    },
  ];
  document.functions.push(root);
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
  for (const [fn, values] of [
    [prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
    [prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  const observe = () => {
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      return {
        tables: document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quoteIdentifier(physicalTable(db, document.id, table.id)) +
                ' ORDER BY 1,2',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const attributes = async () =>
    (await (await page.request.get(base + '/execute')).json()).session.attributes;
  const before = observe();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(root.name + '.*' + root.id) }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const editor = page.getByRole('dialog', { name: child.name, exact: true });
  await editor.getByRole('button', { name: '行を削除', exact: true }).click();
  const remove = async () => {
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    await page
      .getByRole('dialog', { name: '見出し削除の確認', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click();
  };
  await remove();
  const form = page.getByRole('dialog').filter({ has: page.getByLabel('日付', { exact: true }) });
  await expect(form).toBeVisible();
  expect(observe()).toEqual(before);
  await reloadSettled(page);
  await form.getByLabel('日付', { exact: true }).fill('2026-10-02');
  await form.getByLabel('対象コード', { exact: true }).fill('A');
  await form.getByLabel('メモ', { exact: true }).fill('saved child');
  const resumed = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/runs\/[^/]+\/reply$/.test(response.url()) &&
      response.request().postDataJSON().action === 'save',
  );
  await form.getByRole('button', { name: '保存する', exact: true }).click();
  const waiting = await (await resumed).json();
  const parent = page.getByRole('dialog', { name: '削除後の親', exact: true });
  await expect(parent).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(waiting.pending.dialog.title).toBe('削除後の親');
  expect(waiting.errorDiagnostics.join('\n')).toContain('after delete child checkpoint');
  expect(waiting.commits).toBe(1);
  const checkpoint = observe();
  expect(checkpoint.tables[0]).toEqual(before.tables[0]);
  expect(checkpoint.tables[1]).toEqual([]);
  expect(checkpoint.tables[2]).toMatchObject([
    { DAY: '2026-10-01', TEXT: 'parent before child' },
    { DAY: '2026-10-02', TEXT: 'saved child' },
  ]);
  expect(checkpoint.history.slice(0, before.history.length)).toEqual(before.history);
  expect(checkpoint.history.slice(before.history.length).map((row) => row.operation)).toEqual([
    'operator-insert',
    'delete',
    'create',
  ]);
  expect(checkpoint.versions.slice(before.versions.length)).toMatchObject([
    { table_id: prefix + '_NOTE', record_key: '["2026-10-01"]' },
    { table_id: prefix + '_NOTE', record_key: '["2026-10-02"]' },
  ]);
  expect(await attributes()).toMatchObject({ parent: 'kept', child: 'kept' });
  await reloadSettled(page);
  await expect(parent).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(observe()).toEqual(checkpoint);
  await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent).toHaveCount(0);
  expect(observe()).toEqual(checkpoint);
  expect(await attributes()).toMatchObject({ parent: 'kept', child: 'kept', pending: 'discard' });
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
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
            },
          })
        ).ok(),
      ).toBe(true);
    }
    const observe = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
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
      await settled(page);
      await expect(editor.getByRole('status')).toContainText('業務データは未保存');
    } else {
      await editor.getByLabel('プロジェクト名', { exact: true }).fill('checkpoint');
      await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
      await expect(editor.getByRole('alert')).toContainText('まだ保存していません');
    }
    expect(observe()).toEqual(before);
    await reloadSettled(page);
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
    await settled(page);
    let parent = page.getByRole('dialog', { name: '保存後の親', exact: true });
    await expect(parent).toBeVisible();
    const checkpoint = observe();
    if (type === 'XF110') expect(checkpoint.rows.at(-1)!.COUNT).toBe(12);
    else expect(checkpoint.rows[0]!.TITLE).toBe('checkpoint');
    expect(checkpoint.history.length).toBeGreaterThan(before.history.length);
    await reloadSettled(page);
    parent = page.getByRole('dialog', { name: '保存後の親', exact: true });
    await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(parent).toHaveCount(0);
    expect(observe()).toEqual(checkpoint);
  });
