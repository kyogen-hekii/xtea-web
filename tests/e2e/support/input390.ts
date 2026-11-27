import { e2eDataRoot } from './data-root';
import { expect, type Page } from './runtime-test';
import { recordSeedHeaders } from './record-seed';
import { join } from 'node:path';
import {
  inputDialogHeaderDetailReportFixture,
  type InputHeaderDetailDesign,
} from '../../fixtures/input-dialog-header-detail-report';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../../packages/storage/src/application-store';

export async function prepareHeaderDetailInput(
  page: Page,
  design: InputHeaderDetailDesign = 'Web',
) {
  const f = inputDialogHeaderDetailReportFixture(design);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Input390 ' + design } })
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
  for (const [functionId, values] of [
    [f.edit.id, { ...f.key, TITLE: 'Input390 header', LOOKUP: 'P' }],
    [f.partyEdit, { CODE: 'P', LABEL: 'Reference party' }],
    ...[1, 2].map(
      (seq) =>
        [
          f.lineEdit.id,
          { OWNER: 'one', SEQ: String(seq), TITLE: 'Entry ' + seq, LOOKUP: 'P' },
        ] as const,
    ),
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + functionId + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  const snapshot = () => {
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
  const before = snapshot();
  await page.goto('/#/projects/' + project.id + '/run');
  const response = page.waitForResponse((res) => res.url().endsWith('/' + f.root.id + '/start'));
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const started = await (await response).json();
  expect(started.status, started.error).toBe('waiting');
  return { ...f, base, snapshot, before, runId: started.id as string };
}
