import { expect, test } from './support/runtime-test';
import type { ApplicationDefinition } from '@xtea/model';
import { readFileSync } from 'node:fs';
import { evaluatorReportFixture } from '../fixtures/evaluator-report';
import { evaluatorHeaderDetailReportFixture } from '../fixtures/evaluator-header-detail-report';
import { legacyHeaderDetailXml } from '../fixtures/header-detail-report-legacy';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  evaluatorBoundaryReportFixture,
  evaluatorNullReferenceReportFixture,
} from '../fixtures/evaluator-report-boundaries';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { reloadSettled, startAndSettle } from './support/settle';

test('RV-S08-1016-03: XF290 reads actual NULL references and post-BR(alias) filled keys from browser', async ({
  page,
}) => {
  const f = evaluatorNullReferenceReportFixture('BrowserNullBoundary');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'NULL reference boundary' } })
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
  const started = page.waitForResponse((r) => r.url().endsWith('/execute/' + f.root.id + '/start'));
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const response = await started;
  expect(response.ok(), await response.text()).toBe(true);
  const done = await response.json();
  expect(done.status, done.error).toBe('completed');
  expect(JSON.parse(done.result.NULL_READS)).toEqual([
    ['A', 'X', 'Found'],
    ['B', '', ''],
    ['C', 'X', 'Found'],
  ]);
  expect(done.result.NULL_EVENTS).toBe(
    'BR|A:BR()|A:BR(owner)|A:AR(owner)|A:AR()|B:BR()|B:BR(owner)|B:AR()|C:BR()|C:BR(owner)|C:AR(owner)|C:AR()|',
  );
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const downloading = page.waitForEvent('download');
  await link.click();
  const download = await downloading;
  expect((await inspectPdf(readFileSync((await download.path())!))).text).toContain(
    'NULL references confirmed',
  );
});

for (const type of ['INTEGER', 'SMALLINT', 'BIGINT'] as const)
  test(`RV-S08-1016-01/02: XF290 ${type} auto detail and numeric-zero reference from browser`, async ({
    page,
  }) => {
    const f = evaluatorBoundaryReportFixture(type, 'BrowserBoundary_' + type);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: type + ' boundary' } })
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
    const started = page.waitForResponse((r) =>
      r.url().endsWith('/execute/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const response = await started;
    expect(response.ok(), await response.text()).toBe(true);
    const done = await response.json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result.DETAIL_ROWS).toBe('1,2,3');
    expect(done.result.DETAIL_SQL).toContain('ORDER BY "ROW" DESC');
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloading = page.waitForEvent('download');
    await link.click();
    const download = await downloading;
    expect((await inspectPdf(readFileSync((await download.path())!))).text).toContain(
      type + ' zero/detail confirmed',
    );
  });

for (const variant of ['XF290', 'header', 'detail', 'legacy-header', 'legacy-detail'] as const)
  for (const mode of ['save', 'crud', 'preview', 'lateFailure', 'uncaught'] as const)
    test(`${variant === 'XF290' ? variant : 'XF390 ' + variant} Evaluator ${mode}: actual report invocation survives reload during nested child wait`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const legacy = variant.startsWith('legacy-');
      const location = variant.endsWith('detail') ? 'detail' : 'header';
      const f =
        variant === 'XF290'
          ? evaluatorReportFixture('BrowserReport_' + mode)
          : evaluatorHeaderDetailReportFixture('BrowserBlocks_' + mode, legacy, location);
      // The menu launches the real common -> report -> Evaluator -> child route.
      f.root.scripts[0]!.text =
        `instance.parmMap.put('MODE','${mode}');instance.parmMap.put('WAIT',true);` +
        f.root.scripts[0]!.text;
      let definition: ApplicationDefinition = f.definition;
      if (legacy) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Browser legacy Evaluator',
          files: [
            {
              name: 'evaluator.xeaf',
              base64: Buffer.from(legacyHeaderDetailXml(f.document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      }
      const { project } = await (
        await page.request.post('/api/projects', {
          data: { name: 'Report evaluator ' + mode },
        })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: definition.documents[0]!.id },
          })
        ).ok(),
      ).toBe(true);
      const rows = async (id: string) => {
        const response = await page.request.get(base + '/execute/' + id + '/records');
        expect(response.ok(), await response.text()).toBe(true);
        return response.json();
      };
      await page.goto('/#/projects/' + project.id + '/run');
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      await expect(
        page.getByRole('dialog', { name: 'Report evaluator wait', exact: true }),
      ).toBeVisible();
      // Public record queries are blocked while the connection has a retained run;
      // the unit suite separately checks the committed DB snapshot during this wait.
      for (const list of ['_WorkList', '_List']) {
        const blocked = await page.request.get(
          base + '/execute/' + f.document.id + list + '/records',
        );
        expect(blocked.status()).toBe(409);
        expect((await blocked.json()).error).toContain('実行・入力待ち');
      }
      await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(
        0,
      );
      await reloadSettled(page);
      const replied = page.waitForResponse((r) => /\/runs\/[^/]+\/reply$/.test(r.url()));
      await page
        .getByRole('dialog', { name: 'Report evaluator wait', exact: true })
        .getByRole('button', { name: 'Resume report evaluator', exact: true })
        .click();
      const response = await replied;
      expect(response.ok(), await response.text()).toBe(true);
      const done = await response.json();
      const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      if (mode === 'uncaught') {
        expect(done.status, done.error).toBe('completed');
        expect(done.logs.join('\n')).toContain('parent cannot see report evaluator writes');
        expect(done.logs.join('\n')).toContain('report evaluator late failure');
        expect(done.result).toEqual({
          MODE: 'uncaught',
          WAIT: true,
          PARENT: true,
          KEY: 'one',
          RETURN_CODE: '99',
          RETURN_MESSAGE: 'Report ready',
        });
        expect(done.commits).toBe(0);
        expect(done.outputs).toEqual([]);
        await expect(link).toHaveCount(0);
        expect((await rows(f.document.id + '_List')).total).toBe(0);
      } else {
        expect(done.status, done.error).toBe('completed');
        expect(done.result.COUNT).toBe(mode === 'preview' ? 0 : mode === 'lateFailure' ? -1 : 1);
        expect(done.commits).toBe(1);
        await expect(link).toBeVisible();
        const downloading = page.waitForEvent('download');
        await link.click();
        const download = await downloading;
        const bytes = readFileSync((await download.path())!);
        const text = (await inspectPdf(bytes)).text;
        expect(text).toContain(location === 'detail' ? 'Uncommitted record' : 'Evaluator ' + mode);
        if (variant !== 'XF290') {
          expect(done.result.BLOCKS).toBe(legacy ? 1 : 2);
          expect(text.match(/Detail restored/g)).toHaveLength(legacy ? 1 : 2);
        }
        expect((await rows(f.document.id + '_List')).total).toBe(1);
      }
      const work = await rows(f.document.id + '_WorkList');
      const saved = mode === 'save' || mode === 'crud';
      expect(work.total).toBe(saved ? 3 : 0);
      expect(work.records.map((r: { key: { CODE: string } }) => r.key.CODE).sort()).toEqual(
        saved ? ['CHILD', 'INNER', 'OUTER'] : [],
      );
      expect(errors).toEqual([]);
    });
