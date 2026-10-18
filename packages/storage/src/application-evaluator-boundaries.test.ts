import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluatorBoundaryReportFixture,
  evaluatorNullReferenceReportFixture,
} from '../../../tests/fixtures/evaluator-report-boundaries';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

test('RV-S08-1016-03: real XF290 reads SQL NULL references, preserves phase order and allows BR(alias) fill', async () => {
  const f = evaluatorNullReferenceReportFixture('ReportNullBoundary');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-null-')));
  const id = store.create({ name: 'NULL references' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const done = await store.startExecution(
    id,
    f.root.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    },
    'owner',
  );
  expect(done.status, done.error).toBe('completed');
  expect(JSON.parse(String(done.result?.NULL_READS))).toEqual([
    ['A', 'X', 'Found'],
    ['B', '', ''],
    ['C', 'X', 'Found'],
  ]);
  expect(done.result?.NULL_EVENTS).toBe(
    'BR|A:BR()|A:BR(owner)|A:AR(owner)|A:AR()|B:BR()|B:BR(owner)|B:AR()|C:BR()|C:BR(owner)|C:AR(owner)|C:AR()|',
  );
  expect(done.commits).toBe(1);
  expect(done.outputs).toHaveLength(1);
  const output = store.executionOutput(id, done.id, done.outputs![0]!.id, 'owner');
  expect((await inspectPdf(output.bytes)).text).toContain('NULL references confirmed');
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare(
          'SELECT * FROM ' +
            quote(physicalTable(db, f.document.id, f.nullable.id)) +
            ' ORDER BY ID',
        )
        .all(),
    ).toEqual([
      { ID: 'A'.padEnd(8), OWNER: 'X'.padEnd(8) },
      { ID: 'B'.padEnd(8), OWNER: null },
      { ID: 'C'.padEnd(8), OWNER: null },
    ]);
    const history = db.prepare('SELECT function_id FROM xtea_app_history').all();
    expect(history).toHaveLength(6);
    expect(history.every((row) => row.function_id === f.root.id)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(6);
  } finally {
    db.close();
  }
});

for (const type of ['INTEGER', 'SMALLINT', 'BIGINT'] as const)
  for (const rollback of [false, true])
    test(`RV-S08-1016-01/02: real XF290 ${type} zero reference/detail sequence, rollback=${rollback}`, async () => {
      const f = evaluatorBoundaryReportFixture(type, 'ReportBoundary_' + type);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-boundary-')));
      const id = store.create({ name: type }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const snapshot = () => {
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          return {
            tables: f.document.tables.map((t) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, t.id)) +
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
      const start = (rollback: boolean) =>
        store.startExecution(
          id,
          f.root.id,
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: { ROLLBACK: rollback },
          },
          'owner',
        );
      const before = snapshot();
      let done = await start(rollback);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.DETAIL_ROWS).toBe('1,2,3');
      expect(done.outputs).toHaveLength(1);
      const output = store.executionOutput(id, done.id, done.outputs![0]!.id, 'owner');
      expect((await inspectPdf(output.bytes)).text).toContain(type + ' zero/detail confirmed');
      if (rollback) {
        // Normal report close checkpoints its rendered output after the explicit rollback.
        expect(done.commits).toBe(1);
        expect(snapshot()).toEqual(before);
        done = await start(false);
        expect(done.status, done.error).toBe('completed');
      }
      expect(done.commits).toBe(1);
      const after = snapshot();
      expect(
        after.tables[3]!.map((row) => [String(row.PARENT).trimEnd(), row.ROW, row.LINK]),
      ).toEqual([
        ['A', 1, 0],
        ['A', 2, 0],
        ['B', 1, 0],
        ['A', 3, 0],
      ]);
      expect(after.history).toHaveLength(7);
      expect(after.versions).toHaveLength(7);
      expect(after.history.filter((row) => row.function_id === f.report.id)).toHaveLength(4);
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        expect(db.prepare(String(done.result?.DETAIL_SQL)).all()).toEqual([
          { ROW: 3 },
          { ROW: 2 },
          { ROW: 1 },
        ]);
      } finally {
        db.close();
      }
    });
