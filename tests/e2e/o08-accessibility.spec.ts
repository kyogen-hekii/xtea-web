import { randomUUID } from 'node:crypto';
import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { newDocument, newTable, newFunction, type ApplicationDefinition } from '@xtea/model';
import { executionFixture } from '../fixtures/execution';
import { headerTabsManyFixture } from '../fixtures/header-tabs';
import { batchFixture } from '../fixtures/batch-list';
import { headerDetailFixture } from '../fixtures/header-detail';
import { reportFixture } from '../fixtures/report-pdf';
import { headerDetailReportFixture } from '../fixtures/header-detail-report';
import { readRecords } from './support/read-records';
import { inputDialogFixture } from '../fixtures/input-dialog';
import {
  exportRuntimeFunctionsXml,
  importLegacyFiles,
  applicationFromLegacy,
} from '@xtea/legacy-import';
import {
  focusOn,
  pressFocused,
  pressKey,
  reloadHeld,
  reloadSettled,
  settled,
} from './support/settle';
import { fits, installO08, longLabel, operate } from './support/o08';

for (const width of [1440, 390]) {
  test(`O08 ${width}: named input/error/status, IME/textarea, rejected draft/retry/reload and large shared dialogs`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = inputDialogFixture('Access' + width);
    f.root.scripts[0]!.text = `
      var d=session.getInputDialog();
      var amount=d.addField('Amount','NUMERIC',0,'amount');amount.setDecimal(2);amount.setSize(10);amount.setValue(1.25);
      var note=d.addField('${longLabel}','TEXTAREA',1,'note');note.setSize(500);
      if(d.request('Accessible input')!==0)throw Error('cancelled');
      var o=session.getOptionDialog();for(var i=0;i<40;i++)o.addOption('Option '+i+' ${longLabel}');
      instance.returnMap.put('OPTION',o.request('Many options'));
      var c=session.getCheckListDialog();for(var i=0;i<120;i++)c.addRow(String(i),'Choice '+i+' ${longLabel}',false);
      c.request('Many choices');instance.returnMap.put('CHOICES',c.getListSelected());
      instance.returnMap.put('RETURN_MESSAGE','Accessible complete');`;
    await installO08(page, f.definition).then(async ({ project }) =>
      page.goto('/#/projects/' + project.id + '/run'),
    );
    await operate(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: 'Accessible input', exact: true });
    const amount = dialog.getByLabel('Amount', { exact: true });
    await expect(dialog).toHaveAccessibleName('Accessible input');
    await expect(amount).toBeFocused();
    let replies = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/reply')) replies++;
    });
    for (const properties of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { ctrlKey: true },
      { shiftKey: true },
    ])
      await amount.dispatchEvent('keydown', { key: 'Enter', bubbles: true, ...properties });
    const note = dialog.getByLabel(longLabel, { exact: true });
    await note.fill('first line');
    await pressKey(note, 'Enter');
    await expect(note).toHaveValue('first line\n');
    expect(replies).toBe(0);
    // Native Tab stays inside the modal; no accidental submission.
    await focusOn(amount);
    await pressFocused(page, 'Tab');
    await expect(note).toBeFocused();
    await amount.fill('1.234');
    await operate(dialog.getByRole('button', { name: '確定', exact: true }));
    await expect(amount).toBeFocused();
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(amount).toHaveAccessibleDescription(/Amount/);
    await expect(dialog.getByRole('alert')).toContainText('Amount');
    await reloadSettled(page);
    await expect(amount).toHaveValue('1.234');
    await expect(amount).toBeFocused();
    await expect(note).toHaveValue('first line\n');
    await test.info().attach('browser-accessibility-semantics-error', {
      body: await dialog.ariaSnapshot(),
      contentType: 'text/plain',
    });
    await fits(page);
    await amount.fill('2.25');
    // Hold an actual submission; keyboard cannot send stale/duplicate replies.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/reply', async (route) => {
      await held;
      await route.continue();
    });
    await operate(dialog.getByRole('button', { name: '確定', exact: true }));
    await expect(dialog).toHaveAttribute('aria-busy', 'true');
    await expect(dialog.getByRole('status')).toContainText('処理しています');
    await test.info().attach('browser-accessibility-semantics-pending', {
      body: await dialog.ariaSnapshot(),
      contentType: 'text/plain',
    });
    await expect(amount).toBeDisabled();
    const before = replies;
    await dialog.dispatchEvent('keydown', { key: 'Enter', bubbles: true });
    await dialog.dispatchEvent('keydown', { key: 'Escape', bubbles: true });
    expect(replies).toBe(before);
    release();
    const options = page.getByRole('dialog', { name: 'Many options', exact: true });
    await expect(options).toBeVisible();
    await settled(page);
    await page.unroute('**/reply');
    await pressKey(
      options.getByRole('button', { name: 'Option 0 ' + longLabel, exact: true }),
      'End',
    );
    const last = options.getByRole('button', { name: 'Option 39 ' + longLabel, exact: true });
    await expect(last).toBeFocused();
    await fits(page);
    await operate(last);
    const choices = page.getByRole('dialog', { name: 'Many choices', exact: true });
    await choices.getByLabel('候補を絞り込む').fill('Choice 119 ');
    await choices.getByRole('checkbox').check();
    await expect(choices.getByRole('status')).toContainText('1件を選択');
    await reloadSettled(page);
    await choices.getByLabel('候補を絞り込む').fill('Choice 119 ');
    await expect(choices.getByRole('checkbox')).toBeChecked();
    await fits(page);
    await operate(choices.getByRole('button', { name: '選択を確定', exact: true }));
    await expect(page.getByRole('status').filter({ hasText: 'Accessible complete' })).toBeVisible();
  });

  test(`O08 ${width}: XF100 paginated long rows and XF200 primary edit/save`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = executionFixture('Rows' + width);
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    list.attributes.DetailFunction = edit.id;
    list.columns[2]!.caption = longLabel;
    edit.tabs = Array.from({ length: 20 }, (_, i) => ({
      id: 'tab' + i,
      caption: i + longLabel,
      attributes: {},
    }));
    edit.fields.find((item) => item.source.endsWith('.NOTE'))!.tab = 'tab19';
    f.root.scripts[0]!.text = `for(var i=1;i<=125;i++){var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',i);op.setValueOf('COUNT',i);op.setValueOf('NOTE','${'LongValue'.repeat(10)}');op.execute();}instance.commit();instance.callFunction('${list.id}');`;
    const { base, project } = await installO08(page, f.definition);
    await page.goto('/#/projects/' + project.id + '/run');
    await operate(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: list.name, exact: true });
    await expect(dialog.locator('tbody tr')).toHaveCount(50);
    await operate(dialog.getByRole('button', { name: '次へ', exact: true }));
    await fits(page);
    await operate(dialog.locator('tbody tr').first().getByRole('button').first());
    const record = page.getByRole('dialog', { name: edit.name, exact: true });
    await operate(record.getByRole('button', { name: '編集する', exact: true }));
    await settled(page);
    await focusOn(record.getByRole('tab').first());
    await pressKey(record.getByRole('tab').first(), 'End');
    await expect(record.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
    await record.getByLabel('説明', { exact: true }).fill('Accessible edit');
    await fits(page);
    await operate(record.getByRole('button', { name: '保存する', exact: true }));
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    const rows = await readRecords(
      page,
      base + '/execute/' + list.id + '/records?search=Accessible',
      {
        settle: true,
      },
    );
    expect(rows.total).toBe(1);
  });

  test(`O08 ${width}: XF300 20 long tabs and reachable child operation`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = headerTabsManyFixture('Tabs' + width, 20);
    for (const detail of f.header.details) {
      detail.name = detail.id + longLabel;
      detail.buttons.push(
        ...Array.from({ length: 3 }, (_, i) => ({
          caption: 'Exit ' + i + longLabel,
          action: 'EXIT',
          number: String(4 + i),
          position: [0, 2, 5][i]!,
        })),
      );
    }
    const { base, project } = await installO08(page, f.definition);
    expect(
      (
        await page.request.post(base + '/execute/' + f.projectEditId + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: longLabel } },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/' + f.editIds[19] + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: '20', LABEL: 'Last row' } },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await operate(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: f.header.name, exact: true });
    await settled(page);
    await focusOn(dialog.getByRole('tab').first());
    await pressKey(dialog.getByRole('tab').first(), 'End');
    await expect(dialog.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByText('Last row', { exact: true })).toBeVisible();
    await fits(page);
    await operate(dialog.getByRole('button', { name: '子を呼び出す', exact: true }));
    await reloadSettled(page);
    await expect(dialog.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
    await operate(dialog.getByRole('button', { name: '終了する', exact: true }));
    await expect(dialog).toHaveCount(0);
  });

  test(`O08 ${width}: XF110 reachable edit/check/update with long values`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = batchFixture('BatchAccess' + width);
    f.batch.columns.find((item) => item.source.endsWith('.NOTE'))!.caption = longLabel;
    f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3', 'i<=125').replace(
      "'row'+i",
      "'" + longLabel + "'",
    );
    const { base, project } = await installO08(page, f.definition);
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    });
    await page.goto('/#/projects/' + project.id + '/run');
    await operate(page.getByRole('button', { name: new RegExp(f.batch.id) }));
    const dialog = page.getByRole('dialog', { name: f.batch.name, exact: true });
    await operate(dialog.getByRole('button', { name: '検索', exact: true }));
    await expect(dialog.locator('tbody tr')).toHaveCount(50);
    await operate(dialog.getByRole('button', { name: '次のページ', exact: true }));
    await operate(dialog.getByRole('button', { name: '次のページ', exact: true }));
    await expect(dialog.locator('tbody tr')).toHaveCount(25);
    await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
    await operate(dialog.getByRole('button', { name: '選択した対象を編集', exact: true }));
    await dialog.getByLabel('1行 数量', { exact: true }).fill('17');
    await fits(page);
    await operate(dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }));
    await expect(dialog.getByLabel('1行 数量', { exact: true })).toHaveValue('17');
    await reloadSettled(page);
    await operate(dialog.getByRole('button', { name: '更新', exact: true }));
    await expect(
      page.getByRole('status').filter({ hasText: '1件の対象を更新しました' }),
    ).toBeVisible();
    const saved = await (
      await page.request.post(base + '/execute/' + f.edit.id + '/record', {
        data: { TENANT: '2026', ID: '25' },
      })
    ).json();
    expect(saved.values[f.table.id + '.COUNT']).toBe('17');
    await fits(page);
  });

  test(`O08 ${width}: XF310 long labels, last row edit/check/save and reload`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const definition = headerDetailFixture('AggregateAccess' + width);
    const doc = definition.documents[0]!;
    const fn = doc.functions.find((fn) => fn.type === 'XF310')!;
    fn.fields.find((item) => item.source.endsWith('.TITLE'))!.caption = longLabel;
    const { base, project } = await installO08(page, definition);
    const prefix = 'AggregateAccess' + width;
    await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: longLabel } },
    });
    for (let i = 1; i <= 30; i++)
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { YEAR: '2026', OWNER: 'A', SEQ: String(i), LABEL: longLabel },
            },
          })
        ).ok(),
      ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await operate(page.getByRole('button', { name: new RegExp(fn.id) }));
    await operate(page.getByRole('button', { name: /2026 \/ A/ }));
    const editor = page.locator('.aggregate-editor');
    const row = editor.getByRole('region', { name: '明細行 30', exact: true });
    await row.getByLabel('作業名', { exact: true }).fill('Last row edited');
    await fits(page);
    await operate(editor.getByRole('button', { name: '入力を確認', exact: true }));
    await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('Last row edited');
    await operate(editor.getByRole('button', { name: 'まとめて保存', exact: true }));
    await reloadSettled(page);
    await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('Last row edited');
    await fits(page);
  });

  for (const kind of ['XF290', 'XF390'] as const)
    test(`O08 ${width}: ${kind} primary PDF download`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const f =
        kind === 'XF290'
          ? reportFixture('ReportAccess' + width)
          : headerDetailReportFixture('ReportAccess' + width, false, 75);
      const { project } = await installO08(page, f.definition);
      await page.goto('/#/projects/' + project.id + '/run');
      await operate(page.getByRole('button', { name: '処理を開始', exact: true }));
      const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      await expect(link).toBeVisible();
      await fits(page);
      const download = page.waitForEvent('download');
      await operate(link);
      expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
    });

  for (const imported of [false, true])
    test(`O08 ${width}: ${imported ? 'imported' : 'authored'} unapplied Modeler and Editor save/reload long content`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      let definition = headerDetailFixture('DesignAccess' + width);
      if (imported) {
        const xml = exportRuntimeFunctionsXml(definition.documents[0]!);
        const { bundle, sources } = importLegacyFiles({
          name: 'Imported design',
          files: [{ name: 'design.xeaf', base64: Buffer.from(xml).toString('base64') }],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      }
      const { project } = await installO08(page, definition, false);
      await page.goto('/#/projects/' + project.id);
      await operate(page.getByRole('button', { name: 'テーブルを追加', exact: true }));
      await page.getByLabel('テーブル名', { exact: true }).fill(longLabel);
      await operate(page.getByRole('button', { name: '設計を保存', exact: true }));
      await reloadSettled(page);
      await expect(
        page.locator('.model-table-name').getByText(longLabel, { exact: true }),
      ).toBeVisible();
      await fits(page);
      await operate(page.getByRole('link', { name: '画面・ルールを設計', exact: true }));
      await page.getByLabel('機能名', { exact: true }).fill(longLabel);
      await operate(page.getByRole('button', { name: '設計を保存', exact: true }));
      await reloadSettled(page);
      await expect(page.getByLabel('機能名', { exact: true })).toHaveValue(longLabel);
      await fits(page);
    });
  for (const imported of [false, true])
    test(`O08 ${width}: genuine ${imported ? 'imported' : 'authored'} design-only model without business database`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const doc = newDocument('design', 'OnlyDesign', longLabel);
      doc.tables = [newTable('OnlyTable', longLabel)];
      let definition: ApplicationDefinition = { formatVersion: 2, documents: [doc], mappings: [] };
      if (imported) {
        const xml = `<System Name="Design only"><Table ID="T" Name="${longLabel}"><TableField ID="ID" Name="Key" Type="CHAR" Size="20"/></Table></System>`;
        const { bundle, sources } = importLegacyFiles({
          name: 'Design import',
          files: [{ name: 'design.xead', base64: Buffer.from(xml).toString('base64') }],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      }
      expect(definition.documents[0]!.kind).toBe('design');
      const { base, project } = await installO08(page, definition, false);
      const executions: string[] = [];
      page.on('request', (request) => {
        if (/\/execute(?:\/|$)|\/application\/apply/.test(request.url()))
          executions.push(request.url());
      });
      await page.goto('/#/projects/' + project.id);
      await operate(page.getByRole('button', { name: '設計機能', exact: true }));
      await operate(page.getByRole('button', { name: '機能を追加', exact: true }));
      await page.getByLabel('設計機能 ID', { exact: true }).fill('DESIGN_ONLY');
      await page.getByLabel('設計機能名', { exact: true }).fill(longLabel);
      await operate(page.getByRole('button', { name: '保存', exact: true }));
      await fits(page);
      await operate(page.getByRole('button', { name: '閉じる', exact: true }));
      await operate(page.getByRole('button', { name: '設計を保存', exact: true }));
      await reloadSettled(page);
      const saved = await (await page.request.get(base + '/application')).json();
      expect(saved.activeRevision).toBeNull();
      expect(saved.definition.documents[0].functions).toMatchObject([
        { id: 'DESIGN_ONLY', name: longLabel },
      ]);
      expect(executions).toEqual([]);
      await fits(page);
    });
}

for (const cancel of [false, true])
  test(`O08 RV01: editable hidden drafts are excluded and forged storage cannot change ${cancel ? 'cancel' : 'confirm'} after recovery`, async ({
    page,
  }) => {
    const f = executionFixture('HiddenDraft' + cancel);
    f.root.scripts[0]!.text = `
      var d=session.getInputDialog();
      var v=d.addField('Visible','ALPHA',0,'visible');v.setSize(40);v.setValue('initial');
      var h=d.addField('Hidden','ALPHA',-1,'hidden');h.setSize(40);h.setValue('trusted hidden');
      var c=d.addField('Hidden choice','LISTBOX',-1,'hiddenChoice');c.addItem('First','trusted choice');c.addItem('Second','other choice');c.setValue('trusted choice');
      instance.returnMap.put('REQUEST',d.request('Hidden recovery'));
      instance.returnMap.put('VISIBLE',v.getValue());
      instance.returnMap.put('HIDDEN',h.getValue());
      instance.returnMap.put('HIDDEN_CHOICE',c.getValue());
      instance.returnMap.put('RETURN_MESSAGE','Hidden recovery complete');`;
    const { project } = await installO08(page, f.definition);
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((response) => response.url().endsWith('/start'));
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const run = await (await started).json();
    const fields = run.pending.dialog.fields as {
      key: string;
      caption: string;
      editable: boolean;
      area: number;
    }[];
    const hidden = fields.filter((field) => field.area === -1);
    expect(hidden.map((field) => field.editable)).toEqual([true, true]);
    const dialog = page.getByRole('dialog', { name: 'Hidden recovery', exact: true });
    await dialog.getByLabel('Visible', { exact: true }).fill('retained visible');
    await settled(page);
    const key = `xtea-input:${project.id}:${run.id}:${run.pending.stepId}`;
    const stored = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)!), key);
    for (const field of hidden) {
      expect(Object.hasOwn(stored.values, field.key)).toBe(false);
      expect(Object.hasOwn(stored.items, field.key)).toBe(false);
    }
    expect(JSON.stringify(stored)).not.toContain('trusted hidden');
    expect(JSON.stringify(stored)).not.toContain('trusted choice');
    await page.evaluate(
      ({ key, hidden }) => {
        const draft = JSON.parse(sessionStorage.getItem(key)!);
        for (const field of hidden) {
          draft.values[field.key] = 'forged hidden';
          draft.items[field.key] = 1;
        }
        sessionStorage.setItem(key, JSON.stringify(draft));
      },
      { key, hidden },
    );
    await reloadSettled(page);
    await expect(dialog.getByLabel('Visible', { exact: true })).toHaveValue('retained visible');
    await expect(dialog.getByLabel('Hidden', { exact: true })).toHaveCount(0);
    const recoveredDraft = await page.evaluate(
      (key) => JSON.parse(sessionStorage.getItem(key)!),
      key,
    );
    for (const field of hidden) {
      expect(Object.hasOwn(recoveredDraft.values, field.key)).toBe(false);
      expect(Object.hasOwn(recoveredDraft.items, field.key)).toBe(false);
    }
    expect(JSON.stringify(recoveredDraft)).not.toContain('forged hidden');
    const reply = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await dialog.getByRole('button', { name: cancel ? 'キャンセル' : '確定', exact: true }).click();
    expect(await (await reply).json()).toMatchObject({
      status: 'completed',
      result: {
        REQUEST: cancel ? -1 : 0,
        VISIBLE: 'retained visible',
        HIDDEN: 'trusted hidden',
        HIDDEN_CHOICE: 'trusted choice',
      },
    });
    await expect(
      page.getByRole('status').filter({ hasText: 'Hidden recovery complete' }),
    ).toBeVisible();
  });

test('O08 RV03: tall 390px dialog scrolls the rejected field and error into view after bottom submission', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = executionFixture('TallInvalid');
  f.root.scripts[0]!.text = `var d=session.getInputDialog();
    var n=d.addField('Amount','NUMERIC',0,'amount');n.setSize(10);n.setDecimal(2);n.setValue(1.25);
    for(var i=0;i<35;i++)d.addField('Additional field '+i,'ALPHA',0,'extra'+i);
    d.request('Tall validation');instance.returnMap.put('RETURN_MESSAGE','Tall complete');`;
  const { project } = await installO08(page, f.definition);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Tall validation', exact: true });
  const amount = dialog.getByLabel('Amount', { exact: true });
  await amount.fill('1.234');
  const submit = dialog.getByRole('button', { name: '確定', exact: true });
  await submit.scrollIntoViewIfNeeded();
  await expect(submit).toBeInViewport();
  await expect(amount).not.toBeInViewport();
  await submit.click();
  await expect(amount).toBeFocused();
  await settled(page);
  // These assertions must precede fill/click/operate/scrollIntoView: test actions
  // must not hide a production offscreen-focus defect by scrolling for us.
  await expect(amount).toBeInViewport();
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await expect(amount).toHaveValue('1.234');
  await expect(amount).toHaveAccessibleDescription(/Amount/);
  await amount.fill('2.25');
  await operate(submit);
  await expect(page.getByRole('status').filter({ hasText: 'Tall complete' })).toBeVisible();
});

for (const inline of [true, false])
  test(`O08 RV04: 390px ${inline ? 'ordinary inline' : 'nested modal'} XF310 reveals invalid header after bottom CHECK and preserves ordinary restoration scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const prefix = 'FocusAggregate';
    const definition = headerDetailFixture(prefix);
    const doc = definition.documents[0]!;
    const fn = doc.functions.find((fn) => fn.type === 'XF310')!;
    fn.scripts.push({
      id: 'validate-title',
      name: 'Validate title',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `if(${prefix}_PROJECT_TITLE.value==='Needs correction') ${prefix}_PROJECT_TITLE.setError('Correct the project title');`,
    });
    const root = newFunction(prefix + '_ROOT', doc.tables[0]!, 'XF000');
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${fn.id}');`,
      },
    ];
    if (!inline) doc.functions.push(root);
    const { base, project } = await installO08(page, definition);
    expect(
      (
        await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Initial' } },
        })
      ).ok(),
    ).toBe(true);
    for (let i = 1; i <= 30; i++)
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { YEAR: '2026', OWNER: 'A', SEQ: String(i), LABEL: longLabel },
            },
          })
        ).ok(),
      ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    if (inline) {
      await operate(page.getByRole('button', { name: new RegExp(fn.id) }));
      await operate(page.getByRole('button', { name: /2026 \/ A/ }));
    } else {
      await operate(page.getByRole('button', { name: new RegExp(root.id) }));
      await operate(page.getByRole('button', { name: '処理を開始', exact: true }));
    }
    const editor = page.locator('.aggregate-editor');
    expect(await editor.evaluate((el) => !!el.closest('dialog'))).toBe(!inline);
    const title = editor.getByLabel('プロジェクト名', { exact: true });
    await title.fill('Needs correction');
    const last = editor.getByRole('region', { name: '明細行 30', exact: true });
    await last.getByLabel('作業名', { exact: true }).fill('Retained detail draft');
    const check = editor.getByRole('button', { name: '入力を確認', exact: true });
    await check.scrollIntoViewIfNeeded();
    await expect(check).toBeInViewport();
    await expect(title).not.toBeInViewport();
    await check.click();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toBeFocused();
    await settled(page);
    // No fill/focus/click/operate may precede these viewport checks: Playwright
    // must not scroll the rejected control into view on the application's behalf.
    await expect(title).toBeInViewport();
    await expect(
      editor
        .locator('.aggregate-header')
        .getByRole('alert')
        .filter({ hasText: 'Correct the project title' }),
    ).toBeInViewport();
    await expect(title).toHaveValue('Needs correction');
    await expect(last.getByLabel('作業名', { exact: true })).toHaveValue('Retained detail draft');
    await title.fill('Corrected title');
    await operate(check);
    await expect(title).toHaveAttribute('aria-invalid', 'false');
    await settled(page);
    // A subsequent successful CHECK restores the bottom opener without jumping
    // back to the header. Read scroll geometry only; assertions cannot auto-scroll.
    await check.scrollIntoViewIfNeeded();
    await focusOn(check);
    const scrollPosition = () => editor.evaluate((el) => el.getBoundingClientRect().top);
    const before = await scrollPosition();
    await check.click();
    await settled(page);
    await expect(check).toBeFocused();
    expect(Math.abs((await scrollPosition()) - before)).toBeLessThanOrEqual(1);
    await expect(check).toBeInViewport();
    await expect(title).not.toBeInViewport();
    await expect(title).toHaveValue('Corrected title');
    await expect(last.getByLabel('作業名', { exact: true })).toHaveValue('Retained detail draft');
    await operate(editor.getByRole('button', { name: 'まとめて保存', exact: true }));
    await settled(page);
    const readHeaders =
      process.env.XTEA_S12_FORCE_HOST === '1' ? { 'X-Xtea-Tab': randomUUID() } : undefined;
    const saved = await (
      await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/record', {
        headers: readHeaders,
        data: { TENANT: '2026', CODE: 'A' },
      })
    ).json();
    expect(saved.values[prefix + '_PROJECT.TITLE']).toBe('Corrected title');
  });

test('O08 failed restore never enables stale input; explicit retry recovers the same rejected draft', async ({
  page,
}) => {
  const f = inputDialogFixture('RestoreAccess');
  const { project } = await installO08(page, f.definition);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const input = page.getByRole('dialog', { name: 'Typed input', exact: true });
  await input.getByLabel('Amount', { exact: true }).fill('1.234');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await expect(input.getByRole('alert')).toContainText('Amount');
  let reject = true;
  await page.route('**/execute/runs/*', async (route) => {
    if (reject && route.request().method() === 'GET')
      return route.fulfill({ status: 503, json: { error: 'Recovery unavailable' } });
    await route.continue();
  });
  await reloadHeld(page);
  const recovery = page.getByRole('dialog', { name: '実行の復元', exact: true });
  await expect(recovery.getByRole('alert')).toContainText('Recovery unavailable');
  await expect(input).toHaveCount(0);
  reject = false;
  await operate(recovery.getByRole('button', { name: '復元を再試行', exact: true }));
  await expect(input.getByLabel('Amount', { exact: true })).toHaveValue('1.234');
  await expect(input.getByLabel('Amount', { exact: true })).toBeFocused();
});
