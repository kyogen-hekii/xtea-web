import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ProjectStore } from '@xtea/storage';
import { primaryKey } from '@xtea/model';

// Never opens a user's business DB. Every invocation runs on a newly imported copy.
const [runtimePath, dataPath, reportPath] = process.argv.slice(2);
if (!runtimePath || !dataPath || !reportPath)
  throw new Error(
    'Usage: tsx tools/verify-record-frames.ts <runtime.xeaf> <data.json> <report.json>',
  );
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const originals = [hash(runtimePath), hash(dataPath)];
const data = JSON.parse(readFileSync(dataPath, 'utf8')) as {
  tables: { name: string; columns: { name: string; type: string }[]; rows: (string | null)[][] }[];
};
const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-record-check-')));
const project = store.importLegacy({
  name: '保持する単票の監査',
  files: [{ name: basename(runtimePath), base64: readFileSync(runtimePath).toString('base64') }],
});
const imported = store.importLegacyData(project.id, {
  base64: readFileSync(dataPath).toString('base64'),
});
const definition = store.application(project.id).definition;
const document = definition.documents.find((doc) => doc.kind === 'runtime')!;
store.saveApplication(project.id, 0, definition);
store.applyApplication(project.id, 1, document.id);
store.activeApplication(project.id);
function snapshot() {
  const db = new DatabaseSync(join(store.root, project.id, 'data.sqlite3'), { readOnly: true });
  try {
    return Object.fromEntries(
      db
        .prepare(
          "SELECT table_id, physical FROM xtea_table_bindings UNION ALL SELECT '@meta/history', 'xtea_app_history' UNION ALL SELECT '@meta/versions', 'xtea_app_versions' ORDER BY table_id",
        )
        .all()
        .map((binding) => {
          const quote = '"' + String(binding.physical).replaceAll('"', '""') + '"';
          const statement = db.prepare('SELECT * FROM ' + quote);
          statement.setReadBigInts(true);
          const rows = statement
            .all()
            .map((row) =>
              JSON.stringify(row, (_key, value) =>
                typeof value === 'bigint' ? String(value) : value,
              ),
            )
            .sort();
          return [
            String(binding.table_id),
            createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
          ];
        }),
    );
  } finally {
    db.close();
  }
}
const results = [];
for (const fn of document.functions.filter((fn) => fn.type === 'XF200')) {
  const table = document.tables.find((table) => table.id === fn.table)!;
  const source = data.tables.find((source) => source.name === table.id);
  const row = source?.rows[0];
  const parameters = row
    ? Object.fromEntries(
        primaryKey(table).map((id) => {
          const column = source!.columns.findIndex((column) => column.name === id);
          const value = row[column];
          return [
            id,
            source!.columns[column]?.type === 'CHAR' ? (value?.trimEnd() ?? null) : (value ?? null),
          ];
        }),
      )
    : {};
  const before = snapshot();
  let result;
  try {
    const run = await store.startExecution(project.id, fn.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...parameters, ...(row ? { INSTANCE_MODE: 'EDIT' } : {}) },
    });
    if (run.status === 'waiting' && run.pending!.dialog.kind === 'record') {
      const ended = await store.replyExecution(project.id, run.id, {
        stepId: run.pending!.stepId,
        cancel: true,
        values: {},
      });
      result = {
        id: fn.id,
        table: table.id,
        mode: row ? 'EDIT' : 'ADD',
        status: ended.status === 'completed' ? 'opened-and-cancelled' : 'cancel-failed',
        returnCode: ended.result?.RETURN_CODE,
        reason: ended.error,
      };
    } else {
      result = {
        id: fn.id,
        table: table.id,
        mode: row ? 'EDIT' : 'ADD',
        status: 'blocked',
        reason: run.error ?? 'Unexpected execution state: ' + run.status,
      };
      if (['waiting', 'running'].includes(run.status))
        await store.cancelExecution(project.id, run.id);
    }
  } catch (error) {
    result = {
      id: fn.id,
      table: table.id,
      mode: row ? 'EDIT' : 'ADD',
      status: 'blocked',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  const after = snapshot();
  results.push({
    ...result,
    changedTables: Object.keys(before).filter((name) => before[name] !== after[name]),
  });
}
if (hash(runtimePath) !== originals[0] || hash(dataPath) !== originals[1])
  throw new Error('Original assets changed.');
const report = {
  verifiedAt: new Date().toISOString(),
  scope:
    'Web XF200 first source row EDIT, or empty table ADD, followed by cancel. No save, no original GUI comparison, no whole-application compatibility claim.',
  sourceHashes: { runtime: originals[0], data: originals[1] },
  sourceFilesUnchanged: true,
  importValuesMatched: imported.report.verified,
  results,
};
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify({
    report: reportPath,
    counts: results.reduce<Record<string, number>>(
      (counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }),
      {},
    ),
    dataChangingCases: results.filter((row) => row.changedTables.length).length,
  }),
);
