import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { newFunction } from '@xtea/model';
import { readFileSync } from 'node:fs';
import {
  reportPromptFixture,
  groupedReportPromptFixture,
  detailReportPromptFixture,
} from '../fixtures/report-prompt';
import { inspectPdf, spacedPdfText } from '../fixtures/pdf-inspection';
import {
  inputPromptFixture,
  numericPromptFixture,
  retainedPromptFixture,
} from '../fixtures/prompt-exchange';
import { promptFixture } from '../fixtures/prompt';
import { batchFixture } from '../fixtures/batch-list';
import { ownerCollisionFixture } from '../fixtures/owner-collision';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

async function prepare(
  page: import('@playwright/test').Page,
  definition: ReturnType<typeof inputPromptFixture>,
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Prompt exchange' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  return { base, id: project.id };
}

for (const type of ['XF290', 'XF390'] as const) {
  test.describe(type + ' retained prompt target', () => {
    test('RV-R28-05: ordinary99 alone renders a PDF after successful parent close, but never applies GET', async ({
      page,
    }) => {
      const f = reportPromptFixture('Normal99', type);
      const root = newFunction('Normal99Root', f.header, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'root',
          name: '',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `instance.callFunction('${f.input.id}');`,
        },
      ];
      f.doc.functions.unshift(root);
      f.doc.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
      const project = await prepare(page, f.definition);
      expect(
        (
          await page.request.post(project.base + '/execute/' + f.reportEdit.id + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { KEY: 'A', TITLE: 'Normal99 rendered bytes' } },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const parent = page.getByRole('dialog', { name: 'Report parent', exact: true });
      await parent.getByLabel('Value', { exact: true }).fill('code99');
      await parent.getByRole('button', { name: 'Valueを検索して選択' }).click();
      const child = page.getByRole('dialog', { name: 'Report exchange', exact: true });
      await child.getByLabel('Report value', { exact: true }).fill('must not GET');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await reloadSettled(page);
      await expect(parent.getByLabel('Value', { exact: true })).toHaveValue('code99');
      await expect(parent.getByLabel('File', { exact: true })).toHaveValue('');
      const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      await expect(link).toHaveCount(0);
      const completed = page.waitForResponse((r) => /\/runs\/[^/]+\/reply$/.test(r.url()));
      await parent.getByRole('button', { name: '確定', exact: true }).click();
      const done = await (await completed).json();
      expect(done.status).toBe('completed');
      expect(done.commits).toBe(0);
      expect(done.result.RETURN_CODE).toBe('00');
      await expect(link).toBeVisible();
      const download = page.waitForEvent('download');
      await link.click();
      expect((await inspectPdf(readFileSync((await (await download).path())!))).text).toContain(
        'Normal99 rendered bytes',
      );
    });

    for (const checkpoint of [false, true])
      test(`RV-R28-06: recovered report error and XF200 cancel expose only ${checkpoint ? 'committed' : 'no'} PDFs after outer success`, async ({
        page,
      }) => {
        const f = reportPromptFixture('OutputRollback', type);
        const root = newFunction('OutputRollbackRoot', f.header, 'XF000');
        root.table = '';
        root.scripts = [
          {
            id: 'root',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.record.id}');instance.returnMap.put('RETURN_CODE','00');`,
          },
        ];
        f.doc.functions.unshift(root);
        f.doc.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
        const project = await prepare(page, f.definition);
        for (const [fn, values] of [
          [f.record.id, { TENANT: '2026', CODE: 'A', TITLE: 'A title' }],
          [f.reportEdit.id, { KEY: 'A', TITLE: 'Rollback boundary PDF' }],
        ] as const)
          expect(
            (
              await page.request.post(project.base + '/execute/' + fn + '/records', {
                headers: recordSeedHeaders(),
                data: { definitionRevision: 1, values },
              })
            ).ok(),
          ).toBe(true);
        await page.goto('/#/projects/' + project.id + '/run');
        await page.getByRole('button', { name: '処理を開始', exact: true }).click();
        const parent = page.getByRole('dialog', { name: f.record.name, exact: true });
        const value = parent.getByLabel('プロジェクト名', { exact: true });
        const prompt = parent.getByRole('button', {
          name: 'プロジェクト名を検索して選択',
          exact: true,
        });
        const child = page.getByRole('dialog', { name: 'Report exchange', exact: true });
        for (const scenario of checkpoint ? ['code99', 'normal', 'code99'] : ['code99']) {
          await value.fill(scenario);
          await prompt.click();
          await child.getByLabel('Report value', { exact: true }).fill('report GET');
          await child.getByRole('button', { name: '確定', exact: true }).click();
          await expect(value).toHaveValue(scenario === 'code99' ? 'code99' : 'report GET');
        }
        await value.fill('explode');
        await prompt.click();
        await expect(parent.getByText(/recoverable report prompt/).first()).toBeVisible();
        await reloadSettled(page);
        await expect(value).toHaveValue('explode');
        const links = page.getByRole('link', { name: /PDFをダウンロード/ });
        await expect(links).toHaveCount(0);
        const completed = page.waitForResponse((r) => /\/runs\/[^/]+\/reply$/.test(r.url()));
        await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
        const done = await (await completed).json();
        expect(done.status).toBe('completed');
        expect(done.result.RETURN_CODE).toBe('00');
        expect(done.commits).toBe(checkpoint ? 1 : 0);
        expect(done.outputs).toHaveLength(checkpoint ? 2 : 0);
        await expect(links).toHaveCount(checkpoint ? 2 : 0);
        if (checkpoint) {
          const download = page.waitForEvent('download');
          await links.first().click();
          expect((await inspectPdf(readFileSync((await (await download).path())!))).text).toContain(
            'Rollback boundary PDF',
          );
        }
      });

    for (const cell of [false, true])
      test(`real ${type} XF110 ${cell ? 'cell' : 'BatchField'} prompt retains edit drafts and emits an authorized PDF`, async ({
        page,
      }) => {
        const f = groupedReportPromptFixture('GroupPrint', type);
        const project = await prepare(page, f.definition);
        const seed = await (
          await page.request.post(project.base + '/execute/' + f.group.seed.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).json();
        expect(seed.status).toBe('completed');
        expect(
          (
            await page.request.post(project.base + '/execute/' + f.reportEdit.id + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: { KEY: '2026', TITLE: 'Component PDF' } },
            })
          ).ok(),
        ).toBe(true);
        if (type === 'XF390')
          expect(
            (
              await page.request.post(project.base + '/execute/' + f.lineEdit.id + '/records', {
                headers: recordSeedHeaders(),
                data: {
                  definitionRevision: 1,
                  values: { OWNER: '2026', SEQ: '1', TEXT: 'Independent component detail' },
                },
              })
            ).ok(),
          ).toBe(true);
        await page.goto('/#/projects/' + project.id + '/run');
        await page.getByRole('button', { name: new RegExp(f.group.batch.id) }).click();
        const parent = page.getByRole('dialog', { name: f.group.batch.name, exact: true });
        await parent.getByRole('button', { name: '検索', exact: true }).click();
        await parent.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
        await parent.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
        const batchValue = parent.getByLabel('バッチ バッチ説明', { exact: true });
        const rowValue = parent.getByRole('textbox', { name: '1行 説明', exact: true });
        await batchValue.fill('batch draft');
        await rowValue.fill('row draft');
        const value = cell ? rowValue : batchValue;
        const prompt = cell
          ? parent.getByRole('button', { name: '1行 説明を検索して選択', exact: true })
          : parent
              .getByRole('region', { name: 'バッチ入力' })
              .getByRole('button', { name: '検索して選択', exact: true });
        const child = page.getByRole('dialog', { name: 'Report exchange', exact: true });
        await value.fill('explode');
        await prompt.click();
        await expect(parent.getByText(/recoverable report prompt/).first()).toBeVisible();
        for (const scenario of ['cancel draft', 'code99', 'normal']) {
          await value.fill(scenario);
          await prompt.click();
          await settled(page);
          await expect(child).toBeVisible();
          await reloadSettled(page);
          await child.getByLabel('Report value', { exact: true }).fill('report selected');
          await child
            .getByRole('button', {
              name: scenario === 'cancel draft' ? 'キャンセル' : '確定',
              exact: true,
            })
            .click();
          await expect(value).toHaveValue(scenario === 'normal' ? 'report selected' : scenario);
          await expect(cell ? batchValue : rowValue).toHaveValue(
            cell ? 'batch draft' : 'row draft',
          );
        }
        await reloadSettled(page);
        await expect(value).toHaveValue('report selected');
        await parent.getByRole('button', { name: '閉じて戻る', exact: true }).click();
        const links = page.getByRole('link', { name: /PDFをダウンロード/ });
        await expect(links).toHaveCount(2); // normal99 renders too, without applying GET
        const downloaded = page.waitForEvent('download');
        await links.first().click();
        expect((await inspectPdf(readFileSync((await (await downloaded).path())!))).text).toContain(
          'Component PDF',
        );
      });

    for (const caller of [
      'record',
      'list',
      'batch',
      'headerFilter',
      'header',
      'detail',
      'input',
    ] as const) {
      test(`real ${type} prompt from ${caller}: error/cancel/99/nested reload, authoritative GET and authorized PDF`, async ({
        page,
        browser,
      }) => {
        const f = reportPromptFixture('PrintExchange', type);
        const target = {
          record: f.record,
          list: f.filter,
          batch: f.batch,
          headerFilter: f.headerCaller,
          header: f.aggregate,
          detail: f.aggregate,
          input: f.input,
        }[caller];
        const root = newFunction('PrintRoot', f.header, 'XF000');
        root.table = '';
        root.scripts = [
          {
            id: 'root',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${target.id}');`,
          },
        ];
        f.doc.functions.unshift(root);
        f.doc.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
        const project = await prepare(page, f.definition);
        for (const [fn, values] of [
          [f.record.id, { TENANT: '2026', CODE: 'A', TITLE: 'A title' }],
          [f.record.id, { TENANT: '2026', CODE: 'B', TITLE: 'B title' }],
          [
            'PrintExchange_TASK_EDIT',
            { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
          ],
          [f.reportEdit.id, { KEY: 'A', TITLE: 'Actual report bytes' }],
        ] as const)
          expect(
            (
              await page.request.post(project.base + '/execute/' + fn + '/records', {
                headers: recordSeedHeaders(),
                data: { definitionRevision: 1, values },
              })
            ).ok(),
          ).toBe(true);
        if (type === 'XF390')
          expect(
            (
              await page.request.post(project.base + '/execute/' + f.lineEdit.id + '/records', {
                headers: recordSeedHeaders(),
                data: {
                  definitionRevision: 1,
                  values: { OWNER: 'A', SEQ: '1', TEXT: 'Independent report detail' },
                },
              })
            ).ok(),
          ).toBe(true);
        await page.goto('/#/projects/' + project.id + '/run');
        await page.getByRole('button', { name: '処理を開始', exact: true }).click();
        const title = caller === 'input' ? 'Report parent' : target.name;
        const parent = page.getByRole('dialog', { name: title, exact: true });
        const caption =
          caller === 'input'
            ? 'Value'
            : caller === 'list' || caller === 'batch'
              ? 'Prompt filter'
              : caller === 'headerFilter'
                ? 'Report filter'
                : caller === 'detail'
                  ? '作業名'
                  : 'プロジェクト名';
        const isFilter = ['list', 'batch', 'headerFilter'].includes(caller);
        const value = parent.getByLabel((isFilter ? '検索条件 ' : '') + caption, { exact: true });
        const prompt = parent.getByRole('button', {
          name: caption + 'を検索して選択',
          exact: true,
        });
        const child = page.getByRole('dialog', { name: 'Report exchange', exact: true });
        async function openPromptWith(draft: string) {
          await value.fill(draft);
          // The header detail's debounced query temporarily disables the prompt button.
          if (caller === 'headerFilter') await settled(page);
          await prompt.click();
        }
        if (caller === 'detail')
          await parent.getByLabel('プロジェクト名', { exact: true }).fill('unsaved header');
        await openPromptWith('explode');
        await expect(parent.getByText(/recoverable report prompt/).first()).toBeVisible();
        await expect(value).toHaveValue('explode');
        for (const scenario of ['cancel draft', 'code99']) {
          await openPromptWith(scenario);
          await settled(page);
          await expect(child).toBeVisible();
          await reloadSettled(page);
          await expect(child.getByLabel('Report value', { exact: true })).toHaveValue(scenario);
          await child.getByLabel('Report value', { exact: true }).fill('should not apply');
          await child
            .getByRole('button', {
              name: scenario === 'code99' ? '確定' : 'キャンセル',
              exact: true,
            })
            .click();
          await expect(value).toHaveValue(
            scenario === 'code99' || (!isFilter && caller !== 'input')
              ? scenario
              : 'should not apply',
          );
        }
        await openPromptWith('normal');
        await settled(page);
        await expect(child).toContainText(
          'Report received normal / ' + (caller === 'input' ? f.report.id : target.id),
        );
        await child
          .getByRole('button', { name: 'Report valueを検索して選択', exact: true })
          .click();
        const list = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
        await list.getByRole('button', { name: '検索', exact: true }).click();
        await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
        await reloadSettled(page);
        await list.getByRole('button', { name: 'この行を選択' }).last().click();
        await expect(child.getByLabel('Report value', { exact: true })).toHaveValue('B title');
        await child.getByRole('button', { name: '確定', exact: true }).click();
        await expect(value).toHaveValue('B title');
        await reloadSettled(page);
        await expect(value).toHaveValue('B title');
        if (caller === 'detail') {
          await expect(parent.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
            'unsaved header',
          );
          await expect(parent.getByLabel('費用', { exact: true })).toHaveValue('0');
        }
        const links = page.getByRole('link', { name: /PDFをダウンロード/ });
        await expect(links).toHaveCount(0); // output stays private while the owning parent waits
        if (caller === 'input') {
          await expect(parent.getByLabel('Note', { exact: true })).toHaveValue('keep null');
          await expect(parent.getByLabel('File', { exact: true })).toHaveValue(/^report-.*\.pdf$/);
          await parent.getByRole('button', { name: '確定', exact: true }).click();
        } else if (caller === 'record')
          await parent.getByRole('button', { name: '保存する', exact: true }).click();
        else if (caller === 'header' || caller === 'detail')
          await parent.getByRole('button', { name: 'まとめて保存', exact: true }).click();
        else if (caller === 'headerFilter')
          await parent.getByRole('button', { name: '閉じる', exact: true }).click();
        else await parent.getByRole('button', { name: '閉じて戻る', exact: true }).click();
        await expect(links).toHaveCount(2); // the ordinary99 and code00 reports both render
        const href = (await links.first().getAttribute('href'))!;
        const downloadEvent = page.waitForEvent('download');
        await links.first().click();
        const bytes = readFileSync((await (await downloadEvent).path())!);
        const pdf = await inspectPdf(bytes);
        expect(pdf.text).toContain('Actual report bytes');
        if (type === 'XF390') expect(spacedPdfText(pdf)).toContain('Independent report detail');
        const foreign = await browser.newContext();
        try {
          expect((await foreign.request.get(new URL(href, page.url()).href)).status()).toBe(404);
        } finally {
          await foreign.close();
        }
      });
    }
  });
}

test('RV-R28-07: XF390 detail cancel01/99 finish private PDFs, nested selection/reload retains report state', async ({
  page,
}) => {
  const f = detailReportPromptFixture('DetailExchange');
  f.doc.menus = [{ id: 'MAIN', name: 'Main', functions: [f.input.id] }];
  const project = await prepare(page, f.definition);
  for (const [fn, values] of [
    [f.record.id, { TENANT: '2026', CODE: 'B', TITLE: 'B title' }],
    [f.reportEdit.id, { KEY: 'A', TITLE: 'Actual report bytes' }],
    [f.lineEdit.id, { OWNER: 'A', SEQ: '1', TEXT: 'Independent report detail' }],
  ] as const)
    expect(
      (
        await page.request.post(project.base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.input.id) }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Report parent', exact: true });
  const child = page.getByRole('dialog', { name: 'Report exchange', exact: true });
  const links = page.getByRole('link', { name: /PDFをダウンロード/ });
  let cancelFile = '';
  for (const scenario of ['cancel draft', 'code99']) {
    await parent.getByLabel('Value', { exact: true }).fill(scenario);
    await parent.getByRole('button', { name: 'Valueを検索して選択' }).click();
    await settled(page);
    await expect(child.getByLabel('Report value', { exact: true })).toHaveValue(scenario);
    await reloadSettled(page);
    await child.getByLabel('Report value', { exact: true }).fill('detail cancel reply');
    await child
      .getByRole('button', {
        name: scenario === 'cancel draft' ? 'キャンセル' : '確定',
        exact: true,
      })
      .click();
    await expect(parent.getByLabel('Value', { exact: true })).toHaveValue(
      scenario === 'code99' ? 'code99' : 'detail cancel reply',
    );
    if (scenario === 'cancel draft') {
      await expect(parent.getByLabel('File', { exact: true })).toHaveValue(/^report-.*\.pdf$/);
      cancelFile = await parent.getByLabel('File', { exact: true }).inputValue();
    } else await expect(parent.getByLabel('File', { exact: true })).toHaveValue(cancelFile); //99 suppresses all GET
    await expect(links).toHaveCount(0);
  }
  await parent.getByLabel('Value', { exact: true }).fill('normal');
  await parent.getByRole('button', { name: 'Valueを検索して選択' }).click();
  await settled(page);
  await expect(child.getByLabel('Report value', { exact: true })).toHaveValue('normal');
  await reloadSettled(page);
  await child.getByRole('button', { name: 'Report valueを検索して選択' }).click();
  const list = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await list.getByRole('button', { name: '検索', exact: true }).click();
  await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await reloadSettled(page);
  await list.getByRole('button', { name: 'この行を選択' }).click();
  await expect(child.getByLabel('Report value', { exact: true })).toHaveValue('B title');
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Value', { exact: true })).toHaveValue('B title');
  await reloadSettled(page);
  await expect(parent.getByLabel('Value', { exact: true })).toHaveValue('B title');
  await expect(parent.getByLabel('File', { exact: true })).toHaveValue(/^report-.*\.pdf$/);
  await expect(links).toHaveCount(0);
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  await expect(links).toHaveCount(3); // native detail cancel01, ordinary99, normal00
  const download = page.waitForEvent('download');
  await links.first().click(); // the cancelled detail report itself completed PDF generation
  const pdf = await inspectPdf(readFileSync((await (await download).path())!));
  expect(pdf.text).toContain('Actual report bytes');
  expect(spacedPdfText(pdf)).toContain('Independent report detail');
});

for (const caller of ['filter', 'header', 'detail'] as const) {
  test(`retained ${caller} prompt: error/cancel/nested selection/reload preserves drafts and successful exchange`, async ({
    page,
  }) => {
    const fixture = retainedPromptFixture('Owner');
    const { doc, header, aggregate, batch } = fixture;
    const root = newFunction('Owner_ROOT', header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'start',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${caller === 'filter' ? batch.id : aggregate.id}');`,
      },
    ];
    doc.functions.unshift(root);
    const f = await prepare(page, fixture.definition);
    for (const code of ['A', 'B'])
      expect(
        (
          await page.request.post(f.base + '/execute/Owner_PROJECT_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
            },
          })
        ).ok(),
      ).toBe(true);
    expect(
      (
        await page.request.post(f.base + '/execute/Owner_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
          },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + f.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const parent = page.getByRole('dialog', {
      name: caller === 'filter' ? 'Retained filter batch' : 'Retained aggregate',
      exact: true,
    });
    const caption =
      caller === 'filter' ? 'Prompt filter' : caller === 'header' ? 'プロジェクト名' : '作業名';
    const value = parent.getByLabel(caller === 'filter' ? '検索条件 ' + caption : caption, {
      exact: true,
    });
    const prompt = parent.getByRole('button', { name: caption + 'を検索して選択' });
    const child = page.getByRole('dialog', { name: 'Retained child', exact: true });
    if (caller === 'detail')
      await parent.getByLabel('プロジェクト名', { exact: true }).fill('unsaved header');
    await value.fill('explode');
    await prompt.click();
    // XF000579–627 returns99; native prompt owners keep drafts/no GET, but
    // the exception popup remains error-level (XF1104334–4371/XF3106541–6590).
    await expect(
      parent.getByRole('alert').filter({ hasText: /recoverable retained prompt/ }),
    ).toBeVisible();
    await expect(value).toHaveValue('explode');
    await value.fill('cancel draft');
    await prompt.click();
    await settled(page);
    await expect(child).toBeVisible();
    await reloadSettled(page);
    await expect(child.getByLabel('Chosen', { exact: true })).toHaveValue('cancel draft');
    await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(value).toHaveValue('cancel draft');
    await value.fill('normal');
    await prompt.click();
    await child.getByRole('button', { name: 'Chosenを検索して選択' }).click();
    const list = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
    await list.getByRole('button', { name: '検索', exact: true }).click();
    await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
    await reloadSettled(page);
    await list.getByRole('button', { name: 'この行を選択' }).first().click();
    await child.getByRole('button', { name: '確定', exact: true }).click();
    await expect(value).toHaveValue('A title');
    if (caller === 'detail') {
      await expect(parent.getByLabel('費用', { exact: true })).toHaveValue('0');
      await expect(parent.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
        'unsaved header',
      );
    }
    await reloadSettled(page);
    await expect(value).toHaveValue('A title');
    if (caller !== 'filter') {
      await parent.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      await expect(parent).not.toBeVisible();
    } else {
      await expect(parent.getByLabel('検索条件 Locked year', { exact: true })).toHaveValue('2026');
      await parent.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(parent).not.toBeVisible();
    }
  });
}

for (const code of ['00', '10']) {
  test(`RV-R28-02/03 cell code ${code}: empty route continues, reload and UPDATE preserve only accepted GET`, async ({
    page,
  }) => {
    const f = batchFixture('ReviewCell');
    f.batch.scripts = [];
    const source = f.table.id + '.NOTE';
    f.batch.columns.find((field) => field.source === source)!.options =
      `PROMPT_CALL(${f.root.id}),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
    f.root.scripts[0]!.text = `var d=session.getInputDialog();d.setMessage('Received '+instance.parmMap.get('INPUT'));d.request('Review cell child');instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('RETURN_TO','');instance.returnMap.put('VALUE','selected');`;
    const project = await prepare(page, f.definition);
    const seeded = await (
      await page.request.post(project.base + '/execute/' + f.seed.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(seeded.status).toBe('completed');
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    const parent = page.getByRole('dialog', { name: f.batch.name, exact: true });
    await parent.getByRole('textbox', { name: '検索条件 分類名', exact: true }).fill('Alpha');
    await parent.getByRole('button', { name: '検索', exact: true }).click();
    await parent.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
    await parent.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
    const input = parent.getByRole('textbox', { name: '1行 説明', exact: true });
    await input.fill('parent draft');
    await parent.getByRole('button', { name: '1行 説明を検索して選択', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: 'Review cell child', exact: true });
    await expect(child).toContainText('Received parent draft');
    await reloadSettled(page);
    await child.getByRole('button', { name: '確定', exact: true }).click();
    const expected = code === '00' ? 'selected' : 'parent draft';
    await expect(input).toHaveValue(expected);
    await reloadSettled(page);
    await expect(input).toHaveValue(expected);
    await parent.getByRole('button', { name: '更新', exact: true }).click();
    await expect(parent).not.toBeVisible();
    const saved = await (
      await page.request.post(project.base + '/execute/' + f.edit.id + '/record', {
        data: { TENANT: '2026', ID: '2' },
      })
    ).json();
    expect(saved.values[source]).toBe(expected);
  });
}

test('RV-R28-04 detail prompt sends colliding header source without changing the independent row value', async ({
  page,
}) => {
  const f = ownerCollisionFixture('references', 'ReviewCollision');
  const picker = newFunction('CollisionPrompt', f.header, 'XF000');
  picker.table = '';
  picker.scripts = [
    {
      id: 'pick',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var d=session.getInputDialog();d.setMessage('Received '+instance.parmMap.get('NUMBER'));d.request('Collision prompt');instance.returnMap.put('VALUE','selected');`,
    },
  ];
  f.document.functions.push(picker);
  f.fn.details[0]!.columns.find((field) => field.source === f.detail.id + '.LABEL')!.options =
    `PROMPT_CALL(${picker.id}),PROMPT_CALL_TO_PUT(lookup.NUMBER),PROMPT_CALL_TO_PUT_TO(NUMBER),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${f.detail.id}.LABEL)`;
  const root = newFunction('CollisionStart', f.header, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'start',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${f.fn.id}');`,
    },
  ];
  f.document.functions.unshift(root);
  const project = await prepare(page, f.definition);
  for (const [fn, values] of [
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'A', NUMBER: '10' }],
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'B', NUMBER: '20' }],
    [f.prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before', REF: 'A' }],
    [
      f.prefix + '_TASK_EDIT',
      { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row', REF: 'B' },
    ],
  ] as const)
    expect(
      (
        await page.request.post(project.base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const parent = page.getByRole('dialog', { name: f.fn.name, exact: true });
  await expect(parent.getByLabel('Header number', { exact: true })).toHaveValue('10.00');
  await expect(parent.getByLabel('Row number', { exact: true })).toHaveValue('20.00');
  await parent.getByLabel('作業名', { exact: true }).fill('row draft');
  await parent.getByRole('button', { name: '作業名を検索して選択', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Collision prompt', exact: true });
  await expect(child).toContainText('Received 10.00');
  await reloadSettled(page);
  await expect(child).toContainText('Received 10.00');
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('selected');
  await expect(parent.getByLabel('Header number', { exact: true })).toHaveValue('10.00');
  await expect(parent.getByLabel('Row number', { exact: true })).toHaveValue('20.00');
  await parent.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(parent).not.toBeVisible();
});

test('InputDialog nested prompters use one retained run, restore drafts on reload/cancel and exchange zero/empty/false/null', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = await prepare(page, inputPromptFixture('Browser'));
  expect(
    (
      await page.request.post(f.base + '/execute/Browser_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: '1', TITLE: 'Selected choice' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + f.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent input', exact: true });
  await parent.getByLabel('Code', { exact: true }).fill('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  const child = page.getByRole('dialog', { name: 'Child input', exact: true });
  await child.getByLabel('Child value', { exact: true }).fill('nested draft');
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  await settled(page);
  const choices = page.getByRole('dialog', { name: 'Nested choices', exact: true });
  await expect(choices.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await reloadSettled(page);
  await expect(choices.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await choices.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(child.getByLabel('Child value', { exact: true })).toHaveValue('nested draft');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await reloadSettled(page);
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  await choices.getByRole('button', { name: 'この行を選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Selected choice');
  await expect(parent.getByLabel('Number', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Empty', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('Note', { exact: true })).toHaveValue('keep null');
  await expect(parent.getByLabel('Flag', { exact: true })).not.toBeChecked();
  await reloadSettled(page);
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Selected choice');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: {
      VALUES: {
        code: 'Selected choice',
        number: 0,
        empty: '',
        flag: false,
        note: 'keep null',
        request: 0,
      },
    },
  });
  expect(errors).toEqual([]);
});

for (const editable of [true, false]) {
  test(`numeric GET rounds before re-prompt and confirmation (editable=${editable})`, async ({
    page,
  }) => {
    const f = await prepare(page, numericPromptFixture(editable));
    await page.goto('/#/projects/' + f.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const parent = page.getByRole('dialog', { name: 'Numeric exchange', exact: true });
    const amount = parent.getByLabel('Amount', { exact: true });
    await expect(amount).toHaveValue('8.88');
    if (!editable) await expect(amount).toBeDisabled();
    const child = page.getByRole('dialog', { name: 'Numeric child', exact: true });
    for (const sent of [8.88, 1.23]) {
      await parent.getByRole('button', { name: 'Exchangeを検索して選択' }).click();
      await settled(page);
      await expect(child).toContainText('Received ' + Math.fround(sent));
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(amount).toHaveValue('1.23');
      await reloadSettled(page);
      await expect(amount).toHaveValue('1.23');
      if (!editable) await expect(amount).toBeDisabled();
    }
    const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await parent.getByRole('button', { name: '確定', exact: true }).click();
    expect(await (await final).json()).toMatchObject({
      status: 'completed',
      result: { VALUES: { value: Math.fround(1.23), request: 0 } },
    });
  });
}

test('record to script to InputDialog to list restores the same parent draft, and a prompt exception remains recoverable', async ({
  page,
}) => {
  const definition = promptFixture('Record'),
    doc = definition.documents[0]!;
  const form = doc.functions.find((fn) => fn.id === 'Record_TASK_EDIT')!;
  const child = newFunction('Record_DIALOG', doc.tables[0]!, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'prompt',
      name: 'prompt',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.get('DRAFT')==='explode')throw Error('recoverable prompt error');
    var input=session.getInputDialog();var label=input.addField('Chosen label','ALPHA',0,'label');label.setSize(80);label.setValue('child draft');
    var year=input.addField('Year','ALPHA',-1,'year');year.setValue(instance.parmMap.get('YEAR'));
    label.setPrompter('Record_SELECT','year','Record_PROJECT.TENANT','Record_PROJECT.TITLE','label');
    var result=input.request('Record child input');
    instance.returnMap.put('RETURN_CODE',result===-1?'99':'00');
    instance.returnMap.put('LABEL',label.getValue());
  `,
    },
  ];
  doc.functions.push(child);
  form.fields.find((field) => field.source === 'Record_TASK.OWNER')!.options =
    'PROMPT_CALL(Record_DIALOG),PROMPT_CALL_TO_PUT(Record_TASK.YEAR;Record_TASK.LABEL),PROMPT_CALL_TO_PUT_TO(YEAR;DRAFT),PROMPT_CALL_TO_GET(LABEL),PROMPT_CALL_TO_GET_TO(Record_TASK.LABEL)';
  const f = await prepare(page, definition);
  expect(
    (
      await page.request.post(f.base + '/execute/Record_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'A title' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + f.id + '/run');
  await page.getByRole('button', { name: /Record_TASK_EDIT/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  // Ordinary launch adds a mode suffix; retained recovery uses the definition caption.
  const parent = page.getByRole('dialog', { name: /^作業編集(?:を登録)?$/ });
  await parent.getByLabel('所属年度', { exact: true }).fill('2026');
  await parent.getByLabel('作業番号', { exact: true }).fill('1');
  await parent.getByLabel('費用', { exact: true }).fill('999999999999999999.99');
  await parent.getByLabel('作業名', { exact: true }).fill('explode');
  await parent.getByRole('button', { name: '所属コードを検索して選択' }).click();
  // XF2003797–3833 catches prompt exceptions without replacing the parent.
  await expect(
    parent.getByRole('alert').filter({ hasText: 'recoverable prompt error' }),
  ).toBeVisible();
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('explode');
  await parent.getByLabel('作業名', { exact: true }).fill('accepted draft');
  await parent.getByRole('button', { name: '所属コードを検索して選択' }).click();
  const childDialog = page.getByRole('dialog', { name: 'Record child input', exact: true });
  await childDialog.getByRole('button', { name: 'Chosen labelを検索して選択' }).click();
  const list = page.getByRole('dialog', { name: 'プロジェクトの選択', exact: true });
  await list.getByRole('button', { name: '検索', exact: true }).click();
  // Reload only after the debounced query has been accepted and offered by the server.
  await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await reloadSettled(page);
  await expect(list.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await list.getByRole('button', { name: 'この行を選択' }).click();
  await childDialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('A title');
  await expect(parent.getByLabel('費用', { exact: true })).toHaveValue('999999999999999999.99');
  await reloadSettled(page);
  await expect(parent.getByLabel('作業名', { exact: true })).toHaveValue('A title');
  await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(
    (await readRecords(page, f.base + '/execute/Record_TASK_EDIT/records', { settle: true })).total,
  ).toBe(0);
});
