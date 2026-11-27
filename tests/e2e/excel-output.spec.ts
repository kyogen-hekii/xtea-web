import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/runtime-test';
import { readFile } from 'node:fs/promises';
import { excelOutputFixture } from '../fixtures/excel-output';
import { readXlsx } from '../fixtures/read-xlsx';
import { nativeExcelOutputFixture } from '../fixtures/native-excel-output';
import { pressKey, startAndSettle } from './support/settle';
import { isRetainedQuery } from './retained-query';

async function setup(
  page: Page,
  type: string,
  prefix: string,
  configure?: (m: ReturnType<typeof excelOutputFixture>) => void,
) {
  const m = excelOutputFixture(prefix, type);
  configure?.(m);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: m.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const values of m.headers)
    expect(
      (
        await page.request.post(base + '/execute/' + m.form.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  for (const values of m.lines)
    expect(
      (
        await page.request.post(base + '/execute/' + m.lineForm.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((r) => r.url().endsWith('/' + m.root.id + '/start'));
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const state = await (await started).json();
  return { ...m, base, state };
}

for (const type of ['XF100', 'XF110']) {
  test(`${type}: paged Excel includes all loaded keys, not just the visible page`, async ({
    page,
  }) => {
    const id = (key: number) => `KEY-${String(key).padStart(3, '0')}`;
    const m = await setup(page, type, 'PagedExport' + type, (fixture) => {
      fixture.target.attributes.InitialListing = 'T';
      fixture.target.attributes.InitialReadCount = '0';
      fixture.headers.splice(
        0,
        fixture.headers.length,
        ...Array.from({ length: 120 }, (_, i) => ({
          ID: id(i + 1),
          TITLE: `Row ${i + 1}`,
          AMOUNT: '1.00',
          DAY: null,
          SECRET: 'private',
        })),
      );
      fixture.lines.splice(0);
    });
    const runUrl = m.base + '/execute/runs/' + m.state.id;
    const dialog = page.getByRole('dialog', { name: m.target.name, exact: true });
    const current = async () => {
      const reply = await page.request.get(runUrl);
      expect(reply.ok(), await reply.text()).toBe(true);
      return reply.json();
    };
    let reads = 0;
    page.on('request', (request) => {
      if (
        isRetainedQuery(request) ||
        (request.method() === 'POST' &&
          new URL(request.url()).pathname === runUrl + '/reply' &&
          request.postDataJSON()?.action === 'batchQuery')
      )
        reads++;
    });
    const verifyWorkbook = async (count: number) => {
      const before = await current();
      const beforeReads = reads;
      const download = page.waitForEvent('download');
      await dialog.getByRole('button', { name: /^Excelへ出力/ }).click();
      const xml = readXlsx(await readFile((await (await download).path())!))[
        'xl/worksheets/sheet1.xml'
      ]!;
      expect(xml.match(/KEY-\d{3}/g)).toEqual(Array.from({ length: count }, (_, i) => id(120 - i)));
      expect(await current()).toMatchObject({
        commits: before.commits,
        pending: { stepId: before.pending.stepId },
      });
      expect(reads).toBe(beforeReads);
    };
    await expect(dialog.getByRole('cell', { name: id(120), exact: true })).toBeVisible();
    await dialog
      .getByRole('button', { name: type === 'XF100' ? '次へ' : '次のページ', exact: true })
      .click();
    await expect(dialog.getByRole('cell', { name: id(70), exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: id(120), exact: true })).toHaveCount(0);
    await expect(dialog.getByText(/読込済み 100件/)).toBeVisible();
    await verifyWorkbook(100);
    await dialog.getByRole('button', { name: '全件を読む', exact: true }).click();
    await expect(dialog.getByText(/読込済み 120件/)).toBeVisible();
    await expect(dialog.locator('tbody tr')).toHaveCount(50);
    await verifyWorkbook(120);
  });
}

for (const type of ['XF100', 'XF200', 'XF300', 'XF310', 'XF110']) {
  test(
    type +
      ': authenticated real XLSX download preserves visible screen, current draft, repeat and parent frame on narrow UI',
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const m = await setup(page, type, 'Export' + type, (m) => {
        m.document.attributes.DateFormat = 'jp21';
      });
      const dialog = page.getByRole('dialog', { name: m.target.name, exact: true });
      await expect(dialog.getByRole('button', { name: /^Excelへ出力/ })).toBeEnabled();
      if (['XF100', 'XF110'].includes(type))
        await expect(dialog.getByText('002', { exact: true })).toBeVisible();
      if (['XF200', 'XF310'].includes(type))
        await dialog.getByLabel('日本語の名前', { exact: true }).fill('=未保存の日本語');
      const liveState = await (
        await page.request.get(m.base + '/execute/runs/' + m.state.id)
      ).json();
      for (let attempt = 0; attempt < 2; attempt++) {
        const downloaded = page.waitForEvent('download');
        // Both key and click follow the same definition-owned OUTPUT dispatch.
        if (attempt === 0 && ['XF100', 'XF300'].includes(type)) {
          await dialog.locator('table').click({ button: 'right' });
          await dialog.getByRole('menuitem', { name: 'Excelへ出力', exact: true }).click();
        } else if (attempt === 0)
          await dialog.getByRole('button', { name: /^Excelへ出力/ }).click();
        else {
          await expect(dialog.getByRole('button', { name: /^Excelへ出力/ })).toBeEnabled();
          if (type === 'XF310')
            await expect(dialog.getByRole('button', { name: /^Excelへ出力/ })).toHaveAttribute(
              'aria-keyshortcuts',
              'F6',
            );
          await pressKey(dialog.getByRole('button', { name: /^Excelへ出力/ }), 'F6');
        }
        const file = await downloaded;
        expect(file.suggestedFilename()).toBe(type + ' 出力確認.xlsx');
        const files = readXlsx(await readFile((await file.path())!)),
          sheet = files['xl/worksheets/sheet1.xml']!;
        expect(sheet).not.toContain('hidden-one');
        expect(sheet).not.toContain('非表示');
        expect(Object.values(files).join('')).not.toMatch(
          /<f[ >]|<hyperlink|TargetMode="External"/,
        );
        if (['XF200', 'XF310'].includes(type)) expect(sheet).toContain('=未保存の日本語');
        else expect(sheet).toContain('日本語\n二行目');
        if (['XF100', 'XF110'].includes(type)) {
          expect(sheet.indexOf('002')).toBeLessThan(sheet.indexOf('001'));
          expect(sheet).toContain('t="n"><v>1234.5</v>');
        }
        if (['XF300', 'XF310'].includes(type)) {
          expect(sheet).toContain('明細名');
          expect(sheet).toContain('mergeCell ref="A1:B1"');
          expect(sheet.indexOf('+CMD|unsafe')).toBeLessThan(sheet.indexOf('一番'));
        }
        // Original numeric export uses double (XF100:1877–1878), never text fallback.
        expect(sheet).toContain('t="n"><v>1000000000000000000</v>');
        expect(sheet).toContain('2026年10月01日(木)');
        if (['XF100', 'XF110'].includes(type))
          await expect(dialog.getByText('2026年10月01日(木)', { exact: true })).toBeVisible();
        const notice = dialog
          .getByRole('status')
          .filter({ hasText: 'Excelファイルを出力しました。' });
        await expect(notice).toContainText('15桁精度');
        await notice.scrollIntoViewIfNeeded();
        await expect(notice).toBeVisible();
        expect(await notice.evaluate((node) => node.closest('dialog')?.matches(':modal'))).toBe(
          true,
        );
        await expect(dialog).toBeVisible();
        if (['XF200', 'XF310'].includes(type))
          await expect(dialog.getByLabel('日本語の名前', { exact: true })).toHaveValue(
            '=未保存の日本語',
          );
        const after = await (await page.request.get(m.base + '/execute/runs/' + m.state.id)).json();
        expect(after.commits).toBe(0);
        expect(after.pending.stepId).toBe(liveState.pending.stepId);
        if (attempt === 0) {
          await page.setViewportSize({ width: 390, height: 844 });
          await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
            .toBe(true);
        }
      }
      const exit = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/execute/runs/${m.state.id}/reply`) &&
          response.request().method() === 'POST',
      );
      await pressKey(dialog, 'Escape');
      const returned = await exit;
      expect(returned.ok(), await returned.text()).toBe(true);
      await expect(dialog).toHaveCount(0);
      const done = await (await page.request.get(m.base + '/execute/runs/' + m.state.id)).json();
      expect(done.status, done.error).toBe('completed');
      expect(done.result.SURVIVES).toBe('yes');
      expect(errors).toEqual([]);
    },
  );
}

test('unrelated definition/API: foreign cookie, project, stale step, replay, invalid files, failed download recovery and no database writes', async ({
  page,
  playwright,
  baseURL,
}) => {
  const m = await setup(page, 'XF200', 'MuseumArchive');
  const dialog = page.getByRole('dialog', { name: m.target.name, exact: true });
  const url = m.base + '/execute/runs/' + m.state.id + '/output/excel';
  const input = {
    stepId: m.state.pending.stepId,
    source: 'definition-0',
    values: { [m.header.id + '.TITLE']: '-untrusted' },
  };
  const foreign = await playwright.request.newContext({ baseURL });
  try {
    expect((await foreign.post(url, { data: input })).status()).toBe(404);
  } finally {
    await foreign.dispose();
  }
  expect(
    (await page.request.post(url, { data: { ...input, stepId: crypto.randomUUID() } })).status(),
  ).toBe(409);
  expect((await page.request.post(url, { data: { ...input, source: 'foreign' } })).status()).toBe(
    409,
  );
  expect(
    (await page.request.post(url, { data: { ...input, path: 'C:/secret.xlsx' } })).status(),
  ).toBe(422);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Foreign project' } })
  ).json();
  expect(
    (
      await page.request.post(url.replace(m.base, '/api/projects/' + project.id), { data: input })
    ).status(),
  ).toBe(404);
  const response = await page.request.post(url, { data: input });
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['content-type']).toContain('spreadsheetml.sheet');
  const first = await response.body(),
    second = await (await page.request.post(url, { data: input })).body();
  expect(first.equals(second)).toBe(true);
  expect(readXlsx(first)['xl/worksheets/sheet1.xml']).toContain('-untrusted');
  await page.route('**/output/excel', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: '出力の失敗テスト' }),
    }),
  );
  await dialog.getByLabel('日本語の名前', { exact: true }).fill('失敗後も未保存');
  await dialog.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('出力の失敗テスト');
  await expect(dialog.getByLabel('日本語の名前', { exact: true })).toHaveValue('失敗後も未保存');
  await page.unrouteAll({ behavior: 'wait' });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
  expect(
    readXlsx(await readFile((await (await download).path())!))['xl/worksheets/sheet1.xml'],
  ).toContain('失敗後も未保存');
  await pressKey(dialog, 'Escape');
  await expect(dialog).toHaveCount(0);
  expect((await page.request.post(url, { data: input })).status()).toBe(409);
  const record = await (
    await page.request.post(m.base + '/execute/' + m.form.id + '/record', { data: { ID: '001' } })
  ).json();
  expect(record.values[m.header.id + '.TITLE']).toBe('日本語\n二行目');
});

test('XF110 edit-stage browser payload exports unsaved detail and batch inputs with revision checks and no UPDATE', async ({
  page,
}) => {
  const m = await setup(page, 'XF110', 'EditStageOutput', (model) => {
    model.target.attributes.BatchTable = model.detail.id;
    model.target.batchFields = [
      { source: model.detail.id + '.TEXT', caption: 'バッチ見出し', options: '', visible: true },
    ];
  });
  const dialog = page.getByRole('dialog', { name: m.target.name, exact: true });
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択', exact: true }).check();
  await dialog.getByRole('button', { name: '編集へ', exact: true }).click();
  await expect(dialog.getByText('選択した対象の確認・編集', { exact: true })).toBeVisible();
  await dialog.getByLabel('1行 日本語の名前', { exact: true }).fill('未保存の確認リスト');
  await dialog.getByLabel('バッチ バッチ見出し', { exact: true }).fill('未保存のバッチ値');
  const before = await (await page.request.get(m.base + '/execute/runs/' + m.state.id)).json();
  const url = m.base + '/execute/runs/' + m.state.id + '/output/excel';
  const request = page.waitForRequest((r) => r.url().endsWith('/output/excel'));
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /^Excelへ出力/ }).click();
  const input = (await request).postDataJSON();
  expect(input.edits[0].revision).toBe(before.pending.dialog.rows[0].revision);
  const sheet = readXlsx(await readFile((await (await download).path())!))[
    'xl/worksheets/sheet1.xml'
  ]!;
  expect(sheet).toContain('未保存の確認リスト');
  expect(sheet).toContain('未保存のバッチ値');
  await expect(dialog.getByLabel('1行 日本語の名前', { exact: true })).toHaveValue(
    '未保存の確認リスト',
  );
  await expect(dialog.getByLabel('バッチ バッチ見出し', { exact: true })).toHaveValue(
    '未保存のバッチ値',
  );
  expect((await page.request.post(url, { data: input })).ok()).toBe(true);
  const { revision: _revision, ...unversioned } = input.edits[0];
  expect(
    (await page.request.post(url, { data: { ...input, edits: [unversioned] } })).status(),
  ).toBe(422);
  expect(
    (
      await page.request.post(url, {
        data: { ...input, edits: [{ ...input.edits[0], unknown: true }] },
      })
    ).status(),
  ).toBe(422);
  expect(
    (
      await page.request.post(url, {
        data: { ...input, edits: [{ ...input.edits[0], revision: 'stale' }] },
      })
    ).status(),
  ).toBe(409);
  const after = await (await page.request.get(m.base + '/execute/runs/' + m.state.id)).json();
  expect(after.pending).toEqual(before.pending);
  expect(after.commits).toBe(before.commits);
  await page.request.delete(m.base + '/execute/runs/' + m.state.id, { data: {} });
  const row = await (
    await page.request.post(m.base + '/execute/' + m.form.id + '/record', { data: { ID: '002' } })
  ).json();
  expect(row.values[m.header.id + '.TITLE']).toBe(m.headers[1]!.TITLE);
});

test('focused formatted numeric input exports by function key without blur, rounding stored values, or changing draft', async ({
  page,
}) => {
  const m = await setup(page, 'XF200', 'FocusedOutput');
  const dialog = page.getByRole('dialog', { name: m.target.name, exact: true }),
    amount = dialog.getByLabel('金額', { exact: true });
  await amount.fill('1,234.50');
  await expect(amount).toBeFocused();
  const download = page.waitForEvent('download');
  await pressKey(amount, 'F6');
  const sheet = readXlsx(await readFile((await (await download).path())!))[
    'xl/worksheets/sheet1.xml'
  ]!;
  expect(sheet).toContain('t="n"><v>1234.5</v>');
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue('1,234.50');
  await expect(
    dialog.getByRole('status').filter({ hasText: 'Excelファイルを出力しました。' }),
  ).toBeVisible();
  await pressKey(dialog, 'Escape');
  await expect(dialog).toHaveCount(0);
  const row = await (
    await page.request.post(m.base + '/execute/' + m.form.id + '/record', { data: { ID: '001' } })
  ).json();
  expect(row.values[m.header.id + '.AMOUNT']).toBe('999999999999999999.99');
});

test('a structurally unrelated imported catalog exports visible column order, current sort/filter and survives repeat downloads', async ({
  page,
}) => {
  const definition = nativeExcelOutputFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Imported catalog' } })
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
  for (const [CODE, LABEL] of [
    ['0001', '日本語の蔵書'],
    ['0002', '=unsafe'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/Entry/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { CODE, LABEL } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: '取込定義', exact: true });
  await expect(dialog.getByText('0001', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Archive.CODE', exact: true }).click();
  // Native default is descending; a current visible sort switches to ascending.
  await expect(dialog.locator('tbody tr').first()).toContainText('0001');
  for (let n = 0; n < 2; n++) {
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Excel', exact: true }).click();
    const file = await download,
      xml = readXlsx(await readFile((await file.path())!))['xl/worksheets/sheet1.xml']!;
    expect(xml.indexOf('見出し')).toBeLessThan(xml.indexOf('CODE'));
    expect(xml.indexOf('0001')).toBeLessThan(xml.indexOf('0002'));
    expect(xml).toContain('=unsafe');
    expect(xml).toContain('width="30"');
    await expect(dialog.getByText('0001', { exact: true })).toBeVisible();
  }
  await dialog.getByLabel('候補を検索', { exact: true }).fill('日本語');
  await expect(dialog.getByText('0002', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('0001', { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Excel', exact: true }).click();
  const xml = readXlsx(await readFile((await (await download).path())!))[
    'xl/worksheets/sheet1.xml'
  ]!;
  expect(xml).toContain('0001');
  expect(xml).not.toContain('0002');
});
