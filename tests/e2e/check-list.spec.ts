import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { checkListFixture } from '../fixtures/check-list';
import { readRecords } from './support/read-records';
import {
  checkListReportFixture,
  checkListReportStages,
  checkListReportTitle,
  type CheckListReportMode,
  type CheckListReportStage,
} from '../fixtures/check-list-report';
import {
  checkListHeaderReportFixture,
  checkListHeaderReportStages as outputStages,
  checkListHeaderReportTitle as outputTitle,
  checkListHeaderReportCode as outputCode,
  checkListHeaderReportPrefix as outputPrefix,
  type CheckListHeaderReportMode,
  type CheckListHeaderReportStage,
} from '../fixtures/check-list-header-detail-report';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { executionFixture } from '../fixtures/execution';
import { headerRule, headerTabsFixture } from '../fixtures/header-tabs';
import { retainedCheckListFixture } from '../fixtures/check-list-retained';
import { deleteCheckListFixture, deleteCheckListTitles } from '../fixtures/check-list-delete';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import {
  focusOn,
  pressFocused,
  pressKey,
  reloadSettled,
  settled,
  startAndSettle,
} from './support/settle';

test('checklist restores initial choices after reload, keeps filtered choices and saves once', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '複数選択の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = checkListFixture('BrowserChecks');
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
  let dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '営業', exact: true })).toBeChecked();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '製造', exact: true })).toBeChecked();
  await dialog.getByRole('checkbox', { name: '営業', exact: true }).uncheck();
  await focusOn(dialog.getByRole('checkbox', { name: '設計', exact: true }));
  await pressFocused(page, 'Space');
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '営業', exact: true })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '設計', exact: true })).toBeChecked();
  await dialog.getByLabel('候補を絞り込む').fill('製造');
  await expect(dialog.getByRole('status')).toContainText('2件を選択');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/check-list-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('2件を保存しました');
  const records = await readRecords(page, base + '/execute/BrowserChecks_List/records', {
    settle: true,
  });
  expect(records.total).toBe(2);
  expect(
    records.records
      .map((r: { values: Record<string, unknown> }) => r.values['BrowserChecks_Rows.NOTE'])
      .sort(),
  ).toEqual(['B', 'C']);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '対象をまとめて選択' })
    .getByRole('button', { name: 'キャンセル', exact: true })
    .click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('選択を取り消しました');
  expect(
    (await readRecords(page, base + '/execute/BrowserChecks_List/records', { settle: true })).total,
  ).toBe(2);
  expect(errors).toEqual([]);
});

for (const type of ['XF100', 'XF200'] as const) {
  test(`checklist resumes the retained ${type} field owner after reload`, async ({ page }) => {
    const f = executionFixture('Browser' + type);
    const target = f.document.functions.find((fn) => fn.type === type)!;
    target.name = 'Retained ' + type;
    target.scripts = [
      headerRule(
        `
      if(!instance.getVariant('chosen')) {
        var field=${f.table.id}_NOTE;
        var d=session.getCheckListDialog();d.clear();d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();
        d.request('Retained choices');
        if(field!==${f.table.id}_NOTE) throw Error('field identity lost');
        instance.setVariant('chosen',d.getListSelected());
      }
      ${f.table.id}_NOTE.value=instance.getVariant('chosen');
    `,
        type === 'XF100' ? 'AR' : 'BU',
        type === 'XF100' ? 'AR()' : 'BR()',
      ),
    ];
    f.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.setValueOf('NOTE','before');op.execute();
      instance.parmMap.put('ID',1);instance.parmMap.put('INSTANCE_MODE','EDIT');
      instance.callFunction('${target.id}');instance.rollback();
      instance.returnMap.put('RETURN_MESSAGE','retained owner complete');
    `;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: type } })
    ).json();
    const base = '/api/projects/' + project.id;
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
    let dialog = page.getByRole('dialog', { name: 'Retained choices' });
    await dialog.getByRole('checkbox', { name: 'Alpha' }).check();
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: 'Retained choices' });
    await expect(dialog.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    await settled(page);
    const owner = page.getByRole('dialog', { name: target.name, exact: true });
    if (type === 'XF100') {
      await expect(owner.getByRole('cell', { name: 'A;B', exact: true })).toBeVisible();
      await owner.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    } else {
      await expect(owner.getByLabel('説明', { exact: true })).toHaveValue('A;B');
      await owner.getByRole('button', { name: 'キャンセル', exact: true }).click();
    }
    await settled(page);
    await expect(page.getByRole('status')).toContainText('retained owner complete');
    const list = f.document.functions.find((fn) => fn.type === 'XF200')!;
    expect(
      (await readRecords(page, base + '/execute/' + list.id + '/records', { settle: true })).total,
    ).toBe(type === 'XF100' ? 1 : 0); // Normal list close commits; record cancel rolls back.
  });
}

test('XF300 header and detail checklist callers resume in the same browser frame', async ({
  page,
}) => {
  const f = headerTabsFixture('BrowserHeaderChecks');
  f.header.scripts.push(
    headerRule(`
    var held=${f.headerTableId}_TITLE;
    var d=session.getCheckListDialog();d.clear();d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();d.request('Header checks');
    if(held!==${f.headerTableId}_TITLE) throw Error('header identity');
    held.value=d.getListSelected();
  `),
  );
  f.details[0]!.scripts.push(
    headerRule(
      `
    var held=${f.details[0]!.table}_LABEL;
    if(instance.getFieldObjectByID('${f.headerTableId}','TITLE').value!=='A;B') throw Error('header selection');
    var d=session.getCheckListDialog();d.addRow('D','Detail',true);d.request('Detail checks');
    if(held!==${f.details[0]!.table}_LABEL) throw Error('detail identity');
    held.value=d.getListSelected();
  `,
      'AR',
      'AR()',
    ),
  );
  f.root.scripts[0]!.text += "instance.returnMap.put('RETURN_MESSAGE','header owner complete');";
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Header checks' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.projectEditId + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'original' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + f.editIds[0]! + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let checklist = page.getByRole('dialog', { name: 'Header checks' });
  await checklist.getByRole('checkbox', { name: 'Alpha' }).check();
  await reloadSettled(page);
  checklist = page.getByRole('dialog', { name: 'Header checks' });
  await expect(checklist.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
  await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
  await settled(page);
  checklist = page.getByRole('dialog', { name: 'Detail checks' });
  await expect(checklist.getByRole('checkbox', { name: 'Detail' })).toBeChecked();
  await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: f.header.name, exact: true });
  await expect(header.getByText('D', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('header owner complete');
});

for (const prefix of ['ManyChecks', 'AlternateChecks']) {
  test(`large checklist, duplicate mapping, width, sort and repeated cancellation (${prefix})`, async ({
    page,
  }) => {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    const f = checkListFixture(prefix);
    f.root.scripts[0]!.text = `
      var d=session.getCheckListDialog();d.clear();d.setWidth(720);
      d.addRow('B','Beta',true);d.addRow('A','Alpha');d.addRow('C','Gamma');
      d.addRow('C','Ignored duplicate',true);d.addRow('D','Beta',true);
      if(d.request('Unsorted duplicates')!==0 || d.getListSelected()!=='D;A') throw Error('unsorted map differs');
      for(var i=0;i<260;i++) d.addRow('K'+i,'Row '+String(i).padStart(3,'0'),true);
      d.setWidth(960);d.sortList(false);
      if(d.request('Large descending')!==0 || d.getListSelected().split(';').length!==260 || !d.isSelected('K259') || d.getRowCount()!==260) throw Error('large selection lost');
      d.clear();d.addRow('A','Alpha',true);d.addRow('Z','Zulu',true);
      if(d.request('Repeated descending')!==-1 || d.getListSelected()!=='' || d.getRowCount()!==2) throw Error('cancel differs');
      d.addRow('A','Alpha',true);d.sortList();
      if(d.request('Window close')!==-1 || d.getListSelected()!=='') throw Error('close differs');
      d.addRow('A','Alpha',true);d.addRow('Z','Zulu');
      if(d.request('Ascending reuse')!==0 || d.getListSelected()!=='A') throw Error('reuse differs');
      instance.returnMap.put('RETURN_MESSAGE','selection tests complete');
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
    let dialog = page.getByRole('dialog', { name: 'Unsorted duplicates' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Beta', 'Alpha', 'Gamma']);
    await expect(dialog.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Gamma' })).not.toBeChecked();
    await expect
      .poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(720);
    await focusOn(dialog.getByRole('checkbox', { name: 'Alpha' }));
    await pressFocused(page, 'Space');
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    await settled(page);
    dialog = page.getByRole('dialog', { name: 'Large descending' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(260);
    await expect(dialog.locator('.checklist-rows label').first()).toHaveText('Row 259');
    await expect
      .poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(960);
    // Browser storage is a draft, not an authority: duplicate/unknown keys cannot create choices.
    await dialog.getByRole('checkbox', { name: 'Row 259' }).uncheck();
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: 'Large descending' });
    await expect(dialog.getByRole('checkbox', { name: 'Row 259' })).not.toBeChecked();
    await expect(dialog.getByRole('status')).toContainText('259件を選択');
    await dialog.getByRole('checkbox', { name: 'Row 259' }).check();
    await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find(
        (key) =>
          key.startsWith('xtea-checklist:') &&
          JSON.parse(sessionStorage.getItem(key) ?? '[]').length === 260,
      )!;
      const keys = JSON.parse(sessionStorage.getItem(key)!);
      sessionStorage.setItem(key, JSON.stringify([...keys, keys[0], 'forged']));
    });
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: 'Large descending' });
    await expect(dialog.getByRole('status')).toContainText('260件を選択');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    await settled(page);
    dialog = page.getByRole('dialog', { name: 'Repeated descending' });
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Zulu', 'Alpha']);
    await settled(page);
    await expect(dialog.getByRole('status')).toContainText('2件を選択');
    await dialog.getByRole('checkbox', { name: 'Zulu' }).uncheck();
    await dialog.getByRole('checkbox', { name: 'Alpha' }).uncheck();
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: 'Repeated descending' });
    await expect(dialog.getByRole('status')).toContainText('0件を選択');
    const cancelling = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await pressFocused(page, 'Escape');
    const cancelled = await cancelling;
    expect(cancelled.ok()).toBe(true);
    // Checklist Escape is a plain -1 reply, never the screen-specific MENU route.
    expect(cancelled.request().postDataJSON()).toEqual({
      stepId: expect.any(String),
      cancel: true,
      checked: [],
      values: {},
    });
    dialog = page.getByRole('dialog', { name: 'Window close' });
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await settled(page);
    dialog = page.getByRole('dialog', { name: 'Ascending reuse' });
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Alpha', 'Zulu']);
    await expect(dialog.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    await settled(page);
    await expect(page.getByRole('status')).toContainText('selection tests complete');
  });
}

for (const schedule of [false, true])
  for (const outcome of ['save', 'decline', 'exception', 'checkpoint', 'rollback'] as const)
    test(`XF310 DELETE checklist ${schedule ? 'date' : 'compound'} ${outcome}: BD/AD choices survive reload and shared transactions`, async ({
      page,
    }) => {
      const f = deleteCheckListFixture(schedule);
      f.root.scripts[0]!.text =
        Object.entries(f.key)
          .map(([key, value]) => `instance.parmMap.put('${key}',${JSON.stringify(value)});`)
          .join('') +
        (outcome === 'exception' || outcome === 'checkpoint'
          ? "instance.parmMap.put('FAIL_AT','Header AD');"
          : '') +
        (outcome === 'checkpoint'
          ? "instance.parmMap.put('BOUNDARY','commit');"
          : outcome === 'rollback'
            ? "instance.parmMap.put('BOUNDARY','rollback');"
            : '') +
        f.root.scripts[0]!.text;
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Delete checklist ' + outcome } })
      ).json();
      const base = '/api/projects/' + project.id;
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
      for (const key of [f.key, f.otherKey]) {
        expect(
          (
            await page.request.post(base + '/execute/HeaderEdit/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: { ...key, TITLE: 'original' } },
            })
          ).ok(),
        ).toBe(true);
        for (const TEXT of ['one', 'two'])
          expect(
            (
              await page.request.post(base + '/execute/LineEdit/records', {
                headers: recordSeedHeaders(),
                data: { definitionRevision: 1, values: { ...f.rowLinks(key), TEXT } },
              })
            ).ok(),
          ).toBe(true);
      }
      const observe = () => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          return {
            tables: f.document.tables.map((table) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quoteIdentifier(physicalTable(db, f.document.id, table.id)) +
                    ' ORDER BY rowid',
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
      const baseline = observe();
      const expectClosed = async (reason: string, commits: number) => {
        await expect(editor).toHaveCount(0);
        await settled(page);
        await expect(page.getByRole('status')).toContainText('delete checklist complete');
        const done = await (await page.request.get(base + '/execute/runs/' + runId)).json();
        expect(done).toMatchObject({ status: 'completed', commits, result: { RETURN_CODE: '99' } });
        expect(done.pending).toBeUndefined();
        expect(done.logs.join('\n')).toContain(reason);
      };
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      const editor = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
      await expect(editor.getByRole('region', { name: /^明細行 / })).toHaveCount(2);
      const runId = (await (await page.request.get(base + '/execute')).json()).execution.id;
      for (const region of await editor.getByRole('region', { name: /^明細行 / }).all())
        await region.getByRole('button', { name: '行を削除', exact: true }).click();
      const answer = async (
        title: string,
        expected: ReturnType<typeof observe>,
        decline = false,
      ) => {
        let checklist = page.getByRole('dialog', { name: title, exact: true });
        await expect(checklist.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
        await checklist.getByRole('checkbox', { name: 'Alpha' }).check();
        await reloadSettled(page);
        checklist = page.getByRole('dialog', { name: title, exact: true });
        await expect(checklist.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
        await expect(checklist.getByRole('status')).toContainText('2件を選択');
        expect(observe()).toEqual(expected);
        await checklist
          .getByRole('button', { name: decline ? 'キャンセル' : '選択を確定', exact: true })
          .click();
      };
      if (outcome === 'save') {
        await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
        for (const title of deleteCheckListTitles.slice(0, 2)) await answer(title, baseline);
        await expect(
          editor.getByRole('button', { name: '削除を取り消す', exact: true }),
        ).toHaveCount(2);
        expect(observe()).toEqual(baseline);
      }
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
      await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
      expect(observe()).toEqual(baseline);
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
      // The successful CHECK admitted those rows before confirmation; consume
      // that queue without reopening either BD checklist on DELETE.
      for (const title of deleteCheckListTitles.slice(outcome === 'save' ? 2 : 0, 6))
        await answer(title, baseline);
      if (outcome === 'rollback') {
        await expectClosed('delete boundary rollback', 0);
        await reloadSettled(page);
        await expect(editor).toHaveCount(0);
        expect(observe()).toEqual(baseline);
        expect(errors).toEqual([]);
        return;
      }
      await expect(page.getByRole('dialog', { name: 'Header AD', exact: true })).toBeVisible();
      const checkpoint = observe();
      if (outcome === 'checkpoint') {
        expect(checkpoint.tables[0]).toEqual(baseline.tables[0]);
        expect(checkpoint.tables[1]).toHaveLength(2);
        expect(checkpoint.tables[2]).toMatchObject([{ ID: 1, VALUE: 'pending' }]);
        expect(checkpoint.history.length - baseline.history.length).toBe(3);
        expect(
          checkpoint.versions.filter(
            (row) => !baseline.versions.some((prior) => prior.token === row.token),
          ),
        ).toHaveLength(3);
      } else expect(checkpoint).toEqual(baseline);
      await answer('Header AD', checkpoint, outcome === 'decline');
      if (outcome === 'save') {
        await settled(page);
        await expect(page.getByRole('status')).toContainText('delete checklist complete');
        const after = observe();
        expect(after.tables[0]).toHaveLength(1);
        expect(after.tables[1]).toHaveLength(2);
        expect(after.tables[2]).toHaveLength(1);
        expect(after.history.length - baseline.history.length).toBe(4);
        expect(
          after.versions.filter(
            (row) => !baseline.versions.some((prior) => prior.token === row.token),
          ),
        ).toHaveLength(4);
        await reloadSettled(page);
        expect(observe()).toEqual(after);
      } else {
        await expectClosed(
          outcome === 'decline' ? 'delete checklist declined' : 'delete checklist exception',
          outcome === 'checkpoint' ? 1 : 0,
        );
        await reloadSettled(page);
        await expect(editor).toHaveCount(0);
        expect(observe()).toEqual(checkpoint);
      }
      expect(errors).toEqual([]);
    });

for (const type of ['XF110', 'XF310'] as const) {
  test(`${type} common owner checklist before/after evaluator writes restores choices, CHECK draft and saves once`, async ({
    page,
  }) => {
    const prefix = 'BrowserAtomic' + type;
    const f = retainedCheckListFixture(type, prefix);
    if (type === 'XF310')
      f.root.scripts[0]!.text =
        "instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');" +
        f.root.scripts[0]!.text;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { project } = await (
      await page.request.post('/api/projects', {
        data: { name: prefix },
      })
    ).json();
    const base = '/api/projects/' + project.id;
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
    if (type === 'XF110') {
      const seed = await (
        await page.request.post(base + '/execute/' + f.batch.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seed.status, seed.error).toBe('completed');
    } else {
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
    }
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    if (type === 'XF110') {
      const owner = page.getByRole('dialog', { name: f.owner.name, exact: true });
      await owner.getByRole('button', { name: '検索', exact: true }).click();
      // Descending ID: the middle offer is ID 2, not the unchecked neighbouring rows.
      await owner.getByRole('checkbox', { name: '2行を選択', exact: true }).check();
      await owner.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
      await owner.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
      await owner.getByRole('textbox', { name: '1行 説明', exact: true }).fill('draft');
    } else {
      const owner = page.getByRole('dialog', { name: f.owner.name, exact: true });
      await owner.getByLabel('プロジェクト名', { exact: true }).fill('after');
      await owner
        .getByRole('region', { name: '明細行 1', exact: true })
        .getByLabel('作業名', { exact: true })
        .fill('draft');
    }
    const effects = async () =>
      await readRecords(page, base + '/execute/' + f.effectsList.id + '/records', { settle: true });
    // Read a noninteractive list of effects through an ordinary function definition.
    const ownerRecord = async () =>
      await (
        await page.request.post(
          base +
            '/execute/' +
            (type === 'XF110' ? f.batch.edit.id : prefix + '_PROJECT_EDIT') +
            '/record',
          { data: type === 'XF110' ? { TENANT: '2026', ID: '2' } : { TENANT: '2026', CODE: 'A' } },
        )
      ).json();
    // HTTP business reads are blocked during a write run. Inspect committed data via
    // a separate connection, never via the retained transaction's private connection.
    const observe = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          tables: f.document.tables.map((table) =>
            db
              .prepare(
                'SELECT * FROM ' +
                  quoteIdentifier(physicalTable(db, f.document.id, table.id)) +
                  ' ORDER BY rowid',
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
    const baseline = observe();
    const titles = [
      'Before owner mutation',
      'Before evaluator mutation',
      'Nested evaluator choices',
      'After evaluator mutation',
    ];
    const answer = async (title: string, committed = baseline) => {
      let checklist = page.getByRole('dialog', { name: title, exact: true });
      await expect(checklist.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
      const alpha = checklist.getByRole('checkbox', { name: 'Alpha' });
      // In the nested owner transition, a delayed restore must not steal focus.
      if (title === 'Nested evaluator choices') {
        await focusOn(alpha);
        await pressFocused(page, 'Space');
      } else await pressKey(alpha, 'Space');
      await expect(alpha).toBeFocused();
      await reloadSettled(page);
      checklist = page.getByRole('dialog', { name: title, exact: true });
      await expect(checklist.getByRole('status')).toContainText('2件を選択');
      expect(observe()).toEqual(committed);
      await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
    };
    await page
      .getByRole('dialog', { name: f.owner.name, exact: true })
      .getByRole('button', {
        name: type === 'XF110' ? '更新検査（CHECK）' : '入力を確認',
        exact: true,
      })
      .click();
    for (const title of titles) await answer(title);
    const owner = page.getByRole('dialog', { name: f.owner.name, exact: true });
    if (type === 'XF110') {
      await expect(owner.getByRole('textbox', { name: '1行 説明', exact: true })).toHaveValue(
        'draft',
      );
      await expect(owner.getByRole('textbox', { name: '1行 数量', exact: true })).toHaveValue('12');
    } else await expect(owner.getByLabel('プロジェクト名', { exact: true })).toHaveValue('after');
    const checkedData = observe();
    // XF110_SubList.java:1320–1360,1449–1452; XF310.java:1622,1661–1669,1764–1769:
    // CHECK runs BU and commits authored writes, but skips generated updates.
    const checkedEffects = process.env.XTEA_S12_FORCE_HOST === '1';
    if (checkedEffects) {
      const effectsIndex = f.document.tables.findIndex((table) => table.id === f.effects.id);
      expect(checkedData.tables.filter((_, index) => index !== effectsIndex)).toEqual(
        baseline.tables.filter((_, index) => index !== effectsIndex),
      );
      expect(checkedData.tables[effectsIndex]).toEqual([
        { ID: 1, VALUE: 7, UPDCOUNTER: 0 },
        { ID: 2, VALUE: 42, UPDCOUNTER: 0 },
      ]);
      expect(checkedData.history.slice(0, baseline.history.length)).toEqual(baseline.history);
      expect(
        checkedData.history.slice(baseline.history.length).map(({ operation, after_json }) => ({
          operation,
          after: JSON.parse(String(after_json)),
        })),
      ).toEqual([
        {
          operation: 'operator-insert',
          after: { table: f.effects.id, rows: [{ ID: '2', VALUE: '42', UPDCOUNTER: '0' }] },
        },
        {
          operation: 'operator-insert',
          after: { table: f.effects.id, rows: [{ ID: '1', VALUE: '7', UPDCOUNTER: '0' }] },
        },
      ]);
      expect(checkedData.versions.slice(0, baseline.versions.length)).toEqual(baseline.versions);
      expect(checkedData.versions.slice(baseline.versions.length)).toMatchObject([
        { table_id: f.effects.id, record_key: '["2"]' },
        { table_id: f.effects.id, record_key: '["1"]' },
      ]);
    } else expect(checkedData).toEqual(baseline);
    await reloadSettled(page);
    await page
      .getByRole('dialog', { name: f.owner.name, exact: true })
      .getByRole('button', { name: type === 'XF110' ? '更新' : 'まとめて保存', exact: true })
      .click();
    for (const title of [
      ...titles.slice(0, -1),
      checkedEffects ? 'After duplicate evaluator attempt' : titles.at(-1)!,
      ...(type === 'XF310' ? ['After detail mutation'] : []),
      'After owner mutation',
    ])
      await answer(title, checkedData);
    await settled(page);
    await expect(page.getByRole('status')).toContainText('retained checklist complete');
    const saved = await ownerRecord();
    expect(
      saved.values[type === 'XF110' ? f.batch.table.id + '.COUNT' : prefix + '_PROJECT.TITLE'],
    ).toBe(type === 'XF110' ? '12' : 'after');
    expect((await effects()).total).toBe(2);
    const committed = observe();
    expect(committed.history.length - baseline.history.length).toBe(type === 'XF110' ? 3 : 4);
    expect(committed.versions.length - baseline.versions.length).toBe(2);
    await reloadSettled(page);
    expect(observe()).toEqual(committed);
    expect(errors).toEqual([]);
  });
}

const outputCheckCases: {
  mode: CheckListHeaderReportMode;
  outcome: 'finish' | 'decline' | 'failure' | 'cancel' | 'native';
  direct?: boolean;
  stop?: CheckListHeaderReportStage | 'caller';
}[] = [
  { mode: 'ordinary', outcome: 'finish', direct: true },
  { mode: 'ordinary', outcome: 'finish' },
  { mode: 'ordinary', outcome: 'decline', stop: 'L:BR(unit)' },
  { mode: 'ordinary', outcome: 'failure', stop: 'N:AR()' },
  { mode: 'ordinary', outcome: 'cancel', stop: 'L:child' },
  { mode: 'checkpoint', outcome: 'failure', stop: 'L:AR()' },
  { mode: 'rollback', outcome: 'finish' },
  { mode: 'check', outcome: 'finish' },
  { mode: 'ordinary', outcome: 'failure', stop: 'caller' },
  { mode: 'ordinary', outcome: 'native', stop: 'H:BR', direct: true },
  { mode: 'ordinary', outcome: 'native', stop: 'L:BR', direct: true },
];
for (const alternate of [false, true])
  for (const { mode, outcome, direct = false, stop } of outputCheckCases)
    test(`XF390 checklist ${alternate ? 'imported compound' : 'Web single'} ${mode} ${direct ? 'direct' : 'common'} ${outcome} ${stop ?? ''}: header/detail/reference/output choices restore without replay across shared checkpoints`, async ({
      page,
    }) => {
      test.setTimeout(60000);
      const f = checkListHeaderReportFixture(alternate, mode);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.prefix } })
      ).json();
      const base = '/api/projects/' + project.id;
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
      const invoke = async (fn: string, parameters = {}) =>
        (
          await page.request.post(base + '/execute/' + fn + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters },
          })
        ).json();
      const seeded = await invoke(f.seed.id);
      expect(seeded.status, seeded.error).toBe('completed');
      const observe = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((t) => {
              const q = db.prepare(
                'SELECT * FROM ' +
                  quoteIdentifier(physicalTable(db, f.document.id, t.id)) +
                  ' ORDER BY rowid',
              );
              q.setReadBigInts(true);
              return q.all();
            }),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const attributes = async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes;
      const baseline = observe();
      let committed = baseline;
      const started = await invoke(direct ? f.report.id : f.root.id, {
        ...f.key,
        OUTCOME: outcome,
        STOP: stop ?? '',
      });
      expect(started.status, started.error).toBe('waiting');
      const url = base + '/execute/runs/' + started.id;
      const state = async () => (await page.request.get(url)).json();
      await page.goto('/#/projects/' + project.id + '/run');
      const answer = async (stage: string) => {
        const dialog = page.getByRole('dialog', { name: outputTitle(stage), exact: true });
        await expect(dialog).toBeVisible();
        const pending = await state();
        expect(pending.pending.dialog).toMatchObject({
          kind: 'checklist',
          width: 620,
          rows: [
            { key: 'A', label: 'Alpha', selected: false },
            { key: 'B', label: 'Beta', selected: true },
          ],
        });
        expect(pending.outputs ?? []).toEqual([]);
        await expect(
          page.getByRole('link', { name: 'PDFをダウンロード', exact: true }),
        ).toHaveCount(0);
        await expect(
          dialog.getByRole('checkbox', { name: 'Alpha', exact: true }),
        ).not.toBeChecked();
        await expect(dialog.getByRole('checkbox', { name: 'Beta', exact: true })).toBeChecked();
        const alpha = dialog.getByRole('checkbox', { name: 'Alpha', exact: true });
        if (stage === 'L:child') {
          await focusOn(alpha);
          await pressFocused(page, 'Space');
        } else await pressKey(alpha, 'Space');
        await expect(alpha).toBeFocused();
        await reloadSettled(page);
        await expect(alpha).toBeChecked();
        await expect(dialog.getByRole('checkbox', { name: 'Beta', exact: true })).toBeChecked();
        await expect(dialog.getByRole('status')).toContainText('2件を選択');
        await expect(dialog.locator('.checklist-rows label')).toHaveText(['Alpha', 'Beta']);
        expect(await state()).toEqual(pending);
        expect(observe()).toEqual(committed);
        for (const patch of [
          { checked: ['forged'] },
          { checked: ['A', 'A'] },
          { checked: ['A'], choice: 0 },
          { checked: ['A'], source: 'foreign-owner' },
          { checked: ['A'], stepId: crypto.randomUUID() },
        ]) {
          expect(
            (
              await page.request.post(url + '/reply', {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, ...patch },
              })
            ).ok(),
          ).toBe(false);
          expect(await state()).toEqual(pending);
          expect(observe()).toEqual(committed);
        }
        if (stage === stop && outcome === 'cancel') {
          expect((await page.request.delete(url, { data: {} })).ok()).toBe(true);
          expect(
            (
              await page.request.post(url + '/reply', {
                data: { stepId: pending.pending.stepId, checked: ['A', 'B'] },
              })
            ).ok(),
          ).toBe(false);
          await reloadSettled(page);
          return;
        }
        const responded = page.waitForResponse(
          (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
        );
        if (stage === stop && outcome === 'decline')
          await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
        else if (stage.endsWith(':BR()') && outcome === 'finish')
          await pressFocused(page, 'Escape');
        else await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
        const response = await responded;
        expect(response.ok()).toBe(true);
        const next = await response.json();
        const reply = response.request().postDataJSON();
        const replay = await page.request.post(url + '/reply', { data: reply });
        expect(replay.ok()).toBe(true);
        expect(await replay.json()).toEqual(next);
        expect(
          (
            await page.request.post(url + '/reply', {
              data: { ...reply, cancel: false, checked: ['B'] },
            })
          ).status(),
        ).toBe(409);
      };
      for (const stage of outputStages) {
        if (mode === 'checkpoint' && stage === 'L:AR()') {
          committed = observe();
          expect(committed.tables.at(-1)!.map((r) => r.CODE)).toEqual(outputPrefix);
          expect(committed.history.length - baseline.history.length).toBe(outputPrefix.length);
          expect(committed.versions.length - baseline.versions.length).toBe(outputPrefix.length);
          expect(await attributes()).toMatchObject({
            checkPARENT: 'pending',
            checkH_child: 'pending',
            checkL_child: 'pending',
          });
        }
        await answer(stage);
        if (
          (stage === stop && !['finish', 'native'].includes(outcome)) ||
          (await state()).status !== 'waiting'
        )
          break;
      }
      let done = await state();
      if (outcome === 'finish' || outcome === 'native' || stop === 'caller') {
        if (mode === 'check') {
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({ CHECK: 0 });
          expect(done.commits).toBe(1);
          expect(done.outputs ?? []).toEqual([]);
          expect(observe()).toEqual(baseline);
          expect((await attributes()).checkH_BR).toBe('pending');
        } else {
          const codes = (
            outcome === 'native' && stop === 'H:BR'
              ? outputStages.slice(0, 7)
              : mode === 'rollback'
                ? outputStages.slice(12)
                : outputStages
          ).map(outputCode);
          if (!direct && mode !== 'rollback') codes.unshift('PARENT');
          const checkpoint = observe();
          expect(checkpoint.tables.at(-1)!.map((r) => r.CODE)).toEqual(codes);
          expect(checkpoint.tables.slice(0, -1)).toEqual(baseline.tables.slice(0, -1));
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
          expect(done.commits).toBe(1);
          if (!direct) {
            committed = checkpoint;
            expect((await attributes()).checkcaller).toBeUndefined();
            await answer('caller');
            done = await state();
            expect(observe()).toEqual(checkpoint); // Successful report close survives caller rollback/failure.
          }
          if (stop === 'caller') {
            expect(done.status, done.error).toBe('completed');
            expect(done.logs.join('\n')).toContain('checklist failure: caller');
            expect(done.result).toEqual({
              ...f.key,
              OUTCOME: 'failure',
              STOP: 'caller',
              RETURN_CODE: '99',
              OUTPUT_ID: expect.stringMatching(/^[\da-f-]{36}$/),
              FILE_NAME: `report-${done.result.OUTPUT_ID}.pdf`,
              TRACE: outputStages.join('|'),
            });
            expect(done.outputs ?? []).toEqual([]);
          } else {
            expect(done.status, done.error).toBe('completed');
            expect(done.result.RETURN_CODE).toBe(outcome === 'native' ? '01' : '00');
            if (outcome === 'native' && stop === 'H:BR') expect(done.outputs ?? []).toEqual([]);
            else {
              expect(done.result.TRACE).toBe(outputStages.join('|'));
              expect(done.outputs).toHaveLength(1);
              const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
              await expect(link).toBeVisible();
              const event = page.waitForEvent('download');
              await link.click();
              const download = await event;
              const pdf = await inspectPdf(readFileSync((await download.path())!));
              for (const text of [
                'H selected A;B',
                'L selected A;B',
                'N selected A;B',
                'END OF REPORT',
              ])
                expect(pdf.text).toContain(text);
            }
          }
        }
      } else {
        if (!direct && outcome === 'failure') {
          expect(done.logs.join('\n')).toContain(`checklist failure: ${stop}`);
          expect(observe()).toEqual(committed);
          await answer('caller');
          done = await state();
          expect(done.status, done.error).toBe('completed');
          expect(done.result.RETURN_CODE).toBe('99');
        } else {
          if (!direct && outcome === 'decline') {
            expect(done.status, done.error).toBe('completed');
            expect(done.logs.join('\n')).toContain(`checklist declined: ${stop}`);
            expect(done.logs.join('\n')).toContain('caller session result');
            expect(done.result).toEqual({
              ...f.key,
              OUTCOME: 'decline',
              STOP: stop,
              RETURN_CODE: '99',
              FILE_NAME: expect.stringMatching(/^report-.+\.pdf$/),
            });
          } else {
            expect(done.status, done.error).toBe(outcome === 'cancel' ? 'cancelled' : 'failed');
            if (outcome !== 'cancel') {
              const diagnostic = `checklist ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`;
              expect(done.logs.join('\n')).toContain(diagnostic);
              expect(done.error).toContain(diagnostic);
            }
          }
        }
        expect(done.commits).toBe(mode === 'checkpoint' ? 1 : 0);
        expect(done.outputs ?? []).toEqual([]);
        expect(observe()).toEqual(committed);
      }
      const final = observe();
      await reloadSettled(page);
      expect(observe()).toEqual(final);
      const probe = await invoke(f.probe.id);
      expect(probe.result).toMatchObject({
        SELECTED: outcome === 'decline' || outcome === 'cancel' ? '' : 'A;B',
        COUNT: 2,
      });
      expect(errors).toEqual([]);
    });

const reportCheckCases: {
  mode: CheckListReportMode;
  outcome: 'finish' | 'decline' | 'failure' | 'cancel';
  direct?: boolean;
  stop?: CheckListReportStage;
}[] = [
  { mode: 'ordinary', outcome: 'finish', direct: true },
  { mode: 'ordinary', outcome: 'finish' },
  { mode: 'ordinary', outcome: 'decline', stop: 'BR(party)' },
  { mode: 'ordinary', outcome: 'decline', stop: 'child' },
  { mode: 'ordinary', outcome: 'failure', stop: 'AR()' },
  { mode: 'ordinary', outcome: 'cancel', stop: 'child' },
  { mode: 'checkpoint', outcome: 'failure', stop: 'AR()' },
  { mode: 'rollback', outcome: 'finish' },
  { mode: 'check', outcome: 'finish' },
];
for (const alternate of [false, true])
  for (const { mode, outcome, direct = false, stop } of reportCheckCases)
    test(`XF290 checklist ${alternate ? 'imported compound' : 'Web single'} ${mode} ${direct ? 'direct' : 'common'} ${outcome}${stop ? ' at ' + stop : ''}: BR/AR/child selections survive reload and shared checkpoints`, async ({
      page,
    }) => {
      const f = checkListReportFixture(alternate, mode);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.prefix } })
      ).json();
      const base = '/api/projects/' + project.id;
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
      for (const [fn, values] of [
        [f.prefix + '_PartyEdit', { CODE: 'P', LABEL: 'Reference party' }],
        [f.edit.id, { ...f.key, TITLE: 'Checklist report record', LOOKUP: 'P' }],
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
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((t) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quoteIdentifier(physicalTable(db, f.document.id, t.id)) +
                    ' ORDER BY rowid',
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
      const baseline = observe();
      let committed = baseline;
      const started = await (
        await page.request.post(
          base + '/execute/' + (direct ? f.report.id : f.root.id) + '/start',
          {
            data: {
              requestId: crypto.randomUUID(),
              definitionRevision: 1,
              parameters: { ...f.key, OUTCOME: outcome, STOP: stop ?? '' },
            },
          },
        )
      ).json();
      expect(started.status, started.error).toBe('waiting');
      const url = base + '/execute/runs/' + started.id;
      const state = async () => (await page.request.get(url)).json();
      await page.goto('/#/projects/' + project.id + '/run');
      for (const stage of checkListReportStages) {
        const dialog = page.getByRole('dialog', { name: checkListReportTitle(stage), exact: true });
        await expect(dialog).toBeVisible();
        if (mode === 'checkpoint' && stage === 'AR()') {
          committed = observe();
          expect(committed.tables[1]!.map((r) => r.CODE)).toEqual([
            'P',
            'PARENT',
            'EVENT_0',
            'EVENT_1',
            'EVENT_2',
            'EVENT_3',
            'CHILD',
          ]);
          expect(committed.history.length - baseline.history.length).toBe(6);
          expect(committed.versions.length - baseline.versions.length).toBe(6);
          expect(await attributes()).toMatchObject({
            checkParent: 'pending',
            checkChild: 'pending',
          });
        }
        expect(observe()).toEqual(committed);
        const pending = await state();
        await expect(dialog.getByRole('checkbox', { name: 'Beta', exact: true })).toBeChecked();
        await expect(
          dialog.getByRole('checkbox', { name: 'Alpha', exact: true }),
        ).not.toBeChecked();
        const alpha = dialog.getByRole('checkbox', { name: 'Alpha', exact: true });
        if (stage === 'child') {
          await focusOn(alpha);
          await pressFocused(page, 'Space');
        } else await pressKey(alpha, 'Space');
        await expect(alpha).toBeFocused();
        await reloadSettled(page);
        await expect(alpha).toBeChecked();
        await expect(dialog.getByRole('checkbox', { name: 'Beta', exact: true })).toBeChecked();
        await expect(dialog.getByRole('status')).toContainText('2件を選択');
        await expect(dialog.locator('.checklist-rows label')).toHaveText(['Alpha', 'Beta']);
        expect(await state()).toEqual(pending);
        expect(observe()).toEqual(committed);
        for (const patch of [
          { checked: ['forged'] },
          { checked: ['A', 'A'] },
          { checked: ['A'], action: 'save' },
          { checked: ['A'], stepId: crypto.randomUUID() },
        ]) {
          expect(
            (
              await page.request.post(url + '/reply', {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, ...patch },
              })
            ).ok(),
          ).toBe(false);
          expect(await state()).toEqual(pending);
          expect(observe()).toEqual(committed);
        }
        if (stage === stop && outcome === 'cancel') {
          expect((await page.request.delete(url, { data: {} })).ok()).toBe(true);
          expect(
            (
              await page.request.post(url + '/reply', {
                data: {
                  stepId: pending.pending.stepId,
                  cancel: false,
                  values: {},
                  checked: ['B', 'A'],
                },
              })
            ).ok(),
          ).toBe(false);
          await reloadSettled(page);
          break;
        }
        const responded = page.waitForResponse(
          (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
        );
        if (stage === stop && outcome === 'decline')
          await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
        else if (stage === 'BR()' && outcome === 'finish') await pressFocused(page, 'Escape');
        else await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
        const response = await responded;
        expect(response.ok()).toBe(true);
        const next = await response.json();
        const answer = response.request().postDataJSON();
        const replay = await page.request.post(url + '/reply', { data: answer });
        expect(replay.ok()).toBe(true);
        expect(await replay.json()).toEqual(next);
        expect(
          (
            await page.request.post(url + '/reply', {
              data: { ...answer, cancel: false, checked: ['B'] },
            })
          ).status(),
        ).toBe(409);
        if (stage === stop) break;
      }
      let done = await state();
      if (outcome === 'finish') {
        if (mode === 'check') {
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({ CHECK: 0 });
          expect(done.commits).toBe(1);
          expect(done.outputs ?? []).toEqual([]);
          expect(observe()).toEqual(baseline);
          expect((await attributes()).check0).toBe('pending');
        } else {
          const checkpoint = observe();
          const codes =
            mode === 'rollback'
              ? ['P', 'EVENT_4']
              : [
                  'P',
                  ...(direct ? [] : ['PARENT']),
                  'EVENT_0',
                  'EVENT_1',
                  'EVENT_2',
                  'EVENT_3',
                  'CHILD',
                  'EVENT_4',
                ];
          expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(codes);
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length - 1);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length - 1);
          expect(done.commits).toBe(1);
          if (!direct) {
            const caller = page.getByRole('dialog', {
              name: checkListReportTitle('caller'),
              exact: true,
            });
            await expect(
              caller.getByRole('checkbox', { name: 'Alpha', exact: true }),
            ).not.toBeChecked();
            await caller.getByRole('checkbox', { name: 'Alpha', exact: true }).check();
            await reloadSettled(page);
            await expect(
              caller.getByRole('checkbox', { name: 'Alpha', exact: true }),
            ).toBeChecked();
            expect(observe()).toEqual(checkpoint);
            expect((await attributes()).checkCallerAfter).toBeUndefined();
            await caller.getByRole('button', { name: '選択を確定', exact: true }).click();
            await expect(caller).toHaveCount(0);
            done = await state();
            expect(observe()).toEqual(checkpoint); // Report close survives parent rollback.
          }
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({
            child: 'A;B',
            'AR()': 'A;B',
            TRACE: 'BR|BR()|BR(party)|AR(party)|AR()|',
          });
          expect(done.outputs).toHaveLength(1);
          expect((await attributes()).check0).toBe('pending');
        }
      } else {
        if (!direct && outcome !== 'cancel') {
          expect(done.logs.join('\n')).toContain(
            `checklist ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
          );
          if (stop === 'child')
            expect(done.logs.join('\n')).toContain('parent did not share child result');
          expect(observe()).toEqual(committed);
          const caller = page.getByRole('dialog', {
            name: checkListReportTitle('caller'),
            exact: true,
          });
          await caller.getByRole('checkbox', { name: 'Alpha', exact: true }).check();
          await caller.getByRole('checkbox', { name: 'Beta', exact: true }).check();
          await caller.getByRole('button', { name: '選択を確定', exact: true }).click();
          await settled(page);
          done = await state();
          expect(done.status, done.error).toBe('completed');
          expect(done.result.RETURN_CODE).toBe('99');
        } else {
          expect(done.status, done.error).toBe(outcome === 'cancel' ? 'cancelled' : 'failed');
          if (outcome !== 'cancel')
            expect(done.error).toContain(
              `checklist ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
            );
        }
        expect(done.commits).toBe(mode === 'checkpoint' ? 1 : 0);
        expect(done.outputs ?? []).toEqual([]);
        expect(observe()).toEqual(committed);
      }
      const final = observe();
      await reloadSettled(page);
      expect(observe()).toEqual(final);
      expect(errors).toEqual([]);
    });
