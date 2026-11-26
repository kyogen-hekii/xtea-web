import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { newField } from '@xtea/model';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { batchFixture } from '../fixtures/batch-list';
import { readFileSync } from 'node:fs';
import { headerDetailReportFieldValuesFixture } from '../fixtures/header-detail-report-field-values';
import { inspectPdf } from '../fixtures/pdf-inspection';
import {
  reportFieldValuesReviewFixture,
  tinyReportDecimal,
} from '../fixtures/header-detail-report-field-values-review';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

for (const mode of ['null', 'values'] as const)
  test(`RV-S03-B2 sorted buffer ${mode}: real owner NULL rollback or Double/CLOB restoration and PDF without DB rewrites`, async ({
    page,
  }) => {
    const f = reportFieldValuesReviewFixture('BrowserBuffer' + mode, mode);
    f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Sorted field buffer review' } })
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
    const response = page.waitForResponse((res) =>
      res.url().endsWith('/execute/' + f.root.id + '/start'),
    );
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const state = await (await response).json();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    if (mode === 'null') {
      // XF390:188–201,493–532 returns error99 after shared rollback;
      // XF000:471–497 resumes its caller instead of throwing that Map.
      expect(state.status).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('99');
      expect(state.result.AFTER_REPORT).toBe(true);
      expect(state.logs.join('\n')).toContain('NULL');
      expect(state.commits).toBe(0);
      expect(state.outputs ?? []).toEqual([]);
      await expect(page.getByRole('alert')).toContainText('NULL');
      await expect(link).toHaveCount(0);
    } else {
      expect(state.status, state.error).toBe('waiting');
      const wait = page.getByRole('dialog', { name: 'Review buffer wait', exact: true });
      await expect(wait).toBeVisible();
      await reloadSettled(page);
      await wait.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(link).toBeVisible();
      const downloading = page.waitForEvent('download');
      await link.click();
      const pdf = await inspectPdf(readFileSync((await (await downloading).path())!));
      expect(pdf.text).toContain('BUFFER=0 CLOB=[ x ]');
      expect(pdf.text).toContain('9,007,199,254,740,994');
    }
    const rows = (
      await readRecords(
        page,
        base + '/execute/' + f.lines.id.replace('_Lines', '_LinesList') + '/records',
        {
          settle: true,
        },
      )
    ).records;
    if (mode === 'null') expect(rows).toEqual([]);
    else {
      expect(rows[0].values[f.lines.id + '.PRICE']).toBe(tinyReportDecimal);
      expect(rows[1].values[f.lines.id + '.PRICE']).toBe(tinyReportDecimal.slice(0, -1) + '2');
      expect(rows[0].values[f.lines.id + '.QTY']).toBe('9007199254740993');
    }
  });

test('XF390 typed NULL/current-old fields and independent sorted blocks survive header, detail and child browser restoration into real PDF', async ({
  page,
}) => {
  const f = headerDetailReportFieldValuesFixture('Browser390Values');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'XF390 field lifetime' } })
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
  for (const [name, button] of [
    ['S03 header wait', 'Continue'],
    ['S03 detail wait', 'Continue'],
    ['S03 child wait', 'Return'],
  ]) {
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    await reloadSettled(page);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: button, exact: true }).click();
  }
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const downloading = page.waitForEvent('download');
  await link.click();
  const pdf = await inspectPdf(readFileSync((await (await downloading).path())!));
  for (const value of [
    'HEADER=1,234',
    '2026/10/20 12:34:56',
    'ROW1 string/string',
    'ROW2 number/number',
    'ROW3 number/number',
    'Separate binding',
    'Selected note',
  ])
    expect(pdf.text).toContain(value);
  expect(pdf.text.indexOf('Row 3')).toBeLessThan(pdf.text.indexOf('Row 1'));
  const rows = (
    await readRecords(page, base + '/execute/Browser390Values_LinesList/records', {
      settle: true,
    })
  ).records;
  expect(rows[0].values[f.lines.id + '.QTY']).toBeNull();
  expect(rows[0].values[f.lines.id + '.PRICE']).toBeNull();
  expect(rows[1].values[f.lines.id + '.QTY']).toBe('0');
  expect(rows[2].values[f.lines.id + '.QTY']).toBe('9007199254740993');
  expect(rows[2].values[f.lines.id + '.PRICE']).toBe('999999999.12');
  expect(rows[0].values[f.lines.id + '.STAMP']).toBe('2026-10-20 12:34:56');
  expect(errors).toEqual([]);
});

test('same-raw XF110 NULL draft survives browser restoration and PREV/NEXT before CHECK', async ({
  page,
}) => {
  const f = batchFixture('BrowserNullDraft'),
    t = f.table.id;
  f.table.fields.find((field) => field.id === 'COUNT')!.nullable = true;
  f.seed.scripts[0]!.text += `var op=instance.createTableOperator('Update','${t}');op.addKeyValue('ID',1);op.setValueOf('COUNT',null);op.execute();instance.commit();`;
  f.batch.scripts = [
    {
      id: 'origin',
      name: 'origin',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    if(${t}_ID.value===1) {
      var n=${t}_COUNT, visit=Number(instance.getVariant('visits')||0)+1;instance.setVariant('visits',visit);
      if(n.oldValue!=='0') throw Error('old read type lost');
      if(!n.isNull()) throw Error('RV-07 numeric read/set NULL predicate');
      if(visit===3 && (n.value!=='' || !n.valueChanged)) n.setError('NULL draft origin lost');
    }
  `,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'NULL draft restoration' } })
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await expect(dialog.getByRole('textbox', { name: '2行 数量', exact: true })).toBeVisible();
  const active = (await (await page.request.get(base + '/execute')).json()).execution;
  const row = active.pending.dialog.rows.find((row: { key: { ID: string } }) => row.key.ID === '1');
  expect(
    (
      await page.request.post(base + '/execute/runs/' + active.id + '/reply', {
        data: {
          stepId: active.pending.stepId,
          cancel: false,
          action: 'batchEdit',
          values: {},
          edits: [{ key: row.key, revision: row.revision, values: { [t + '.COUNT']: null } }],
        },
      })
    ).ok(),
  ).toBe(true);
  await reloadSettled(page);
  await expect(dialog.getByRole('textbox', { name: '2行 数量', exact: true })).toHaveValue('');
  await dialog.getByRole('button', { name: '検索条件に戻る', exact: true }).click();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  await expect(dialog.getByRole('status')).toContainText('全行');
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const after = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/record', {
      data: { TENANT: '2026', ID: '1' },
    })
  ).json();
  expect(after.values[t + '.COUNT']).toBeNull();
});

test('XF110 typed old values and field identity survive PREV/NEXT, rule input wait, browser restore and retry', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = batchFixture('BrowserSublistValues'),
    t = f.table.id;
  f.batch.scripts = [
    {
      id: 'values',
      name: 'values',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    var key='field'+${t}_ID.value, held=instance.getVariant(key), cell=${t}_COUNT;
    if(held && held!==cell) throw Error('field detached');
    instance.setVariant(key,cell);
    if(typeof cell.value!=='number' || typeof cell.oldValue!=='number' || cell.oldValue!==${t}_ID.value) throw Error('baseline lost');
    if(cell.value!==cell.oldValue && !cell.isValueChanged()) throw Error('change lost');
    if(cell.value===9 && !instance.getVariant('waited')) {
      var dialog=session.getOptionDialog();dialog.addOption('Continue');dialog.request('Field wait');
      instance.setVariant('waited',true);
      if(cell!==instance.getVariant(key) || !cell.valueChanged) throw Error('field lost during wait');
    }
    if(cell.value===9) cell.setError('retry value');
  `,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Sublist field values' } })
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name });
  await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await dialog.getByRole('button', { name: '検索条件に戻る', exact: true }).click();
  await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
  await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('9');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  const option = page.getByRole('dialog', { name: 'Field wait', exact: true });
  await expect(option).toBeVisible();
  await reloadSettled(page);
  await option.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dialog.getByRole('alert').filter({ hasText: 'retry value' })).toBeVisible();
  await reloadSettled(page);
  await expect(dialog.getByRole('textbox', { name: '1行 数量', exact: true })).toHaveValue('9');
  await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  await expect(dialog.getByRole('status')).toContainText('全行');
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const after = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/record', {
      data: { TENANT: '2026', ID: '2' },
    })
  ).json();
  expect(after.values[t + '.COUNT']).toBe('12');
  expect(errors).toEqual([]);
});

test('typed values and old snapshots survive a failed save, reload, checkOnly and successful save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordExecutionFixture('BrowserFieldValues');
  // XFUtility:179–210,1005–1138: numeric arguments must not take the
  // lower-case-e string filter, including the DECIMAL(22,0) corruption case.
  f.table.fields.push(
    { ...newField('LARGE', 'Large'), type: 'DECIMAL', size: 22, scale: 0 },
    { ...newField('TINY', 'Tiny'), type: 'DECIMAL', size: 22, scale: 7 },
    { ...newField('ROUNDED', 'Rounded'), type: 'INTEGER', size: 3 },
  );
  for (const field of f.table.fields.slice(-3))
    f.form.fields.push({
      source: f.table.id + '.' + field.id,
      caption: field.name,
      options: '',
      visible: true,
    });
  f.root.scripts[0]!.text += `\nvar probe=instance.createTableOperator('Select','${f.table.id}');probe.addKeyValue('ID','A');probe.next();instance.returnMap.put('SAVED_EXACT',probe.getValueOf('EXACT'));instance.returnMap.put('SAVED_LARGE',probe.getValueOf('LARGE'));instance.returnMap.put('SAVED_TINY',probe.getValueOf('TINY'));instance.returnMap.put('SAVED_ROUNDED',probe.getValueOf('ROUNDED'));`;
  f.table.scripts.push({
    id: 'field-values',
    name: 'field-values',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    var field=${f.table.id}_TITLE, exact=${f.table.id}_EXACT;
    if(field.oldValue!=='before' || exact.oldValue!==1000000000000000000) throw Error('baseline lost');
    if(exact.value!==1000000000000000000 || exact.isValueChanged()) throw Error('numeric getter lost');
    if(field.valueChanged !== (field.value!=='before')) throw Error('change detection lost');
    const large=${f.table.id}_LARGE, tiny=${f.table.id}_TINY;
    large.setValue(1e21);large.setOldValue(1e21);tiny.setValue(1e-7);tiny.setOldValue(1e-7);
    if(large.value!==1e21 || large.oldValue!==1e21 || large.valueChanged || tiny.value!==1e-7 || tiny.oldValue!==1e-7 || tiny.valueChanged) throw Error('RV-06 numeric argument value lost');
    const rounded=${f.table.id}_ROUNDED;
    // XFUtility:190 rounds to 30 fractional places BEFORE INTEGER .0 removal.
    for(const input of [1e-40,-1e-40,'1E-40','-1E-40']) {
      rounded.setValue(input);
      if(rounded.value!==0 || rounded.oldValue!==0 || !rounded.isNull() || rounded.valueChanged) throw Error('RV-08 rounded Long snapshot');
    }
  `,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '項目の値と旧値' } })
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
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            ID: 'A',
            TITLE: 'before',
            EXACT: '999999999999999999.99',
            STATE: 'new',
            ROUNDED: '0',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const initial = await (await started).json();
  let dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('登録できません');
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('件名', { exact: true }).fill('after');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog.locator('.success-notice')).toContainText('まだ保存していません');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '単票から戻りました' })).toBeVisible();
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.result.SAVED_EXACT).toBe('999999999999999999.99');
  expect(saved.result.SAVED_LARGE).toBe('1000000000000000000000');
  expect(saved.result.SAVED_TINY).toBe('0.0000001');
  expect(saved.result.SAVED_ROUNDED).toBe('0');
  expect(errors).toEqual([]);
});
