import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { reportFixture } from '../fixtures/report-pdf';
import { certificateReportFixture } from '../fixtures/certificate-report';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { headerDetailFixture } from '../fixtures/header-detail';
import { readRecords } from './support/read-records';

for (const prefix of ['Dispatch', 'Certificate']) {
  test(`${prefix}: common caller generates downloadable PDF from uncommitted record and references, including narrow browser`, async ({
    page,
    browser,
  }) => {
    const f = prefix === 'Certificate' ? certificateReportFixture() : reportFixture(prefix);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix + ' PDF' } })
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloadEvent = page.waitForEvent('download');
    await link.click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/^report-[\da-f-]+\.pdf$/);
    const bytes = readFileSync((await download.path())!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const inspected = await inspectPdf(bytes);
    expect(inspected.text).toContain(
      prefix === 'Certificate'
        ? 'Certificate for Robin: Pass'
        : 'Uncommitted record / Reference party / computed',
    );
    expect(inspected.text).toContain('--1--');
    expect(inspected.sizes).toEqual(
      prefix === 'Dispatch' ? [{ width: 595, height: 420 }] : [{ width: 612, height: 792 }],
    );
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const href = (await link.getAttribute('href'))!;
    const foreign = await browser.newContext();
    try {
      expect((await foreign.request.get(new URL(href, page.url()).href)).status()).toBe(404);
    } finally {
      await foreign.close();
    }
    const rows = await readRecords(page, base + '/execute/' + prefix + '_List/records', {
      settle: true,
    });
    expect(rows.records).toHaveLength(1);
    const missing = await (
      await page.request.post(base + '/execute/' + f.report.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'missing' } },
      })
    ).json();
    // Certificate requires a different composite key, so this request lacks keys.
    expect(missing.status).toBe(prefix === 'Certificate' ? 'failed' : 'completed');
    if (prefix === 'Dispatch') {
      expect(missing.result.RETURN_CODE).toBe('01');
      expect(missing.outputs).toEqual([]);
    } else expect(missing.outputs).toBeUndefined();
  });
}
test('RV05: ordinary XF310 borrowed CALL_TO_ADD child publishes downloadable PDF independently of return routing', async ({
  page,
}) => {
  const definition = headerDetailFixture('Borrowed');
  const document = definition.documents[0]!;
  const f = reportFixture('ChildReport');
  document.tables.push(...f.document.tables);
  document.functions.push(...f.document.functions);
  document.editorSystem = f.document.editorSystem;
  const aggregate = document.functions.find((fn) => fn.type === 'XF310')!;
  aggregate.name = 'Borrowed aggregate';
  aggregate.buttons.push({
    caption: 'Generate child PDF',
    action: `CALL_TO_ADD(${f.root.id}) GET_FROM(SEQ;LABEL) GET_TO(Borrowed_TASK.SEQ;Borrowed_TASK.LABEL)`,
  });
  f.root.scripts[0]!.text =
    `var option=session.getOptionDialog();option.addOption('Generate PDF');option.request('Borrowed report continuation');` +
    f.root.scripts[0]!.text +
    `instance.returnMap.put('SEQ',1);instance.returnMap.put('LABEL','from PDF child');`;
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [aggregate.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Borrowed report' } })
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
  expect(
    (
      await page.request.post(base + '/execute/Borrowed_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { TENANT: '2026', CODE: 'A', TITLE: 'Parent retained' },
        },
      })
    ).ok(),
  ).toBe(true);
  // Exercise the standalone aggregate owner and its borrowed connection, not
  // the newer retained parent-run addition path. Recovery must use the same UI.
  const key = { TENANT: '2026', CODE: 'A' };
  const snapshot = await (
    await page.request.post(base + '/execute/' + aggregate.id + '/aggregate', { data: key })
  ).json();
  const started = await page.request.post(base + '/execute/' + aggregate.id + '/aggregate/add', {
    ...(snapshot.frameId && {
      headers: {
        'x-xtea-aggregate-owner': snapshot.frameId,
        'x-xtea-aggregate-attempt': randomUUID(),
      },
    }),
    data: {
      action: 'call',
      key,
      revision: snapshot.revision,
      button: 2,
      draft: { header: { ...key, TITLE: 'Parent retained' }, rows: [] },
    },
  });
  expect(started.ok(), await started.text()).toBe(true);
  expect((await started.json()).child.status).toBe('waiting');
  await page.goto('/#/projects/' + project.id + '/run');
  const replied = page.waitForResponse((r) => /\/runs\/[^/]+\/reply$/.test(r.url()));
  await page
    .getByRole('dialog', { name: 'Borrowed report continuation', exact: true })
    .getByRole('button', { name: 'Generate PDF', exact: true })
    .click();
  const done = await (await replied).json();
  expect(done.outputs, JSON.stringify(done)).toHaveLength(1);
  await expect(page.locator('[data-aggregate-row-add]')).toHaveCount(0);
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue('Parent retained');
  await expect(page.getByLabel('作業名', { exact: true })).toHaveValue('from PDF child');
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const event = page.waitForEvent('download');
  await link.click();
  const bytes = readFileSync((await (await event).path())!);
  expect((await inspectPdf(bytes)).text).toContain(
    'Uncommitted record / Reference party / computed',
  );
});

test('missing report fonts and unconnected graphics fail explicitly without output or committed caller rows', async ({
  page,
}) => {
  // Session671–682 natively substitutes Times-Roman/Cp1252. Reviewed I07
  // refuses that substitution, through report rollback/Map99 (XF290315–354),
  // not a host-terminal failure; keep this implementation difference visible.
  const f = reportFixture('Failure');
  f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
  f.document.editorSystem!.printFonts[0]!.attributes.PDFFontName = 'missing.ttf';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Failed PDF' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/execute/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const state = await (await started).json();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '99', AFTER_REPORT: true });
  expect(state.outputs ?? []).toEqual([]);
  expect(state.commits).toBe(0);
  await expect(page.getByRole('alert')).toContainText('PDFフォント');
  await expect(page.getByRole('link', { name: 'PDFをダウンロード' })).toHaveCount(0);
  const rows = await readRecords(page, base + '/execute/Failure_List/records', { settle: true });
  expect(rows.records).toEqual([]);
});
