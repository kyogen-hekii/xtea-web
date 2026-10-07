import { test, expect } from '@playwright/test';
import { checkListFixture } from '../fixtures/check-list';
import { executionFixture } from '../fixtures/execution';
import { headerRule, headerTabsFixture } from '../fixtures/header-tabs';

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
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '営業', exact: true })).toBeChecked();
  await page.reload();
  dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '製造', exact: true })).toBeChecked();
  await dialog.getByRole('checkbox', { name: '営業', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: '設計', exact: true }).focus();
  await page.keyboard.press('Space');
  await page.reload();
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
  await expect(page.getByRole('status')).toContainText('2件を保存しました');
  const records = await (
    await page.request.get(base + '/execute/BrowserChecks_List/records')
  ).json();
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
  await expect(page.getByRole('status')).toContainText('選択を取り消しました');
  expect(
    (await (await page.request.get(base + '/execute/BrowserChecks_List/records')).json()).total,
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
    await page.reload();
    dialog = page.getByRole('dialog', { name: 'Retained choices' });
    await expect(dialog.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    const owner = page.getByRole('dialog', { name: target.name, exact: true });
    if (type === 'XF100') {
      await expect(owner.getByRole('cell', { name: 'A;B', exact: true })).toBeVisible();
      await owner.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    } else {
      await expect(owner.getByLabel('説明', { exact: true })).toHaveValue('A;B');
      await owner.getByRole('button', { name: 'キャンセル', exact: true }).click();
    }
    await expect(page.getByRole('status')).toContainText('retained owner complete');
    const list = f.document.functions.find((fn) => fn.type === 'XF200')!;
    expect(
      (await (await page.request.get(base + '/execute/' + list.id + '/records')).json()).total,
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
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'original' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + f.editIds[0]! + '/records', {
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
  await page.reload();
  checklist = page.getByRole('dialog', { name: 'Header checks' });
  await expect(checklist.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
  await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
  checklist = page.getByRole('dialog', { name: 'Detail checks' });
  await expect(checklist.getByRole('checkbox', { name: 'Detail' })).toBeChecked();
  await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
  const header = page.getByRole('dialog', { name: f.header.name, exact: true });
  await expect(header.getByText('D', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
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
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Unsorted duplicates' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Beta', 'Alpha', 'Gamma']);
    await expect(dialog.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Gamma' })).not.toBeChecked();
    await expect
      .poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(720);
    await dialog.getByRole('checkbox', { name: 'Alpha' }).focus();
    await page.keyboard.press('Space');
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Large descending' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(260);
    await expect(dialog.locator('.checklist-rows label').first()).toHaveText('Row 259');
    await expect
      .poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(960);
    // Browser storage is a draft, not an authority: duplicate/unknown keys cannot create choices.
    await dialog.getByRole('checkbox', { name: 'Row 259' }).uncheck();
    await page.reload();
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
    await page.reload();
    dialog = page.getByRole('dialog', { name: 'Large descending' });
    await expect(dialog.getByRole('status')).toContainText('260件を選択');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Repeated descending' });
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Zulu', 'Alpha']);
    await expect(dialog.getByRole('status')).toContainText('2件を選択');
    await dialog.getByRole('checkbox', { name: 'Zulu' }).uncheck();
    await dialog.getByRole('checkbox', { name: 'Alpha' }).uncheck();
    await page.reload();
    dialog = page.getByRole('dialog', { name: 'Repeated descending' });
    await expect(dialog.getByRole('status')).toContainText('0件を選択');
    await page.keyboard.press('Escape');
    dialog = page.getByRole('dialog', { name: 'Window close' });
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Ascending reuse' });
    await expect(dialog.locator('.checklist-rows label')).toHaveText(['Alpha', 'Zulu']);
    await expect(dialog.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('selection tests complete');
  });
}
