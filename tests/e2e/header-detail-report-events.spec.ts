import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import type { ApplicationDefinition } from '@xtea/model';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportEventsFixture } from '../fixtures/header-detail-report-events';
import { inspectPdf, spacedPdfText } from '../fixtures/pdf-inspection';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { reloadSettled, settled, startAndSettle } from './support/settle';

for (const reference of ['found', 'missing', 'nullable', 'late-failure'] as const)
  test(`S02 XF390 browser ${reference}: ordered table/header/two-block references, retained waits/reload/replay and actual PDF or rollback`, async ({
    page,
  }) => {
    const f = headerDetailReportEventsFixture(
      'BrowserOutput',
      reference === 'late-failure' ? 'found' : reference,
      true,
    );
    f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
    if (reference === 'late-failure')
      f.second.scripts.find((s) => s.phase === 'AR()')!.text +=
        "throw Error('late resumed browser event');";
    let definition: ApplicationDefinition = f.definition;
    if (reference === 'missing' || reference === 'nullable') {
      const { bundle, sources } = importLegacyFiles({
        name: 'Browser native events',
        files: [
          {
            name: 'events.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
      );
      definition.documents[0]!.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'XF390 event acceptance' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    // A real save/reload round trip precedes publication for both Web and native definitions.
    await page.goto('/#/projects/' + project.id + '/editor');
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.report.id) })
      .click();
    await page
      .locator('#definition-function-editor')
      .getByLabel('機能名', { exact: true })
      .fill('Event acceptance report');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect
      .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
      .toBe(2);
    await reloadSettled(page);
    const saved = await (await page.request.get(base + '/application')).json();
    const document = saved.definition.documents[0];
    for (const table of document.tables.filter((t: { id: string }) =>
      [f.table.id, f.lines.id, f.notes.id].includes(t.id),
    ))
      expect(
        table.scripts
          .filter((s: { attributes: { Hold?: string } }) => s.attributes.Hold === 'T')
          .map((s: { event: string; phase: string }) => [s.event, s.phase]),
      ).toEqual([
        ['AR', 'AS()'],
        ['AR', 'BR(unknown)'],
      ]);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 2, documentId: document.id },
        })
      ).ok(),
    ).toBe(true);
    const raw = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          tables: f.document.tables.map((table) => {
            const statement = db.prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, document.id, table.id)) +
                ' ORDER BY rowid',
            );
            statement.setReadBigInts(true);
            return statement.all();
          }),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = raw();
    await page.goto('/#/projects/' + project.id + '/run');
    await reloadSettled(page);
    const started = page.waitForResponse((r) => r.url().endsWith('/' + f.root.id + '/start'));
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    let state = await (await started).json();
    for (const title of [
      'Header BR wait',
      'Header reference wait',
      'Detail child wait',
      'Detail child wait',
      'Detail terminal wait',
    ]) {
      expect(state.status, state.error).toBe('waiting');
      expect(state.outputs).toBeUndefined();
      expect(raw()).toEqual(before);
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toBeVisible();
      await reloadSettled(page);
      await expect(dialog).toBeVisible();
      const previous = state;
      const replied = page.waitForResponse(
        (r) => /\/runs\/[^/]+\/reply$/.test(r.url()) && r.request().method() === 'POST',
      );
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
      state = await (await replied).json();
      await settled(page);
      expect(
        await (
          await page.request.post(base + '/execute/runs/' + previous.id + '/reply', {
            data: { stepId: previous.pending.stepId, values: {}, choice: 0, cancel: false },
          })
        ).json(),
      ).toEqual(state);
    }
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    if (reference === 'late-failure') {
      // XF390.java:179–199,493–532,1051–1056: the block catch rewinds and
      // returns 99 without closing PDF assembly. XF000:481–496 adopts that Map.
      expect(state.status).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('99');
      expect(state.result.AFTER_REPORT).toBe(true);
      expect(state.logs.join('\n')).toContain('late resumed browser event');
      expect(state.outputs).toEqual([
        expect.objectContaining({
          id: state.result.OUTPUT_ID,
          name: state.result.FILE_NAME,
          mime: 'application/pdf',
        }),
      ]);
      expect(state.result.FILE_NAME).toMatch(/^report-.+\.pdf$/);
      await expect(
        page.getByRole('alert').filter({ hasText: 'late resumed browser event' }),
      ).toBeVisible();
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute(
        'href',
        `${base}/execute/runs/${state.id}/outputs/${state.result.OUTPUT_ID}`,
      );
      const download = page.waitForEvent('download');
      await link.click();
      const pdf = await inspectPdf(readFileSync((await (await download).path())!));
      for (const text of [
        'H / Reference party / ' + f.headerAlpha,
        'L1 / Reference party / ' + f.detailAlpha,
        'L2 / Reference party / ' + f.detailAlpha,
      ])
        expect(spacedPdfText(pdf)).toContain(text);
      expect(spacedPdfText(pdf)).not.toContain('N1 / Reference party');
      expect(raw()).toEqual(before);
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '00', EVENTS: f.expected });
      await expect(link).toBeVisible();
      const download = page.waitForEvent('download');
      await link.click();
      const pdf = await inspectPdf(readFileSync((await (await download).path())!));
      for (const text of [
        'H / Reference party / ' + f.headerAlpha,
        'L1 / Reference party / ' + f.detailAlpha,
        'L2 / Reference party / ' + f.detailAlpha,
        'N1 / Reference party / ' + f.detailAlpha,
      ])
        expect(spacedPdfText(pdf)).toContain(text);
      expect(raw().tables.map((rows) => rows.length)).toEqual([1, 3, 3, 2]);
      expect(raw().history.length - before.history.length).toBe(9);
      expect(
        raw().tables[2]!.find(({ OWNER, SEQ }) => OWNER === 'one' && Number(SEQ) === 1)?.TEXT,
      ).toBe('Item 1');
    }
  });
