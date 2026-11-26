import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  reportEventsFixture,
  numericReportEventsFixture,
  emptyReportEventsFixture,
} from '../fixtures/report-events';
import { reportRule } from '../fixtures/report-pdf';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { reloadSettled, settled, startAndSettle } from './support/settle';

for (const reference of [
  'found',
  'missing',
  'nullable',
  'numeric-zero',
  'numeric-nonzero',
  'empty-nonnullable',
  'empty-nullable',
] as const)
  test(`S02 XF290 ${reference}: ordered targets, held invalid phases and BR/reference/child/terminal waits survive reload and reply replay`, async ({
    page,
  }) => {
    const numeric = reference === 'numeric-zero' || reference === 'numeric-nonzero';
    const empty = reference === 'empty-nonnullable' || reference === 'empty-nullable';
    const skip = reference === 'numeric-zero' || reference === 'empty-nullable';
    const f = numeric
      ? numericReportEventsFixture(reference === 'numeric-zero' ? '0' : '7', true, true)
      : empty
        ? emptyReportEventsFixture(reference === 'empty-nullable', true)
        : reportEventsFixture('BrowserEvents', reference, true);
    // RV02: real getter calls above must not enable an unrelated reference or its writes.
    f.table.references.push({
      ...structuredClone(f.table.references[0]!),
      id: 'inactive',
      alias: 'unused',
    });
    for (const phase of ['BR(unused)', 'AR(unused)'])
      f.table.scripts.push(
        reportRule(
          'inactive-' + phase,
          'AR',
          phase,
          `var effect=instance.createTableOperator('Insert','${f.lookup.id}');effect.setValueOf('CODE','${phase}');effect.execute();`,
        ),
      );
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Report event regression' } })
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
    const raw = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          tables: f.document.tables.map((table) =>
            db
              .prepare(
                'SELECT * FROM ' +
                  quote(physicalTable(db, f.document.id, table.id)) +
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
    const before = raw();
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/' + f.root.id + '/start'),
    );
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    let state = await (await started).json();
    for (const title of [
      'Report BR wait',
      'Report reference wait',
      'Report child wait',
      'Report terminal wait',
    ]) {
      expect(state.status, state.error).toBe('waiting');
      expect(state.outputs).toBeUndefined();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toBeVisible();
      expect(raw()).toEqual(before);
      await reloadSettled(page);
      await expect(dialog).toBeVisible();
      const previous = state;
      const replied = page.waitForResponse(
        (response) =>
          /\/runs\/[^/]+\/reply$/.test(response.url()) && response.request().method() === 'POST',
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
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '00', EVENTS: f.expected });
    expect(state.outputs).toHaveLength(1);
    expect(raw().tables.map((rows) => rows.length)).toEqual(
      numeric ? [1, 2, skip ? 2 : 3] : [1, empty ? (skip ? 3 : 4) : 2],
    );
    expect(raw().history.length - before.history.length).toBe(
      numeric ? (skip ? 5 : 6) : empty ? (skip ? 4 : 5) : 3,
    );
    if (numeric || empty)
      expect(state.result.ALIAS).toBe(skip ? '' : empty ? 'Empty key party' : 'Second party');
    if (empty) {
      expect(state.result).toMatchObject({ REFERENCE_KEY: '', ALIAS_VIRTUAL: '' });
      expect(raw().tables[0]![0]!.NEXT).toBe('Q');
      expect(
        raw()
          .tables[1]!.map((row) => row.CODE)
          .sort(),
      ).toEqual(skip ? ['', 'P', 'Q'] : ['', 'P', 'Q', 'empty-AR-effect']);
    }
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloaded = page.waitForEvent('download');
    await link.click();
    const bytes = readFileSync((await (await downloaded).path())!);
    expect((await inspectPdf(bytes)).text.replace(/\s+/g, ' ')).toContain(
      reference === 'empty-nonnullable'
        ? 'Report row / First party / Empty key party / calculated'
        : reference === 'found' || reference === 'numeric-nonzero'
          ? 'Report row / First party / Second party / calculated'
          : 'Report row / First party / / calculated',
    );
    const saved = await (await page.request.get(base + '/application')).json();
    expect(
      saved.definition.documents[0].tables[0].scripts.find(
        (script: { id: string }) => script.id === 'held-0',
      ),
    ).toMatchObject({ event: 'AR', phase: 'AS()', attributes: { Hold: 'T' } });
    if (reference === 'found') {
      // Release exactly the saved report-only target; the next run must diagnose it, not silently drop it.
      saved.definition.documents[0].tables[0].scripts.find(
        (script: { id: string }) => script.id === 'held-0',
      ).attributes.Hold = 'F';
      saved.definition.documents[0].functions.find(
        (fn: { id: string }) => fn.id === f.root.id,
      ).scripts[0].text =
        `instance.parmMap.put('KEY','before-BR');instance.callFunction('${f.report.id}');`;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 1, definition: saved.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 2, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      const committed = raw();
      await reloadSettled(page);
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Report BR wait', exact: true })
        .getByRole('button', { name: 'Continue', exact: true })
        .click();
      await expect(page.getByRole('alert')).toContainText(
        'PDF読取ルールの実行段階は未対応です: AS()',
      );
      expect(raw()).toEqual(committed);
      await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(
        0,
      );
    }
  });
